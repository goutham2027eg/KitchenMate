# Kitchen Mate — Persistent Database Migration Plan

- **Date:** 2026-12-29
- **Current Authoritative Runtime DB:** SQLite (`node:sqlite` `DatabaseSync`, 10 versioned migrations in `src/db/migrations/001..010`)
- **Problem Statement:** On Vercel serverless (`process.env.VERCEL`), `src/db/sqliteClient.ts` resolves to `/tmp/kitchenmate.db`. That file is **ephemeral** (wiped on every cold start) and **not shared** across concurrent serverless instances, which breaks persistent user accounts, inventory, exact-time reminders, delivery history, and session revocation in cloud production.

---

## 1. Current Storage Inventory (Evidence from Source Code)

| Store / Layer | Location | What It Stores | Authoritative? | Vercel Persistent? |
|---|---|---|---|---|
| SQLite `km_sessions` | `002_app_persistence.ts` | Session ID, `kind` (`guest` / `firebase`), `owner_uid`, `expires_at`, `revoked` | YES | NO (`/tmp`) |
| SQLite `km_session_state` | `002_app_persistence.ts` | JSON snapshot of profile, health profile, cart settings, meal plan, inventory, cart, undo history, purchases, waste, legacy reminders, scans, reports, idempotency keys | YES | NO (`/tmp`) |
| SQLite `km_workflows` | `002_app_persistence.ts` | Durable AI workflows & confirmation prompts | YES | NO (`/tmp`) |
| SQLite `expiry_reminders` | `010_expiry_reminders.ts` | Exact-time reminders (`scheduled_at_utc`, `local_date`, `local_time`, `timezone`, `repeat_frequency`, `status`, `locked_by`, `locked_until`, retry tracking) | YES | NO (`/tmp`) |
| SQLite `expiry_reminder_deliveries` | `010_expiry_reminders.ts` | Delivery attempts with FK cascade + `UNIQUE(idempotency_key)` | YES | NO (`/tmp`) |
| SQLite `expiry_reminder_preferences` | `010_expiry_reminders.ts` | Per-user default time, timezone, sound flag, daily limit, quiet hours, default presets | YES | NO (`/tmp`) |
| SQLite `001` / `004` / `006` tables | `src/db/migrations/` | AI memory, audit logs, voice chat history, TTS audio cache | YES | NO (`/tmp`) |
| SQLite `003` / `005` / `007` / `008` / `009` | `src/db/migrations/` | Legacy server-side notification/email/Gmail OAuth tables (unused under Option B) | Legacy | NO (`/tmp`) |
| Client Firestore (`firebaseClient.ts`) | `users/{uid}/*` | `users`, `pantryItems`, `cartItems`, `mealPlans`, `purchases`, `searchHistory` (verified Google users only) | Secondary mirror | YES |

### Why Client-Side Firestore Cannot Be the Sole Server Source of Truth Today
1. `firestore.rules` has **no** collections for `expiryReminders`, `expiryReminderDeliveries`, `expiryReminderPreferences`, `kmSessions`, `kmWorkflows`, `aiMemory`, or `aiAuditLogs`.
2. **Guest sessions** have no Firebase Auth UID and are rejected by `isVerifiedOwner(userId)`.
3. Server-side Node has **no `firebase-admin` SDK** installed; exact-time reminder claiming, atomic locking, idempotency keys, and session revocation run on the server.
4. Running Firestore + SQLite as equal peers creates split-brain bugs (two competing sources of truth).

---

## 2. Recommended Target Architecture: Managed PostgreSQL (`DATABASE_URL`)

**Decision:** Adopt **Managed PostgreSQL** (e.g., Neon Postgres via Vercel Marketplace, serverless-friendly pooled driver `@neondatabase/serverless` or `pg`) as the **single authoritative server-side database in cloud production**, while preserving SQLite for local development (`DATABASE_URL` unset -> SQLite).

| Criterion | Managed PostgreSQL (Recommended) | Server-Side Firestore (`firebase-admin`) | Self-Hosted VPS + SQLite |
|---|---|---|---|
| Serverless Vercel compatibility | **PASS** (pooled HTTPS/TCP connections) | PASS | N/A (not Vercel) |
| Atomic reminder claim (`FOR UPDATE SKIP LOCKED`) | **PASS** (native SQL row locking) | Partial (requires transaction retries) | PASS (single process) |
| Unique `idempotency_key` enforcement | **PASS** (`UNIQUE` constraint) | Partial (doc ID keying only) | PASS |
| Supports both Guest & Google users | **PASS** | Complex (needs server Admin bypass) | PASS |
| Matches existing `src/db/migrations/*` SQL model | **PASS** (1:1 relational port) | Major rewrite | PASS |
| Avoiding split-brain | **Single server DB** (Firestore optional backup) | Easy to conflict with SQLite dev | Single DB |

---

## 3. Target PostgreSQL Schema Mapping (Core Production Tables)

Port migrations `001`, `002`, `004`, `006`, and `010` cleanly using `TIMESTAMPTZ` for UTC timestamps, `JSONB` for JSON blobs, and `BIGSERIAL` / `TEXT` primary keys.

```sql
-- 1. Sessions & State Snapshot (from 002_app_persistence.ts)
CREATE TABLE km_sessions (
  session_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'guest' CHECK (kind IN ('guest', 'firebase')),
  owner_uid TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX idx_km_sessions_exp ON km_sessions (expires_at, revoked);

CREATE TABLE km_session_state (
  session_id TEXT PRIMARY KEY REFERENCES km_sessions(session_id) ON DELETE CASCADE,
  state_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

-- 2. Exact-Time Expiry Reminders (from 010_expiry_reminders.ts)
CREATE TABLE expiry_reminders (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  owner_uid TEXT,
  product_id BIGINT NOT NULL,
  product_name TEXT NOT NULL,
  expiry_date DATE,
  preset_type TEXT NOT NULL DEFAULT 'custom' CHECK (preset_type IN ('7d','3d','1d','0d','custom')),
  scheduled_at_utc TIMESTAMPTZ NOT NULL,
  local_date DATE NOT NULL,
  local_time TIME NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  notification_channels_json JSONB NOT NULL DEFAULT '["browser_popup"]'::jsonb,
  repeat_frequency TEXT NOT NULL DEFAULT 'once' CHECK (repeat_frequency IN ('once','daily_until_expiry','daily')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','processing','sent','retrying','failed','cancelled','completed')),
  last_delivered_at TIMESTAMPTZ,
  last_error TEXT,
  retry_count INT NOT NULL DEFAULT 0,
  max_retries INT NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ,
  locked_by TEXT,
  locked_until TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_exp_rem_due ON expiry_reminders (enabled, status, scheduled_at_utc, next_retry_at);
CREATE INDEX idx_exp_rem_session_prod ON expiry_reminders (session_id, product_id, status);

CREATE TABLE expiry_reminder_deliveries (
  id TEXT PRIMARY KEY,
  reminder_id TEXT NOT NULL REFERENCES expiry_reminders(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'browser_popup' CHECK (channel IN ('browser_popup')),
  status TEXT NOT NULL CHECK (status IN ('queued','delivered','retrying','failed','deferred_quiet_hours','skipped_limit','cancelled')),
  attempted_at TIMESTAMPTZ NOT NULL,
  delivered_at TIMESTAMPTZ,
  error_message TEXT,
  retry_count INT NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE expiry_reminder_preferences (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  owner_uid TEXT,
  default_time TIME NOT NULL DEFAULT '09:00',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  sound_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  daily_limit INT NOT NULL DEFAULT 20,
  quiet_hours_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  quiet_hours_start TIME NOT NULL DEFAULT '22:00',
  quiet_hours_end TIME NOT NULL DEFAULT '07:00',
  default_presets_json JSONB NOT NULL DEFAULT '["1d","0d"]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL
);
```

### Atomic Claim Query Upgrade (Multi-Instance Safe)
```sql
UPDATE expiry_reminders
SET status = 'processing', locked_by = $1, locked_until = NOW() + INTERVAL '60 seconds', updated_at = NOW()
WHERE id IN (
  SELECT id FROM expiry_reminders
  WHERE enabled = TRUE
    AND ((status = 'scheduled' AND scheduled_at_utc <= NOW())
      OR (status = 'retrying' AND (next_retry_at IS NULL OR next_retry_at <= NOW())))
  ORDER BY scheduled_at_utc ASC
  LIMIT $2
  FOR UPDATE SKIP LOCKED
)
RETURNING *;
```

---

## 4. Phased Migration Execution (Zero Split-Brain)

1. **Phase A — Repository Interface:** Introduce an async `DbAdapter` interface (`src/db/adapter.ts`) wrapping `sessionRepo`, `reminderRepo`, `workflowRepo`, and `aiRepo`. Implement `sqliteAdapter` first (wrapping existing `sqliteClient`) and keep all 11 test suites green.
2. **Phase B — PostgreSQL Adapter:** Add `pg` (or `@neondatabase/serverless`) and `postgresAdapter`, activated strictly when `DATABASE_URL` is set. Implement PostgreSQL schema migration runner (`schema_migrations` table matching SQLite pattern).
3. **Phase C — One-Time Data Export/Import:** Run a verified one-shot script migrating any existing local `kitchenmate.db` rows (after taking a SHA-256 backup via `npm run backup:db`) into staging Postgres. Reconcile row counts across every table.
4. **Phase D — Firestore Role Clarification:** Keep Google Sign-In strictly for identity verification (`verifyFirebaseIdToken`). Either disable bi-directional Firestore writes once Postgres is live (single source of truth), or explicitly label Firestore as read-only backup mirror — never allow Firestore to overwrite newer Postgres reminder/inventory state.
5. **Phase E — Verification Before Cutover:** Run automated suites, multi-instance concurrent claim test (`FOR UPDATE SKIP LOCKED`), cold-start persistence test (redeploy -> verify rows survive), and backup/restore drill against staging Postgres.

## 5. Backup, Recovery & Rollback

- **Local / Self-Hosted SQLite:**
  - Backup: `npm run backup:db` (runs `VACUUM INTO` + `PRAGMA integrity_check` + SHA-256 manifest in `../backups`).
  - Restore: `npm run restore:db -- --from <backup.db> --to ./kitchenmate.db --confirm` (auto-snapshots current DB first, removes stale `-wal`/`-shm`, verifies integrity).
- **Cloud PostgreSQL (Neon / Managed):**
  - Enable automated daily point-in-time recovery (PITR) snapshots before enabling writes.
  - Pre-migration checkpoint: take a named branch/snapshot before applying any new schema migration.
  - Forward-compatible migrations only (add columns nullable first, drop deprecated columns only in a subsequent release) so rolling back application code never crashes against the live schema.
  - **Immediate Rollback Option:** Keep Vercel preview/staging separate from production; never deploy schema changes without a verified snapshot and rollback SQL `down` script.

## 6. Note on Closed-Tab Reminders on Vercel

Even after migrating to PostgreSQL, **closed-tab notifications do NOT fire under Option B (`browser_popup_only`)** because:
- `expiryReminderService.start()` disables `setInterval` when `process.env.VERCEL` is set (`src/services/expiryReminderService.ts:1179`).
- `vercel.json` has no `schedules` entry.
- Browsers require a server-sent Web Push payload (VAPID) to display OS notifications while all tabs are closed.

If closed-tab delivery is later required: re-enable the VAPID Web Push stack from git commit `fcb95c4` (or build a minimal push-only module on top of `expiry_reminders`) and add a Vercel Schedule calling a protected internal reminder-sweep handler (note Hobby plan schedule jitter).
