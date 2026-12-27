# Kitchen Mate | Phase 1 project audit

26 December 2026 · Local working tree on feature/maya-full-app-intelligence at 3c6fe34. GitHub returned [0d5d4cb on main](https://github.com/goutham2027eg/KitchenMate/commit/0d5d4cb5fab42239887d2821301b4ecb3eb9ce80). These are different snapshots. This audit includes 20 pre-existing tracked changes (three deletions) and five untracked files. It does not describe the deployed build.

**Decision. Preserve the existing application. Production readiness remains unverified.** Local HTTP tests demonstrate inventory, recipes, shopping, per-session notifications and several security controls. No complete run passed all 96 tests. Two environment-sensitive assertions need separate investigation.

Read [feature evidence](EXISTING_FEATURES.md), [architecture and module dependencies](ARCHITECTURE_MAP.md), [interface review](UI_UX_AUDIT.md) and [approval gates](IMPLEMENTATION_ROADMAP.md).

## Findings in priority order

| Priority | Evidence and consequence | Verification needed |
|---|---|---|
| High | src/db/sqliteClient.ts:30-37 defaults to /tmp on Vercel. src/eventManager.ts stores connections in a process Map. server.ts:4042 guards local startup. An instance change can lose local state or miss live updates. Firestore sync covers selected collections only. | Establish the actual deployment topology. Verify restart recovery, two-instance event delivery, scheduled jobs and WebSocket support before promising hosted durability. |
| High | server.ts:2199 and 2381 check presence and string length on package and bill scans. productLookupService.ts:779,882 splits data URIs for model input. Smart Scanner has stronger binary checks and a 10 MB decoded cap. | Compare all paths with identical malformed, oversized and wrong-type fixtures. Verify rejection before provider calls and check privacy settings across each path. |
| High | server.ts session middleware can persist after response finish. store.ts:335-440 copies multiple collections and returns false on a persistence error. A successful response on this path can precede a failed write. | Simulate disk failure on a disposable database. Identify endpoints already persisting explicitly. Verify what the client sees after restart. |
| Medium | server.ts:112-114 parses up to 20 MB globally before API throttles at 352-356. CSP at 188 permits inline script and remote runtime dependencies. | Measure memory under ordinary concurrent uploads. Plan route-specific limits and inventory inline handlers before changing policy. |
| Medium | Direct Gemini calls in mealPlanService, productLookupService and smartScannerService coexist with providerManager. Health status alone cannot demonstrate feature-level fallback. | Exercise offline, privacy, timeout and missing-key behavior separately for each service. |
| Medium | TypeScript strict mode is off. The compiler excludes tests and browser scripts. server.ts has 4,102 lines and 163 direct HTTP method registrations by text count. | Add focused contract checks before extraction. Preserve aliases, auth and middleware order. |

## Verification record

Windows, Node v24.14.1. Ran npm run lint and npm run lint:rules without diagnostics. All 19 static/js files passed node --check. Nunjucks parsed 14 templates. A literal src/href check found no missing local static or assets targets. This excludes computed URLs and runtime requests.

Initial six-suite diagnostic with forced memory passed 34/35. NTF-07 explicitly needs a temporary file. Removing KM_SQLITE_IN_MEMORY restored its file-backed restart check. The following PowerShell reproduces the 15 configured suites serially with test-created databases. Use a clean test environment with local mail capture.

~~~powershell
$env:KM_NO_LISTEN='1'
$env:KM_FORCE_NATIVE_VOICE='1'
$env:TEMP=$PWD.Path
$env:TMP=$PWD.Path
$suites=((Get-Content package.json -Raw | ConvertFrom-Json).scripts.test -split ' ')[2..16]
node --import tsx --test --test-concurrency=1 @suites
~~~

- With DOTENV_CONFIG_PATH=NUL and GEMINI_API_KEY cleared, two runs each passed 95/96. UNI-04 failed at tests/unified_notifications.test.ts:470 on sendRes.ok. The test had already checked milestones and template output. Later assertions did not execute in those runs.
- With local environment loading, 95/96 passed. UNI-04 passed. MAYA-02 at tests/maya_voice_transfer.test.ts:183 expected fallback_to_browser true after HTTP 200. Inspect which TTS backend answered before diagnosing an outage. Configuration changed between runs, so causation is unresolved.
- With normal local configuration, node --import tsx --test tests/unified_notifications.test.ts passed 7/7 separately.

No production build during the read-only inspection because it writes the Firebase bundle and dist. No Firestore emulator, live sign-in, real device, browser layout, performance benchmark, production database or deployment verification. Test fixtures do not establish external service availability. No credentials or personal data are included.
