# Existing features | Evidence by workflow

Tests refer to the local 15-suite run in [the audit](PROJECT_AUDIT.md). A passing API assertion covers the stated behavior only. No browser journey is certified.

| Area | Observed in tests | Remaining evidence |
|---|---|---|
| Authentication | SEC-01/02/06/07 cover token rejection, session isolation, logout, CSRF rotation and bearer fallback with fixtures. | Real Google first sign-in, returning login, logout across tabs and deployed Firestore rules. No standalone password registration screen identified. |
| My Kitchen and pantry | QA-02 creates, edits, reads, consumes, discards and deletes items. | Offline conflict recovery and cross-device sync. |
| Expiry | QA-02 alerts and UNI-04 milestone checks pass. | Mailpit send failed in two runs without dotenv. Verify delivery after date changes and across midnight. |
| Cart | QA-04 covers pantry checks, clear, undo, replenishment and checkout. | Reload and reconcile concurrent device edits. |
| Recipes and plans | strict_recipes tests cover inventory boundaries, ranking, exclusions and diet. QA-03 covers rescue and weekly planning. | Live generated meals and link restoration. |
| Maya | Local commands, timers, conversions, AI memory and confirmation tests pass. Language engine recognizes en, ta and tanglish. | Live provider quality, multi-turn continuity and native-speaker review in each mode. |
| Voice | Native route tests cover command handling. MAYA-02 returned 200 but missed expected browser fallback in one configuration. | Microphone denial, actual playback, Tamil recognition, interrupted speech and optional OmniVoice. |
| Scanner | SCAN-01 through 06 cover image payloads, duplicate review, partial confirmation, invalid files and simulated AI failures. | Real camera capture, provider recognition accuracy and parity for bill/package uploads. |
| Budget | phase2_integration asserts a 450 cart total. QA-04 saves a 2500 limit. | Monthly spending versus current basket, refunds, units and rounding. |
| Analytics | QA-05 exercises price and insight APIs. insightsService aggregates waste reasons, dates, values at risk and repeat items. | Reconcile chart values to a known ledger in the browser. |
| Notifications | NTF-02/03/07 cover inbox isolation, live SSE and restart. Push lifecycle tests exercise subscription handling. | Physical device delivery, external email, expiry fallback reliability and multiple workers. |
| Waste | QA-02 checks consumption, discard and waste stats. QA-03 exercises rescue. | Verify saved-value attribution and avoid double counting across checkout, cooking and discard. |

Additional existing paths include product lookup, health and allergy preferences, search, price history, forecasts, settings import/export, Maya permissions, plans and workflows, Gmail OAuth and notification preferences. Their presence does not establish end-to-end readiness.
