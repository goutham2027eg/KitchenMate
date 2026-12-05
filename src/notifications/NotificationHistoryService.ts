import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { notificationPreferenceService } from './NotificationPreferenceService.js';
import {
  ALL_NOTIFICATION_CATEGORIES,
  GroupedNotificationsResult,
  NotificationCategory,
  NotificationPriority,
  NotificationRecord,
} from './types.js';

function mapNotificationRow(row: Record<string, any>): NotificationRecord {
  let metadata: Record<string, any> = {};
  try {
    metadata = JSON.parse(String(row.metadata_json || '{}')) || {};
  } catch {
    metadata = {};
  }

  return {
    id: String(row.id),
    session_id: String(row.session_id),
    owner_uid: row.owner_uid ? String(row.owner_uid) : null,
    category: (ALL_NOTIFICATION_CATEGORIES.includes(row.category)
      ? row.category
      : 'inventory') as NotificationCategory,
    event_type: String(row.event_type),
    priority: (['critical', 'high', 'normal', 'low'].includes(row.priority)
      ? row.priority
      : 'normal') as NotificationPriority,
    title: String(row.title),
    message: String(row.message),
    action_label: row.action_label ? String(row.action_label) : null,
    action_url: row.action_url ? String(row.action_url) : null,
    dedupe_key: row.dedupe_key ? String(row.dedupe_key) : null,
    group_key: row.group_key ? String(row.group_key) : null,
    source_entity_type: row.source_entity_type ? String(row.source_entity_type) : null,
    source_entity_id: row.source_entity_id ? String(row.source_entity_id) : null,
    metadata,
    is_read: Boolean(row.is_read),
    read_at: row.read_at ? String(row.read_at) : null,
    deleted_at: row.deleted_at ? String(row.deleted_at) : null,
    expires_at: row.expires_at ? String(row.expires_at) : null,
    created_at: String(row.created_at),
  };
}

class NotificationHistoryService {
  createNotification(params: {
    sessionId: string;
    ownerUid?: string | null;
    category: NotificationCategory;
    eventType: string;
    priority: NotificationPriority;
    title: string;
    message: string;
    actionLabel?: string | null;
    actionUrl?: string | null;
    dedupeKey?: string | null;
    groupKey?: string | null;
    sourceEntityType?: string | null;
    sourceEntityId?: string | number | null;
    metadata?: Record<string, any>;
    expiresAt?: string | null;
  }): NotificationRecord {
    const db = sqliteClient.getDb();
    const id = `ntf_${crypto.randomBytes(12).toString('hex')}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO notifications (
        id, session_id, owner_uid, category, event_type, priority,
        title, message, action_label, action_url, dedupe_key, group_key,
        source_entity_type, source_entity_id, metadata_json, is_read,
        read_at, deleted_at, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`
    ).run(
      id,
      params.sessionId,
      params.ownerUid ?? null,
      params.category,
      params.eventType,
      params.priority,
      params.title,
      params.message,
      params.actionLabel ?? null,
      params.actionUrl ?? null,
      params.dedupeKey ?? null,
      params.groupKey ?? null,
      params.sourceEntityType ?? null,
      params.sourceEntityId !== undefined && params.sourceEntityId !== null
        ? String(params.sourceEntityId)
        : null,
      JSON.stringify(params.metadata || {}),
      params.expiresAt ?? null,
      now
    );

    const created = this.getById(params.sessionId, id);
    if (!created) throw new Error('Failed to load persisted notification');
    return created;
  }

  getById(sessionId: string, notificationId: string): NotificationRecord | null {
    const db = sqliteClient.getDb();
    const row = db
      .prepare('SELECT * FROM notifications WHERE id = ? AND session_id = ? AND deleted_at IS NULL')
      .get(notificationId, sessionId) as Record<string, any> | undefined;
    return row ? mapNotificationRow(row) : null;
  }

  getUnreadCount(sessionId: string): number {
    const db = sqliteClient.getDb();
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notifications
         WHERE session_id = ? AND deleted_at IS NULL AND is_read = 0`
      )
      .get(sessionId) as { cnt: number } | undefined;
    return Number(row?.cnt || 0);
  }

  wasRecentlyEmitted(sessionId: string, dedupeKey: string, windowMinutes = 720): boolean {
    if (!dedupeKey) return false;
    const db = sqliteClient.getDb();
    const cutoff = new Date(Date.now() - Math.max(1, windowMinutes) * 60_000).toISOString();
    const row = db
      .prepare(
        `SELECT id FROM notifications
         WHERE session_id = ? AND dedupe_key = ? AND deleted_at IS NULL AND created_at >= ?
         LIMIT 1`
      )
      .get(sessionId, dedupeKey, cutoff) as { id: string } | undefined;
    return Boolean(row);
  }

  countRecentNotifications(sessionId: string, windowHours = 24): number {
    const db = sqliteClient.getDb();
    const cutoff = new Date(Date.now() - Math.max(1, windowHours) * 3_600_000).toISOString();
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notifications
         WHERE session_id = ? AND deleted_at IS NULL AND created_at >= ? AND priority != 'critical'`
      )
      .get(sessionId, cutoff) as { cnt: number } | undefined;
    return Number(row?.cnt || 0);
  }

  listNotifications(
    sessionId: string,
    opts: {
      category?: string | null;
      unreadOnly?: boolean;
      limit?: number;
      offset?: number;
    } = {}
  ): GroupedNotificationsResult {
    const db = sqliteClient.getDb();
    const limit = Math.min(100, Math.max(1, Number(opts.limit || 40)));
    const offset = Math.max(0, Number(opts.offset || 0));

    const whereParts: string[] = ['session_id = ?', 'deleted_at IS NULL'];
    const args: any[] = [sessionId];

    if (opts.category && ALL_NOTIFICATION_CATEGORIES.includes(opts.category as NotificationCategory)) {
      whereParts.push('category = ?');
      args.push(opts.category);
    }
    if (opts.unreadOnly) {
      whereParts.push('is_read = 0');
    }

    const whereSql = whereParts.join(' AND ');
    const rows = db
      .prepare(`SELECT * FROM notifications WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...args, limit, offset) as Array<Record<string, any>>;

    const totalRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM notifications WHERE ${whereSql}`)
      .get(...args) as { cnt: number } | undefined;

    const notifications = rows.map(mapNotificationRow);
    const prefs = notificationPreferenceService.ensurePreferences(sessionId);
    const tz = prefs.preferred_timezone || 'UTC';
    const now = new Date();
    const todayKey = notificationPreferenceService.getLocalClockParts(now, tz).dateKey;
    const yesterdayKey = notificationPreferenceService.getLocalClockParts(
      new Date(now.getTime() - 86_400_000),
      tz
    ).dateKey;

    const groups = {
      today: [] as NotificationRecord[],
      yesterday: [] as NotificationRecord[],
      earlier: [] as NotificationRecord[],
    };

    for (const item of notifications) {
      const itemDate = new Date(item.created_at);
      const itemKey = Number.isNaN(itemDate.getTime())
        ? todayKey
        : notificationPreferenceService.getLocalClockParts(itemDate, tz).dateKey;
      if (itemKey === todayKey) {
        groups.today.push(item);
      } else if (itemKey === yesterdayKey) {
        groups.yesterday.push(item);
      } else {
        groups.earlier.push(item);
      }
    }

    return {
      notifications,
      groups,
      unread_count: this.getUnreadCount(sessionId),
      total: Number(totalRow?.cnt || notifications.length),
    };
  }

  markRead(sessionId: string, notificationId: string): NotificationRecord | null {
    const db = sqliteClient.getDb();
    const existing = this.getById(sessionId, notificationId);
    if (!existing) return null;
    if (!existing.is_read) {
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE notifications SET is_read = 1, read_at = ? WHERE id = ? AND session_id = ? AND deleted_at IS NULL`
      ).run(now, notificationId, sessionId);
    }
    return this.getById(sessionId, notificationId);
  }

  markAllRead(sessionId: string, category?: string | null): number {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    if (category && ALL_NOTIFICATION_CATEGORIES.includes(category as NotificationCategory)) {
      const res = db
        .prepare(
          `UPDATE notifications SET is_read = 1, read_at = ?
           WHERE session_id = ? AND category = ? AND is_read = 0 AND deleted_at IS NULL`
        )
        .run(now, sessionId, category);
      return Number(res.changes || 0);
    }
    const res = db
      .prepare(
        `UPDATE notifications SET is_read = 1, read_at = ?
         WHERE session_id = ? AND is_read = 0 AND deleted_at IS NULL`
      )
      .run(now, sessionId);
    return Number(res.changes || 0);
  }

  deleteNotification(sessionId: string, notificationId: string): boolean {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const res = db
      .prepare(
        `UPDATE notifications SET deleted_at = ?
         WHERE id = ? AND session_id = ? AND deleted_at IS NULL`
      )
      .run(now, notificationId, sessionId);
    if (Number(res.changes || 0) === 0) return false;

    db.prepare(
      `UPDATE notification_jobs
       SET status = 'cancelled', updated_at = ?
       WHERE notification_id = ? AND session_id = ? AND status IN ('pending', 'retrying')`
    ).run(now, notificationId, sessionId);
    return true;
  }

  cancelEntityJobs(sessionId: string, entityType: string, entityId: string | number): number {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const entId = String(entityId);
    const res = db
      .prepare(
        `UPDATE notification_jobs
         SET status = 'cancelled', last_error = 'Source entity resolved or removed', updated_at = ?
         WHERE session_id = ? AND status IN ('pending', 'retrying')
           AND notification_id IN (
             SELECT id FROM notifications
             WHERE session_id = ? AND source_entity_type = ? AND source_entity_id = ?
           )`
      )
      .run(now, sessionId, sessionId, entityType, entId);
    return Number(res.changes || 0);
  }
}

export const notificationHistoryService = new NotificationHistoryService();
