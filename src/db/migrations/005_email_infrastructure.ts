import type { DatabaseSync } from 'node:sqlite';
import { Migration } from './001_ai_tables.js';

export const migration005EmailInfrastructure: Migration = {
  version: 5,
  name: '005_email_infrastructure',
  up(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS email_queue (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        template_type TEXT NOT NULL,
        recipient TEXT NOT NULL,
        subject TEXT NOT NULL,
        html TEXT NOT NULL,
        text TEXT NOT NULL,
        headers_json TEXT NOT NULL DEFAULT '{}',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        idempotency_key TEXT NOT NULL UNIQUE,
        dedupe_window_key TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'sent', 'retrying', 'failed', 'suppressed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        next_retry_at TEXT,
        scheduled_for TEXT NOT NULL,
        locked_at TEXT,
        locked_by TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_email_queue_due
        ON email_queue(status, scheduled_for, next_retry_at);
      CREATE INDEX IF NOT EXISTS idx_email_queue_session
        ON email_queue(session_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_email_queue_dedupe_win
        ON email_queue(dedupe_window_key, created_at DESC);

      CREATE TABLE IF NOT EXISTS email_delivery_logs (
        id TEXT PRIMARY KEY,
        queue_id TEXT,
        session_id TEXT NOT NULL,
        template_type TEXT NOT NULL,
        recipient TEXT NOT NULL,
        provider TEXT NOT NULL,
        transport TEXT NOT NULL,
        status TEXT NOT NULL,
        message_id TEXT,
        error_code TEXT,
        error_message TEXT,
        attempt_number INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_email_logs_session
        ON email_delivery_logs(session_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_email_logs_status
        ON email_delivery_logs(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS email_verification_tokens (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        email TEXT NOT NULL,
        purpose TEXT NOT NULL CHECK(purpose IN ('otp_verification', 'password_reset')),
        code_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        consumed_at TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_email_tokens_lookup
        ON email_verification_tokens(session_id, email, purpose, created_at DESC);
    `);
  },
  down(db: DatabaseSync) {
    db.exec(`
      DROP TABLE IF EXISTS email_verification_tokens;
      DROP TABLE IF EXISTS email_delivery_logs;
      DROP TABLE IF EXISTS email_queue;
    `);
  },
};
