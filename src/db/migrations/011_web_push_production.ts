import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './001_ai_tables.js';

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  return rows.some((r) => String(r.name || '') === column);
}

/**
 * Migration 011 — Production Web Push Infrastructure
 * Reuses existing `push_subscriptions`, `notification_jobs`, and `notification_preferences`
 * tables (from migrations 003/007) to avoid competing sources of truth, adds safe lifecycle
 * columns, and creates immutable `notification_delivery_attempts` audit table tracking all
 * 4 distinct delivery stages: job_created -> provider_accepted -> browser_received -> notification_displayed.
 */
export const migration011WebPushProduction: Migration = {
  version: 11,
  name: '011_web_push_production',
  up(db: DatabaseSync) {
    // 1. Extend existing push_subscriptions with lifecycle/expiry metadata
    const subCols: Array<{ name: string; ddl: string }> = [
      { name: 'endpoint_hash', ddl: 'TEXT' },
      { name: 'permission_state', ddl: "TEXT NOT NULL DEFAULT 'granted'" },
      { name: 'expires_at', ddl: 'TEXT' },
      { name: 'last_success_at', ddl: 'TEXT' },
      { name: 'deactivated_reason', ddl: 'TEXT' },
    ];
    for (const col of subCols) {
      if (!hasColumn(db, 'push_subscriptions', col.name)) {
        db.exec(`ALTER TABLE push_subscriptions ADD COLUMN ${col.name} ${col.ddl};`);
      }
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_push_sub_active_lookup
        ON push_subscriptions(is_active, session_id, expires_at);
      CREATE INDEX IF NOT EXISTS idx_push_sub_endpoint_hash
        ON push_subscriptions(endpoint_hash);
    `);

    // 2. Extend existing notification_preferences with reminder timing defaults
    const prefCols: Array<{ name: string; ddl: string }> = [
      { name: 'default_reminder_time', ddl: "TEXT NOT NULL DEFAULT '09:00'" },
      { name: 'daily_push_limit', ddl: 'INTEGER NOT NULL DEFAULT 20' },
      { name: 'sound_enabled', ddl: 'INTEGER NOT NULL DEFAULT 1' },
    ];
    for (const col of prefCols) {
      if (!hasColumn(db, 'notification_preferences', col.name)) {
        db.exec(`ALTER TABLE notification_preferences ADD COLUMN ${col.name} ${col.ddl};`);
      }
    }

    // 3. Ensure source_reminder_id exists on notification_jobs for zero-duplication linkage
    if (!hasColumn(db, 'notification_jobs', 'source_reminder_id')) {
      db.exec(`ALTER TABLE notification_jobs ADD COLUMN source_reminder_id TEXT;`);
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_ntf_jobs_reminder
        ON notification_jobs(source_reminder_id, status);
      CREATE INDEX IF NOT EXISTS idx_ntf_jobs_push_due
        ON notification_jobs(channel, status, scheduled_for, next_retry_at);
    `);

    // 4. Create immutable delivery attempt log distinguishing all 4 Web Push stages
    db.exec(`
      CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        reminder_id TEXT,
        subscription_id TEXT,
        session_id TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'push' CHECK(channel IN ('push', 'browser_popup')),
        stage TEXT NOT NULL CHECK(stage IN (
          'job_created',
          'provider_accepted',
          'browser_received',
          'notification_displayed',
          'retrying',
          'failed',
          'expired_subscription',
          'deferred_quiet_hours',
          'skipped_limit',
          'skipped_disabled',
          'cancelled'
        )),
        attempt_number INTEGER NOT NULL DEFAULT 1,
        http_status INTEGER,
        provider_host TEXT,
        error_code TEXT,
        error_message TEXT,
        idempotency_key TEXT NOT NULL UNIQUE,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES notification_jobs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_ntf_attempts_job
        ON notification_delivery_attempts(job_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ntf_attempts_session
        ON notification_delivery_attempts(session_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ntf_attempts_sub
        ON notification_delivery_attempts(subscription_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ntf_attempts_reminder
        ON notification_delivery_attempts(reminder_id, created_at DESC);
    `);
  },

  down(db: DatabaseSync) {
    db.exec(`
      DROP TABLE IF EXISTS notification_delivery_attempts;
    `);
  },
};
