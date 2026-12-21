import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './001_ai_tables.js';

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  return rows.some((r) => String(r.name || '') === column);
}

export const migration008PersonalizedNotificationInbox: Migration = {
  version: 8,
  name: '008_personalized_notification_inbox',
  up(db: DatabaseSync) {
    // 1. Extend notifications table with explicit user_id, product_id, and updated_at columns
    const notifCols: Array<{ name: string; ddl: string }> = [
      { name: 'user_id', ddl: 'TEXT' },
      { name: 'product_id', ddl: 'TEXT' },
      { name: 'updated_at', ddl: 'TEXT' },
    ];
    for (const col of notifCols) {
      if (!hasColumn(db, 'notifications', col.name)) {
        db.exec(`ALTER TABLE notifications ADD COLUMN ${col.name} ${col.ddl};`);
      }
    }

    // Backfill existing records cleanly while preserving full history
    db.exec(`
      UPDATE notifications
      SET user_id = session_id
      WHERE user_id IS NULL OR user_id = '';

      UPDATE notifications
      SET product_id = source_entity_id
      WHERE product_id IS NULL
        AND source_entity_type = 'inventory'
        AND source_entity_id IS NOT NULL;

      UPDATE notifications
      SET updated_at = COALESCE(read_at, deleted_at, created_at)
      WHERE updated_at IS NULL OR updated_at = '';
    `);

    // Deduplicate any pre-existing duplicate (session_id, dedupe_key) rows before creating UNIQUE index
    // Keep the earliest active/existing row per (session_id, dedupe_key) and clear dedupe_key on older extras
    db.exec(`
      UPDATE notifications
      SET dedupe_key = NULL
      WHERE dedupe_key IS NOT NULL
        AND rowid NOT IN (
          SELECT MIN(rowid)
          FROM notifications
          WHERE dedupe_key IS NOT NULL
          GROUP BY session_id, dedupe_key
        );
    `);

    // 2. Add targeted indexes for pagination, filtering, unread count, product linkage & duplicate prevention
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_ntf_user_list
        ON notifications(user_id, deleted_at, is_read, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_ntf_user_priority
        ON notifications(user_id, deleted_at, priority, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_ntf_user_category
        ON notifications(user_id, deleted_at, category, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_ntf_user_product
        ON notifications(user_id, product_id);

      CREATE INDEX IF NOT EXISTS idx_ntf_unread_partial
        ON notifications(session_id, created_at DESC)
        WHERE deleted_at IS NULL AND is_read = 0;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_ntf_unique_dedupe
        ON notifications(session_id, dedupe_key)
        WHERE dedupe_key IS NOT NULL;
    `);

    // 3. Extend notification_preferences with important categories and post-expiry policy
    const prefCols: Array<{ name: string; ddl: string }> = [
      {
        name: 'important_categories_json',
        ddl: `TEXT NOT NULL DEFAULT '["expiry","expired","low_stock","medicine","security"]'`,
      },
      {
        name: 'post_expiry_policy',
        ddl: `TEXT NOT NULL DEFAULT 'once' CHECK(post_expiry_policy IN ('once', 'daily', 'off'))`,
      },
    ];
    for (const col of prefCols) {
      if (!hasColumn(db, 'notification_preferences', col.name)) {
        db.exec(`ALTER TABLE notification_preferences ADD COLUMN ${col.name} ${col.ddl};`);
      }
    }
  },

  down(db: DatabaseSync) {
    db.exec(`
      DROP INDEX IF EXISTS idx_ntf_unique_dedupe;
      DROP INDEX IF EXISTS idx_ntf_unread_partial;
      DROP INDEX IF EXISTS idx_ntf_user_product;
      DROP INDEX IF EXISTS idx_ntf_user_category;
      DROP INDEX IF EXISTS idx_ntf_user_priority;
      DROP INDEX IF EXISTS idx_ntf_user_list;
    `);
  },
};
