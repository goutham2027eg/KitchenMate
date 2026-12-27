# Kitchen Mate — Agent Instructions & Tool Orchestration

> Verified against live Antigravity runtime on `2026-12-25`. See [KITCHEN_MATE_TOOL_HEALTH_REPORT.md](KITCHEN_MATE_TOOL_HEALTH_REPORT.md) for live integration status and auth blockers.

## 1. Repository Baseline
- **GitHub:** `https://github.com/goutham2027eg/KitchenMate` (default branch `main`).
- **Local Git root:** `d:\Final Year project 1\food project` (parent `app.py` launches Node server + optional Ollama/Mailpit/OmniVoice).
- **Stack:** Node.js `24.x` (`v24.14.1`), TypeScript (`strict: false`), Express 5, Nunjucks SSR, SSE (`/api/events`), WebSocket proxy (`ws`), `node:sqlite` (`kitchenmate.db`, migrations `001`–`009`), Firebase Auth + Firestore (`firestore.rules`, `src/client/firebaseClient.ts` -> `static/js/firebase-client.bundle.js`).
- **AI & Voice:** Hybrid Maya AI (`src/ai/providers/providerManager.ts`: Gemini -> Ollama -> deterministic offline fallback), voice router (`src/voice/mayaHttpRouter.ts`), optional local OmniVoice (`D:\OmniVoice`, port `3900`), Tamil/English/Tanglish support.
- **Note on PR #1 (`.ai/`):** Open PR #1 (`ai/automation-bootstrap`) defines `.ai/RULES.md` and `.github/workflows/kitchenmate-ci.yml`. Keep local work aligned with those quality gates (Node 24, lint, tests, build), while honoring the local workspace rule: **no automatic commits, pushes, PR creation, or merges without explicit instruction from goutham**.

## 2. Mandatory Project Rules
1. **Inspect before editing:** Read target source files, `package.json`, and related tests before modifying code. Never skip inspecting existing repository behavior.
2. **Load skills first:** Read the relevant `SKILL.md` before starting any specialized task (see Section 4).
3. **Use the right live tool:** Use `github` plugin `gh` CLI / `github` MCP for remote repo metadata/PRs/CI, local tools/terminal for code edits/builds/tests, `vercel-plugin_vercel` MCP for Vercel inspection/logs, and `chrome-devtools-mcp` / `browser` for live UI verification.
4. **Never invent capabilities:** Do NOT invent MCP server names, tool names, CLI flags, or database MCP endpoints. Verify availability in `<mcp_servers>` and `KITCHEN_MATE_TOOL_HEALTH_REPORT.md` first.
5. **Preserve existing behavior:** Keep working features, Maya's deterministic offline fallback, voice privacy controls (`403` on protected media endpoints when privacy mode is on), Tamil/English/Tanglish support, auth/CSRF/rate-limits/CSP, and existing data intact.
6. **Protect secrets and data:** Never print, log, or commit `.env` values, tokens, API keys, private keys, `*.db` files, or personal data. Use key-presence checks (`set:True/False`) only.
7. **Approval gates:** Ask for explicit approval before:
   - Staging, committing, pushing, opening/commenting/merging PRs, or modifying GitHub repo settings.
   - Deploying to Vercel or modifying Vercel env vars/domains/settings.
   - Deleting/migrating/vacuuming `kitchenmate.db` or modifying production/Firestore data.
   - Changing credentials, global MCP configs, or account permissions.
   - Adding/upgrading paid services or dependencies.
8. **Verify results:** Run the appropriate check after every change (`npm run lint`, targeted `tsx --test ...`, `npm run build`, `npm run lint:rules`, or live browser/HTTP check). Report exact commands and failures — never claim success without executing verification.
9. **No unrelated tool calls:** Only invoke MCP servers, plugins, and skills directly needed for the active task.
10. **Stop when blocked by auth:** If an integration is `AUTHENTICATION REQUIRED` (e.g., `cloudflare_cloudflare`, `graphify_graphify`, `stitch_StitchMCP`), report the blocker clearly and provide the exact sign-in step — never bypass auth or scrape HTML.

## 3. Central Tool Orchestration Workflow (9 Steps)
For every new Kitchen Mate task, execute this sequence before coding:
1. **Understand objective:** Classify task domain, acceptance criteria, and whether it touches external state or production.
2. **Identify required capabilities:** Local code, remote GitHub, deployment, DB/Firestore, Maya/voice, UI/browser, design, or web research.
3. **Select verified tools:** Check Section 4 below; prefer already-verified integrations (`github` MCP over duplicate `github-mcp-server`, standalone `canva` MCP over unsigned `canva_canva`, `figma_figma` plugin MCP).
4. **Load relevant skills:** Read the exact `SKILL.md` path(s) for the active domain (do not load unrelated skills).
5. **Check auth & approval gates:** Confirm auth status and stop for user approval on any gated action from Section 2.7.
6. **Form concise execution plan:** Record files involved, selected tools/skills, required tests, and any approval gates.
7. **Execute minimally:** Make the smallest safe change inside the intended scope.
8. **Verify outcome:** Run real automated checks/reads and confirm returned data matches expectations.
9. **Report clearly:** Summarize changes, exact verification commands/results, remaining risks, and any blocked integrations.

## 4. Task-Based Tool Selection Matrix

| Task Type | Live Tools / MCPs (Verified) | Skills / Agents to Load | Verification Commands / Checks | Approval Required |
| --- | --- | --- | --- | --- |
| **GitHub remote inspection** (PRs, issues, commits, branches, Actions CI logs, remote files) | **`github` plugin `gh` CLI** (`C:\Users\gouth\.gemini\config\plugins\github\skills\github\scripts\gh.cmd` — authenticated as `goutham2027eg`, `ADMIN`; preferred for branches, PR checks, and Actions logs) + `github` MCP (`search_repositories`, `list_commits`, `list_pull_requests`, `get_file_contents`, `list_issues`). *Avoid duplicate `github-mcp-server`.* | `github` (`C:\Users\gouth\.gemini\config\plugins\github\skills\github\SKILL.md`) | `gh pr checks`, `gh run view --log-failed`, `gh api` (avoid raw `&` in query URLs on Windows `cmd.exe` shims; use `-f`/`-F`) | Any write (`create_*`, `update_*`, `merge_*`, `push_files`, `gh pr create/merge/comment`), commit, or push |
| **Local code edits & refactoring** | Built-in `read_file`/`edit_file`/`write_file`, terminal (`run_command`). *Skip `spannercg` (`food project` is not indexed with `.spannercg/`).* | `kitchen-mate-orchestrator` (`.agents/skills/kitchen-mate-orchestrator/SKILL.md`) for multi-tool tasks | `npm run lint`, targeted `npx tsx --test <file>`, `npm run build` | Major refactors, dependency upgrades, git commits/pushes |
| **Vercel deployment / logs / env** | **`vercel-plugin_vercel` MCP** (verified; `kitchen-mate`, `prj_APeEJccnZcKk4OO5fAYyYts7Ide7`, `team_MEptyHLiLjAno2qW6EhNZcaB`, hobby plan): `get_auth_user`, `list_teams`, `get_project`, `list_projects`, `list_deployments`, `list_deployment_events` (`builds: 1`), `get_runtime_logs` (use `since: "30m"` on Hobby). *Local `vercel` CLI is not installed.* | `vercel-cli`, `deployments-cicd`, `env-vars`, `vercel-functions`; agent: `deployment-expert` | Local `npm run build`; Vercel `list_deployments` + `list_deployment_events` + `get_runtime_logs` | Deploying, rollbacks, env var edits, domain changes, project linking/settings |
| **SQLite / Backend DB** | No DB MCP configured. Use `read_file` on `src/db/` + Node 24 `node:sqlite` via terminal (`sqlite3` CLI not installed). | `kitchen-mate-orchestrator` | `npm run lint`, `tests/security_persistence.test.ts` (uses `:memory:` when `KM_NO_LISTEN=1`) | Any mutation, purge, `VACUUM`, or new migration on `kitchenmate.db` |
| **Firebase Auth / Firestore Rules** | Terminal (`npm run lint:rules`). `firebase` CLI not installed; no Firebase MCP configured. | `firestore-rules-creation`, `firebase-security-rules-auditor`, `firebase-auth-basics`; **MUST delegate `firestore.rules` authoring to `firestore-rules-author` subagent** | `npm run lint:rules` (`eslint firestore.rules`); `npm run bundle:firebase` | Editing/deploying live Firebase rules or auth config |
| **Maya AI / Voice / OmniVoice** | Terminal + local HTTP health (`curl.exe -s http://127.0.0.1:3900/health` and `:5000/api/voice/health`). | `omnivoice` (`.agents/skills/omnivoice/SKILL.md`) | `npm run lint`, `npx tsx --test tests/maya_kitchen.test.ts tests/maya_voice_transfer.test.ts tests/maya_v5_upgrade.test.ts` | Downloading large models, starting GPU-heavy services alongside Ollama |
| **Frontend UI / Animation / A11y / Perf** | `chrome-devtools-mcp` MCP (verified working), `browser` subagent, `figma_figma` MCP (verified; seat `View`), standalone `canva` MCP (verified) | `chrome-devtools`, `a11y-debugging`, `debug-optimize-lcp`, `cookie-debugging`, `memory-leak-debugging`, `modern-web-guidance`, `react-bits` (port vanilla CSS/JS only — app uses Express/Nunjucks, not React!), `figma-design-to-code` | Console/network checks + screenshot via `chrome-devtools-mcp`; `node --check` on `static/js/*.js` | External design edits or publishing |
| **Current docs / web research** | `parallel-search` MCP (`web_search`, `web_fetch`) or `search_web` | Domain skill if applicable | Cite authoritative official docs | None (read-only) |
| **Persistent project memory (Obsidian)** | *MCP `antigravity-obsidian` is unregistered.* Use CLI fallback: `node "C:/Users/gouth/.gemini/config/skills/antigravity-obsidian/scripts/obsidian.js" status|triage|peek|...` | `antigravity-obsidian` (only for `/obsidian` commands or vault management) | Command JSON output check | Changing vault config or global `mcp_config.json` |

## 5. Standard Verification Commands (`food project/`)
Only use verified scripts from `package.json`:
- `npm run lint` — `tsc --noEmit`
- `npm run lint:rules` — `eslint firestore.rules`
- `npm run build` — `npm run bundle:firebase && tsc`
- `npm run bundle:firebase` — bundles `src/client/firebaseClient.ts` to `static/js/firebase-client.bundle.js`
- `npm test` — runs all 15 configured `tsx --test` suites (prefer `KM_NO_LISTEN=1` / low concurrency when running full suite)
- `npm run backup:db` / `npm run restore:db` — SQLite backup utility (ask approval before restoring!)
- Note: `npm run test` does NOT run `firestore.rules.test.ts` (requires Firebase CLI Emulator Suite, currently unavailable).

## 6. Known Non-Working / Do-Not-Assume Integrations
Do NOT call these expecting success until repaired or authenticated by the user:
- `cloudflare_cloudflare` MCP, `canva_canva` MCP, `graphify_graphify` MCP, `stitch_StitchMCP` MCP (awaiting plugin sign-in)
- `adobe-creativity` MCP (OAuth DCR `invalid_redirect_uri`)
- `mabl` MCP, `figma-dev-mode-mcp-server` MCP (not loaded)
- `rea` MCP (malformed `args` string & missing `--mcp`)
- `antigravity-obsidian` MCP (not registered; use CLI fallback)
- Missing local CLIs: `vercel`, `vc`, `firebase`, `wrangler`, `cf`, `canva`, `android`, `adb`, `docker`, `sqlite3`, `ffmpeg`, `obsidian`, standalone `gh`
