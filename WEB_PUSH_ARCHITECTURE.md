# Kitchen Mate — Production Web Push Architecture

- **Date:** 2026-12-29
- **Branch:** `qa/full-app-audit`
- **Hosting Target:** Vercel (serverless) + persistent Node `24.x` fallback
- **Database Target:** Managed PostgreSQL (`src/db/postgres/001_web_push_schema.sql`) + SQLite dev/local (`011_web_push_production.ts`)
- **Mode:** Dual-mode — Foreground Browser Popups (`static/js/notifications.js`) + Closed-Tab VAPID Web Push (`static/js/web_push.js`, `static/sw.js`, `src/services/webPushService.ts`)

---

## 1. End-to-End Flow

```mermaid
flowchart LR
  UI["Add/Edit Product / Maya AI"] --> ER["expiry_reminders (Single Source of Truth)"]
  ER -->|"syncReminderPushJob()"| NJ["notification_jobs (channel='push')"]
  VS["Vercel Schedule (*/15 * * * *)<br/>POST /api/internal/push-dispatch"] -->|"Bearer CRON_SECRET"| WP["webPushService.dispatchDueJobs()"]
  BG["Local/VPS 30s Worker<br/>(Skipped on VERCEL)"] --> WP
  WP -->|"Atomic claim + idempotency"| PS["push_subscriptions (Active Devices)"]
  WP -->|"web-push (VAPID JWT)"| PUSH["Browser Push Service (FCM / Mozilla / APNs)"]
  PUSH --> SW["static/sw.js push event"]
  SW -->|"HMAC ack_token"| ACK["POST /api/push/ack"]
  SW --> OS["OS Notification Display"]
  ACK --> ATT["notification_delivery_attempts (4 Stages)"]
```

## 2. Four Distinct Delivery Stages

Never conflate HTTP `201` with physical device display. `notification_delivery_attempts` records each stage separately:

1. **`job_created`** — Persistent row inserted into `notification_jobs` linked to `expiry_reminders.id`.
2. **`provider_accepted`** — Browser push endpoint (`fcm.googleapis.com`, Mozilla, Apple) returned HTTP `2xx`.
3. **`browser_received`** — `static/sw.js` `push` event woke up and sent HMAC-authenticated ACK to `/api/push/ack`.
4. **`notification_displayed`** — `self.registration.showNotification()` resolved and Service Worker posted final ACK.

Additional lifecycle stages: `retrying`, `failed`, `expired_subscription` (auto-deactivates HTTP `404`/`410`), `deferred_quiet_hours`, `skipped_limit`, `skipped_disabled`, `cancelled`.

## 3. Single Source of Truth & Zero Competing Schedules

- `expiry_reminders` (migration `010`) remains the ONLY reminder schedule record.
- `notification_jobs` (reused from migration `003`/`007`, extended in `011` with `source_reminder_id`) stores the Web Push delivery job keyed by `UNIQUE(idempotency_key = "push_rem:<reminder_id>:<scheduled_at_utc>")`.
- Creating, updating, pausing, or deleting a reminder — or updating/consuming/discarding/deleting its product — immediately calls `syncReminderPushJob()` or `cancelReminderPushJobs()`.
- Before sending any job, `dispatchDueJobs()` cross-checks `expiry_reminders.enabled` and `status` so cancelled or completed reminders can never fire.

## 4. Vercel Serverless Scheduling Strategy

- **No in-process `setInterval` on Vercel:** Both `expiryReminderService.start()` and `webPushService.start()` exit immediately when `process.env.VERCEL` is set.
- **`vercel.json` Static Schedule:**
  ```json
  {
    "$schema": "https://openapi.vercel.sh/vercel.json",
    "schedules": {
      "push-dispatch": {
        "schedule": "*/15 * * * *",
        "path": "/api/internal/push-dispatch",
        "requestMethod": "POST"
      }
    }
  }
  ```
- **Hobby vs Pro Plan Note:** Hobby enforces a 15-minute minimum cadence and 15-minute jitter (`*/15 * * * *`). Pro/Enterprise supports `* * * * *` (1-minute cadence, 1-minute jitter) or migrating to a private `function` target with `@vercel/schedules` / queue topic retries.
- **Endpoint Protection:** `POST /api/internal/push-dispatch` fails closed (`503`) if `CRON_SECRET` is unset/short, and rejects invalid Bearer tokens (`401`) using `crypto.timingSafeEqual`.

## 5. Database Layer (SQLite Dev + PostgreSQL Production)

| Table | Purpose | Key Constraints |
|---|---|---|
| `push_subscriptions` | Multiple devices per user/session | `UNIQUE(session_id, endpoint)`, `endpoint_hash` index, auto-deactivation on HTTP `404`/`410`, max 10 active devices |
| `notification_preferences` | `push_enabled`, timezone, default time, daily limit, quiet hours, category toggles | `session_id` PK |
| `notification_jobs` | Persistent push queue synced with `expiry_reminders` | `UNIQUE(idempotency_key)`, `source_reminder_id` index, atomic lock columns |
| `notification_delivery_attempts` | Immutable 4-stage audit log | `FOREIGN KEY (job_id) ON DELETE CASCADE`, `UNIQUE(idempotency_key)` |

Production PostgreSQL DDL with `TIMESTAMPTZ`, `JSONB`, and `FOR UPDATE SKIP LOCKED` reference claim query: [001_web_push_schema.sql](file:///d:/Final%20Year%20project%201/food%20project/src/db/postgres/001_web_push_schema.sql).

## 6. Security Controls

- **Zero secret exposure:** `VAPID_PRIVATE_KEY`, raw `endpoint`, `p256dh`, and `auth` are never logged or returned by `/api/push/config` or `/api/push/status` (UI shows masked host + suffix preview only).
- **Endpoint SSRF guard:** Only HTTPS push endpoints are accepted (private/loopback IPs blocked outside `KM_NO_LISTEN=1` test mode).
- **Ownership isolation:** Subscribe, unsubscribe, delete, preferences, attempts, and test push are strictly scoped to `req.kmSessionId`. Cross-user deletes return `404`.
- **Rate limiting:** Dedicated `pushRateLimiter` (`30 req / 60s` per session) applied to `/api/push/*`.
- **Service Worker ACK integrity:** `POST /api/push/ack` requires an HMAC-SHA256 `ack_token` scoped to `(job_id, subscription_id, session_id)` embedded in the push payload. Forged tokens return `403`.
- **Deep-link sanitization:** Both backend and `static/sw.js` reject `javascript:`, `//evil.com`, and backslash paths, falling back to `/use-first`.
- **Never auto-prompts permission:** `Notification.requestPermission()` runs strictly inside explicit user click handlers.
