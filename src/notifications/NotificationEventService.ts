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
  async emitEvent(input: EmitNotificationInput): Promise<EmitNotificationOutcome> {
    const decision = notificationRuleEngine.evaluate(input);
    if (!decision.allowed) {
      return {
        emitted: false,
        suppressionReason: decision.suppressionReason,
        decision,
      };
    }

    const notification = notificationHistoryService.createNotification({
      sessionId: input.sessionId,
      ownerUid: input.ownerUid ?? (input.sessionId.startsWith('user_') ? input.sessionId.slice(5) : null),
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
        console.warn('[NotificationEventService] Async dispatch error:', err?.message || err);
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
