import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { notificationPreferenceService } from './NotificationPreferenceService.js';
import {
  ALL_NOTIFICATION_CATEGORIES,
  GroupedNotificationsResult,
  NotificationCategory,
  NotificationInboxTab,
  NotificationPriority,
  NotificationRecord,
} from './types.js';

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

function resolveDisplayType(category: NotificationCategory, eventType: string): NotificationCategory {
  if (eventType === 'expiry.expired') return 'expired';
  if (eventType === 'inventory.low_stock') return 'low_stock';
  return category;
}

function isRowImportant(
  priority: NotificationPriority,
  category: NotificationCategory,
  effectiveType: NotificationCategory,
  importantSet: Set<string>
): boolean {
  if (priority === 'critical' || priority === 'high') return true;
  if (category === 'security') return true;
  return importantSet.has(category) || importantSet.has(effectiveType);
}

function mapNotificationRow(
  row: Record<string, any>,
  importantSet?: Set<string>
): NotificationRecord {
  let metadata: Record<string, any> = {};
  try {
    metadata = JSON.parse(String(row.metadata_json || '{}')) || {};
  } catch {
    metadata = {};
  }

  const category = (ALL_NOTIFICATION_CATEGORIES.includes(row.category)
    ? row.category
    : 'inventory') as NotificationCategory;
  const eventType = String(row.event_type);
  const priority = (['critical', 'high', 'normal', 'low'].includes(row.priority)
    ? row.priority
    : 'normal') as NotificationPriority;
  const effectiveType = resolveDisplayType(category, eventType);
  const resolvedProductId = row.product_id
    ? String(row.product_id)
    : row.source_entity_type === 'inventory' && row.source_entity_id
    ? String(row.source_entity_id)
    : null;
  const createdAt = String(row.created_at);
  const updatedAt = row.updated_at
    ? String(row.updated_at)
    : row.read_at
    ? String(row.read_at)
    : row.deleted_at
    ? String(row.deleted_at)
    : createdAt;
  const impSet = importantSet || new Set<string>(['expiry', 'expired', 'low_stock', 'medicine', 'security']);

  return {
    id: String(row.id),
    session_id: String(row.session_id),
    user_id: row.user_id ? String(row.user_id) : String(row.session_id),
    owner_uid: row.owner_uid ? String(row.owner_uid) : null,
    product_id: resolvedProductId,
    category,
    type: effectiveType,
    event_type: eventType,
    priority,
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
    is_important: isRowImportant(priority, category, effectiveType, impSet),
    read_at: row.read_at ? String(row.read_at) : null,
    deleted_at: row.deleted_at ? String(row.deleted_at) : null,
    expires_at: row.expires_at ? String(row.expires_at) : null,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

function buildCategoryFilterClause(rawCategory: string): { sql: string; args: string[] } | null {
  const cat = rawCategory.trim().toLowerCase();
  if (!cat || cat === 'all') return null;
  if (cat === 'expired') {
    return { sql: `(category = ? OR event_type = ?)`, args: ['expired', 'expiry.expired'] };
  }
  if (cat === 'low_stock') {
    return { sql: `(category = ? OR event_type = ?)`, args: ['low_stock', 'inventory.low_stock'] };
  }
  if (cat === 'announcement') {
    return { sql: `category IN (?, ?)`, args: ['announcement', 'system'] };
  }
  if (ALL_NOTIFICATION_CATEGORIES.includes(cat as NotificationCategory)) {
    return { sql: `category = ?`, args: [cat] };
  }
  return null;
}

class NotificationHistoryService {
  private getImportantSet(sessionId: string): Set<string> {
    try {
      const prefs = notificationPreferenceService.ensurePreferences(sessionId);
      return new Set<string>(prefs.important_categories || ['security']);
    } catch {
      return new Set<string>(['expiry', 'expired', 'low_stock', 'medicine', 'security']);
    }
  }

  private buildImportantSql(importantSet: Set<string>): { sql: string; args: string[] } {
    const cats = Array.from(importantSet).filter((c) =>
      ALL_NOTIFICATION_CATEGORIES.includes(c as NotificationCategory)
    );
    const clauses = [`priority IN ('critical', 'high')`, `category = 'security'`];
    const args: string[] = [];
    if (cats.length > 0) {
      clauses.push(`category IN (${cats.map(() => '?').join(', ')})`);
      args.push(...cats);
      if (cats.includes('expired')) {
        clauses.push(`event_type = 'expiry.expired'`);
      }
      if (cats.includes('low_stock')) {
        clauses.push(`event_type = 'inventory.low_stock'`);
      }
    }
    return { sql: `(${clauses.join(' OR ')})`, args };
  }

  createNotification(params: {
    sessionId: string;
    ownerUid?: string | null;
    productId?: string | number | null;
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
    const created = this.tryCreateNotification(params);
    if (!created) {
      throw new Error('Duplicate or failed notification insert');
    }
    return created;
  }

  tryCreateNotification(params: {
    sessionId: string;
    ownerUid?: string | null;
    productId?: string | number | null;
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
  }): NotificationRecord | null {
    const db = sqliteClient.getDb();
    const id = `ntf_${crypto.randomBytes(12).toString('hex')}`;
    const now = new Date().toISOString();
    const userId = params.sessionId;
    const sourceEntityIdStr =
      params.sourceEntityId !== undefined && params.sourceEntityId !== null
        ? String(params.sourceEntityId)
        : null;
    const productIdStr =
      params.productId !== undefined && params.productId !== null
        ? String(params.productId)
        : params.sourceEntityType === 'inventory'
        ? sourceEntityIdStr
        : null;
    const safeDedupe = params.dedupeKey ? String(params.dedupeKey).trim().slice(0, 220) : null;

    const result = db
      .prepare(
        `INSERT OR IGNORE INTO notifications (
          id, session_id, user_id, owner_uid, product_id, category, event_type, priority,
          title, message, action_label, action_url, dedupe_key, group_key,
          source_entity_type, source_entity_id, metadata_json, is_read,
          read_at, deleted_at, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?)`
      )
      .run(
        id,
        params.sessionId,
        userId,
        params.ownerUid ?? (params.sessionId.startsWith('user_') ? params.sessionId.slice(5) : null),
        productIdStr,
        params.category,
        params.eventType,
        params.priority,
        params.title,
        params.message,
        params.actionLabel ?? null,
        params.actionUrl ?? null,
        safeDedupe,
        params.groupKey ?? null,
        params.sourceEntityType ?? null,
        sourceEntityIdStr,
        JSON.stringify(params.metadata || {}),
        params.expiresAt ?? null,
        now,
        now
      );

    if (Number(result.changes || 0) === 0) {
      return null;
    }

    const created = this.getById(params.sessionId, id);
    if (!created) throw new Error('Failed to load persisted notification');
    return created;
  }

  getById(sessionId: string, notificationId: string): NotificationRecord | null {
    const db = sqliteClient.getDb();
    const row = db
      .prepare('SELECT * FROM notifications WHERE id = ? AND session_id = ? AND deleted_at IS NULL')
      .get(notificationId, sessionId) as Record<string, any> | undefined;
    return row ? mapNotificationRow(row, this.getImportantSet(sessionId)) : null;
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

  getInboxCounts(sessionId: string): {
    all_count: number;
    unread_count: number;
    read_count: number;
    important_count: number;
  } {
    const db = sqliteClient.getDb();
    const baseRow = db
      .prepare(
        `SELECT
           COUNT(*) AS all_cnt,
           SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread_cnt,
           SUM(CASE WHEN is_read = 1 THEN 1 ELSE 0 END) AS read_cnt
         FROM notifications
         WHERE session_id = ? AND deleted_at IS NULL`
      )
      .get(sessionId) as { all_cnt?: number; unread_cnt?: number | null; read_cnt?: number | null } | undefined;

    const impClause = this.buildImportantSql(this.getImportantSet(sessionId));
    const impRow = db
      .prepare(
        `SELECT COUNT(*) AS imp_cnt
         FROM notifications
         WHERE session_id = ? AND deleted_at IS NULL AND ${impClause.sql}`
      )
      .get(sessionId, ...impClause.args) as { imp_cnt?: number } | undefined;

    return {
      all_count: Number(baseRow?.all_cnt || 0),
      unread_count: Number(baseRow?.unread_cnt || 0),
      read_count: Number(baseRow?.read_cnt || 0),
      important_count: Number(impRow?.imp_cnt || 0),
    };
  }

  wasRecentlyEmitted(sessionId: string, dedupeKey: string, windowMinutes = 720): boolean {
    if (!dedupeKey) return false;
    const db = sqliteClient.getDb();
    const cleanKey = String(dedupeKey).trim();
    // Respect DB-level unique dedupe index across both active and deleted rows
    const permanentCheck = db
      .prepare(
        `SELECT id, created_at, deleted_at FROM notifications
         WHERE session_id = ? AND dedupe_key = ?
         LIMIT 1`
      )
      .get(sessionId, cleanKey) as { id: string; created_at: string; deleted_at: string | null } | undefined;
    if (!permanentCheck) return false;
    if (cleanKey.startsWith('expiry:')) return true;
    if (permanentCheck.deleted_at) return true;
    const cutoff = Date.now() - Math.max(1, windowMinutes) * 60_000;
    const createdMs = new Date(permanentCheck.created_at).getTime();
    return Number.isNaN(createdMs) || createdMs >= cutoff;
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
      type?: string | null;
      tab?: NotificationInboxTab | string | null;
      priority?: string | null;
      unreadOnly?: boolean;
      search?: string | null;
      limit?: number;
      offset?: number;
      page?: number;
      pageSize?: number;
    } = {}
  ): GroupedNotificationsResult {
    const db = sqliteClient.getDb();
    const prefs = notificationPreferenceService.ensurePreferences(sessionId);
    const importantSet = new Set<string>(prefs.important_categories || ['security']);

    const rawLimit = opts.pageSize !== undefined ? opts.pageSize : opts.limit;
    const limit = Math.min(100, Math.max(1, Math.floor(Number(rawLimit || 40)) || 40));
    const requestedPage =
      opts.page !== undefined && Number.isFinite(Number(opts.page))
        ? Math.max(1, Math.floor(Number(opts.page)))
        : null;
    const offset =
      requestedPage !== null
        ? (requestedPage - 1) * limit
        : Math.max(0, Math.floor(Number(opts.offset || 0)) || 0);
    const page = requestedPage !== null ? requestedPage : Math.floor(offset / limit) + 1;

    const whereParts: string[] = ['session_id = ?', 'deleted_at IS NULL'];
    const args: any[] = [sessionId];

    const catFilter = opts.category || opts.type || null;
    if (catFilter) {
      const clause = buildCategoryFilterClause(catFilter);
      if (clause) {
        whereParts.push(clause.sql);
        args.push(...clause.args);
      } else if (catFilter.trim().toLowerCase() !== 'all') {
        // Explicit unknown category returns empty result instead of silently returning all
        whereParts.push('1 = 0');
      }
    }

    const tab = String(opts.tab || '').trim().toLowerCase();
    if (tab === 'unread' || opts.unreadOnly) {
      whereParts.push('is_read = 0');
    } else if (tab === 'read') {
      whereParts.push('is_read = 1');
    } else if (tab === 'important') {
      const impClause = this.buildImportantSql(importantSet);
      whereParts.push(impClause.sql);
      args.push(...impClause.args);
    }

    const prio = String(opts.priority || '').trim().toLowerCase();
    if (prio && ['low', 'normal', 'high', 'critical'].includes(prio)) {
      whereParts.push('priority = ?');
      args.push(prio);
    }

    const searchRaw = String(opts.search || '').trim().slice(0, 120);
    if (searchRaw) {
      const likeTerm = `%${escapeSqlLike(searchRaw.toLowerCase())}%`;
      whereParts.push(`(LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(message) LIKE ? ESCAPE '\\')`);
      args.push(likeTerm, likeTerm);
    }

    const whereSql = whereParts.join(' AND ');
    const rows = db
      .prepare(
        `SELECT * FROM notifications WHERE ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`
      )
      .all(...args, limit, offset) as Array<Record<string, any>>;

    const totalRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM notifications WHERE ${whereSql}`)
      .get(...args) as { cnt: number } | undefined;

    const notifications = rows.map((r) => mapNotificationRow(r, importantSet));
    const tz = prefs.preferred_timezone || 'Asia/Kolkata';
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

    const counts = this.getInboxCounts(sessionId);
    const total = Number(totalRow?.cnt || 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    return {
      notifications,
      groups,
      unread_count: counts.unread_count,
      read_count: counts.read_count,
      important_count: counts.important_count,
      all_count: counts.all_count,
      total,
      page,
      page_size: limit,
      limit,
      offset,
      total_pages: totalPages,
      has_more: offset + notifications.length < total,
    };
  }

  markRead(sessionId: string, notificationId: string): NotificationRecord | null {
    const db = sqliteClient.getDb();
    const existing = this.getById(sessionId, notificationId);
    if (!existing) return null;
    if (!existing.is_read) {
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE notifications
         SET is_read = 1, read_at = ?, updated_at = ?
         WHERE id = ? AND session_id = ? AND deleted_at IS NULL`
      ).run(now, now, notificationId, sessionId);
    }
    return this.getById(sessionId, notificationId);
  }

  markUnread(sessionId: string, notificationId: string): NotificationRecord | null {
    const db = sqliteClient.getDb();
    const existing = this.getById(sessionId, notificationId);
    if (!existing) return null;
    if (existing.is_read) {
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE notifications
         SET is_read = 0, read_at = NULL, updated_at = ?
         WHERE id = ? AND session_id = ? AND deleted_at IS NULL`
      ).run(now, notificationId, sessionId);
    }
    return this.getById(sessionId, notificationId);
  }

  markAllRead(sessionId: string, category?: string | null): number {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const clause = category ? buildCategoryFilterClause(category) : null;
    if (clause) {
      const res = db
        .prepare(
          `UPDATE notifications SET is_read = 1, read_at = ?, updated_at = ?
           WHERE session_id = ? AND ${clause.sql} AND is_read = 0 AND deleted_at IS NULL`
        )
        .run(now, now, sessionId, ...clause.args);
      return Number(res.changes || 0);
    }
    const res = db
      .prepare(
        `UPDATE notifications SET is_read = 1, read_at = ?, updated_at = ?
         WHERE session_id = ? AND is_read = 0 AND deleted_at IS NULL`
      )
      .run(now, now, sessionId);
    return Number(res.changes || 0);
  }

  deleteNotification(sessionId: string, notificationId: string): boolean {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    return sqliteClient.withTransaction(db, () => {
      const res = db
        .prepare(
          `UPDATE notifications SET deleted_at = ?, updated_at = ?
           WHERE id = ? AND session_id = ? AND deleted_at IS NULL`
        )
        .run(now, now, notificationId, sessionId);
      if (Number(res.changes || 0) === 0) return false;

      db.prepare(
        `UPDATE notification_jobs
         SET status = 'cancelled', updated_at = ?
         WHERE notification_id = ? AND session_id = ? AND status IN ('pending', 'retrying')`
      ).run(now, notificationId, sessionId);
      return true;
    });
  }

  clearReadNotifications(sessionId: string): number {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    return sqliteClient.withTransaction(db, () => {
      db.prepare(
        `UPDATE notification_jobs
         SET status = 'cancelled', updated_at = ?
         WHERE session_id = ? AND status IN ('pending', 'retrying')
           AND notification_id IN (
             SELECT id FROM notifications
             WHERE session_id = ? AND is_read = 1 AND deleted_at IS NULL
           )`
      ).run(now, sessionId, sessionId);

      const res = db
        .prepare(
          `UPDATE notifications
           SET deleted_at = ?, updated_at = ?
           WHERE session_id = ? AND is_read = 1 AND deleted_at IS NULL`
        )
        .run(now, now, sessionId);
      return Number(res.changes || 0);
    });
  }

  markProductDeleted(sessionId: string, productId: string | number): number {
    const db = sqliteClient.getDb();
    const pid = String(productId);
    const now = new Date().toISOString();
    const rows = db
      .prepare(
        `SELECT id, metadata_json FROM notifications
         WHERE session_id = ? AND (product_id = ? OR (source_entity_type = 'inventory' AND source_entity_id = ?))
           AND deleted_at IS NULL`
      )
      .all(sessionId, pid, pid) as Array<{ id: string; metadata_json: string }>;

    let updated = 0;
    for (const row of rows) {
      let meta: Record<string, any> = {};
      try {
        meta = JSON.parse(String(row.metadata_json || '{}')) || {};
      } catch {
        meta = {};
      }
      if (meta.product_deleted) continue;
      meta.product_deleted = true;
      meta.product_deleted_at = now;
      db.prepare(
        `UPDATE notifications SET metadata_json = ?, updated_at = ? WHERE id = ? AND session_id = ?`
      ).run(JSON.stringify(meta), now, row.id, sessionId);
      updated += 1;
    }
    return updated;
  }

  supersedeEntityExpiryNotifications(
    sessionId: string,
    productId: string | number,
    reason: 'expiry_date_changed' | 'item_consumed' | 'item_discarded' = 'expiry_date_changed'
  ): number {
    const db = sqliteClient.getDb();
    const pid = String(productId);
    const now = new Date().toISOString();
    const rows = db
      .prepare(
        `SELECT id, metadata_json FROM notifications
         WHERE session_id = ?
           AND (product_id = ? OR (source_entity_type = 'inventory' AND source_entity_id = ?))
           AND category IN ('expiry', 'expired')
           AND is_read = 0
           AND deleted_at IS NULL`
      )
      .all(sessionId, pid, pid) as Array<{ id: string; metadata_json: string }>;

    let updated = 0;
    for (const row of rows) {
      let meta: Record<string, any> = {};
      try {
        meta = JSON.parse(String(row.metadata_json || '{}')) || {};
      } catch {
        meta = {};
      }
      if (meta.superseded && meta.superseded_reason === reason) continue;
      meta.superseded = true;
      meta.superseded_reason = reason;
      meta.superseded_at = now;
      db.prepare(
        `UPDATE notifications SET metadata_json = ?, updated_at = ? WHERE id = ? AND session_id = ?`
      ).run(JSON.stringify(meta), now, row.id, sessionId);
      updated += 1;
    }
    return updated;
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

  getMayaAnnouncementHistory(sessionId: string, limit = 30) {
    const db = sqliteClient.getDb();
    const safeLimit = Math.min(100, Math.max(1, Number(limit || 30)));
    const rows = db
      .prepare(
        `SELECT a.*, n.title, n.category, n.action_url
         FROM maya_notification_announcements a
         LEFT JOIN notifications n ON n.id = a.notification_id AND n.session_id = a.session_id
         WHERE a.session_id = ?
         ORDER BY a.created_at DESC
         LIMIT ?`
      )
      .all(sessionId, safeLimit) as Array<Record<string, any>>;

    return rows.map((r) => ({
      id: String(r.id),
      session_id: String(r.session_id),
      notification_id: String(r.notification_id),
      language: String(r.language || 'en'),
      spoken_text: String(r.spoken_text || ''),
      status: String(r.status || 'queued'),
      announced_at: r.announced_at ? String(r.announced_at) : null,
      created_at: String(r.created_at),
      title: r.title ? String(r.title) : '',
      category: r.category ? String(r.category) : 'inventory',
      action_url: r.action_url ? String(r.action_url) : null,
    }));
  }

  updateMayaAnnouncementStatus(
    sessionId: string,
    notificationId: string,
    status: 'announced' | 'skipped_muted' | 'skipped_inactive' | 'failed',
    language?: string
  ): boolean {
    const db = sqliteClient.getDb();
    const nowIso = new Date().toISOString();
    const announcedAt = status === 'announced' ? nowIso : null;
    const res = language
      ? db
          .prepare(
            `UPDATE maya_notification_announcements
             SET status = ?, announced_at = COALESCE(?, announced_at), language = ?
             WHERE session_id = ? AND notification_id = ?`
          )
          .run(status, announcedAt, language.slice(0, 16), sessionId, notificationId)
      : db
          .prepare(
            `UPDATE maya_notification_announcements
             SET status = ?, announced_at = COALESCE(?, announced_at)
             WHERE session_id = ? AND notification_id = ?`
          )
          .run(status, announcedAt, sessionId, notificationId);
    return Number(res.changes || 0) > 0;
  }
}

export const notificationHistoryService = new NotificationHistoryService();
