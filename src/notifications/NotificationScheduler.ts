import { sqliteClient } from '../db/sqliteClient.js';
import { store, todayDateStr } from '../store.js';
import { inventoryService } from '../services/inventoryService.js';
import { recipeService } from '../services/recipeService.js';
import { getCartItems, replenishmentService } from '../services/replenishmentService.js';
import { proactiveEngine } from '../ai/proactive/proactiveEngine.js';
import { notificationDispatcher } from './NotificationDeliveryService.js';
import { notificationEventService } from './NotificationEventService.js';
import { notificationPreferenceService } from './NotificationPreferenceService.js';

class NotificationScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isRunningPass = false;

  start(intervalMs = 60_000) {
    if (process.env.KM_NO_LISTEN === '1') return;
    if (this.timer) return;

    this.timer = setInterval(() => {
      void this.runDuePass();
    }, intervalMs);
    this.timer.unref?.();

    // Run a lightweight initial due-job pass shortly after boot
    const bootTimer = setTimeout(() => {
      void this.runDuePass();
    }, 4000);
    bootTimer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runDuePass(): Promise<{
    jobs: { processed: number; sent: number; failed: number; retrying: number; suppressed: number };
    sessionsSwept: number;
    emittedCount: number;
  }> {
    if (this.isRunningPass) {
      return {
        jobs: { processed: 0, sent: 0, failed: 0, retrying: 0, suppressed: 0 },
        sessionsSwept: 0,
        emittedCount: 0,
      };
    }

    this.isRunningPass = true;
    try {
      const sweep = await this.runKitchenSweep();
      const jobs = await notificationDispatcher.processDueJobs(40);
      return {
        jobs,
        sessionsSwept: sweep.sessionsSwept,
        emittedCount: sweep.emittedCount,
      };
    } finally {
      this.isRunningPass = false;
    }
  }

  private getActiveSessionIds(targetSessionId?: string): string[] {
    if (targetSessionId) return [targetSessionId];
    const set = new Set<string>(store.users.keys());
    try {
      const db = sqliteClient.getDb();
      const rows = db
        .prepare('SELECT session_id FROM km_session_state ORDER BY updated_at DESC LIMIT 100')
        .all() as Array<{ session_id: string }>;
      for (const r of rows) {
        if (r.session_id) set.add(r.session_id);
      }
    } catch {
      // Ignore DB unavailable
    }
    return [...set];
  }

  async runKitchenSweep(targetSessionId?: string): Promise<{
    sessionsSwept: number;
    emittedCount: number;
  }> {
    const sessionIds = this.getActiveSessionIds(targetSessionId);
    let emittedCount = 0;

    for (const sid of sessionIds) {
      store.ensureUserSession(sid);
      const prefs = notificationPreferenceService.ensurePreferences(sid);
      const todayKey = notificationPreferenceService.getLocalClockParts(
        new Date(),
        prefs.preferred_timezone
      ).dateKey;

      const items = inventoryService.getInventory(sid, null, 'active');

      // 1. Expiry milestones (7d, 3d, 1d, 0d, expired)
      for (const item of items) {
        if (!item.expiry_date || item.days_left === null || item.days_left === undefined) continue;
        const dLeft = Number(item.days_left);
        let milestone: string | null = null;
        let priority: 'critical' | 'high' | 'normal' = 'normal';
        let title = '';
        let message = '';

        if (dLeft < 0) {
          milestone = 'expired';
          priority = 'critical';
          title = `${item.name} has expired`;
          message = `${item.name} expired ${Math.abs(dLeft)} day(s) ago (${item.expiry_date}). Inspect and discard safely.`;
        } else if (dLeft === 0) {
          milestone = '0d';
          priority = 'critical';
          title = `${item.name} expires today`;
          message = `${item.name} (${item.quantity} ${item.unit}) expires today (${item.expiry_date}). Cook or freeze it now!`;
        } else if (dLeft === 1) {
          milestone = '1d';
          priority = 'high';
          title = `${item.name} expires tomorrow`;
          message = `${item.name} (${item.quantity} ${item.unit}) expires in 1 day (${item.expiry_date}). Prioritize in today's meal.`;
        } else if (dLeft === 3) {
          milestone = '3d';
          priority = 'high';
          title = `${item.name} expiring in 3 days`;
          message = `${item.name} (${item.quantity} ${item.unit}) expires on ${item.expiry_date}. Plan a rescue meal soon.`;
        } else if (dLeft === 7) {
          milestone = '7d';
          priority = 'normal';
          title = `${item.name} expires in 7 days`;
          message = `Heads up: ${item.name} expires on ${item.expiry_date} (7 days remaining).`;
        }

        if (milestone) {
          const res = await notificationEventService.emitEvent({
            sessionId: sid,
            category: 'expiry',
            eventType: `expiry.${milestone}`,
            priority,
            title,
            message,
            actionLabel: dLeft <= 0 ? 'Open Food Rescue' : 'View Use First',
            actionUrl: dLeft <= 0 ? '/food-rescue' : '/use-first',
            dedupeKey: `expiry:${item.id}:${milestone}:${todayKey}`,
            dedupeWindowMinutes: 24 * 60,
            groupKey: `expiry:${todayKey}`,
            sourceEntityType: 'inventory',
            sourceEntityId: item.id,
            metadata: { item_id: item.id, item_name: item.name, days_left: dLeft, milestone },
          });
          if (res.emitted) emittedCount += 1;
        }

        // 2. Low-stock alert
        if (item.is_low_stock) {
          const res = await notificationEventService.emitEvent({
            sessionId: sid,
            category: 'shopping',
            eventType: 'inventory.low_stock',
            priority: 'normal',
            title: `Low stock: ${item.name}`,
            message: `${item.name} is running low (${item.quantity} ${item.unit} remaining). Add a replacement to Smart Cart.`,
            actionLabel: 'Open Smart Cart',
            actionUrl: '/cart',
            dedupeKey: `low_stock:${item.id}:${todayKey}`,
            dedupeWindowMinutes: 24 * 60,
            sourceEntityType: 'inventory',
            sourceEntityId: item.id,
            metadata: { item_id: item.id, quantity: item.quantity, unit: item.unit },
          });
          if (res.emitted) emittedCount += 1;
        }
      }

      // 3. Use First & Food Rescue summary + Recipe suggestions
      const useFirst = inventoryService.getUseFirstItems(sid);
      const urgentItems = useFirst.urgent || [];
      if (urgentItems.length > 0) {
        const topNames = urgentItems
          .slice(0, 3)
          .map((u: any) => u.name)
          .join(', ');
        const ufRes = await notificationEventService.emitEvent({
          sessionId: sid,
          category: 'use_first',
          eventType: 'use_first.daily_priority',
          priority: 'high',
          title: `Use First: ${urgentItems.length} item${urgentItems.length > 1 ? 's' : ''} need attention`,
          message: `Prioritize ${topNames} before expiry to prevent food waste.`,
          actionLabel: 'Open Use First',
          actionUrl: '/use-first',
          dedupeKey: `use_first_summary:${todayKey}`,
          dedupeWindowMinutes: 24 * 60,
        });
        if (ufRes.emitted) emittedCount += 1;

        const rescue = recipeService.getSurplusFoodForRescue(sid);
        if ((rescue.summary?.suitable_count || 0) > 0) {
          const frRes = await notificationEventService.emitEvent({
            sessionId: sid,
            category: 'food_rescue',
            eventType: 'food_rescue.opportunity',
            priority: 'normal',
            title: `Food Rescue: ${rescue.summary.suitable_count} item${rescue.summary.suitable_count > 1 ? 's' : ''} ready to rescue`,
            message: `Cook or share surplus ingredients safely before they spoil.`,
            actionLabel: 'Open Food Rescue',
            actionUrl: '/food-rescue',
            dedupeKey: `food_rescue:${todayKey}`,
            dedupeWindowMinutes: 24 * 60,
          });
          if (frRes.emitted) emittedCount += 1;
        }

        const matched = recipeService.matchRecipesForUser(sid);
        const topRescueRecipe = matched.find((r) => (r.expiring_matches_count || 0) > 0);
        if (topRescueRecipe) {
          const recRes = await notificationEventService.emitEvent({
            sessionId: sid,
            category: 'recipes',
            eventType: 'recipe.rescue_match',
            priority: 'normal',
            title: `Rescue Recipe Match: ${topRescueRecipe.title}`,
            message: `Uses ${(topRescueRecipe.uses_expiring_items || []).join(', ')} (${topRescueRecipe.match_percentage}% pantry match).`,
            actionLabel: 'View Recipe',
            actionUrl: '/food-rescue',
            dedupeKey: `recipe_match:${topRescueRecipe.id}:${todayKey}`,
            dedupeWindowMinutes: 24 * 60,
          });
          if (recRes.emitted) emittedCount += 1;
        }
      }

      // 4. Pending Smart Cart reminder (if unchecked items exist)
      const uncheckedCart = getCartItems(sid).filter((c) => c.is_checked === 0);
      if (uncheckedCart.length >= 3) {
        const cartRes = await notificationEventService.emitEvent({
          sessionId: sid,
          category: 'shopping',
          eventType: 'shopping.pending_reminder',
          priority: 'low',
          title: `Smart Cart has ${uncheckedCart.length} pending items`,
          message: `Ready to restock ${uncheckedCart
            .slice(0, 3)
            .map((c) => c.name)
            .join(', ')}${uncheckedCart.length > 3 ? '...' : ''}.`,
          actionLabel: 'Open Smart Cart',
          actionUrl: '/cart',
          dedupeKey: `cart_pending:${todayDateStr(0)}`,
          dedupeWindowMinutes: 24 * 60,
        });
        if (cartRes.emitted) emittedCount += 1;
      }

      // 5. Smart Kitchen proactive alert digest (respecting AI permissions)
      const perms = proactiveEngine.getPermissions(sid);
      if (perms.allowProactiveAlerts) {
        const report = proactiveEngine.analyzeKitchen(sid);
        if (report.waste_risk_level === 'high' && report.proactive_alerts.length > 0) {
          const alertRes = await notificationEventService.emitEvent({
            sessionId: sid,
            category: 'maya',
            eventType: 'kitchen.proactive_waste_alert',
            priority: 'high',
            title: `Kitchen Alert: Elevated waste risk (${report.waste_risk_score}/100)`,
            message: report.proactive_alerts[0].detail,
            actionLabel: 'Open Use First',
            actionUrl: '/use-first',
            dedupeKey: `kitchen_waste_risk:${todayKey}`,
            dedupeWindowMinutes: 24 * 60,
          });
          if (alertRes.emitted) emittedCount += 1;
        }
      }

      // Ensure replenishment check doesn't throw during sweep
      try {
        replenishmentService.getLowStockSuggestions(sid);
      } catch {
        // Ignore
      }
    }

    return { sessionsSwept: sessionIds.length, emittedCount };
  }
}

export const notificationScheduler = new NotificationScheduler();
