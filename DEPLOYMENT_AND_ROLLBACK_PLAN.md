# Kitchen Mate — Deployment and Rollback Plan

- **Date:** 2026-12-29
- **Repository:** `https://github.com/goutham2027eg/KitchenMate`
- **Active QA Branch:** `qa/full-app-audit` (do NOT merge, push, or deploy until explicitly authorized)
- **Live Production Branch:** `origin/vercel-deploy` (`1641232`, `https://kitchen-mate-seven.vercel.app`)
- **Vercel Project:** `kitchen-mate` (`prj_APeEJccnZcKk4OO5fAYyYts7Ide7`)

---

## 1. Hosting Decision Gate

Choose the hosting model matching your persistence requirement before promoting `qa/full-app-audit`:

| Deployment Target | Data Persistence | Exact-Time Background Sweeper | Recommended Use |
|---|---|---|---|
| **Option 1: VPS / Container (Railway, Render, Fly.io, VM)** | **PASS** (persistent disk volume + `DATABASE_PATH` + `npm run backup:db`) | **PASS** (`expiryReminderService.start()` 15s polling runs continuously) | **Recommended immediate release** with zero DB rewrite |
| **Option 2: Vercel Hobby (Current Config)** | **FAIL** (ephemeral `/tmp/kitchenmate.db`) | **FAIL** (`setInterval` skipped on `VERCEL`; open-tab polling only) | Demo / UI preview only until Postgres adapter is implemented |
| **Option 3: Vercel + Managed Postgres (After Phase A–E Migration)** | **PASS** (Neon/Supabase Postgres via `DATABASE_URL`) | **PARTIAL** (open-tab polling; add Vercel Schedule + Web Push for closed-tab) | Target scalable cloud architecture |

---

## 2. Build & Runtime Specification (Verified)

- **Node Engine:** `24.x` (`package.json` `engines.node` — required for built-in `node:sqlite`)
- **Install:** `npm ci`
- **Type Check:** `npx tsc --noEmit`
- **Build:** `npm run build` (`npm run bundle:firebase && tsc` -> `static/js/firebase-client.bundle.js` + `dist/`)
- **Start (Persistent Host):** `npm start` (`node dist/server.js`)
- **Health Check:** `GET /health` -> expects HTTP `200` with `status: "ok"`, `db_foreign_keys: true`, `notification_mode: "browser_popup_only"`
- **Vercel Config:** `vercel.json` contains `{"$schema": "https://openapi.vercel.sh/vercel.json"}` (Express zero-config serverless entrypoint). Note: `.vercelignore` excludes `.env*`, `*.db*`, `backups`, `tests`, `docs`, `reports`, `voice_backend`, `cookies.txt`, `*.log`.

### Suggested `.vercelignore` Addition (Optional Cleanup)
Add `qa_screenshots` and non-README `*.md` files to `.vercelignore` before deploying to reduce serverless bundle size.

---

## 3. Promotion & Deployment Workflow (Requires Explicit User Approval)

1. **Preserve Pre-Existing Work:** Verify `scripts/launcher.py` is left untouched (or separately committed by user).
2. **Backup Existing Production / Local Data:**
   - Self-hosted: run `npm run backup:db` and confirm SHA-256 manifest in `../backups`.
   - Cloud Postgres (once adopted): create a manual PITR/branch snapshot.
3. **Verify Branch Diff & Merge Gate:**
   - Compare `origin/vercel-deploy..qa/full-app-audit`.
   - Confirm zero secrets in git diff, `npm run lint`, `npm run build`, and `KM_NO_LISTEN=1 KM_SQLITE_IN_MEMORY=1 npm test` all pass.
   - Merge via PR (never force-push `main` or `vercel-deploy`).
4. **Configure Environment Variables:** Follow [PRODUCTION_ENVIRONMENT_CHECKLIST.md](file:///d:/Final%20Year%20project%201/food%20project/PRODUCTION_ENVIRONMENT_CHECKLIST.md) (`NODE_ENV=production`, strong `SECRET_KEY`, `LOCAL_LLM_ENABLED=false` on serverless, `DEFAULT_TIMEZONE=Asia/Kolkata`, optional `GEMINI_API_KEY`).
5. **Deploy to Preview First:**
   - Inspect Vercel Preview URL (never promote straight to prod).
   - Verify `GET /health` returns HTTP `200` and inspect `db_mode` and `persistent_db_configured`.
   - Run smoke checks below against Preview URL.
6. **Promote to Production:** Only after Preview smoke tests pass and explicit user approval is given.

---

## 4. Post-Deploy Smoke Verification Checklist

- [ ] `GET /health` -> `200`, `status: "ok"`, `db_foreign_keys: true`, `notification_mode: "browser_popup_only"`.
- [ ] Security headers present: `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy`, `Referrer-Policy`.
- [ ] Sensitive paths blocked: `/.env`, `/.git/config`, `/kitchenmate.db` return `404`.
- [ ] Mobile (`360px` Android Chrome) & Desktop (`1366px`): open `/kitchen`, `/dashboard`, `/food-rescue`, `/cart`, `/settings`, `/assistant`.
- [ ] Add Product with quantity `1` and expiry date -> verify `step="any"` saves cleanly without modal toast obstruction.
- [ ] Schedule exact-time reminder in `Asia/Kolkata`, verify persistence across refresh (and across restart on persistent host).
- [ ] Test browser popup `Test Popup` / `Check Expiry Now` on real Android device (check OS shade, DND off).
- [ ] Verify Maya AI responds cleanly in EN / Tamil / Tanglish and requires confirmation before creating reminders.
- [ ] Monitor server logs for `[EnvValidator]`, `[RateLimit] 429`, `[KitchenMate] Unhandled request error`, or `SQLITE_BUSY` spikes.

---

## 5. Rollback Procedures

### A. Vercel Application Rollback (Zero-Downtime, < 1 min)
1. Identify the last known-good deployment ID (currently `dpl_9srj1XykKd4UrDLkeBBk97gbAFag` at commit `1641232`).
2. In Vercel Dashboard (**Deployments** -> previous `READY` deployment -> **Instant Rollback** / **Promote to Production**) or via CLI (with approval):
   ```powershell
   vercel rollback <deployment-url-or-id>
   ```
3. Verify `GET https://kitchen-mate-seven.vercel.app/health` returns `200`.
4. Confirm affected workflow is restored and capture deployment logs before re-attempting rollout.

### B. Git / Persistent Host Rollback
1. Stop incoming traffic or enter maintenance mode.
2. Revert to previous release commit (`git checkout <previous-tag-or-sha>` or `git revert <bad-merge-sha>`).
3. Rebuild: `npm ci && npm run build`.
4. If a database migration must be rolled back (SQLite):
   ```powershell
   npm run restore:db -- --from ../backups/<pre_deploy_backup.db> --to ./kitchenmate.db --confirm
   ```
   (Automatically captures a `pre_restore_*.db` safety backup and checks `PRAGMA integrity_check`.)
5. Restart service and verify `GET /health` + smoke checklist.

### C. Triggers Requiring Immediate Rollback
- `GET /health` returns non-200 or `db_foreign_keys: false`.
- `SECRET_KEY` startup failure or unexpected session invalidations for signed-in users.
- Data loss, duplicate reminder firing, or cross-user data leakage.
- Elevated `5xx` rate (> 1% over 5 minutes) or broken core Add/Edit/Delete Product submission.
