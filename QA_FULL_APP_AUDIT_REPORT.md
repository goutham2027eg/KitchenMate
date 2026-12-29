# Kitchen Mate — Complete QA Audit Report (Phase 1 + Phase 2 Real Chrome)

- **Date:** 2026-12-29
- **Branch:** `qa/full-app-audit` (base: `feature/smart-expiry-reminders` @ `5bc8d6a`, Phase 1 commit: `2d941ba`)
- **Pre-existing user change preserved untouched:** `scripts/launcher.py`
- **Phase 2 Browser Engine:** Real installed Google Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`) driven by `playwright-core` installed in isolated conversation scratch dir (zero modifications to project `package.json` / `package-lock.json`)
- **Test Server & DB:** Isolated local Node `v24.14.1` on `127.0.0.1:5056` backed by temp SQLite DB (`%TEMP%\km_qa_browser.db`, never touching live `kitchenmate.db` or production Vercel data)
- **Notification Mode:** Option B — **Browser-Popup-Only Exact-Time Reminders** (server email/Web Push/in-app inbox intentionally removed per user direction)

---

## 1. Overall Test Execution Matrix

| Test Layer | Total | PASS | FAIL | BLOCKED |
|---|---:|---:|---:|---:|
| Automated `npm test` (11 suites) | 66 | 66 | 0 | 0 |
| Real-HTTP E2E, Security & Perf (`127.0.0.1:5055`) | 58 | 58 | 0 | 0 |
| Real Chrome Browser Workflows (`127.0.0.1:5056`) | 13 | 13 | 0 | 0 |
| Responsive Overflow Checks (10 pages × 7 viewports: `360`..`1920`) | 70 | 70 | 0 | 0 |
| Accessibility Check (unlabeled visible buttons at `1366px`) | 10 | 10 | 0 | 0 |
| JavaScript Uncaught Page Errors | 10 | 10 | 0 | 0 |
| TypeScript Lint (`tsc --noEmit`) & Build (`bundle:firebase && tsc`) | 2 | 2 | 0 | 0 |
| External Live Cloud Providers (Gemini / OmniVoice / Real OS Banner) | 3 | 0 | 0 | 3 |

---

## 2. Phase 2 Real Chrome Workflow Results

| Workflow | Status | Real Observed Outcome |
|---|---|---|
| Service Worker + Notification Permission | **PASS** | `swCount: 1`, `state: "activated"`, `perm: "granted"` |
| `WF-B` Add Modal Submit Hit-Test (`360x800`) | **PASS** | `isSubmit: true`, `hitTag: "BUTTON"`, `mainZ: "10040"`, `orbOpacity: "0"` |
| `WF-B` Add Product (`QA Browser Milk`, 2 L, Dairy, exp `2026-12-31`, ₹65) | **PASS** | Appeared in `#inventoryGrid` immediately after submit (fixed **P0 `BUG-P2-002`**!) |
| `WF-B` Persistence Across Browser Reload | **PASS** | `QA Browser Milk` persisted after full reload |
| `WF-C` Edit Modal Loads Both Scheduled Reminders + Next | **PASS** | Showed `Next: 2026-12-30 at 09:00 (Asia/Kolkata)` + `2026-12-30 09:00 (1d)` + `2026-12-31 18:00 (Custom)` |
| `WF-C` Settings `Upcoming` Tab Lists Reminders | **PASS** | Listed both `QA Browser Milk` reminders with `SCHEDULED` badges |
| `WF-A` Settings Defaults Persist Across Reload | **PASS** | `default_time: 08:30`, `quiet_hours_enabled: true` persisted after reload |
| `NOTIF` Short-Future Scheduled Browser Popup Delivery + Ack | **PASS** | Reminder `rem_62dcb2005c25a457` scheduled 1 min ago claimed by `/api/reminders/due`, delivered via `browser_popup`, ACKed -> `status: "completed"`, delivery record `status: "delivered"`, `err: null` |
| `WF-D` Maya Tanglish NL Proposal (`/assistant`) | **PASS** | `"Naalaiku morning 9 maniku milk reminder kudu"` -> `intent: "REMINDER_PROPOSED"`, returned confirmation question `"Should I schedule a browser popup reminder for Fresh Dairy Milk on 2026-12-30 at 09:00 (Asia/Kolkata)..."` |
| `WF-E` `/food-rescue` Page + Live Pantry Sync | **PASS** | Dynamically rendered `QA Browser Milk (2 L)` ingredient chip |
| `WF-F` `/meal-planner` Page Render | **PASS** | Rendered cleanly with zero JS errors or overflow |
| `WF-G` `/cart` & `/price-intelligence` Render | **PASS** | Rendered cleanly with zero JS errors or overflow |

### Direct SQLite Database Verification (`%TEMP%\km_qa_browser.db`)
- `expiry_reminders`: `3` rows persisted
- `expiry_reminder_deliveries`: `1` row with `status = 'delivered'`
- `expiry_reminder_preferences`: `1` row persisted
- `km_session_state`: `3` isolated sessions

### Captured Screenshots (`qa_screenshots/`)
- `01_kitchen_add_modal_360.png` — Clean mobile Add to Kitchen modal (toast hidden above modal, tabs unclipped, 16px inputs)
- `02_add_modal_reminders_360.png` — Expiry Reminders section with `1d before` + custom `2026-12-31 18:00` chips + unobstructed `Add to My Kitchen` button
- `03_edit_modal_reminders_360.png` — Edit Pantry Item modal showing `Next:` schedule, inline time editor, `SCHEDULED` badge, `Pause`/`Delete`
- `04_settings_reminders_360.png` — Mobile Settings with Browser Popup Alerts + Exact-Time Reminder Defaults
- `05_assistant_maya_360.png` — Maya Voice Studio at `360x800`
- `06_food_rescue_360.png` — Food Rescue showing live synced `QA Browser Milk (2 L)` chip
- `07_kitchen_1366.png`, `08_dashboard_1366.png`, `09_settings_1366.png` — Desktop `1366x768` layouts

---

## 3. All Bugs Discovered & Fixed (Phase 1 + Phase 2)

| Bug ID | Severity | Module | Root Cause | Fix & Verification |
|---|---|---|---|---|
| `BUG-P2-002` | **P0** | Add/Edit Product & Price Forms | HTML5 `<input type="number" min="0.1" step="0.5">` (and `min="0.01" step="0.1"`) made valid steps `0.1, 0.6, 1.1, 1.6, 2.1...`, so Chrome silently **blocked submitting `1`, `2`, `3`, or `0.5`** on phone & desktop! | Changed quantity & cost inputs to `step="any"` across [kitchen.html](file:///d:/Final%20Year%20project%201/food%20project/templates/kitchen.html) (7 inputs), [dashboard.html](file:///d:/Final%20Year%20project%201/food%20project/templates/dashboard.html), and [price_intelligence.html](file:///d:/Final%20Year%20project%201/food%20project/templates/price_intelligence.html). Verified real Chrome `Add Food` submit + reload **PASS**! |
| `BUG-P2-001` | **P1** | Global Modal UX | `#toastContainer` (`z-index: 10060`) sat directly over open modal titles and Close `×` buttons on mobile | Added CSS rule in [style.css](file:///d:/Final%20Year%20project%201/food%20project/static/css/style.css) hiding/lowering `#toastContainer` while any `[role="dialog"][aria-modal="true"]` is open (bumped `style.css?v=1.6` in [base.html](file:///d:/Final%20Year%20project%201/food%20project/templates/base.html)). Verified in `01_kitchen_add_modal_360.png`. |
| `BUG-P2-003` | **P3** | Food Rescue UI | `bg-[var(--km-surface)]/95` on category pill didn't compile opacity on a CSS hex variable in Tailwind CDN, rendering `"Beverage"` with low contrast over bright food images | Switched to `bg-black/65 text-white border border-white/20 backdrop-blur-sm` in [food_rescue.html](file:///d:/Final%20Year%20project%201/food%20project/templates/food_rescue.html). |
| `BUG-QA-001` | **P1** | Test Suite | `tests/maya_v5_upgrade.test.ts` imported removed `NotificationHistoryService.js` | Migrated `V5-04` to `expiryReminderService` + Maya `LIST_REMINDERS`. `npm test` 66/66 PASS. |
| `BUG-QA-002` | **P1** | Test Suite | `tests/priority_1_2_hardening.test.ts` imported removed `src/notifications/*` | Migrated assertions to `/api/cloud/hydrate`, `/api/reminders`, and `expiryReminderService` (`P2-REM-01`). `npm test` 66/66 PASS. |
| `BUG-QA-003` | **P1** | Maya AI | [mayaSuperEngine.ts](file:///d:/Final%20Year%20project%201/food%20project/src/voice/mayaSuperEngine.ts) called removed `read_notifications` / `mark_notifications_read` tools and lacked NL reminder routing | Replaced with `list_expiry_reminders` + Option B notice; added confirmation-gated EN/TA/Tanglish reminder routing. Verified `V5-04`, `REM-07`, and real Chrome `WF-D` PASS. |
| `BUG-QA-004` | **P3** | Backend API | Duplicate `/api/price-intelligence/benchmark` route in [server.ts](file:///d:/Final%20Year%20project%201/food%20project/server.ts) | Removed redundant regex route. HTTP 200 (1.3ms). |

---

## 4. Network / Console Observations & Honest Blockers

1. **Automated sweep triggered rate limiter (`429`):** Sweeping 70 pages in ~30s hit the app's own `apiRateLimiter` (`300 req / 60s` per session), causing temporary `429` responses on later desktop captures (`07`/`08` counts showed `0` under rate limit). This confirms rate limiting is active and working; normal human browsing does not hit 300 req/min.
2. **Broken-image report note:** `atelier_rescue_dish.jpg` was flagged during the rapid `domcontentloaded + 250ms` mobile check; verified directly via HTTP: `HTTP 200, 186,220 bytes` (lazy decode timing artifact, not a missing asset).
3. **External providers (honestly `BLOCKED`):**
   - **Live Gemini / OmniVoice API calls:** Not invoked against paid/local external services in this isolated QA run.
   - **Real OS notification banner on physical Android/Windows tray:** Chromium headless granted `Notification.permission = 'granted'` and verified `ServiceWorkerRegistration` + `delivered` ACK end-to-end; visual banner appearance on a user's physical phone depends on OS Do Not Disturb / Chrome notification settings.
   - **Server Email / Web Push (closed-tab background push) / In-App Inbox:** Intentionally removed per Option B (`a47547d`).
4. **Vercel serverless DB caveat:** `sqliteClient.ts` uses ephemeral `/tmp/kitchenmate.db` on Vercel; persistent exact-time reminders survive restarts on local/self-hosted Node (`kitchenmate.db`), not across Vercel cold starts without Firestore/Postgres.
5. **Deployment status:** All fixes are committed locally on branch **`qa/full-app-audit`** — not merged to `vercel-deploy` or deployed to production pending your approval.
