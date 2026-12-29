# Kitchen Mate — AI Repository Health Audit (`KM-AI-001`)

**Date:** 2026-12-25
**Task ID:** `KM-AI-001` (P0)
**Branch:** `ai/health-audit` (branched from `vercel-deploy` @ `9995f58`)
**Scope:** Read-only repository health audit covering entry points, auth/security, SQLite/Firebase persistence, Maya AI & voice privacy, core user flows, routes/contracts, accessibility, UX, tests, and CI/build reproducibility.
**Application source edits:** None (report only, per `KM-AI-001`).

> **Note on PII & Secrets:** No credentials, `.env` values, tokens, emails, UIDs, or real user records are included in this report.

---

## Executive Summary

Kitchen Mate v2 has a working, tested core (`tsc --noEmit`, `eslint firestore.rules`, `npm run build`, and **92/92** automated tests pass on Node `v24.14.1`). However, before new feature work or public deployment, **1 Critical**, **5 High**, **8 Medium**, and **5 Low** findings should be addressed — led by:

1. **Unbounded `notification_events` database growth** (`1,029,701` rows / `537.34 MB` observed on the local dev DB, growing rapidly during runtime).
2. **Pre-session guest creation enabling rate-limit bypass & SQLite flooding** (`server.ts` + `src/security/csrfAndRateLimit.ts`).
3. **Unenforced Voice Privacy Mode & stale `/api/maya/transcribe` contract** (`README.md` vs `src/voice/mayaHttpRouter.ts`).
4. **Deployment mismatch** (`vercel-deploy` / empty `vercel.json` vs stateful SQLite + WebSocket + background schedulers).
5. **Synchronous event-loop spin-wait on `SQLITE_BUSY`** (`src/db/sqliteClient.ts`).

---

## Baseline Verification Results

Executed in `food project/` on Windows (`Node v24.14.1`):

| Command | Result | Details |
| --- | --- | --- |
| `npm run lint` (`tsc --noEmit`) | PASS (exit `0`) | 0 errors (`tsconfig.json` has `"strict": false`) |
| `npm run lint:rules` (`eslint firestore.rules`) | PASS (exit `0`) | 0 errors |
| `npm run build` (`bundle:firebase && tsc`) | PASS (exit `0`) | `static/js/firebase-client.bundle.js` (`671.4kb`) |
| `npm test` (15 suites, `KM_NO_LISTEN=1`) | PASS (exit `0`) | **92 / 92 passed**, 0 failed, 0 cancelled, 0 skipped (`9941.20ms`) |
| `npm ci` | NOT RUN (skipped) | Existing `node_modules` left intact during read-only audit; CI workflow on PR #1 (`ai/automation-bootstrap`) executes `npm ci` on `ubuntu-latest` with Node 24 |
| Live browser / visual audit | BLOCKED (environment) | Chrome remote debugging (`DevToolsActivePort`) is disabled locally |

Note: `node:sqlite` emits `ExperimentalWarning: SQLite is an experimental feature` on Node `v24.14.1`.

---

## Entry Point & Architecture Trace

- **Primary Node entry:** `server.ts` (4,100 lines, Express 5 + Nunjucks SSR + SSE `/api/events` + `ws` proxy via `src/voiceBridge.ts`). Builds to `dist/server.js` via `npm run build`.
- **Root launcher (outside this git repo):** parent `app.py` starts `dist/server.js` (or `tsx server.ts`), optionally spawning Ollama, Mailpit, and the external local OmniVoice API server.
- **Persistence:** `src/db/sqliteClient.ts` (`node:sqlite`, WAL mode, `PRAGMA foreign_keys = ON`, migrations `001`–`009` in `src/db/migrations/`), paired with in-memory `store.ts` and client-side Firebase Auth/Firestore sync (`src/client/firebaseClient.ts` → `static/js/firebase-client.bundle.js`).
- **Voice & AI:** Hybrid AI layer (`src/ai/providers/providerManager.ts`: Gemini → Ollama → deterministic fallback) and native Maya router (`src/voice/mayaHttpRouter.ts`, mounted via `src/voiceBridge.ts`), alongside preserved legacy Python `voice_backend/`.
- **CI workflow:** No `.github/workflows/` exists on `vercel-deploy` or `main` yet; `.github/workflows/kitchenmate-ci.yml` exists on open PR #1 (`origin/ai/automation-bootstrap`).

---

## Prioritized Findings

### Critical

#### `KM-AUD-001` — Unbounded `notification_events` database bloat (Critical)
- **Affected files:** `src/notifications/NotificationEventService.ts`, `src/notifications/NotificationScheduler.ts`
- **Evidence:** Local `kitchenmate.db` measured read-only:
  - Total DB size: **`537.34 MB`** (`notification_events` alone holds **`1,029,701` rows**, up from `837,526` rows / `437.43 MB` the prior day — ~100 MB growth in ~24h).
  - `NotificationScheduler.start()` sweeps every session in `km_session_state` and `notification_preferences` every 60s (including abandoned `guest_*` and leftover test sessions).
  - When `notificationHistoryService.tryCreateNotification()` suppresses a duplicate alert (`return null`), `NotificationEventService.emitEvent()` still unconditionally calls `this.recordEventLog(...)`, inserting a new row into `notification_events` every minute with no deduplication or retention pruning.
- **User impact:** Unbounded disk consumption, progressively slower scheduler passes and backups, and eventual SQLite/disk exhaustion in long-running deployments.
- **Minimal proposed fix (approval recommended before mutating existing data):**
  1. Do not insert repeated duplicate-suppression rows into `notification_events` on every scheduler tick (log only emitted/state-changing events, or upsert/aggregate per `(session_id, dedupe_key, date)`).
  2. Filter expired/revoked `guest_*` sessions out of `NotificationScheduler.iterateActiveSessionBatches()`.
  3. Add bounded retention pruning (e.g., delete `notification_events` older than 14–30 days), and provide an explicit maintenance command to purge historical duplicate rows and `VACUUM`.

---

### High

#### `KM-AUD-002` — Rate-limit bypass & guest-session DB flooding via pre-session middleware (High)
- **Affected files:** `server.ts` (session middleware ~lines 251–356), `src/security/csrfAndRateLimit.ts` (~lines 31–34), `src/store.ts` (`ensureUserSession`)
- **Evidence:**
  - `createRateLimiter` keys buckets by `req.kmSessionId || req.ip`.
  - Session middleware runs **before** `app.use('/api', apiRateLimiter)` and `app.use('/api/auth', authRateLimiter)`.
  - Any request without a `km_session_id` cookie mints a fresh random `guest_<hex>` session, inserts into `km_sessions`, seeds demo pantry items, and persists to `km_session_state`.
  - Consequently, an unauthenticated client omitting cookies receives a fresh rate-limit bucket on every request (bypassing `api`, `auth`, `ai`, and `scan` limits) and floods SQLite with guest rows (which also amplifies `KM-AUD-001`).
- **User impact:** Denial-of-service / storage exhaustion risk; email OTP and password-reset endpoints (`POST /api/auth/email/otp/send`, `POST /api/auth/email/password-reset/request`) rely only on the session-scoped `authRateLimiter`.
- **Minimal proposed fix:** Mount IP-keyed rate limiters before session creation (with dedicated tight IP limits on `/api/auth/email/*` and `/api/auth/*`), and defer SQLite persistence of brand-new guest sessions until the first mutation or explicit auth.

#### `KM-AUD-003` — Voice Privacy Mode is not enforced on `/api/voice/transcribe` (High)
- **Affected files:** `src/voice/mayaHttpRouter.ts` (`POST /api/voice/transcribe`, ~lines 321–360), `README.md` (~line 55)
- **Evidence:**
  - `README.md` states: *"Toggling Voice Privacy Mode inside Maya Settings guarantees zero audio or prompt uploads leave the device (`403` enforced on `/api/maya/transcribe`)."*
  - Search across `server.ts`, `src/`, `static/js/`, and `templates/` shows `/api/maya/transcribe` does not exist; the active endpoint is `POST /api/voice/transcribe`, which never checks `memoryService.getAiPreferences(sid).privacy_mode` and never returns `403`.
  - `privacy_mode` is currently wired only in `server.ts` (`/api/ai/health`) and `src/ai/providers/providerManager.ts`.
- **User impact:** Users enabling Privacy Mode may still have audio uploaded/forwarded to cloud Gemini transcription (`transcribeMayaAudio`) contrary to documented privacy guarantees.
- **Minimal proposed fix:** Read `privacy_mode` inside `/api/voice/transcribe` (and `/api/voice/vision`), return HTTP `403` when enabled unless local-only processing is used, expose the toggle in Maya settings UI, and update `README.md` to reference `/api/voice/transcribe`.

#### `KM-AUD-004` — Hosting/deployment mismatch between `vercel-deploy` and stateful runtime (High)
- **Affected files:** `vercel.json`, `Dockerfile`, `server.ts`, `src/db/sqliteClient.ts`
- **Evidence:**
  - `vercel.json` currently contains only `{"$schema": "https://openapi.vercel.sh/vercel.json"}` (previous `includeFiles` configuration was removed in `73ecdde`).
  - `server.ts` disables `httpServer.listen`, WebSocket proxy (`ws`), `notificationScheduler`, and `emailQueue` when `process.env.VERCEL` is set, and `sqliteClient.ts` falls back to ephemeral `/tmp/kitchenmate.db`.
- **User impact:** Deploying to Vercel serverless drops persistent SQLite state, scheduled expiry notifications, email retries, and WebSocket voice streaming.
- **Minimal proposed fix:** Document and commit to a single deployment target: a persistent Node/Docker host (with mounted volume for `DATABASE_PATH`) for the current architecture, or explicitly plan managed database/queue/realtime replacements before targeting Vercel serverless.

#### `KM-AUD-005` — Synchronous busy-wait spin loop on `SQLITE_BUSY` blocks the event loop (High)
- **Affected file:** `src/db/sqliteClient.ts` (~lines 142–167)
- **Evidence:** `runWithBusyRetry()` executes `while (Date.now() < end) { }` synchronously for `25 * attempt + rand(0..20)` ms across up to 3 retries.
- **User impact:** Under concurrent writes (e.g., scheduler pass overlapping user API calls), the entire Node.js event loop stalls — freezing HTTP responses, SSE streams, and WebSocket audio frames.
- **Minimal proposed fix:** Remove the synchronous spin loop and rely on SQLite's native `PRAGMA busy_timeout = 5000` (already set on connection open), or move write retries to async backoff on critical paths.

#### `KM-AUD-006` — `POST /api/voice/action-confirm` bypasses server-side pending confirmation validation (High)
- **Affected file:** `src/voice/mayaHttpRouter.ts` (`POST /api/voice/action-confirm`, ~lines 494–518)
- **Evidence:** When `action === 'confirm_delete'` and `choice === 'yes'`, the route invokes `executeMayaTool('remove_inventory_item', { name: itemName, confirm: true }, sid)` directly without checking that a matching server-issued pending confirmation exists in session state.
- **User impact:** Weakens the confirmation safety barrier for destructive inventory deletions (unlike workflow confirmations verified in `SEC-03`).
- **Minimal proposed fix:** Require and atomically consume a matching pending confirmation record (`getSessionPendingConfirmation(sid)`) before passing `confirm: true` to `remove_inventory_item`, rejecting unmatched/replayed calls with `400`/`409`.

---

### Medium

#### `KM-AUD-007` — Trusting `X-Forwarded-Host` / `X-Forwarded-Proto` for OAuth redirect URI fallback (Medium)
- **Affected files:** `server.ts` (`getRequestOrigin`, ~lines 3219–3225), `src/notifications/GmailOAuthService.ts` (`resolveRedirectUri`)
- **Evidence:** When `GOOGLE_OAUTH_REDIRECT_URI` is unset, `resolveRedirectUri()` constructs the redirect URI from `X-Forwarded-Host` and `X-Forwarded-Proto`.
- **User impact:** Safe only if a reverse proxy strictly overwrites forwarded headers; if exposed directly or misconfigured, attackers can poison the generated OAuth `redirect_uri` / post-callback redirect base.
- **Minimal proposed fix:** Require explicit `GOOGLE_OAUTH_REDIRECT_URI` in production (`envValidator.ts` warning/error) and keep an origin allowlist for local development.

#### `KM-AUD-008` — CSRF check allows header-less cookie-authenticated mutations (Medium)
- **Affected file:** `src/security/csrfAndRateLimit.ts` (`validateBrowserCsrf`, ~lines 118–157)
- **Evidence:** Cookie-authenticated `POST`/`PUT`/`PATCH`/`DELETE` requests lacking `X-CSRFToken` are allowed through when `Origin`, `Referer`, and `Sec-Fetch-Site` are all absent.
- **User impact:** Preserves compatibility with non-browser CLI callers/legacy tests, but weakens defense-in-depth compared to strict CSRF token enforcement.
- **Minimal proposed fix:** Enforce `X-CSRFToken` unconditionally in production (`NODE_ENV=production`) for cookie-authenticated mutations while keeping the test/Bearer exceptions explicit.

#### `KM-AUD-009` — Production `Dockerfile` Node version disagrees with `package.json` and CI (Medium)
- **Affected files:** `Dockerfile` (`FROM node:22-bookworm-slim`), `package.json` (`"engines": { "node": "24.x" }`), PR #1 `.github/workflows/kitchenmate-ci.yml` (`node-version: 24`)
- **Evidence:** Container builds run Node 22 while local dev, `package.json`, and CI specify Node 24 (`node:sqlite` behavior evolves between 22 and 24).
- **User impact:** Subtle runtime/SQLite discrepancies between CI/local dev and Docker deployments.
- **Minimal proposed fix:** Update `Dockerfile` to `node:24-bookworm-slim` (matching `package.json` and CI).

#### `KM-AUD-010` — `POST /api/ai/select-model` is a silent no-op (Medium)
- **Affected file:** `src/voice/mayaHttpRouter.ts` (~lines 687–695)
- **Evidence:** Returns `{ status: 'ok', success: true, active_model: modelName }` for any supplied string without persisting or changing the active model.
- **User impact:** UI/API callers receive false confirmation that the AI model switched.
- **Minimal proposed fix:** Persist validated model selection per session (or return `501` if runtime model switching is unsupported).

#### `KM-AUD-011` — Runtime Tailwind Play CDN, `unsafe-inline` CSP, and heavy global asset loading (Medium)
- **Affected files:** `templates/base.html` (~lines 15, 540–579), `server.ts` (CSP header ~line 185)
- **Evidence:** Loads `https://cdn.tailwindcss.com` (runtime browser CSS compiler), 12 stylesheets, Three.js `r128`, WebGL background stage, and ~20 scripts (including `maya_voice.js`, `scan.js`, `cart.js`, `spatial_3d.js`, and 671 KB `firebase-client.bundle.js`) on every route; CSP allows `script-src 'unsafe-inline'`.
- **User impact:** Slower first load/LCP, larger attack surface for any XSS regression, and inability to tighten CSP.
- **Minimal proposed fix:** Replace Play CDN with a compiled Tailwind CSS build step and lazy-load route-specific JS modules (`scan.js`, `cart.js`, `spatial_3d.js`) only on pages that use them.

#### `KM-AUD-012` — Heavy `innerHTML` usage across frontend JS (Medium)
- **Affected files:** `static/js/notifications.js` (17 occurrences), `static/js/app.js` (16), `static/js/scan.js` (14), `static/js/visualizations.js` (9), `static/js/product_lookup.js` (9), `static/js/jarvis_orb.js` (7)
- **Evidence:** Template strings assembled directly into `innerHTML` (some escaped via `escapeHtml`, e.g., `notifications.js`, but not structurally enforced).
- **User impact:** High XSS regression risk when displaying AI outputs, scanned product labels, or user notes — compounded by `script-src 'unsafe-inline'`.
- **Minimal proposed fix:** Prefer `textContent`/DOM node builders for dynamic text and standardize on a single audited `escapeHtml` helper with regression tests for AI/OCR payloads.

#### `KM-AUD-013` — Local DB migration version drift (`v10` applied, `src/` only has `001`–`009`) (Medium)
- **Affected files:** `src/db/sqliteClient.ts`, `src/db/migrations/` (local `kitchenmate.db` `schema_migrations` table)
- **Evidence:** Read-only check on local `kitchenmate.db` shows `migrations: { v: 10, c: 10 }` (`010_ecosystem_core`), while tracked `src/db/migrations/` ends at `009_gmail_api_oauth.ts`.
- **User impact:** Local dev database schema is ahead of source control; clean checkouts cannot reproduce migration `10`, and rollbacks/restores risk mismatch.
- **Minimal proposed fix:** Decide whether to discard the unmerged local experiment (after backing up) or commit `010_ecosystem_core` cleanly on a dedicated feature branch.

#### `KM-AUD-014` — TypeScript `strict: false` and missing `main`/`vercel-deploy` CI workflow (Medium)
- **Affected files:** `tsconfig.json` (`"strict": false`), missing `.github/workflows/` on `vercel-deploy` and `main`
- **Evidence:** Type checking runs without `strictNullChecks` or `noImplicitAny`; PR #1 (`ai/automation-bootstrap`) adds `.github/workflows/kitchenmate-ci.yml`, but it is not yet active on `main` or `vercel-deploy`.
- **User impact:** Null/undefined contract bugs can slip into ~70k lines of server/client code without automated PR checks.
- **Minimal proposed fix:** Merge PR #1 (or align workflow base branches), then enable `strictNullChecks` incrementally per module.

---

### Low

#### `KM-AUD-015` — Build/dev/type packages placed in `dependencies` instead of `devDependencies` (Low)
- **Affected file:** `package.json`
- **Evidence:** `@types/*`, `typescript`, `eslint`, `esbuild`, `tsx`, and `@firebase/eslint-plugin-security-rules` are all listed under `"dependencies"`.
- **User impact:** Bloated production Docker image size and install time.
- **Minimal proposed fix:** Move build/test/type/lint tools to `devDependencies` (keeping `tsx` only if needed at runtime).

#### `KM-AUD-016` — Minor accessibility gaps (`assistant.html` clickable `<div>`, no skip link) (Low)
- **Affected files:** `templates/assistant.html` (line 65), `templates/base.html`
- **Evidence:** `#assistantCharacterAvatar` is a `<div onclick="...">` without `role="button"`, `tabindex="0"`, or `Enter`/`Space` key handler; `base.html` lacks a "Skip to main content" link targeting `#kmMainContent`. (Positive: `prefers-reduced-motion` is respected across 7 CSS files, `<main>`, `<nav aria-label>`, and modal `role="dialog"` are present.)
- **User impact:** Keyboard-only and screen-reader users cannot activate the assistant avatar or bypass the sidebar navigation quickly.
- **Minimal proposed fix:** Convert `#assistantCharacterAvatar` to a `<button type="button">` and add a visually-hidden skip link at the top of `<body>`.

#### `KM-AUD-017` — Redirect routes drop contextual parameters (`/recipe/:recipeId`, `/scan`) (Low)
- **Affected file:** `server.ts` (~lines 398–404)
- **Evidence:** `GET /recipe/:recipeId` redirects to `/food-rescue` without passing `:recipeId`; `GET /scan` redirects to `/kitchen` without opening the scan modal.
- **User impact:** Deep links to specific recipes or scanning lose context.
- **Minimal proposed fix:** Pass query hints (e.g., `/food-rescue?recipe=<id>`, `/kitchen?scan=1`) and handle them on load.

#### `KM-AUD-018` — Offline service worker caches no assets (Low)
- **Affected file:** `static/sw.js`
- **Evidence:** Handles only Web Push events (`push`, `notificationclick`); no `fetch` handler or app-shell cache.
- **User impact:** Offline browsing fails to load static shell assets even though the app emphasizes offline usability.
- **Minimal proposed fix:** Add a versioned cache for core shell CSS/JS/icons (excluding `/api/*` and authenticated HTML) with clear cache busting.

#### `KM-AUD-019` — Outdated docs, stale report, and test isolation hygiene (Low)
- **Affected files:** `README.md`, `tests/maya_kitchen.test.ts` (and untracked/local clutter: orphan `routes/__pycache__`, `services/__pycache__`, old `test_*.db` copies outside git)
- **Evidence:** `README.md` omits Gmail API OAuth2, email/Mailpit infrastructure, and references `/api/maya/transcribe` (should be `/api/voice/transcribe`); `tests/maya_kitchen.test.ts` does not explicitly set `KM_NO_LISTEN=1` (safe today since it runs inside `vm`, fragile if extended); `firestore.rules` array helpers (`isBoundedStringList`/`isBoundedMapList`) validate only element `[0]` (Firestore Rules language constraint).
- **User impact:** Onboarding confusion and potential drift between documentation and runtime behavior.
- **Minimal proposed fix:** Update `README.md`, set `KM_NO_LISTEN = '1'` in `tests/maya_kitchen.test.ts`, and document Firestore list-validation bounds.

---

## Proposed Next Tasks (Awaiting Human Approval)

Per `.ai/TASK.md` queue protocol, no follow-up code edits have been started. Recommended next tasks:

1. **`KM-AI-002` (P0):** Fix `KM-AUD-001` (`notification_events` duplicate-suppression logging, expired-guest filtering, retention pruning + opt-in DB vacuum script).
2. **`KM-AI-003` (P0):** Fix `KM-AUD-002` & `KM-AUD-006` (pre-session IP rate limiters, deferred guest persistence, server-verified `confirm_delete` pending confirmation).
3. **`KM-AI-004` (P1):** Fix `KM-AUD-003` & `KM-AUD-005` (enforce `privacy_mode` on `/api/voice/transcribe` & `/api/voice/vision`, remove `sqliteClient.ts` busy-wait spin loop).
4. **`KM-AI-005` (P1):** Align `Dockerfile` (`node:24`), `package.json` (`devDependencies`), `README.md`, and merge/reconcile PR #1 (`ai/automation-bootstrap`) with `vercel-deploy` and `main`.

## Remaining Risks & Limitations

- Local `.env` values were not printed or audited for entropy/rotation history; rotate any prior keys manually before production deployment per `docs/BACKUP_AND_SECURITY.md`.
- Visual/browser E2E audit (keyboard focus order, contrast, mobile layout, live authenticated flows) could not be executed because Chrome remote debugging (`DevToolsActivePort`) is disabled locally.
- `.ai/STATUS.md` and `.ai/TASK.md` live on open PR #1 (`origin/ai/automation-bootstrap`), not on `vercel-deploy`, so they were not modified on this branch to avoid cross-branch conflicts.
