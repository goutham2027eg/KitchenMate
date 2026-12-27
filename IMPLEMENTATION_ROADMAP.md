# Implementation roadmap | Approval gates

## Phase 1 · Review now

Confirm the local working tree as the baseline. Review the [audit](PROJECT_AUDIT.md), [feature evidence](EXISTING_FEATURES.md), [module map](ARCHITECTURE_MAP.md) and [screen inventory](UI_UX_AUDIT.md). The two configuration-sensitive tests remain open. No change to application behavior is proposed for this phase.

## Phase 2 · Only after approval

Map the 16 requested experiences to existing routes and embedded panels. Resolve landing versus pantry, recipe deep links, scanner entry, account placement and budget terminology. Verify Figma editing access before relying on it. Inventory Canva originals and Adobe capabilities. Deliver desktop, tablet and mobile states, component specifications, error and empty states, accessible interactions and prototype journeys. If editing access is unavailable, supply manual import assets and specifications. Stop for design approval.

## Phase 3 · Approved frontend

Checkpoint existing changes first. Preserve template IDs, event listeners, localization, privacy and API contracts. Check shared navigation and account controls before pantry, cart, rescue, Maya, analytics and settings. For each page record browser screenshots, keyboard and zoom results, console errors and network requests. Compare bundle transfer and interaction timing to an unchanged baseline. Stop and report.

## Phase 4 · Reliability and integration

1. Reproduce UNI-04 with explicit local mail transport and MAYA-02 with explicit native and browser-only TTS settings. Record selected providers without secrets. Require both intended paths to pass.
2. Check scanner validation and privacy parity before paid or external calls. Exercise model timeouts and malformed responses. Confirm no unreviewed inventory write.
3. Test disposable database write failure, restart, independent sessions and cloud merge behavior. Verify notification delivery across the actual hosting topology. Document compatibility before changing any response.
4. Exercise real sign-in, mobile microphone permission, Tamil, English and Tanglish, offline recovery, camera capture, chart reconciliation and end-to-end expiry delivery with authorized test accounts.

## Phase 5 · Release evidence

Run compiler, rules lint, production build, configured suites and separate Firestore emulator checks. Record browser accessibility, performance and security findings with reproducible evidence. Reconcile all twelve workflows, document remaining limitations and update the requested release documentation. Require a clean reproducible run and explicit decisions on unresolved risks before declaring readiness. Deployment, destructive data operations and Git publication remain separately gated.
