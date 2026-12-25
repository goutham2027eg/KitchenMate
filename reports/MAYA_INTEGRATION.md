# Maya integration review, 25 December 2026

Baseline d87d0c1. Read alongside [the repository health audit](AI_HEALTH_AUDIT.md) for deployment, database, authentication, CI and UI findings. This is a targeted source review. Existing paths below require runtime verification.

~~~mermaid
flowchart LR
  UI[Voice and text UI] --> HTTP[Express session and Maya router]
  HTTP --> Engine[Maya deterministic intents and Gemini]
  HTTP --> Tools[Maya tool registry and executor]
  Engine --> Tools
  Tools --> Services[Inventory and cart services]
  Tools --> Planner[Autonomous planner]
  Planner --> Services
  Services --> DB[Session store and SQLite]
  Tools --> Events[Maya adapter events]
  Events --> UI
~~~

* Inventory adds use the inventory service, persist and return refresh_inventory. The adapter dispatches km:inventory-updated. Verify actual 3D listeners and cart refresh separately.
* Both model and HTTP inputs reach the same switch. Registry declarations describe arguments but the executor coerces values. A negative addition silently becomes 0.1. Unknown arguments should fail before writes.
* Deletion trusts args.confirm and a preference, while action-confirm defaults to yes. Duplicate cart checks trust force. Bind approvals to one pending session action and expire stale requests. Never apply an old deletion to replacement stock.
* The tool starts plans as owner. The planner currently ignores its role argument. Session scoping is essential and this is insufficient for shared kitchens.
* Provider health checks use AI privacy preferences. Voice transcription, vision and direct Gemini chat need equivalent protection. Review live streams and client uploads independently.
* Existing memory, proactive and workflow modules are separate from direct voice dispatch. Their presence does not establish end-to-end multi-turn recall, quiet hours, recipe scaling or cross-device synchronization.

## Implementation and integration notes

* server.ts, src/ai/planner/autonomousPlanner.ts and src/voice/mayaTools.ts now distinguish personal sessions and guests without assuming owner authority. Planner approval binds to the pending write step. Existing workflows and the separate Python runtime have not received a full permissions audit.
* src/voice/mayaTools.ts validates declared fields, records execution metadata without argument values and uses existing inventory idempotency storage for optional request_id on add_inventory_item. Replaying a key does not add another undo entry. This does not provide general exactly-once execution across processes.
* src/voice/mayaHttpRouter.ts, src/voice/mayaSuperEngine.ts, static/js/jarvis_actions.js and static/js/maya_voice.js use a server-held 90-second approval. HTTP clients send action, explicit yes/no choice and confirmation.request_id to POST /api/voice/action-confirm. Older clients sending just a choice must refresh. Model flags cannot authorize deletion. Voice yes/no resolves the session's current request. Pending requests are process-local.
* src/voiceBridge.ts, src/voice/mayaLiveWs.ts and src/services/mealPlanService.ts apply privacy checks. Protected HTTP requests now use native handlers even when the optional Python service is online. Check live provider behavior separately before deployment.
* templates/assistant.html exposes /api/ai/preferences and /api/ai/memory with explicit confirmation before forgetting. src/ai/memory/memoryService.ts checks common credential formats on create and update. Pattern checks cannot detect all secrets. README.md describes the privacy boundary.
* Maya now supplies limited conversation, budget and cart context and separates expired stock from use-soon suggestions. Recipe cards read match_percentage, missing_items and uses_expiring_items. Follow-up exclusions use literal ingredient and title text. They do not guarantee allergen safety, substitutions or correct quantities.
* templates/dashboard.html refreshes the existing overview on Maya inventory events. No new database migrations, dependencies or schema changes.

## Verification and remaining work

tests/maya_voice_transfer.test.ts adds HTTP checks for invalid tools and arguments, inventory retries, forged approvals, session isolation, cancellation, replay, private media, local commands, recipe filtering, real percentages and credential rejection. The build, TypeScript checks, JavaScript syntax checks and Nunjucks template compilation passed. A concurrent run had two transport failures in Mailpit and cloud hydration. A lower-concurrency rerun uses a separate temporary SQLite database per test process.

Remaining scope includes a repository-wide access review, cross-device approval and retry handling, complete shared-kitchen authorization, multilingual browser and hardware testing, measured recipe shortages through checkout and cooking, proactive notification preferences, and an interactive refrigerator and pantry. The dashboard has live counts, not an item-level 3D environment. No release or pull request yet.
Final rerun of all 15 configured test files with two workers passed 96 of 96 tests, zero skipped, in 69.8 seconds.
