# Kitchen Mate — Phase 5 Web Push Test Report

- **Date:** 2026-12-29
- **Branch:** `qa/full-app-audit`
- **Pre-existing user change preserved untouched:** `scripts/launcher.py`
- **Restrictions honored:** No merge, no push, no deploy, no unsolicited notifications, no invented VAPID credentials, zero paid API calls.

---

## 1. Execution Summary

| Suite | Total | PASS | FAIL | BLOCKED |
|---|---:|---:|---:|---:|
| `npx tsc --noEmit` & `npm run build` | 1 | 1 | 0 | 0 |
| Existing 11 test suites (`KM_NO_LISTEN=1 KM_SQLITE_IN_MEMORY=1 npm test`) | 66 | 66 | 0 | 0 |
| New Web Push automated suite (`tests/web_push.test.ts`) | 8 | 8 | 0 | 0 |
| Real Chrome SW + Settings UI + SW VM payload suite (`127.0.0.1:5059`) | 14 | 14 | 0 | 0 |
| Live FCM/Mozilla/APNs real push delivery | 1 | 0 | 0 | 1 |
| Android Chrome installed PWA closed-tab banner | 1 | 0 | 0 | 1 |
| Live Vercel Schedules cloud invocation | 1 | 0 | 0 | 1 |

---

## 2. Detailed Test Matrix (Distinguishing All 4 Delivery Stages)

| Test ID / Case | Status | Verified Stage(s) | Evidence |
|---|---|---|---|
| `WP-01`: Migration `011` schema & public config zero secret leak | **PASS** | Schema / Config | `011_web_push_production` applied, `db_foreign_keys=true`, `GET /api/push/config` returns `configured: false, vapidPublicKey: null`, zero private keys |
| `WP-02`: Unconfigured VAPID fails closed (`503`) | **PASS** | Config Gate | `POST /api/push/subscribe` and `/api/push/test` return `503` without inventing keys |
| `WP-03`: Multi-device subscribe, validation, endpoint masking & isolation | **PASS** | API / Security | Rejects malformed keys (`400`), registers 2 devices, masks raw endpoints/keys in `/api/push/status`, cross-user delete returns `404` |
| `WP-04`: Expiry reminder lifecycle syncs, recalculates & cancels push jobs | **PASS** | `job_created`, `cancelled` | Create -> paired `notification_jobs` row; expiry update -> old cancelled, new created; consume -> pending job cancelled |
| `WP-05`: 4-stage delivery tracking, HMAC ACK, dedup & HTTP `410` cleanup | **PASS** | `job_created`, `provider_accepted`, `browser_received`, `notification_displayed`, `expired_subscription` | Mocked `201` + `410` auto-deactivates expired sub; re-dispatch returns `claimed=0`; forged ACK returns `403`; valid HMAC ACKs log both client stages |
| `WP-06`: Transient `503` exponential backoff & permanent `400` fail | **PASS** | `retrying`, `failed` | `503` enters `retrying`, skips before 1m backoff, succeeds after 65s; `400` fails immediately |
| `WP-07`: Quiet hours deferral, category opt-out & `CRON_SECRET` auth | **PASS** | `deferred_quiet_hours`, `skipped_disabled` | 23:30 IST deferred; `price_alerts: false` suppressed; `/api/internal/push-dispatch` returns `503` (unset), `401` (wrong), `200` (valid Bearer) |
| `WP-08`: File-backed SQLite restart survival | **PASS** | Persistence | Subscriptions, jobs & `job_created` attempts survive `sqliteClient.close()` + reopen |
| SW VM: Malformed / non-JSON / empty push payloads | **PASS** | SW Resilience | Falls back gracefully without throwing (`shown=3`) |
| SW VM: Malicious `javascript:` deep-link blocked | **PASS** | SW Security | Sanitized to `/use-first` |
| SW VM: `push` event emits HMAC stage ACKs | **PASS** | `browser_received`, `notification_displayed` | Both stage payloads verified |
| SW VM: `notificationclick` deep-link navigation | **PASS** | Click Handling | Opened `https://kitchen-mate.example/kitchen` |
| Real Chrome: `/sw.js` registers & activates | **PASS** | Browser SW | `["activated"]` on `127.0.0.1:5059` |
| Real Chrome: `/settings` honest unconfigured VAPID UI | **PASS** | Frontend UI | Badge `"VAPID: Not Configured"`, Enable/Test hidden |
| Real Chrome: Category & default time preferences persist across reload | **PASS** | Frontend + DB | `priceAlerts=true`, `defaultTime=07:45` survived reload |
| Real Chrome: Mobile `360px` & Desktop `1366px` zero overflow | **PASS** | Responsive UI | `overflow=false` on both (`p5_settings_web_push_360.png`, `p5_settings_web_push_1366.png`) |
| Real Chrome: Permission `denied` & `PushManager` unsupported states | **PASS** | Frontend UX | Clear Site Settings & unsupported messages rendered |
| Live Push Provider Delivery (FCM / Mozilla / APNs) | **BLOCKED** | Provider Accepted | Requires real `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` configured on HTTPS host |
| Physical Android Chrome Installed PWA Closed-Tab Banner | **BLOCKED** | OS Displayed | Requires real device, HTTPS deploy & approved test subscription |
| Live Vercel Schedules Trigger (`*/15 * * * *`) | **BLOCKED** | Scheduler Trigger | Requires approved Vercel deploy + `CRON_SECRET` + persistent Postgres DB |

---

## 3. Screenshots Captured
- `qa_screenshots/p5_settings_web_push_360.png` (mobile dark theme, zero overflow)
- `qa_screenshots/p5_settings_web_push_1366.png` (desktop dark theme, aligned 2-column layout)

---

## 4. Bugs Found & Fixed During Phase 5 Verification
1. **`web-push` v4 ESM import:** Initial `import webpush from 'web-push'` failed in Node 24 ESM (`does not provide an export named 'default'`). Fixed to `import * as webpush from 'web-push'` in [src/services/webPushService.ts](file:///d:/Final%20Year%20project%201/food%20project/src/services/webPushService.ts).
2. **`WP-04` test fixture signature:** Updated `inventoryService.addItem({ sessionId, expiryDate, ... })` camelCase arguments in [tests/web_push.test.ts](file:///d:/Final%20Year%20project%201/food%20project/tests/web_push.test.ts).

---

## 5. Honest Delivery Stage Guarantee
All automated tests clearly distinguish:
1. `job_created` (DB row inserted)
2. `provider_accepted` (mocked HTTP `201`)
3. `browser_received` (SW ACK verified)
4. `notification_displayed` (SW `showNotification()` ACK verified)

No physical device notification display is claimed from HTTP `201` or mocked tests.
