import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './001_ai_tables.js';

export const migration010ExpiryReminders: Migration = {
  version: 10,
  name: '010_expiry_reminders',
  up(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS expiry_reminders (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        owner_uid TEXT,
        product_id INTEGER NOT NULL,
        product_name TEXT NOT NULL,
        expiry_date TEXT,
        preset_type TEXT NOT NULL DEFAULT 'custom' CHECK(preset_type IN ('7d', '3d', '1d', '0d', 'custom')),
        scheduled_at_utc TEXT NOT NULL,
        local_date TEXT NOT NULL,
        local_time TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        notification_channels_json TEXT NOT NULL DEFAULT '["browser_popup"]',
        repeat_frequency TEXT NOT NULL DEFAULT 'once' CHECK(repeat_frequency IN ('once', 'daily_until_expiry', 'daily')),
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled', 'processing', 'sent', 'retrying', 'failed', 'cancelled', 'completed')),
        last_delivered_at TEXT,
        last_error TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 3,
        next_retry_at TEXT,
        locked_by TEXT,
        locked_until TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_exp_rem_due
        ON expiry_reminders(enabled, status, scheduled_at_utc, next_retry_at);

      CREATE INDEX IF NOT EXISTS idx_exp_rem_session_prod
        ON expiry_reminders(session_id, product_id, status);

      CREATE INDEX IF NOT EXISTS idx_exp_rem_user_sched
        ON expiry_reminders(user_id, scheduled_at_utc ASC);

      CREATE TABLE IF NOT EXISTS expiry_reminder_deliveries (
        id TEXT PRIMARY KEY,
        reminder_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'browser_popup' CHECK(channel IN ('browser_popup')),
        status TEXT NOT NULL CHECK(status IN ('queued', 'delivered', 'retrying', 'failed', 'deferred_quiet_hours', 'skipped_limit', 'cancelled')),
        attempted_at TEXT NOT NULL,
        delivered_at TEXT,
        error_message TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        idempotency_key TEXT NOT NULL UNIQUE,
        payload_json TEXT NOT NULL DEFAULT '{}',
        FOREIGN KEY (reminder_id) REFERENCES expiry_reminders(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_exp_deliv_reminder
        ON expiry_reminder_deliveries(reminder_id, attempted_at DESC);

      CREATE INDEX IF NOT EXISTS idx_exp_deliv_session
        ON expiry_reminder_deliveries(session_id, attempted_at DESC);

      CREATE TABLE IF NOT EXISTS expiry_reminder_preferences (
        session_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        owner_uid TEXT,
        default_time TEXT NOT NULL DEFAULT '09:00',
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        sound_enabled INTEGER NOT NULL DEFAULT 1,
        daily_limit INTEGER NOT NULL DEFAULT 20,
        quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
        quiet_hours_start TEXT NOT NULL DEFAULT '22:00',
        quiet_hours_end TEXT NOT NULL DEFAULT '07:00',
        default_presets_json TEXT NOT NULL DEFAULT '["1d","0d"]',
        updated_at TEXT NOT NULL
      );
    `);
  },

  down(db: DatabaseSync) {
    db.exec(`
      DROP TABLE IF EXISTS expiry_reminder_deliveries;
      DROP TABLE IF EXISTS expiry_reminders;
      DROP TABLE IF EXISTS expiry_reminder_preferences;
    `);
  },
};
