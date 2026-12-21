import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './001_ai_tables.js';

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  return rows.some((r) => String(r.name || '') === column);
}

function tableSupportsMayaChannel(db: DatabaseSync, table: string): boolean {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table) as { sql?: string } | undefined;
  return Boolean(row?.sql && row.sql.includes("'maya'"));
}

export const migration007UnifiedNotificationsGmail: Migration = {
  version: 7,
  name: '007_unified_notifications_gmail',
  up(db: DatabaseSync) {
    // 1. Extend notification_preferences with Maya Voice & Gmail sender preferences
    const prefCols: Array<{ name: string; ddl: string }> = [
      { name: 'maya_enabled', ddl: 'INTEGER NOT NULL DEFAULT 1' },
      { name: 'maya_muted', ddl: 'INTEGER NOT NULL DEFAULT 0' },
      { name: 'maya_language', ddl: "TEXT NOT NULL DEFAULT 'auto'" },
      { name: 'email_sender_mode', ddl: "TEXT NOT NULL DEFAULT 'auto'" },
      { name: 'custom_recipient_email', ddl: 'TEXT' },
      { name: 'custom_recipient_verified', ddl: 'INTEGER NOT NULL DEFAULT 0' },
    ];
    for (const col of prefCols) {
      if (!hasColumn(db, 'notification_preferences', col.name)) {
        db.exec(`ALTER TABLE notification_preferences ADD COLUMN ${col.name} ${col.ddl};`);
      }
    }

    // 2. Rebuild notification_jobs to include 'maya' in CHECK(channel IN (...))
    if (!tableSupportsMayaChannel(db, 'notification_jobs')) {
      db.exec(`
        CREATE TABLE notification_jobs_v7 (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          notification_id TEXT NOT NULL,
          channel TEXT NOT NULL CHECK(channel IN ('in_app', 'push', 'email', 'maya')),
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
        INSERT INTO notification_jobs_v7 (
          id, session_id, notification_id, channel, status, idempotency_key,
          scheduled_for, attempts, max_attempts, next_retry_at, locked_at,
          locked_by, payload_json, last_error, created_at, updated_at
        )
        SELECT
          id, session_id, notification_id, channel, status, idempotency_key,
          scheduled_for, attempts, max_attempts, next_retry_at, locked_at,
          locked_by, payload_json, last_error, created_at, updated_at
        FROM notification_jobs;
        DROP TABLE notification_jobs;
        ALTER TABLE notification_jobs_v7 RENAME TO notification_jobs;
        CREATE INDEX IF NOT EXISTS idx_ntf_jobs_due
          ON notification_jobs(status, scheduled_for, next_retry_at);
        CREATE INDEX IF NOT EXISTS idx_ntf_jobs_notification
          ON notification_jobs(notification_id, session_id);
      `);
    }

    // 3. Rebuild notification_deliveries to include 'maya' in CHECK(channel IN (...))
    if (!tableSupportsMayaChannel(db, 'notification_deliveries')) {
      db.exec(`
        CREATE TABLE notification_deliveries_v7 (
          id TEXT PRIMARY KEY,
          job_id TEXT NOT NULL,
          notification_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          channel TEXT NOT NULL CHECK(channel IN ('in_app', 'push', 'email', 'maya')),
          recipient_or_endpoint TEXT,
          provider TEXT,
          status TEXT NOT NULL,
          provider_message_id TEXT,
          error_code TEXT,
          error_message TEXT,
          attempt_number INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        INSERT INTO notification_deliveries_v7 (
          id, job_id, notification_id, session_id, channel, recipient_or_endpoint,
          provider, status, provider_message_id, error_code, error_message,
          attempt_number, created_at
        )
        SELECT
          id, job_id, notification_id, session_id, channel, recipient_or_endpoint,
          provider, status, provider_message_id, error_code, error_message,
          attempt_number, created_at
        FROM notification_deliveries;
        DROP TABLE notification_deliveries;
        ALTER TABLE notification_deliveries_v7 RENAME TO notification_deliveries;
        CREATE INDEX IF NOT EXISTS idx_ntf_deliveries_session
          ON notification_deliveries(session_id, created_at DESC);
      `);
    }

    // 4. Personal Gmail OAuth2 connections (encrypted tokens at rest)
    db.exec(`
      CREATE TABLE IF NOT EXISTS gmail_oauth_connections (
        session_id TEXT PRIMARY KEY,
        owner_uid TEXT,
        gmail_email TEXT,
        access_token_enc TEXT,
        refresh_token_enc TEXT,
        scope TEXT,
        token_expiry TEXT,
        status TEXT NOT NULL DEFAULT 'disconnected' CHECK(status IN ('connected', 'revoked', 'expired', 'error', 'disconnected')),
        last_error TEXT,
        last_verified_at TEXT,
        connected_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_gmail_conn_owner
        ON gmail_oauth_connections(owner_uid, status);

      CREATE TABLE IF NOT EXISTS oauth_states (
        state_hash TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        owner_uid TEXT,
        redirect_uri TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'gmail_send',
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_oauth_states_session
        ON oauth_states(session_id, expires_at);

      CREATE TABLE IF NOT EXISTS maya_notification_announcements (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        notification_id TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'en',
        spoken_text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'announced', 'skipped_muted', 'skipped_inactive', 'failed')),
        announced_at TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(session_id, notification_id)
      );
      CREATE INDEX IF NOT EXISTS idx_maya_announce_session
        ON maya_notification_announcements(session_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS scheduler_locks (
        lock_name TEXT PRIMARY KEY,
        locked_by TEXT NOT NULL,
        locked_until TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notification_events (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        owner_uid TEXT,
        event_type TEXT NOT NULL,
        category TEXT NOT NULL,
        source_entity_type TEXT,
        source_entity_id TEXT,
        notification_id TEXT,
        decision_allowed INTEGER NOT NULL DEFAULT 1,
        suppression_reason TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}',
        processed_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ntf_events_session
        ON notification_events(session_id, created_at DESC);
    `);
  },

  down(db: DatabaseSync) {
    db.exec(`
      DROP TABLE IF EXISTS notification_events;
      DROP TABLE IF EXISTS scheduler_locks;
      DROP TABLE IF EXISTS maya_notification_announcements;
      DROP TABLE IF EXISTS oauth_states;
      DROP TABLE IF EXISTS gmail_oauth_connections;
    `);
  },
};
