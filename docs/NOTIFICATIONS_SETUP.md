# Kitchen Mate — Unified Smart Notification System Setup

This document covers the configuration for all four unified Kitchen Mate notification channels:
**Free Gmail SMTP (Google App Password)**, **Browser Push (VAPID)**, **In-App Center (SSE)**, and **Maya AI Voice (foreground-only)**.

Existing Firebase Google Sign-In remains completely untouched.

## 1. Free Gmail SMTP Setup (Google App Password)

No Google Cloud OAuth2 client, consent screen, or paid email provider is required.

1. Open your Google Account -> **Security** and ensure **2-Step Verification** is turned on.
2. Open [App Passwords](https://myaccount.google.com/apppasswords).
3. Create a new app password (name it `Kitchen Mate`).
4. Copy the generated 16-character App Password.
5. Add these backend-only variables to `food project/.env` (never commit `.env` or expose `EMAIL_PASS` in frontend JS):

```env
EMAIL_HOST=smtp.gmail.com
EMAIL_PORT=587
EMAIL_SECURE=false
EMAIL_USER=your-address@gmail.com
EMAIL_PASS=xxxx xxxx xxxx xxxx
EMAIL_FROM=Kitchen Mate <your-address@gmail.com>
```

Spaces in the 16-character Gmail App Password are stripped automatically.

## 2. Development vs. Production Email Mode

- **Local Development (Mailpit):** Keep `EMAIL_PROVIDER=mailpit`, `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`, `MAILPIT_API_URL=http://127.0.0.1:8025`. Transactional OTP/order/welcome emails and un-connected expiry tests capture locally in Mailpit (`http://127.0.0.1:8025`).
- **Production / Live Gmail Delivery:** Set `EMAIL_PROVIDER=gmail_smtp` (or leave `EMAIL_PROVIDER` blank once `EMAIL_USER` and `EMAIL_PASS` are configured). Uses Nodemailer over `smtp.gmail.com:587` with `STARTTLS` (`requireTLS: true`, TLS >= 1.2).
- If `EMAIL_SENDER_MODE` in Notification Settings is set to **Gmail SMTP Only**, Kitchen Mate will never silently fall back to Mailpit if Gmail SMTP is unconfigured or fails.
- Passwords (`EMAIL_PASS`, `SMTP_PASS`) are redacted from every error string, delivery log, and API response.

## 3. Browser Push (VAPID Keys)

Generate free VAPID keys if not already present in `.env`:

```powershell
npx web-push generate-vapid-keys
```

Set in `.env` (never expose `VAPID_PRIVATE_KEY` to frontend code):

```env
VAPID_PUBLIC_KEY=<generated-public-key>
VAPID_PRIVATE_KEY=<generated-private-key>
VAPID_SUBJECT=mailto:your-email@gmail.com
```

## 4. Verifying Delivery in Kitchen Mate

1. Restart the backend server after editing `.env`.
2. Open `/notifications/settings`.
3. Under **Gmail SMTP (Free App Password)**, inspect:
   - Status badge (`Gmail SMTP: Connected` / `Not Configured` / `Error`)
   - Sender email (`EMAIL_USER`)
   - Mailpit local dev status (`Running` / `Offline` / `Disabled`)
4. Click **Verify Connection** for a live `STARTTLS` SMTP handshake check, then click **Send Test Email**.
5. Optional custom notification recipients require OTP verification before receiving alerts; your primary account email is not overwritten.

## 5. Scheduler & Multi-Worker Safety

- `NotificationScheduler` starts automatically inside `server.ts` (60s interval, initial boot recovery pass after 4s) using SQLite `scheduler_locks` lease (`kitchen_notification_sweep`) and atomic job claiming.
- Evaluates expiry milestones (`7d`, `3d`, `1d`, `0d`, and one `expired` alert per `expiry_date`) in `Asia/Kolkata` by default.
- Retry handling with exponential backoff, per-session rate limiting (`25/hr`, `200/day`), and delivery logs persisted in `notification_deliveries`.
- Updating an item's expiry date or deleting/consuming/discarding it automatically cancels stale pending jobs.

## 6. Build & Automated Tests

```powershell
npx tsc --noEmit
npm run build
npm test
```

## 7. Deployment Requirements

- Serve over HTTPS in production (required for Web Push Service Worker).
- Persist `kitchenmate.db` (or set `DATABASE_PATH`) on durable disk storage.
- Keep `SECRET_KEY`, `EMAIL_PASS`, `VAPID_PRIVATE_KEY`, and `EMAIL_WEBHOOK_SECRET` strictly in backend secret storage.
