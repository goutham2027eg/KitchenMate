# Kitchen Mate — Priority 1 & 2 Initial Security and Integrity Audit

Date: 2026-12-21
Scope: `d:\Final Year project 1\food project` and root launcher (`app.py`)
Mode: Read-only audit performed before code modifications.

---

## 1. Existing Architecture Summary

- **Runtime & Web Framework:** Node.js (v24.x), TypeScript, Express 5 (`server.ts`, compiled to `dist/server.js`), Nunjucks HTML templates (`templates/`), static assets (`static/`, `public/assets/`).
- **Database:** Built-in `node:sqlite` (`DatabaseSync`) via `src/db/sqliteClient.ts` with 8 versioned migrations (`001_ai_tables` through `008_personalized_notification_inbox`), WAL mode, `busy_timeout = 5000`, and `PRAGMA foreign_keys = ON`.
- **Auth & Cloud Sync:** Firebase Auth (Google Sign-In) with server-side RS256 ID token verification (`src/security/firebaseTokenVerifier.ts`), HMAC-signed HttpOnly session cookies (`src/security/sessionAuth.ts`), Firestore client SDK sync (`src/client/firebaseClient.ts`), and `firestore.rules`.
- **AI / Voice:** Native TypeScript Maya engine (`src/voice/`), optional Python voice backend proxy (`src/voiceBridge.ts`), multi-provider AI fallback chain (`src/ai/`).
- **Notifications & Email:** Event engine, rule engine, queue, delivery dispatcher, scheduler (`src/notifications/`), Nodemailer SMTP/Gmail SMTP/Mailpit queue (`src/email/`), Web Push (`web-push`), SSE (`src/eventManager.ts`).
- **Launcher:** Root `app.py` (launches `dist/server.js` or `tsx server.ts`, optional Ollama and Mailpit).

---

## 2. Confirmed Security Vulnerabilities (Priority 1)

### P1-SEC-01: Missing Production Environment Validation Module (HIGH)
- **Location:** `server.ts`, `src/security/sessionAuth.ts`, `src/email/emailConfig.ts`
- **Issue:** There is no centralized startup environment validator. In production (`NODE_ENV=production`), missing `SECRET_KEY` silently falls back to an ephemeral random secret in `sessionAuth.ts`, breaking sessions/CSRF across restarts and replicas without failing fast. Optional keys (`GEMINI_API_KEY`, `GROQ_API_KEY`, `EMAIL_USER`, `EMAIL_PASS`, `VAPID_*`) are checked ad hoc.
- **Populated `.env` keys (names/status only, values never logged):**
  - `SECRET_KEY`: SET (len=64)
  - `VAPID_PUBLIC_KEY`: SET (len=87), `VAPID_PRIVATE_KEY`: SET (len=43)
  - `EMAIL_WEBHOOK_SECRET`: SET (len=64)
  - `GEMINI_API_KEY`: EMPTY, `GROQ_API_KEY`: EMPTY, `EMAIL_USER`: EMPTY, `EMAIL_PASS`: EMPTY, `SMTP_USER`: EMPTY, `SMTP_PASS`: EMPTY
  - `EMAIL_PROVIDER`: SET (`mailpit`), `SMTP_HOST`/`SMTP_PORT`: SET (`127.0.0.1:1025`)
  - **Note on rotation:** Rotate any secrets that were previously distributed in an archive (`SECRET_KEY`, `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`, `EMAIL_WEBHOOK_SECRET`) using a staged migration window. Rotating `SECRET_KEY` immediately invalidates existing signed cookies and CSRF tokens; rotating VAPID keys requires existing push subscribers to re-subscribe.

### P1-SEC-02: Packaging & Ignore Gaps for Backups/Archives/Logs (MEDIUM)
- **Location:** `.gitignore`, `.dockerignore`
- **Issue:** `.gitignore` excludes `*.db`, `*.db-shm`, `*.db-wal`, `.env`, `cookies.txt`, `*.log`, but does not exclude `*.zip`, `*.tar.gz`, `*.bak`, `backups/`, `*.sqlite`, or `*.pem`/`*.key` credential files. `.dockerignore` also omits `*.sqlite`, `*.sqlite3`, `*.bak`, `*.zip`, `backups/`, `cookies.txt`, `reports/`, `.agents/`, and `voice_backend/*.db`.
- **Database file locations observed:**
  - `food project/kitchenmate.db` (132.7 MB + 7.0 MB WAL)
  - `food project/kitchenmate_backup_pre_mig008.db` (120.7 MB)
  - `food project/kitchenmate_backup_pre_upgrade.db` (20.6 MB)
  - `food project/test_kitchenmate.db`, `test_motion_km.db`, `test_recipes_kitchenmate.db`, `voice_backend/voice_maya.db`
  - Root `test_kitchenmate.db`, `test_motion_km.db`, and `backups/` directory

### P1-SEC-03: Missing Explicit HTTP Block for Sensitive File Paths (MEDIUM)
- **Location:** `server.ts`
- **Issue:** Static mounts serve only `static/` and `public/assets/`, so DB/env files are not currently served by `express.static`, but there is no defense-in-depth middleware denying requests targeting `.env`, `*.db`, `*.db-wal`, `*.db-shm`, `*.sqlite*`, `*.bak`, `/backups/*`, or `.git`.

### P1-SEC-04: Cross-User Ownership Bypass in Internal Voice Bridge `unconsume` Route (HIGH)
- **Location:** `src/voiceBridge.ts` lines 208–221 (`POST /internal/km-bridge/inventory/unconsume`)
- **Issue:** Looks up `store.inventory.find((it) => it.id === itemId)` without verifying `it.session_id === sid`. Even though protected by loopback + internal secret, any request passing an item ID mutates another user's pantry item directly.

### P1-SEC-05: Missing Global Express Error Handler & Production Stack Trace Guard (HIGH)
- **Location:** `server.ts` (before line 3601)
- **Issue:** There is no `(err, req, res, next)` error middleware. Malformed JSON payloads (seen during `QA-07` logs emitting full `SyntaxError` stack traces) or unexpected exceptions fall through to Express's default error handler instead of returning sanitized JSON responses without internal paths or stack traces.

### P1-SEC-06: Console PII Logging in Firebase Client Error Handler (MEDIUM)
- **Location:** `src/client/firebaseClient.ts` lines 66–90 (`handleFirestoreError`)
- **Issue:** Logs `authInfo` including user `email`, `uid`, and `providerInfo` directly to `console.error`. Should omit PII (`email`, raw provider emails) from console output and thrown error strings.

### P1-SEC-07: Missing Session Cookie `SameSite`/Expiry Guard for Revoked or Tampered Auth & Unvalidated Date Calendar Values (MEDIUM)
- **Location:** `server.ts` lines 190–195 (`isValidDateFormat`), `server.ts` lines 444–595 (inventory APIs), `server.ts` lines 241–254 (session middleware)
- **Issue:**
  - `isValidDateFormat` only validates regex `/^\d{4}-\d{2}-\d{2}$/` and accepts impossible calendar dates such as `2026-02-31` or `2026-13-45`.
  - Inventory `PUT /api/inventory/:itemId` does not reject malformed/non-positive `itemId` (`Number(req.params.itemId)` -> `NaN` returns 404 instead of 400).
  - `server.ts` lines 241–254 accept a valid Bearer token only when no `user_*` cookie is present; if a `user_A` cookie is present alongside a valid Bearer token for `user_B`, or an invalid Bearer token is sent alongside a `user_*` cookie, behavior should fail safely without allowing identity confusion.
  - `storage_location` field is missing from `InventoryItem` and inventory APIs despite being expected by pantry CRUD validation.
  - `firestore.rules`: `isBoundedStringList` / `isBoundedMapList` only validate element `[0]` (Firestore rules platform constraint without loops). Rules already enforce default-deny, `isVerifiedOwner(userId)`, `ownerId == request.auth.uid`, `parentUserExists`, immutable `ownerId`/`createdAt`, and `affectedKeys().hasOnly(...)`.

### P1-SEC-08: Real Registered Users Automatically Receive Fake Demo Pantry Items (HIGH — Policy Violation)
- **Location:** `server.ts` line 1559 (`POST /api/auth/session`)
- **Issue:** Calling `store.ensureUserSession(targetSessionId, (sid) => inventoryService.seedDemoPantryItems(sid))` inserts fake starter items (`Fresh Dairy Milk`, `Whole Wheat Bread`, `Country Tomatoes`, `Basmati Rice`, `Toor Dal`) for real Google-authenticated Firebase accounts (`user_<uid>`). Priority 2 Section 7 explicitly prohibits inserting fake pantry items automatically for real registered users.
- **Note:** Keep explicit demo seeding only in test/demo paths or guest preview sessions (or make it strictly opt-in). Wait — check `server.ts` line 269 (guest sessions) and `mayaHttpRouter.ts` / `mayaLiveWs.ts` / `mayaSuperEngine.ts` / `mayaTools.ts` / `voiceBridge.ts` to ensure `user_*` sessions never get auto-seeded with fake pantry items!

### P1-SEC-09: `validateBrowserCsrf` Allows Missing `X-CSRFToken` When `Origin` / `Referer` / `Sec-Fetch-Site` Are Absent (LOW-MEDIUM)
- **Location:** `src/security/csrfAndRateLimit.ts`
- **Issue:** Intentional compatibility for non-browser CLI/test clients, while still blocking mismatched `Origin`/`Referer`/`Sec-Fetch-Site: cross-site` and invalid tokens. Keep compatibility with existing tests, and verify cross-origin and invalid token mutations are strictly rejected.

### P1-SEC-10: Email OTP / Password Reset Endpoints & `EMAIL_WEBHOOK_SECRET` Production Check (LOW)
- **Location:** `server.ts` lines 3368–3380, `src/email/emailService.ts`
- **Status:** `emailService.ts` hashes OTP/reset tokens with per-token random salt + SHA-256, compares via `timingSafeEqual`, enforces 5 max attempts, single-use `consumed_at`, expiration, and atomic invalidation of prior tokens. `EMAIL_WEBHOOK_SECRET` is enforced in production (`401` if missing/invalid). No regressions found; verify auth rate limit applies cleanly (`app.use('/api/auth', authRateLimiter)` already covers `/api/auth/email/*`).

### P1-SEC-11: Missing Dedicated `backups/` Script & SQLite Integrity Verification (MEDIUM)
- **Location:** Root/project scripts
- **Issue:** Backups are ad hoc manual `.db` copies inside `food project/` rather than a verified backup/restore CLI storing backups outside public static directories with `PRAGMA integrity_check` verification and retention policy documentation.

---

## 3. Confirmed Data Integrity & Reliability Problems (Priority 2)

### P2-REL-01: `NotificationScheduler` Hard-Caps Session Discovery at 200 Rows (HIGH)
- **Location:** `src/notifications/NotificationScheduler.ts` lines 120–141 (`getActiveSessionIds`)
- **Issue:** Queries `km_session_state LIMIT 200` and `notification_preferences LIMIT 200`. Any user beyond the first 200 rows is silently skipped and never receives scheduled expiry/low-stock alerts. Also lacks `lastRunAt`, `lastSuccessAt`, `lastError`, `lastProcessedUsers`, and `lastEmittedCount` status tracking.

### P2-REL-02: Silent Database Error Swallowing & Deferred Post-Response Persistence (HIGH)
- **Location:** `src/store.ts` lines 378–412 (`persistSessionToDb`, `loadSessionFromDb`), `server.ts` lines 291–297 (`res.on('finish')`)
- **Issue:**
  - `persistSessionToDb` catches and silently swallows all DB exceptions (including `SQLITE_BUSY` / disk full / constraint errors), returning `void` with zero logging or error propagation.
  - `server.ts` persists session state inside `res.on('finish')` *after* sending HTTP `200`/`201`, so write failures happen silently after the client believes the write succeeded.
  - `sqliteClient.ts` lacks `SQLITE_BUSY` retry wrapper, `close()` method for graceful shutdown, and startup integrity check helper.

### P2-REL-03: No Graceful Shutdown Handler in `server.ts` (MEDIUM)
- **Location:** `server.ts` lines 3609–3634
- **Issue:** `server.ts` does not register `SIGINT`/`SIGTERM` handlers to stop `notificationScheduler`, stop `emailQueue`, close `httpServer`, stop the Python voice backend, and close SQLite (`PRAGMA wal_checkpoint(PASSIVE)` + `db.close()`).

### P2-REL-04: Timezone Inconsistencies Across Expiry & Low-Stock Dedupe Keys (MEDIUM)
- **Location:** `src/services/inventoryService.ts` lines 153, 458; `src/services/replenishmentService.ts` lines 471, 555
- **Issue:** `calculateExpiryStatus` uses server local midnight (`new Date(); setHours(0,0,0,0)`), `inventoryService` low-stock dedupe uses `todayDateStr(0)` (server local TZ), and `replenishmentService` uses `new Date().toISOString().slice(0, 10)` (UTC), whereas `NotificationScheduler` uses `prefs.preferred_timezone` (default `Asia/Kolkata`). Near midnight IST (UTC+5:30), this can cause day-boundary drift and duplicate or misaligned alerts.

### P2-REL-05: Firestore/SQLite Sync Overwrites Local State Without Retry or Conflict Guards (HIGH)
- **Location:** `src/client/firebaseClient.ts` (`syncServerToFirestore`, `hydrateFromRemoteSnapshot`), `server.ts` (`POST /api/cloud/hydrate`)
- **Issue:**
  - Authoritative ownership per data domain is not explicitly enforced during hydration: `POST /api/cloud/hydrate` unconditionally replaces local `inventory`, `shoppingList`, and `productPurchases` with the incoming cloud payload even if local SQLite has newer uncommitted changes or a sync previously failed.
  - Failed cloud syncs do not retry with bounded exponential backoff or preserve a dirty flag for retry on reconnect.
  - Duplicate/loop guard between `scheduleCloudSync` and `onSnapshot -> scheduleRemoteHydrate` relies only on an in-memory `isHydrating`/`syncing` flag and short timeouts.

### P2-REL-06: Expiry Date Updates Should Mark Old Pending/Unread Alerts Superseded & `storage_location` Support (MEDIUM)
- **Location:** `src/services/inventoryService.ts`, `src/store.ts`, `server.ts`
- **Issue:**
  - Changing an item's `expiry_date` cancels pending delivery jobs, which is good, but does not mark earlier unread expiry notifications for that product/old date as `metadata.superseded = true`.
  - `InventoryItem` lacks an optional validated `storage_location` field (e.g., Fridge, Freezer, Pantry, Counter).

### P2-REL-07: Non-Atomic `res.on('finish')` & Duplicate Submission Protection on `POST /api/inventory` (LOW-MEDIUM)
- **Location:** `server.ts` lines 444–510
- **Issue:** Manual `POST /api/inventory` lacks optional idempotency key / duplicate submission guard (`client_request_id` / `idempotency_key`), unlike `smartScannerService.confirmScannedProducts`.

### P2-REL-08: Uncommitted `server.ts` & `dist/` Build Parity + Backup Hygiene
- **Location:** `food project/`
- **Note:** All modifications must stay local (no git commits/pushes per `.agents/rules/project-rules.md`). Existing user databases must never be deleted or reset.

---

## 4. Files Requiring Modification / Creation

**New files:**
- `src/security/envValidator.ts` — Safe startup environment validator (production fail-fast, secret redaction, no secret logging).
- `scripts/backup_sqlite.mjs` — Safe SQLite backup + `PRAGMA integrity_check` + restore CLI storing backups outside public static directories.
- `tests/priority_1_2_hardening.test.ts` — Security, persistence, restart, sync, notification, and scheduler scalability tests.
- `reports/priority_1_2_final_report.md` — Final verification report with exact statuses and evidence.

**Modified files:**
- `.gitignore`, `.dockerignore`, `.env.example`
- `src/db/sqliteClient.ts` — `SQLITE_BUSY` retry helper, `close()` with WAL checkpoint, `checkIntegrity()`, explicit foreign key verification.
- `src/store.ts` — `storage_location` optional field, structured error logging & return boolean in `persistSessionToDb` / `loadSessionFromDb`, idempotency tracking helper.
- `src/security/sessionAuth.ts` — Safe handling for production `SECRET_KEY` enforcement.
- `src/voiceBridge.ts` — Fix `unconsume` cross-user ownership check + skip auto-seeding demo items for `user_*` sessions.
- `src/services/inventoryService.ts` — Timezone-aware date/expiry helper (`Asia/Kolkata` default respecting user preferences), `storage_location`, `supersedeExpiryNotifications` on expiry date change, skip demo seeding for `user_*` sessions.
- `src/services/replenishmentService.ts` — Timezone-aware dedupe keys respecting user timezone.
- `src/notifications/NotificationHistoryService.ts` — Add `supersedeEntityExpiryNotifications`.
- `src/notifications/NotificationScheduler.ts` — Paginated batched user iteration (removing 200-row hard cap), execution metrics (`lastRunAt`, `lastSuccessAt`, `lastError`, `lastUsersSwept`, `lastEmittedCount`), overlapping/duplicate run guard, transient DB error recovery.
- `src/client/firebaseClient.ts` (+ rebuild `static/js/firebase-client.bundle.js`) — Remove PII console logging, add sync status/dirty queue, exponential backoff retry on failed sync, deterministic conflict/timestamp handling, offline/online listeners, loop prevention.
- `server.ts` — Env validation at startup, HTTP block for sensitive paths, strict Bearer/cookie identity conflict guard, remove auto demo seeding for real `user_*` accounts, real calendar date validation, `itemId` validation on `PUT /api/inventory/:itemId`, `storage_location` + optional `idempotency_key`, synchronous `persistSessionToDb` on critical mutations before response, safe conflict-aware `/api/cloud/hydrate`, scheduler health info in `/health` (safe non-sensitive fields), global Express error handler (no stack traces/paths/DB errors in responses), graceful shutdown (`SIGINT`/`SIGTERM`).
- `package.json` — Add `backup:db`, `restore:db`, and include `tests/priority_1_2_hardening.test.ts` in `npm test`.
- `docs/BACKUP_AND_SECURITY.md` — Concise backup retention policy, secret rotation guide, and deployment checklist.

---

## 5. Potential Regression Risks

- Removing `seedDemoPantryItems` from `POST /api/auth/session` could affect any test expecting starter items on a newly created `user_*` account (verified earlier: existing tests explicitly call `inventoryService.addItem(...)` or use guest sessions; we will verify all 67 existing tests after the change).
- Adding a global Express error handler must return HTTP `400` for `SyntaxError` JSON parse errors (same as Express default so `QA-07` continues to pass).
- `validateEnv()` must fail fast when `NODE_ENV=production` and `SECRET_KEY` is missing or weak, while allowing `KM_NO_LISTEN=1` tests and local dev to boot cleanly with clear warnings.
- Deterministic conflict resolution in `/api/cloud/hydrate` must not break `SEC-07` or `QA-07` cloud hydration tests (preserve existing payload format and allow `clientUpdatedAt`/newer-wins merge safely).
- All edits to `src/voice/mayaHttpRouter.ts`, `src/voice/mayaLiveWs.ts`, `src/voice/mayaSuperEngine.ts`, and `src/voice/mayaTools.ts` should be minimal (only preventing fake demo seeding for `user_*` sessions if present).
