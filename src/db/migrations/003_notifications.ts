import type { DatabaseSync } from 'node:sqlite';
import { Migration } from './001_ai_tables.js';

export const migration003Notifications: Migration = {
  version: 3,
  name: '003_notifications',
  up(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        owner_uid TEXT,
        category TEXT NOT NULL,
        event_type TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('critical', 'high', 'normal', 'low')),
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        action_label TEXT,
        action_url TEXT,
        dedupe_key TEXT,
        group_key TEXT,
        source_entity_type TEXT,
        source_entity_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        is_read INTEGER NOT NULL DEFAULT 0,
        read_at TEXT,
        deleted_at TEXT,
        expires_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ntf_session_list
        ON notifications(session_id, deleted_at, is_read, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ntf_dedupe
        ON notifications(session_id, dedupe_key, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ntf_entity
        ON notifications(session_id, source_entity_type, source_entity_id);

      CREATE TABLE IF NOT EXISTS notification_preferences (
        session_id TEXT PRIMARY KEY,
        owner_uid TEXT,
        email TEXT,
        email_verified INTEGER NOT NULL DEFAULT 0,
        email_unsubscribed INTEGER NOT NULL DEFAULT 0,
        unsubscribe_token TEXT,
        in_app_enabled INTEGER NOT NULL DEFAULT 1,
        push_enabled INTEGER NOT NULL DEFAULT 1,
        email_enabled INTEGER NOT NULL DEFAULT 1,
        frequency_mode TEXT NOT NULL DEFAULT 'immediate' CHECK(frequency_mode IN ('immediate', 'daily_digest')),
        daily_digest_hour INTEGER NOT NULL DEFAULT 8,
        preferred_timezone TEXT NOT NULL DEFAULT 'UTC',
        quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
        quiet_hours_start TEXT NOT NULL DEFAULT '22:00',
        quiet_hours_end TEXT NOT NULL DEFAULT '07:00',
        categories_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        owner_uid TEXT,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        user_agent TEXT,
        device_label TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        fail_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        last_used_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(session_id, endpoint)
      );
      CREATE INDEX IF NOT EXISTS idx_push_sub_session
        ON push_subscriptions(session_id, is_active);

      CREATE TABLE IF NOT EXISTS notification_jobs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        notification_id TEXT NOT NULL,
        channel TEXT NOT NULL CHECK(channel IN ('in_app', 'push', 'email')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'sent', 'retrying', 'failed', 'cancelled', 'suppressed')),
        idempotency_key TEXT NOT NULL UNIQUE,
        scheduled_for TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        next_retry_at TEXT,
        locked_at TEXT,
        locked_by TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}',
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ntf_jobs_due
        ON notification_jobs(status, scheduled_for, next_retry_at);
      CREATE INDEX IF NOT EXISTS idx_ntf_jobs_notification
        ON notification_jobs(notification_id, session_id);

      CREATE TABLE IF NOT EXISTS notification_deliveries (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        notification_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        channel TEXT NOT NULL CHECK(channel IN ('in_app', 'push', 'email')),
        recipient_or_endpoint TEXT,
        provider TEXT,
        status TEXT NOT NULL,
        provider_message_id TEXT,
        error_code TEXT,
        error_message TEXT,
        attempt_number INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ntf_deliveries_session
        ON notification_deliveries(session_id, created_at DESC);
    `);
  },

  down(db: DatabaseSync) {
    db.exec(`
      DROP TABLE IF EXISTS notification_deliveries;
      DROP TABLE IF EXISTS notification_jobs;
      DROP TABLE IF EXISTS push_subscriptions;
      DROP TABLE IF EXISTS notification_preferences;
      DROP TABLE IF EXISTS notifications;
    `);
  },
};
