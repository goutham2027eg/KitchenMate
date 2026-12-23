import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { notificationDispatcher } from './NotificationDeliveryService.js';
import { notificationHistoryService } from './NotificationHistoryService.js';
import { notificationQueue } from './NotificationQueue.js';
import { notificationRuleEngine } from './NotificationRuleEngine.js';
import {
  DeliveryAttemptResult,
  EmitNotificationInput,
  NotificationRecord,
  RuleDecision,
} from './types.js';

export interface EmitNotificationOutcome {
  emitted: boolean;
  suppressionReason?: string;
  notification?: NotificationRecord;
  decision: RuleDecision;
  immediateResults?: DeliveryAttemptResult[];
}

class NotificationEventService {
  private recordEventLog(params: {
    input: EmitNotificationInput;
    decision: RuleDecision;
    notificationId: string | null;
  }) {
    try {
      const db = sqliteClient.getDb();
      const nowIso = new Date().toISOString();
      const id = `nevt_${crypto.randomBytes(10).toString('hex')}`;
      db.prepare(
        `INSERT INTO notification_events (
          id, session_id, owner_uid, event_type, category, source_entity_type,
          source_entity_id, notification_id, decision_allowed, suppression_reason,
          payload_json, processed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        params.input.sessionId,
        params.input.ownerUid ?? (params.input.sessionId.startsWith('user_') ? params.input.sessionId.slice(5) : null),
        params.input.eventType,
        params.input.category,
        params.input.sourceEntityType ?? null,
        params.input.sourceEntityId !== undefined && params.input.sourceEntityId !== null
          ? String(params.input.sourceEntityId)
          : null,
        params.notificationId,
        params.decision.allowed ? 1 : 0,
        params.decision.suppressionReason ?? null,
        JSON.stringify({
          title: params.input.title.slice(0, 120),
          priority: params.decision.priority,
          dedupe_key: params.input.dedupeKey ?? null,
        }),
        nowIso,
        nowIso
      );
    } catch {
      // Non-fatal audit log failure
    }
  }

  async emitEvent(input: EmitNotificationInput): Promise<EmitNotificationOutcome> {
    const decision = notificationRuleEngine.evaluate(input);
    if (!decision.allowed) {
      this.recordEventLog({ input, decision, notificationId: null });
      return {
        emitted: false,
        suppressionReason: decision.suppressionReason,
        decision,
      };
    }

    const notification = notificationHistoryService.tryCreateNotification({
      sessionId: input.sessionId,
      ownerUid: input.ownerUid ?? (input.sessionId.startsWith('user_') ? input.sessionId.slice(5) : null),
      productId: input.sourceEntityType === 'inventory' ? input.sourceEntityId ?? null : null,
      category: input.category,
      eventType: input.eventType,
      priority: decision.priority,
      title: input.title.trim().slice(0, 140),
      message: input.message.trim().slice(0, 600),
      actionLabel: input.actionLabel ?? null,
      actionUrl: input.actionUrl ?? null,
      dedupeKey: input.dedupeKey ?? null,
      groupKey: input.groupKey ?? null,
      sourceEntityType: input.sourceEntityType ?? null,
      sourceEntityId: input.sourceEntityId ?? null,
      metadata: input.metadata || {},
      expiresAt: input.expiresAt ?? null,
    });

    if (!notification) {
      const dupDecision: RuleDecision = {
        allowed: false,
        suppressionReason: 'Duplicate notification suppressed by unique constraint',
        priority: decision.priority,
        channels: [],
      };
      this.recordEventLog({ input, decision: dupDecision, notificationId: null });
      return {
        emitted: false,
        suppressionReason: dupDecision.suppressionReason,
        decision: dupDecision,
      };
    }

    this.recordEventLog({ input, decision, notificationId: notification.id });

    const jobIdsToDispatchNow: string[] = [];
    const nowMs = Date.now();

    for (const plan of decision.channels) {
      if (!plan.enabled) continue;
      const idemKey = input.dedupeKey
        ? `${input.sessionId}:${input.dedupeKey}:${plan.channel}`
        : `${input.sessionId}:${notification.id}:${plan.channel}`;
      const job = notificationQueue.enqueue({
        sessionId: input.sessionId,
        notification,
        channel: plan.channel,
        scheduledFor: plan.scheduledFor,
        idempotencyKey: idemKey,
        payload: { reason: plan.reason },
      });
      if (job && new Date(plan.scheduledFor).getTime() <= nowMs + 1000) {
        jobIdsToDispatchNow.push(job.id);
      }
    }

    if (input.processImmediately) {
      const immediateResults = await notificationDispatcher.dispatchJobsByIds(jobIdsToDispatchNow);
      return {
        emitted: true,
        notification,
        decision,
        immediateResults,
      };
    }

    // Fire-and-forget immediate dispatch so API requests stay fast & non-blocking
    if (jobIdsToDispatchNow.length > 0) {
      void notificationDispatcher.dispatchJobsByIds(jobIdsToDispatchNow).catch((err) => {
        const msg = String(err?.message || err || '');
        if (/database is not open/i.test(msg)) return;
        console.warn('[NotificationEventService] Async dispatch error:', msg);
      });
    }

    return {
      emitted: true,
      notification,
      decision,
    };
  }

  cancelEntityNotifications(sessionId: string, entityType: string, entityId: string | number): number {
    return notificationHistoryService.cancelEntityJobs(sessionId, entityType, entityId);
  }
}

export const notificationEventService = new NotificationEventService();
