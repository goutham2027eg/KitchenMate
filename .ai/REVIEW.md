# ChatGPT / Human Review Handoff

## Review status
No review submitted yet.

## Reviewer checklist
For each pull request, review:
1. Correctness against the task acceptance criteria.
2. Regressions in existing inventory, fridge/pantry, expiry, notifications, meal planning, authentication, and Maya AI behavior.
3. Security: authorization, session isolation, input validation, XSS, CSRF where applicable, secrets, rate limits, CSP, prompt injection, and privacy.
4. Data integrity: SQLite migrations, rollback behavior, Firebase sync, backups, and user isolation.
5. Reliability: offline operation, provider timeouts, retries, circuit breakers, and graceful errors.
6. Accessibility, responsive layout, keyboard navigation, and Tamil/English/Tanglish support where applicable.
7. Test quality and CI results.

## Feedback format
For every finding include:
- Severity: Critical / High / Medium / Low
- File and line (if known)
- Evidence and impact
- Required correction
- Suggested regression test

## Decision
- [ ] APPROVE
- [ ] REQUEST CHANGES
- [ ] COMMENT / NEEDS HUMAN DECISION

Do not approve based only on a green build. Do not request changes for stylistic preference without a concrete benefit.
