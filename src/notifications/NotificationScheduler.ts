import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { store, todayDateStr } from '../store.js';
import { inventoryService } from '../services/inventoryService.js';
import { recipeService } from '../services/recipeService.js';
import { getCartItems, replenishmentService } from '../services/replenishmentService.js';
import { proactiveEngine } from '../ai/proactive/proactiveEngine.js';
import { notificationDispatcher } from './NotificationDeliveryService.js';
import { notificationEventService } from './NotificationEventService.js';
import { notificationPreferenceService } from './NotificationPreferenceService.js';

function computeDaysBetweenDateKeys(expiryKey: string, todayKey: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryKey) || !/^\d{4}-\d{2}-\d{2}$/.test(todayKey)) {
    return null;
  }
  const [ey, em, ed] = expiryKey.split('-').map(Number);
  const [ty, tm, td] = todayKey.split('-').map(Number);
  const expUtc = Date.UTC(ey, em - 1, ed);
  const todayUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((expUtc - todayUtc) / 86_400_000);
}

class NotificationScheduler {
  private readonly workerId = `sched_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  private timer: ReturnType<typeof setInterval> | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private isRunningPass = false;
  private lastRunAt: string | null = null;
  private lastSuccessAt: string | null = null;
  private lastDurationMs = 0;
  private lastUsersSwept = 0;
  private lastEmittedCount = 0;
  private lastError: string | null = null;
  private runsTotal = 0;
  private failuresTotal = 0;

  getStatus() {
    return {
      running: Boolean(this.timer),
      is_running_pass: this.isRunningPass,
      last_run_at: this.lastRunAt,
      last_success_at: this.lastSuccessAt,
      last_duration_ms: this.lastDurationMs,
      last_users_swept: this.lastUsersSwept,
      last_emitted_count: this.lastEmittedCount,
      last_error: this.lastError,
      runs_total: this.runsTotal,
      failures_total: this.failuresTotal,
    };
  }

  acquireLock(lockName: string, ttlMs = 55_000, workerId = this.workerId): boolean {
    const db = sqliteClient.getDb();
    const now = new Date();
    const nowIso = now.toISOString();
    const untilIso = new Date(now.getTime() + Math.max(1000, ttlMs)).toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO scheduler_locks (lock_name, locked_by, locked_until, updated_at)
       VALUES (?, ?, '1970-01-01T00:00:00.000Z', ?)`
    ).run(lockName, workerId, nowIso);
    const upd = db
      .prepare(
        `UPDATE scheduler_locks
         SET locked_by = ?, locked_until = ?, updated_at = ?
         WHERE lock_name = ? AND (locked_until <= ? OR locked_by = ?)`
      )
      .run(workerId, untilIso, nowIso, lockName, nowIso, workerId);
    return Number(upd.changes || 0) === 1;
  }

  releaseLock(lockName: string, workerId = this.workerId): void {
    try {
      const db = sqliteClient.getDb();
      db.prepare(
        `UPDATE scheduler_locks
         SET locked_until = '1970-01-01T00:00:00.000Z', updated_at = ?
         WHERE lock_name = ? AND locked_by = ?`
      ).run(new Date().toISOString(), lockName, workerId);
    } catch {
      // Ignore release errors during shutdown
    }
  }

  start(intervalMs = 60_000) {
    if (process.env.KM_NO_LISTEN === '1') return;
    if (this.timer) return;

    this.timer = setInterval(() => {
      void this.runDuePass();
    }, intervalMs);
    this.timer.unref?.();

    // Run a lightweight initial due-job pass shortly after boot
    this.bootTimer = setTimeout(() => {
      this.bootTimer = null;
      void this.runDuePass();
    }, 4000);
    this.bootTimer.unref?.();
  }

  stop() {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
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
    const locked = this.acquireLock('kitchen_notification_sweep', 55_000);
    if (!locked) {
      this.isRunningPass = false;
      return {
        jobs: { processed: 0, sent: 0, failed: 0, retrying: 0, suppressed: 0 },
        sessionsSwept: 0,
        emittedCount: 0,
      };
    }
    const startMs = Date.now();
    this.lastRunAt = new Date(startMs).toISOString();
    this.runsTotal += 1;
    try {
      const sweep = await this.runKitchenSweep();
      const jobs = await notificationDispatcher.processDueJobs(40);
      this.lastUsersSwept = sweep.sessionsSwept;
      this.lastEmittedCount = sweep.emittedCount;
      this.lastSuccessAt = new Date().toISOString();
      this.lastError = null;
      this.lastDurationMs = Date.now() - startMs;
      return {
        jobs,
        sessionsSwept: sweep.sessionsSwept,
        emittedCount: sweep.emittedCount,
      };
    } catch (err: any) {
      this.failuresTotal += 1;
      this.lastError = String(err?.message || err || 'scheduler pass error').slice(0, 240);
      this.lastDurationMs = Date.now() - startMs;
      console.error('[NotificationScheduler] runDuePass failed:', this.lastError);
      return {
        jobs: { processed: 0, sent: 0, failed: 0, retrying: 0, suppressed: 0 },
        sessionsSwept: 0,
        emittedCount: 0,
      };
    } finally {
      this.releaseLock('kitchen_notification_sweep');
      this.isRunningPass = false;
    }
  }

  private *iterateActiveSessionBatches(batchSize = 100, targetSessionId?: string): Generator<string[]> {
    if (targetSessionId) {
      yield [targetSessionId];
      return;
    }
    const safeBatch = Math.min(500, Math.max(10, Math.floor(batchSize) || 100));
    const seen = new Set<string>();
    const pending: string[] = [];

    const pushSid = (sid: string): string[] | null => {
      if (!sid || seen.has(sid)) return null;
      seen.add(sid);
      pending.push(sid);
      if (pending.length >= safeBatch) {
        return pending.splice(0, safeBatch);
      }
      return null;
    };

    for (const sid of store.users.keys()) {
      const batch = pushSid(sid);
      if (batch) yield batch;
    }

    try {
      const db = sqliteClient.getDb();
      for (const table of ['km_session_state', 'notification_preferences'] as const) {
        let lastSid = '';
        while (true) {
          const rows = db
            .prepare(
              `SELECT session_id FROM ${table}
               WHERE session_id > ?
               ORDER BY session_id ASC
               LIMIT ?`
            )
            .all(lastSid, safeBatch) as Array<{ session_id: string }>;
          if (rows.length === 0) break;
          for (const r of rows) {
            if (r.session_id) {
              const batch = pushSid(r.session_id);
              if (batch) yield batch;
            }
          }
          lastSid = String(rows[rows.length - 1].session_id || '');
          if (rows.length < safeBatch) break;
        }
      }
    } catch (err: any) {
      console.error('[NotificationScheduler] Session batch query error:', String(err?.message || err));
    }

    if (pending.length > 0) {
      yield pending.splice(0, pending.length);
    }
  }

  async runKitchenSweep(targetSessionId?: string, batchSize = 100): Promise<{
    sessionsSwept: number;
    emittedCount: number;
    errorsCount: number;
  }> {
    let sessionsSwept = 0;
    let emittedCount = 0;
    let errorsCount = 0;

    for (const batch of this.iterateActiveSessionBatches(batchSize, targetSessionId)) {
      for (const sid of batch) {
        try {
          sessionsSwept += 1;
          emittedCount += await this.sweepSingleSession(sid);
        } catch (err: any) {
          errorsCount += 1;
          const kind = sid.startsWith('user_') ? 'firebase' : sid.startsWith('guest_') ? 'guest' : 'custom';
          console.error('[NotificationScheduler] Session sweep failed:', {
            session_kind: kind,
            error: String(err?.message || err).slice(0, 200),
          });
        }
      }
    }

    return { sessionsSwept, emittedCount, errorsCount };
  }

  private async sweepSingleSession(sid: string): Promise<number> {
    let emittedCount = 0;
    store.ensureUserSession(sid);
    const prefs = notificationPreferenceService.ensurePreferences(sid);
    const todayKey = notificationPreferenceService.getLocalClockParts(
      new Date(),
      prefs.preferred_timezone
    ).dateKey;

    const items = inventoryService.getInventory(sid, null, 'active');

    // 1. Expiry milestones (7d, 3d, 2d, 1d, 0d, and post-expiry per configured policy)
    for (const item of items) {
      if (!item.expiry_date) continue;
      const tzDays = computeDaysBetweenDateKeys(String(item.expiry_date), todayKey);
      const dLeft = tzDays !== null ? tzDays : item.days_left !== null && item.days_left !== undefined ? Number(item.days_left) : null;
      if (dLeft === null) continue;
      let milestone: string | null = null;
      let priority: 'critical' | 'high' | 'normal' = 'normal';
      let title = '';
      let message = '';
      let customDedupeKey: string | null = null;

      if (dLeft < 0) {
        if (prefs.post_expiry_policy === 'off') {
          milestone = null;
        } else {
          milestone = 'expired';
          priority = 'critical';
          title = `${item.name} has expired`;
          message = `${item.name} expired ${Math.abs(dLeft)} day(s) ago (${item.expiry_date}). Inspect and discard safely.`;
          customDedupeKey =
            prefs.post_expiry_policy === 'daily'
              ? `expiry:${item.id}:${item.expiry_date}:expired:${todayKey}`
              : `expiry:${item.id}:${item.expiry_date}:expired`;
        }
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
      } else if (dLeft === 2) {
        milestone = '2d';
        priority = 'high';
        title = `${item.name} expires in 2 days`;
        message = `Your ${item.name} is approaching its expiry date (${item.expiry_date}). Please check your inventory and plan to consume it soon.`;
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
        const itemDeepLink =
          dLeft <= 0
            ? `/food-rescue?item=${encodeURIComponent(String(item.id))}`
            : `/use-first?item=${encodeURIComponent(String(item.id))}`;
        const res = await notificationEventService.emitEvent({
          sessionId: sid,
          category: 'expiry',
          eventType: `expiry.${milestone}`,
          priority,
          title,
          message,
          actionLabel: dLeft <= 0 ? 'Open Food Rescue' : 'View Use First',
          actionUrl: itemDeepLink,
          // Keyed by expiry_date so edits recalculate cleanly and post-expiry alerts respect configured policy
          dedupeKey: customDedupeKey || `expiry:${item.id}:${item.expiry_date}:${milestone}`,
          dedupeWindowMinutes: milestone === 'expired' ? 365 * 24 * 60 : 30 * 24 * 60,
          groupKey: `expiry:${todayKey}`,
          sourceEntityType: 'inventory',
          sourceEntityId: item.id,
          metadata: {
            item_id: item.id,
            item_name: item.name,
            expiry_date: item.expiry_date,
            days_left: dLeft,
            milestone,
            quantity: item.quantity,
            unit: item.unit,
            post_expiry_policy: prefs.post_expiry_policy,
          },
        });
        if (res.emitted) emittedCount += 1;
      }

      // 2. Low-stock alert
      if (item.is_low_stock) {
        const res = await notificationEventService.emitEvent({
          sessionId: sid,
          category: 'low_stock',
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
          metadata: { item_id: item.id, item_name: item.name, quantity: item.quantity, unit: item.unit },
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
        dedupeKey: `cart_pending:${todayKey || todayDateStr(0)}`,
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

    return emittedCount;
  }
}

export const notificationScheduler = new NotificationScheduler();
