# Kitchen Mate — Web Push Deployment Checklist

- **Date:** 2026-12-29
- **Branch:** `qa/full-app-audit`
- **Rule:** Never commit VAPID private keys, `CRON_SECRET`, or `.env` files. Never send unsolicited notifications to real users.

---

## 1. Generate & Configure Real Production Secrets

1. Generate a fresh VAPID keypair locally (never reuse test keys):
   ```powershell
   npx web-push generate-vapid-keys
   ```
2. Generate a strong scheduler secret (minimum 16 chars, recommended 32 bytes hex):
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
3. Set these **Environment Variables** in Vercel Project Settings (**Production** & **Preview**):

| Variable | Value / Notes | Expose to Client? |
|---|---|---|
| `VAPID_PUBLIC_KEY` | Generated public key (base64url) | YES (via `GET /api/push/config`) |
| `VAPID_PRIVATE_KEY` | Generated private key | **NEVER** |
| `VAPID_SUBJECT` | `mailto:your-admin-email@example.com` or `https://kitchen-mate-seven.vercel.app` | NO |
| `CRON_SECRET` | Random 32-byte hex string protecting `POST /api/internal/push-dispatch` | **NEVER** |
| `SECRET_KEY` | 32+ byte random secret (also signs Service Worker `ack_token`) | **NEVER** |
| `DATABASE_URL` | Managed PostgreSQL URI (once Postgres adapter is wired) | **NEVER** |
| `DEFAULT_TIMEZONE` | `Asia/Kolkata` | Safe |
| `LOCAL_LLM_ENABLED` | `false` (on Vercel serverless) | Safe |

## 2. Database Migration Gate (Required Before Vercel Production)

- [ ] Provision Managed PostgreSQL (Neon / Supabase via Vercel Marketplace).
- [ ] Apply core tables (`km_sessions`, `km_session_state`, `expiry_reminders`) followed by [001_web_push_schema.sql](file:///d:/Final%20Year%20project%201/food%20project/src/db/postgres/001_web_push_schema.sql).
- [ ] Wire the async PostgreSQL repository adapter (`DATABASE_MIGRATION_PLAN.md` Phases A–E) so Vercel serverless stops using ephemeral `/tmp/kitchenmate.db`.
- [ ] Take a pre-deploy database snapshot / branch checkpoint.

## 3. Vercel Schedule Setup

- [ ] Confirm `vercel.json` contains the `push-dispatch` schedule (`*/15 * * * *` -> `POST /api/internal/push-dispatch`).
- [ ] Note plan timing:
  - **Hobby:** 15-min minimum cadence & 15-min jitter (exact-minute alerts may arrive within the next 15-min window).
  - **Pro / Enterprise:** Optionally change `schedule` to `* * * * *` (1-min cadence) and `jitter: 1`, or migrate to a private `function` target with `@vercel/schedules`.
- [ ] On **Preview** deployments, static schedules start **inactive**. Enable temporarily via Vercel Dashboard -> **Schedules** or `vercel schedules enable push-dispatch --git-branch <branch> --for 2h` when testing.

## 4. End-to-End Physical Device Smoke Test (Post-Deploy, Approved Test Account Only)

- [ ] `GET /health` returns HTTP `200`, `web_push_configured: true`, `notification_mode: "web_push_and_browser_popup"`.
- [ ] `POST /api/internal/push-dispatch` without `Authorization` returns `401`.
- [ ] **Desktop Chrome:** Open `/settings` -> click `Enable Closed-Tab Push` -> confirm permission `Granted` and device appears under **Connected Devices** (masked endpoint only).
- [ ] Click `Test Web Push` -> close tab -> verify OS banner appears and **Recent Delivery Stage Log** records `job_created`, `provider_accepted`, `browser_received`, and `notification_displayed`.
- [ ] **Android Chrome Installed PWA:** Install Kitchen Mate (`Add to Home Screen`), enable Closed-Tab Push, lock phone / close app, schedule a short test reminder, and verify banner appears in Android notification shade (with Do Not Disturb off).
- [ ] Tap notification banner -> verify app opens directly to `/use-first`.
- [ ] Delete/consume test product -> verify pending push job transitions to `cancelled` and never fires.
- [ ] Unsubscribe device -> verify `active_device_count` drops to `0`.

## 5. Rollback & Incident Controls

- Disable schedule immediately without redeploying: `vercel schedules disable push-dispatch`.
- Rotate compromised VAPID keys: generate new pair, update Vercel env vars, redeploy (existing subscriptions re-register on next user visit).
- Clear bad deployment: instant rollback to previous `READY` deployment in Vercel Dashboard.
