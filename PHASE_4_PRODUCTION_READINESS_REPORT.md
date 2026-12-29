# Kitchen Mate — Phase 4 Production Readiness & Deployment Preparation Report

- **Date:** 2026-12-29
- **Branch:** `qa/full-app-audit` (starting commit: `da70711`)
- **Active Notification Mode:** Option B (`browser_popup_only`)
- **Pre-existing local diff preserved untouched:** `scripts/launcher.py`
- **Strict Restrictions Honored:** No branch merge, no GitHub push, no Vercel deploy, no feature removal, no edits to `scripts/launcher.py`, zero secrets exposed, zero paid external API calls.

---

## Executive Verdict

**Honest Production-Readiness Verdict:**
- **Self-Hosted / Persistent VPS / Container Hosting (Node 24 + Disk Volume SQLite):** **`CONDITIONAL GO`** (core app, persistence across restarts, exact-time reminder engine, security guards, mobile/desktop Chrome UI, and deterministic EN/TA/Tanglish Maya AI are all `PASS`; live cloud LLM/voice remain `BLOCKED` on credentials/services).
- **Vercel Serverless Cloud Production (Current Codebase):** **`NO-GO` (until PostgreSQL adapter is implemented)** — `src/db/sqliteClient.ts` resolves to ephemeral `/tmp/kitchenmate.db` on Vercel, `expiryReminderService.start()` is skipped when `process.env.VERCEL` is set, and closed-tab Web Push is intentionally absent under Option B.

---

## 1. Phase 4 Companion Deliverables

- [PRODUCTION_ENVIRONMENT_CHECKLIST.md](file:///d:/Final%20Year%20project%201/food%20project/PRODUCTION_ENVIRONMENT_CHECKLIST.md) — Exact env var inventory (zero secret values), required vs optional, inactive Option B legacy vars, security pre-flight checklist.
- [DATABASE_MIGRATION_PLAN.md](file:///d:/Final%20Year%20project%201/food%20project/DATABASE_MIGRATION_PLAN.md) — Storage inventory, why client-side Firestore cannot be sole server DB today, recommended Managed PostgreSQL schema + `FOR UPDATE SKIP LOCKED` claim upgrade, phased zero-split-brain migration, backup/recovery.
- [DEPLOYMENT_AND_ROLLBACK_PLAN.md](file:///d:/Final%20Year%20project%201/food%20project/DEPLOYMENT_AND_ROLLBACK_PLAN.md) — Hosting decision gate, build/runtime spec, preview-first promotion workflow, post-deploy smoke checklist, Vercel & persistent-host rollback procedures.

---

## 2. Production Architecture Audit Matrix

| Area | Check | Status | Evidence & Notes |
|---|---|---|---|
| **Database** | Local / VPS persistent SQLite restart survival | **PASS** | `run_phase4_persistence_test.mjs`: product, scheduled/completed reminders, preferences, delivery history & idempotency survived full process kill + restart (`integrity=ok`, `migrations=10`). |
| **Database** | Vercel serverless persistence (`/tmp/kitchenmate.db`) | **FAIL** | Confirmed in `src/db/sqliteClient.ts:38` and simulated fresh cold-start test (`freshDbReminders=0`). Ephemeral across cold starts and unshared across instances. |
| **Database** | Cloud PostgreSQL (`DATABASE_URL`) adapter | **NOT TESTED** | Not yet implemented; `envValidator.ts` now emits honest `database_url_unwired` warning if `DATABASE_URL` is set. Plan documented in `DATABASE_MIGRATION_PLAN.md`. |
| **Database** | Firestore security rules lint | **PASS** | `npm run lint:rules` (`eslint firestore.rules`) exited `0`. Client Firestore mirrors verified Google users only; does not cover reminders, sessions, or guests. |
| **Maya AI** | Fallback chain (Gemini -> Ollama -> Deterministic) | **PASS** | `providerManager.ts`: bounded retries (max 1 retry, skips `429`/missing-key), 60s circuit breaker (immediate on `429`), 15s timeout in `geminiProvider.ts`. |
| **Maya AI** | Secret redaction in AI output | **PASS** | `promptGuard.ts` (`sanitizeAiOutputText`) strips `AIza...`, `gsk_...`, `sk-...`. |
| **Maya AI** | Live Gemini API call | **BLOCKED** | `GEMINI_API_KEY` is empty in local `.env`; no paid API calls authorized in Phase 4. |
| **Maya AI** | Groq provider integration | **FAIL** | `GROQ_API_KEY` exists (empty) in local `.env` and was requested for inspection, **but zero Groq provider code exists in `src/`**. `envValidator.ts` now warns explicitly if set. |
| **Maya AI** | Live Ollama (`127.0.0.1:11434`) & OmniVoice (`3900`) | **BLOCKED** | Local services offline (`HTTP 000`). Deterministic EN/TA/Tanglish & browser Web Speech fallback verified `PASS`. |
| **Maya AI** | EN / Tamil / Tanglish confirmation gate & missing-product honesty | **PASS** | Phase 3 Chrome/HTTP verification re-run `18/18 PASS` (`REMINDER_PROPOSED`, zero silent writes, honest missing-product reply). |
| **Notifications** | Exact-time scheduling (`Asia/Kolkata`, DST-safe) & atomic claim | **PASS** | `REM-01..08` + Phase 3 concurrent claim test (`claimA=1, claimB=0`) + Phase 4 restart idempotency (`claimedAfterRestart=0`). |
| **Notifications** | Browser permission states (`granted` / `denied` / `unsupported`) | **PASS** | Re-verified in real Chrome (`BUG-P3-001` fix preserved). |
| **Notifications** | Closed-tab background Web Push on Vercel | **BLOCKED** | Intentionally removed under Option B (`a47547d`); `expiryReminderService.start()` skips polling on `VERCEL`; `vercel.json` has no `schedules`. |
| **Notifications** | Physical Android/Windows OS tray banner | **BLOCKED** | Requires real user device verification after approved deploy. |
| **Security** | Production `SECRET_KEY` fail-closed enforcement (`>= 32` chars) | **PASS** | Fixed mismatch in `sessionAuth.ts` (previously `>= 16`). Verified live: `NODE_ENV=production` + weak secret exited `1`. |
| **Security** | Cookie flags (`HttpOnly`, `Secure`, `SameSite`, `Partitioned`) | **PASS** | Inspected in `server.ts:298,1601,1647`: `httpOnly: true`, `secure: prodSecure`, `sameSite: isCrossSiteCookie ? 'none' : 'lax'`, `partitioned: isCrossSiteCookie`. Note: `SameSite=None` on HTTPS is paired with `validateBrowserCsrf` (`Sec-Fetch-Site`, `Origin`, `Referer`, HMAC `X-CSRFToken`). |
| **Security** | Sensitive paths, CSRF, XSS, SQLi, session isolation | **PASS** | HTTP E2E `58/58 PASS` (`/.env`, `/.git/config`, `/kitchenmate.db`, `/cookies.txt` -> `404`; cross-origin CSRF -> `403`; SQLi safe) + real Chrome XSS `alertFired=false`. |
| **Deployment** | `vercel.json`, `package.json` (`engines.node: 24.x`), `.vercelignore` | **PASS** | Cleanly inspected. `.vercelignore` excludes `.env*`, `*.db*`, `backups`, `tests`, `docs`, `reports`, `voice_backend`, `cookies.txt`, `*.log`. |
| **Deployment** | Automated backup/restore tool (`scripts/backup_sqlite.mjs`) | **PASS** | `VACUUM INTO` + `PRAGMA integrity_check` + SHA-256 manifest + safety pre-restore snapshot (`P2-PERSIST-01 & P2-BACKUP-01`). |

---

## 3. Code Changes Made in Phase 4 (Surgical Hardening Only)

1. [src/security/envValidator.ts](file:///d:/Final%20Year%20project%201/food%20project/src/security/envValidator.ts)
   - Added `database_mode` (`memory` | `sqlite_local` | `sqlite_ephemeral_vercel` | `database_url_unwired`), `persistent_db_configured`, `notification_mode: 'browser_popup_only'`, and `groq_key_present_unwired` to `SafeStartupSummary` (zero secret values ever exposed).
   - Added explicit startup warnings for `VERCEL` ephemeral `/tmp/kitchenmate.db`, unwired `DATABASE_URL`, and unwired `GROQ_API_KEY`.
2. [src/security/sessionAuth.ts](file:///d:/Final%20Year%20project%201/food%20project/src/security/sessionAuth.ts)
   - Tightened production `SECRET_KEY` minimum length check from `>= 16` to `>= 32` (when `NODE_ENV === 'production' && KM_NO_LISTEN !== '1'`), aligning with `envValidator.ts`.
3. [server.ts](file:///d:/Final%20Year%20project%201/food%20project/server.ts)
   - Enriched `GET /health` with non-sensitive operational fields (`db_mode`, `persistent_db_configured`, `notification_mode`, `ai_provider_configured`) while keeping all existing keys unchanged.
4. [tests/priority_1_2_hardening.test.ts](file:///d:/Final%20Year%20project%201/food%20project/tests/priority_1_2_hardening.test.ts)
   - Extended `P1-ENV-01` to assert Vercel ephemeral DB warning, unwired `GROQ_API_KEY` warning, and zero secret leakage.

---

## 4. Phase 4 Regression Test Results (Executed Evidence)

| Suite / Command | Status | Result | Notes |
|---|---|---|---|
| `npx tsc --noEmit` | **PASS** | Exit `0` | Clean strict typecheck |
| `npm run build` (`bundle:firebase && tsc`) | **PASS** | Exit `0` | Production bundle + `dist/` built cleanly |
| `npm run lint:rules` (`eslint firestore.rules`) | **PASS** | Exit `0` | Zero Firestore rules violations |
| `npm test` (with `KM_NO_LISTEN=1`, 11 suites) | **PASS** | **66/66 PASS** (2.56s) | See `BUG-P4-001` below |
| Phase 4 Persistence / Cold-Start / Fail-Closed (`127.0.0.1:5058`) | **PASS** | **10/10 PASS** | Full process kill + restart + idempotency + `PRAGMA integrity_check` + prod weak-secret exit `1` + cold-start loss proof |
| HTTP E2E, Security & Perf (`127.0.0.1:5055`) | **PASS** | **58/58 PASS** | All pages, assets, headers, path blocks, CSRF, CRUD, Option B removals, 10× concurrent `/api/stats` (`max=13.5ms`) |
| Phase 2 Real Chrome Workflows (`127.0.0.1:5056`) | **PASS** | **13/13 PASS** | Exit `0`; `0` page errors; `0` unlabeled visible buttons at `1366px`; SQLite verified (`remindersCount: 3, deliveriesCount: 1`) |
| Phase 3 Maya / Notifications / XSS / Paced Responsive (`127.0.0.1:5057`) | **PASS** | **18/18 PASS** | `429_count=0`, `err_count=0`, `overflows=0`, `alertFired=false`, `reminders=4, deliveries=1` |

### Additional Minor Findings Discovered in Phase 4
- **`BUG-P4-001` (P3 — Test Hygiene, Documented Only):** Running `npm test` without `KM_NO_LISTEN=1` in the shell environment allows `tests/expiry_reminders.test.ts` to hoist its static `import { app } from '../server.js'` before `process.env.KM_NO_LISTEN = '1'` executes, binding port `5000` and hanging `node --test`. Workaround: run with `KM_NO_LISTEN=1 KM_SQLITE_IN_MEMORY=1 npm test` (or convert to dynamic `await import(...)` in a future test cleanup commit).
- **Asset Decode Note:** Unpaced Phase 2 headless sweep flagged `atelier_rescue_dish.jpg` lazy-decode on `360px`/`390px` `/food-rescue`; verified file exists on disk (`static/img/atelier_rescue_dish.jpg`, `186,220` bytes) and paced Phase 3 reported `err_count=0`.
- **Bundle Size Optimization Opportunity:** Add `qa_screenshots` and non-README `*.md` files to `.vercelignore` prior to any future Vercel deployment.

---

## 5. Exact Remaining Actions Before Full Cloud Production

1. **Choose Hosting Model:**
   - For immediate production with zero DB rewrite: deploy to a persistent Node `24.x` host (VPS/Container/Railway/Render/Fly.io) with a mounted volume (`DATABASE_PATH`) and scheduled `npm run backup:db`.
   - For durable **Vercel** serverless production: implement Phases A–E of [DATABASE_MIGRATION_PLAN.md](file:///d:/Final%20Year%20project%201/food%20project/DATABASE_MIGRATION_PLAN.md) (Managed PostgreSQL adapter + `FOR UPDATE SKIP LOCKED`).
2. **Decide on AI Provider:** Set `GEMINI_API_KEY` on the production host if live cloud AI/Vision OCR/Live audio are desired (or implement a Groq provider explicitly if Groq is required — currently unwired). Keep `LOCAL_LLM_ENABLED=false` on serverless hosts.
3. **Decide on Closed-Tab Reminders:** Keep Option B (foreground browser popups only) OR approve restoring VAPID Web Push + Vercel Schedule from commit `fcb95c4` for closed-tab delivery.
4. **Rotate Production Secrets:** Set fresh `SECRET_KEY` (32+ bytes) and `KM_INTERNAL_SECRET` per [PRODUCTION_ENVIRONMENT_CHECKLIST.md](file:///d:/Final%20Year%20project%201/food%20project/PRODUCTION_ENVIRONMENT_CHECKLIST.md).
5. **Real Device Verification:** After approved preview/production deploy, verify `Test Popup` / `Check Expiry Now` banner on a physical Android phone.
6. **Git Promotion (Requires User Approval):** Merge `qa/full-app-audit` via PR after deciding on pre-existing `scripts/launcher.py` changes, deploy Preview first, run smoke checks, then promote.
