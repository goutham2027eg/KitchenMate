import { store } from '../store.js';
import { notificationHistoryService } from './NotificationHistoryService.js';
import {
  isValidEmailAddress,
  notificationPreferenceService,
} from './NotificationPreferenceService.js';
import { notificationPushService } from './NotificationPushService.js';
import {
  EmitNotificationInput,
  NotificationPriority,
  RuleChannelPlan,
  RuleDecision,
} from './types.js';

const DAILY_NON_CRITICAL_CAP = 35;

class NotificationRuleEngine {
  isConditionStillValid(
    sessionId: string,
    entityType?: string | null,
    entityId?: string | number | null
  ): boolean {
    if (!entityType || entityId === undefined || entityId === null) return true;
    const idStr = String(entityId);

    if (entityType === 'inventory') {
      const item = store.inventory.find(
        (i) => i.session_id === sessionId && String(i.id) === idStr
      );
      return Boolean(item && item.status === 'active' && Number(item.quantity || 0) > 0);
    }

    if (entityType === 'cart') {
      const cartItem = store.shoppingList.find(
        (c) => c.session_id === sessionId && String(c.id) === idStr
      );
      return Boolean(cartItem && cartItem.is_checked === 0);
    }

    return true;
  }

  evaluate(input: EmitNotificationInput, now: Date = new Date()): RuleDecision {
    const priority: NotificationPriority = input.priority || 'normal';
    const sessionId = String(input.sessionId || '').trim();
    if (!sessionId) {
      return { allowed: false, suppressionReason: 'Missing sessionId', priority, channels: [] };
    }

    // Verify owner UID consistency for authenticated Firebase user sessions
    if (sessionId.startsWith('user_') && input.ownerUid) {
      if (input.ownerUid !== sessionId.slice(5)) {
        return {
          allowed: false,
          suppressionReason: 'Ownership mismatch denied',
          priority,
          channels: [],
        };
      }
    }

    // Condition re-validation before persistence
    if (!this.isConditionStillValid(sessionId, input.sourceEntityType, input.sourceEntityId)) {
      return {
        allowed: false,
        suppressionReason: 'Source entity already resolved or removed',
        priority,
        channels: [],
      };
    }

    // Deduplication check
    if (input.dedupeKey) {
      const windowMins = input.dedupeWindowMinutes ?? 720;
      if (notificationHistoryService.wasRecentlyEmitted(sessionId, input.dedupeKey, windowMins)) {
        return {
          allowed: false,
          suppressionReason: 'Duplicate notification suppressed within dedupe window',
          priority,
          channels: [],
        };
      }
    }

    // Frequency cap against notification fatigue (bypassed for critical, security, or explicit test)
    if (!input.bypassFrequencyCap && priority !== 'critical' && input.category !== 'security') {
      const recentCount = notificationHistoryService.countRecentNotifications(sessionId, 24);
      if (recentCount >= DAILY_NON_CRITICAL_CAP) {
        return {
          allowed: false,
          suppressionReason: 'Daily frequency cap reached for non-critical alerts',
          priority,
          channels: [],
        };
      }
    }

    const prefs = notificationPreferenceService.ensurePreferences(sessionId);
    const catPrefs = prefs.categories[input.category];
    const inQuietHours = notificationPreferenceService.isInsideQuietHours(prefs, now);
    const quietEndIso = notificationPreferenceService.computeNextQuietHoursEndIso(prefs, now);
    const nowIso = now.toISOString();

    const allowedChannelsSet = input.channelsOverride
      ? new Set(input.channelsOverride)
      : null;

    const channels: RuleChannelPlan[] = [];
    const isSecurityCritical = input.category === 'security' || priority === 'critical';
    const useCatPrefs = !input.ignoreCategoryPreference;

    // 1. In-App Channel
    const wantsInApp =
      (!allowedChannelsSet || allowedChannelsSet.has('in_app')) &&
      (input.category === 'security' ||
        (prefs.in_app_enabled && (!useCatPrefs || catPrefs.in_app)));
    channels.push({
      channel: 'in_app',
      enabled: wantsInApp,
      scheduledFor: nowIso,
      reason: wantsInApp ? 'in_app_enabled' : 'disabled_by_preference',
    });

    // 2. Browser Push Channel
    const hasPushDevice = notificationPushService.hasActiveSubscriptions(sessionId);
    const wantsPush =
      (!allowedChannelsSet || allowedChannelsSet.has('push')) &&
      prefs.push_enabled &&
      (!useCatPrefs || catPrefs.push) &&
      hasPushDevice;
    const pushSchedule =
      wantsPush && inQuietHours && !isSecurityCritical ? quietEndIso : nowIso;
    channels.push({
      channel: 'push',
      enabled: wantsPush,
      scheduledFor: pushSchedule,
      reason: !hasPushDevice
        ? 'no_active_push_devices'
        : !wantsPush
        ? 'disabled_by_preference'
        : inQuietHours && !isSecurityCritical
        ? 'deferred_quiet_hours'
        : 'push_enabled',
    });

    // 3. Email Channel
    const hasValidEmail = Boolean(prefs.email && isValidEmailAddress(prefs.email));
    const unsubBlocked = prefs.email_unsubscribed && input.category !== 'security';
    const wantsEmail =
      (!allowedChannelsSet || allowedChannelsSet.has('email')) &&
      hasValidEmail &&
      !unsubBlocked &&
      (input.category === 'security' ||
        (prefs.email_enabled && (!useCatPrefs || catPrefs.email)));

    let emailSchedule = nowIso;
    let emailReason = 'email_enabled';
    if (!hasValidEmail) {
      emailReason = 'missing_email';
    } else if (unsubBlocked) {
      emailReason = 'unsubscribed';
    } else if (!wantsEmail) {
      emailReason = 'disabled_by_preference';
    } else if (!isSecurityCritical && prefs.frequency_mode === 'daily_digest') {
      emailSchedule = notificationPreferenceService.computeNextDailyDigestIso(prefs, now);
      emailReason = 'batched_daily_digest';
    } else if (!isSecurityCritical && inQuietHours) {
      emailSchedule = quietEndIso;
      emailReason = 'deferred_quiet_hours';
    }

    channels.push({
      channel: 'email',
      enabled: wantsEmail,
      scheduledFor: emailSchedule,
      reason: emailReason,
    });

    return {
      allowed: true,
      priority,
      channels,
    };
  }
}

export const notificationRuleEngine = new NotificationRuleEngine();
