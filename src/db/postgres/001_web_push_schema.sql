-- Kitchen Mate — Production PostgreSQL Schema for Web Push Notifications
-- Target: Managed PostgreSQL (Neon / Supabase / Vercel Marketplace)
-- Matches SQLite migrations 003, 007, 010, and 011 cleanly with single source of truth.
-- Run inside a transaction after core km_sessions & expiry_reminders migrations.

BEGIN;

-- 1. Multiple push subscriptions per user/session with expiry & cleanup tracking
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  owner_uid TEXT,
  endpoint TEXT NOT NULL,
  endpoint_hash TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  device_label TEXT,
  permission_state TEXT NOT NULL DEFAULT 'granted',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  fail_count INT NOT NULL DEFAULT 0,
  last_error TEXT,
  deactivated_reason TEXT,
  expires_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_push_sub_session_endpoint UNIQUE (session_id, endpoint)
);

CREATE INDEX IF NOT EXISTS idx_push_sub_active_lookup
  ON push_subscriptions (is_active, session_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_push_sub_endpoint_hash
  ON push_subscriptions (endpoint_hash);

-- 2. Unified notification & Web Push preferences (per user/session)
CREATE TABLE IF NOT EXISTS notification_preferences (
  session_id TEXT PRIMARY KEY,
  owner_uid TEXT,
  push_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  preferred_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  default_reminder_time TIME NOT NULL DEFAULT '09:00',
  daily_push_limit INT NOT NULL DEFAULT 20 CHECK (daily_push_limit BETWEEN 1 AND 200),
  sound_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  quiet_hours_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  quiet_hours_start TIME NOT NULL DEFAULT '22:00',
  quiet_hours_end TIME NOT NULL DEFAULT '07:00',
  categories_json JSONB NOT NULL DEFAULT '{"expiry":true,"reminders":true,"meal_planner":true,"smart_cart":true,"price_alerts":false}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Persistent scheduled Web Push jobs linked to expiry_reminders (zero competing schedule source)
CREATE TABLE IF NOT EXISTS notification_jobs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  notification_id TEXT NOT NULL,
  source_reminder_id TEXT,
  channel TEXT NOT NULL CHECK (channel IN ('in_app', 'push', 'email', 'maya')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'processing', 'sent', 'retrying', 'failed', 'cancelled', 'suppressed'
  )),
  idempotency_key TEXT NOT NULL UNIQUE,
  scheduled_for TIMESTAMPTZ NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ,
  locked_at TIMESTAMPTZ,
  locked_by TEXT,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ntf_jobs_push_due
  ON notification_jobs (channel, status, scheduled_for, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_ntf_jobs_reminder
  ON notification_jobs (source_reminder_id, status);

-- 4. Immutable delivery attempt log tracking all 4 stages:
--    job_created -> provider_accepted -> browser_received -> notification_displayed
CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES notification_jobs(id) ON DELETE CASCADE,
  reminder_id TEXT,
  subscription_id TEXT,
  session_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'push' CHECK (channel IN ('push', 'browser_popup')),
  stage TEXT NOT NULL CHECK (stage IN (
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
  attempt_number INT NOT NULL DEFAULT 1,
  http_status INT,
  provider_host TEXT,
  error_code TEXT,
  error_message TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ntf_attempts_job
  ON notification_delivery_attempts (job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ntf_attempts_session
  ON notification_delivery_attempts (session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ntf_attempts_sub
  ON notification_delivery_attempts (subscription_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ntf_attempts_reminder
  ON notification_delivery_attempts (reminder_id, created_at DESC);

-- Reference multi-instance safe atomic claim query for Vercel / worker pool:
-- UPDATE notification_jobs
-- SET status = 'processing', locked_by = $1, locked_at = NOW(), updated_at = NOW()
-- WHERE id IN (
--   SELECT id FROM notification_jobs
--   WHERE channel = 'push'
--     AND ((status = 'pending' AND scheduled_for <= NOW())
--       OR (status = 'retrying' AND (next_retry_at IS NULL OR next_retry_at <= NOW())))
--   ORDER BY scheduled_for ASC
--   LIMIT $2
--   FOR UPDATE SKIP LOCKED
-- )
-- RETURNING *;

COMMIT;
