# Kitchen Mate AI Task Queue

## Active task: Initial repository health audit

**ID:** KM-AI-001  
**Priority:** P0  
**Status:** READY  
**Branch:** `ai/health-audit`

### Goal
Audit the current Kitchen Mate repository and identify the highest-priority correctness, security, reliability, accessibility, and user-experience problems before implementing feature work.

### Scope
- Trace the real application entry point and startup scripts.
- Inspect authentication/session handling, authorization boundaries, secrets handling, and security middleware.
- Inspect SQLite persistence/migrations and Firebase synchronization boundaries.
- Inspect Maya AI provider selection, offline fallback, voice privacy, and error handling.
- Inspect inventory, fridge/pantry, expiry, notifications, and meal-planning flows.
- Inspect current test coverage and CI/build reproducibility.
- Check for dead routes, broken navigation, missing handlers, and frontend/backend contract mismatches.

### Required deliverables
1. A prioritized findings report in `reports/AI_HEALTH_AUDIT.md`.
2. Each finding must include severity (Critical/High/Medium/Low), affected file/route, reproducible evidence, user impact, and a minimal proposed fix.
3. Run the existing checks and record exact outcomes.
4. Do not make broad refactors or implement unrelated features during this audit.
5. If a Critical security issue is confirmed, describe the safe containment/fix and request human approval before a potentially breaking change.

### Acceptance criteria
- Audit report is committed on a dedicated branch and opened as a pull request.
- Existing tests are not weakened or removed.
- No secrets or real user data are included in the report.
- Test results distinguish new failures from pre-existing failures.

## Queue protocol
- Only work on one READY task at a time.
- Before coding, copy the task ID, acceptance criteria, and branch into the PR description.
- After a task is complete, change its status to REVIEW and append a concise result to `STATUS.md`.
- Do not silently invent the next task. Propose the next task in the PR or report and wait for a new READY task or explicit human approval.
