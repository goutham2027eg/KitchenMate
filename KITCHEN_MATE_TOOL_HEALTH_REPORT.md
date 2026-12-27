# Kitchen Mate — Tool & Integration Health Report

**Audit Date:** 2026-12-25
**Workspace:** `d:\Final Year project 1`
**Git Repository:** `d:\Final Year project 1\food project` (`https://github.com/goutham2027eg/KitchenMate`)
**Active Local Branch:** `feature/maya-full-app-intelligence` @ `3c6fe34`
**Audit Mode:** Non-destructive read-only verification + safe local rule/orchestration repair. No credentials modified, no configs deleted, no deployments triggered, no GitHub writes performed.

> **Security Note:** No tokens, `.env` values, API keys, passwords, or private credentials are printed in this report. Secret presence is reported strictly as boolean/length metadata.

---

## Executive Summary

| Status | Count (MCP / Core Integrations) | Summary |
| --- | --- | --- |
| **WORKING** | 8 MCP servers + `github` plugin (`gh` CLI) + local terminal + Obsidian CLI + Node `node:sqlite` + built-in `browser` subagent | `github` plugin (`gh` CLI signed in as `goutham2027eg`, `ADMIN`), `vercel-plugin_vercel` (`goutham2027eg-8501`, hobby), `github`, `github-mcp-server` (duplicate), `canva` (standalone), `figma_figma` (plugin), `chrome-devtools-mcp`, `parallel-search`, `spannercg_spannercg` (unindexed locally), terminal/build tooling |
| **AUTHENTICATION REQUIRED** | 5 | `canva_canva`, `cloudflare_cloudflare`, `graphify_graphify`, `stitch_StitchMCP`, `adobe-creativity` (broken OAuth DCR) |
| **CONNECTION FAILED** | 1 | `rea` (`args` is a string instead of array and missing `--mcp` flag) |
| **DISABLED** | 0 | No plugin is explicitly disabled in `config.json` |
| **PERMISSION BLOCKED** | 0 | No live call returned a 403 permission denial during read-only tests (GitHub write/PR creation permissions were intentionally not exercised) |
| **NOT AVAILABLE** | 3 MCPs + 12 missing CLIs + 4 offline local services | `mabl`, `figma-dev-mode-mcp-server`, `antigravity-obsidian` (unregistered MCP; CLI works); missing CLIs: `vercel`/`vc` (1 tool), `firebase`, `wrangler`, `cf`, `canva`, `android`, `adb`, `docker`, `sqlite3`, `ffmpeg`, `obsidian`, standalone `gh` |

### Key Root Causes Found for Inconsistent Tool Usage
1. **Unloaded workspace rules (`Invalid rule trigger: CORTEX_MEMORY_TRIGGER_UNSPECIFIED`):** Both `.agents/rules/project-rules.md` files lacked YAML frontmatter (`trigger: always_on`), causing Antigravity's rule engine (`rules.go:907`) to reject them silently. No `AGENTS.md` existed at either root. **(Fixed in this audit.)**
2. **Duplicate & conflicting MCP definitions:**
   - `github` and `github-mcp-server` both run `@modelcontextprotocol/server-github` with the same PAT (and produce shutdown errors `exit status 1`).
   - `canva` (standalone `mcp-remote`, working) overlaps `canva_canva` (plugin MCP, unsigned).
   - `figma_figma` (plugin MCP, working) overlaps `figma-dev-mode-mcp-server` (global `mcp_config.json`, not loaded).
   - `chrome-devtools-mcp` (working) has a duplicate schema cache directory `chrome_devtools`.
3. **Antigravity plugin remote-OAuth backend issue:** Logs previously recorded `starting its sign-in on the server failed: the server is temporarily unavailable: <plugin> is not installed for local clients on the server` for `canva_canva` and `cloudflare_cloudflare` (and `vercel-plugin_vercel`, which subsequently signed in and is now **WORKING**).
4. **Unregistered `antigravity-obsidian` MCP:** Global rule `obsidian-brain.md` instructs calling `obsidian_read`/`obsidian_save`, and stale tool schemas remain on disk, but the server is missing from `C:\Users\gouth\.gemini\config\mcp_config.json`.
5. **Missing `vercel` / `firebase` / `ffmpeg` CLIs:** `vercel`, `firebase`, `wrangler`, `cf`, `canva`, `android`, `adb`, `docker`, `sqlite3`, `ffmpeg`, and `obsidian` are absent from `PATH`. (`gh` via Antigravity's GitHub plugin shim is now authenticated and **WORKING**.)
6. **Zero orchestration matrix:** Previously, project rules only contained a 6-line Git commit restriction with no mapping between Kitchen Mate tasks, live tools, and installed skills. **(Fixed via `AGENTS.md` + `kitchen-mate-orchestrator` skill.)**

---

## 1. Installed Plugins (13)

All 13 plugins are installed under `C:\Users\gouth\.gemini\config\plugins\` (165 `SKILL.md` files total, including upstream/nested copies).

| Plugin | Version | Auth / MCP Status | Relevant to Kitchen Mate? | Capabilities / Notes |
| --- | --- | --- | --- | --- |
| `github` | `0.0.18` | **WORKING** (signed in post-audit) | **Yes (High)** | `gh` CLI shim authenticated as `goutham2027eg` (`ADMIN`, scopes `gist, read:org, repo, workflow`). 1 skill (`github`). Preferred for PR checks, Actions logs, and API queries. |
| `vercel-plugin` | `0.57.0-agy.1246ba50` | **WORKING** (signed in post-audit) | **Yes (High)** | `vercel-plugin_vercel` MCP (`https://mcp.vercel.com`) verified (`get_auth_user`, `list_teams`, `get_project`, `list_projects`, `list_deployments`, `get_runtime_logs`, `list_deployment_events`); 50 skills (incl. `upstream/`), 3 agents (`ai-architect`, `deployment-expert`, `performance-optimizer`). |
| `firebase` | `1.0.3-agy.d2375b50` | **WORKING** (skills/rules/agent; CLI **NOT AVAILABLE**) | **Yes (High)** | 13 skills, 1 rule (`remote-env-auth.md`), 1 mandatory agent (`firestore-rules-author`). No MCP; `firebase` CLI not installed. |
| `chrome-devtools-plugin` | `1.14.0` | **WORKING** (via standalone `chrome-devtools-mcp`) | **Yes (High)** | 7 skills (`chrome-devtools`, `a11y-debugging`, `debug-optimize-lcp`, `cookie-debugging`, `memory-leak-debugging`, `inspect-in-devtools`, `troubleshooting`). |
| `figma` | `2.2.239-agy.82ddeba0` | **WORKING** | **Yes (Medium)** | `figma_figma` MCP verified (`whoami` OK; seat `View`, starter tier); 38 skill dirs (duplicated across layout dirs). |
| `modern-web-guidance-plugin` | `1.0.5` | **WORKING** (skills only) | **Yes (Medium)** | 2 skills (`modern-web-guidance`, `chrome-extensions`). |
| `canva` | `1.2.0-agy.6746c964` | **AUTHENTICATION REQUIRED** (plugin MCP); **WORKING** via standalone `canva` MCP | **Yes (Low/Assets)** | 15 skills; log warning: `plugin.json` `"skills"` array ignored per Agent Plugins spec 1.0.0. |
| `spannercg` | `0.1.19` | **WORKING** (server reachable; repo unindexed) | Optional | `spannercg_spannercg` MCP (1 eager tool `spannercg_explore`), 2 skills, 1 rule (`AGENTS.md`). Kitchen Mate has no `.spannercg/` index. |
| `graphify` | `1.0.0` | **AUTHENTICATION REQUIRED** | Optional | `graphify_graphify` MCP (`https://api.graphify.com/mcp`) awaiting sign-in; 1 rule (`graphify.md`). |
| `stitch` | `1.2.6` | **AUTHENTICATION REQUIRED** | Optional | `stitch_StitchMCP` stdio MCP; `stitch` `api_key` not connected; 9 skills. |
| `cloudflare` | `1.0.4-agy.b60dbb07` | **AUTHENTICATION REQUIRED** | Low (not used by Kitchen Mate) | `cloudflare_cloudflare` MCP awaiting sign-in; 24 skills, 1 rule (`workers.md`/`workers.mdc`). |
| `android-cli-plugin` | `1.0.16625370` | **NOT AVAILABLE** (CLI missing) | Low (not used by Kitchen Mate) | 3 skills; `android` / `adb` binaries and Android SDK not found. |
| `google-antigravity-sdk` | `0.0.9` | **WORKING** (skills only) | Low | 1 skill (`google-antigravity-sdk`). |

---

## 2. Connected & Configured MCP Servers (17 + 1 Stale Cache)

| MCP Server | Source | Transport / Target | Tools (Cached) | Status | Verified Safe Read-Only Test / Evidence |
| --- | --- | --- | --- | --- | --- |
| `github` | `mcp_config.json` | stdio (`npx -y @modelcontextprotocol/server-github`, PAT set len=40) | 26 | **WORKING** | Verified `search_repositories`, `list_commits`, `list_pull_requests`, `get_file_contents` (`package.json`), `list_issues`, `get_pull_request_status` (PR #1 & #2) on `goutham2027eg/KitchenMate`. |
| `github-mcp-server` | `mcp_config.json` | stdio (exact duplicate of `github`) | 26 | **WORKING** | Verified `search_repositories`. Duplicate causes shutdown exit-status-1 noise in logs. |
| `canva` | `mcp_config.json` | stdio (`npx -y mcp-remote https://mcp.canva.com/mcp`) | 39 | **WORKING** | Verified `get-logged-in-account-details` -> `Goutham Kandhasamy` (team ID `oBYQl_ob97Q-groA-R7PH8`). |
| `figma_figma` | plugin `figma` | HTTP (`https://mcp.figma.com/mcp`) | 60 (+ instructions) | **WORKING** | Verified `whoami` -> `Goutham K` (`goutham2027eg@gmail.com`, seat `View`, starter tier, admin role). |
| `chrome-devtools-mcp` | `mcp_config.json` | stdio (`npx -y chrome-devtools-mcp@latest`) | 38 | **WORKING** | Verified `list_pages` -> `1: about:blank [selected]`. |
| `parallel-search` | `mcp_config.json` | stdio (`npx -y mcp-remote https://search.parallel.ai/mcp`) | 2 (+ instructions) | **WORKING** | Verified `web_search` returned live Node.js 24 LTS results. (Note: `docs.parallel.ai` recommends migrating to `https://mcp.parallel.ai/mcp` when convenient; legacy endpoint still works.) |
| `spannercg_spannercg` | plugin `spannercg` | stdio (`npx -y @google-cloud/spannercg@0.1.19 serve --mcp`) | 1 (eager) | **WORKING** | Verified `spannercg_explore` returned clean response: `food project` is not indexed (no `.spannercg/`). |
| `vercel-plugin_vercel` | plugin `vercel-plugin` | HTTP (`https://mcp.vercel.com`) | 324 (+ instructions) | **WORKING** | Verified `get_auth_user` (`goutham2027eg-8501`, hobby), `list_teams`, `get_project` (`kitchen-mate`), `list_projects`, `list_deployments` (5), `get_runtime_logs` (`since: "30m"`), `list_deployment_events` (build logs). |
| `canva_canva` | plugin `canva` | HTTP (`https://mcp.canva.com/mcp`) | 32 | **AUTHENTICATION REQUIRED** | `list_plugin_accounts`: waiting on sign-in. Log: `canva is not installed for local clients on the server`. Use standalone `canva` MCP instead. |
| `cloudflare_cloudflare` | plugin `cloudflare` | HTTP (`https://mcp.cloudflare.com/mcp`) | — | **AUTHENTICATION REQUIRED** | `list_plugin_accounts`: waiting on sign-in. Log: `cloudflare is not installed for local clients on the server`. |
| `graphify_graphify` | plugin `graphify` | HTTP (`https://api.graphify.com/mcp`) | 29 (+ instructions) | **AUTHENTICATION REQUIRED** | `list_plugin_accounts`: waiting on sign-in. |
| `stitch_StitchMCP` | plugin `stitch` | stdio (`${PLUGIN_ROOT}/mcp_server.mjs`) | — | **AUTHENTICATION REQUIRED** | `list_plugin_accounts`: `stitch` `api_key` not connected. |
| `adobe-creativity` | `mcp_config.json` | HTTP (`https://adobe-creativity.adobe.io/mcp`) | 0 | **AUTHENTICATION REQUIRED** | Log: `OAuth setup failed for adobe-creativity: dynamic client registration failed: registration failed: invalid_redirect_uri`. |
| `rea` | `mcp_config.json` | stdio (`node C:/Users/gouth/.gemini/tools/rea/scripts/rea.mjs`) | 0 | **CONNECTION FAILED** | Target file exists, but `"args"` is a string (not JSON array) and omits required `"--mcp"` flag (`rea.mjs` line 15). Not loaded in session. |
| `mabl` | `mcp_config.json` | HTTP (`https://mcp.mabl.com/mcp`) | 0 | **NOT AVAILABLE** | Not loaded in active `<mcp_servers>`; no schema cache directory; no log error captured. |
| `figma-dev-mode-mcp-server` | `mcp_config.json` | HTTP (`https://mcp.figma.com/mcp`) | 0 | **NOT AVAILABLE** | Not loaded in active `<mcp_servers>`; redundant with working `figma_figma` plugin MCP. |
| `antigravity-obsidian` | unregistered (`mcp/` cache only) | stdio (`scripts/mcp-server.js` exists) | 4 (cached) | **NOT AVAILABLE** | Absent from `C:\Users\gouth\.gemini\config\mcp_config.json` despite global rule `obsidian-brain.md`. CLI fallback works. |
| `chrome_devtools` | stale cache dir only | — | 38 (cached) | **NOT AVAILABLE** | Stale/duplicate schema folder alongside `chrome-devtools-mcp`. |

Also note: `C:\Users\gouth\.gemini\antigravity-ide\mcp_config.json` exists with size `0` bytes (empty).

---

## 3. Available MCP Tools (Summary by Active Server)

- **`github` / `github-mcp-server` (26 each):** `add_issue_comment`, `create_branch`, `create_issue`, `create_or_update_file`, `create_pull_request`, `create_pull_request_review`, `create_repository`, `fork_repository`, `get_file_contents`, `get_issue`, `get_pull_request`, `get_pull_request_comments`, `get_pull_request_files`, `get_pull_request_reviews`, `get_pull_request_status`, `list_commits`, `list_issues`, `list_pull_requests`, `merge_pull_request`, `push_files`, `search_code`, `search_issues`, `search_repositories`, `search_users`, `update_issue`, `update_pull_request_branch`. *(Missing `list_branches` — use `git ls-remote --heads origin`.)*
- **`parallel-search` (2):** `web_search`, `web_fetch`.
- **`spannercg_spannercg` (1 eager):** `spannercg_explore`.
- **`chrome-devtools-mcp` (38):** `click`, `close_page`, `drag`, `emulate`, `evaluate_script`, `fill`, `fill_form`, `get_console_message`, `get_css_styles`, `get_devtools_comments`, `get_network_request`, `handle_dialog`, `hover`, `lighthouse_audit`, `list_console_messages`, `list_network_requests`, `list_pages`, `navigate_page`, `new_page`, `open_devtools`, `performance_analyze_custom_track`, `performance_analyze_insight`, `performance_start_trace`, `performance_stop_trace`, `press_key`, `resize_page`, `resolve_devtools_comment`, `reveal_in_devtools`, `screencast_start`, `screencast_stop`, `select_page`, `set_logpoints`, `take_heapsnapshot`, `take_screenshot`, `take_snapshot`, `type_text`, `upload_file`, `wait_for`.
- **`canva` (39):** `autofill-design`, `comment-on-design`, `copy-design`, `create-brand-template-draft`, `create-design`, `create-design-from-brand-template`, `create-folder`, `create-upload-url`, `edit-design`, `export-design`, `generate-image`, `get-assets`, `get-brand-template-dataset`, `get-create-design-async-job`, `get-design-dataset`, `get-design-pages`, `get-export-formats`, `get-generate-image-job`, `get-logged-in-account-details`, `get-separate-image-layers-job`, `help`, `import-design-from-url`, `list-brand-kits`, `list-comments`, `list-folder-items`, `list-replies`, `merge-designs`, `move-item-to-folder`, `publish-brand-template`, `read-design`, `remove-background`, `reply-to-comment`, `resize-design`, `resolve-shortlink`, `search-brand-templates`, `search-designs`, `search-folders`, `separate-image-layers`, `upload-asset-from-url`.
- **`figma_figma` (60):** `add_code_connect_map`, `create_branch`, `create_custom_skill`, `create_generative_plugin`, `create_new_file`, `create_session`, `create_shader`, `download_assets`, `edit_custom_skill`, `export_video`, `generate_diagram`, `generate_figma_design`, `generate_image`, `generate_vector_illustration`, `get_code_connect_map`, `get_code_connect_suggestions`, `get_comments`, `get_context_for_code_connect`, `get_design_context`, `get_figjam`, `get_generative_plugin`, `get_interaction_context`, `get_libraries`, `get_library_guidelines`, `get_metadata`, `get_motion_context`, `get_screenshot`, `get_shader`, `get_variable_defs`, `html_to_figma`, `list_file_shaders`, `list_generative_plugins`, `list_library_guidelines`, `list_shaders`, `save_file_version`, `search_design_system`, `send_code_connect_mappings`, `send_code_to_figma`, `send_feedback`, `set_comment_resolved_state`, `update_generative_plugin`, `update_library_guidelines`, `update_shader`, `upload_assets`, `use_figma`, `weave_*` (14 tools), `whoami`.

---

## 4. Relevant Skills, Agents & Rules

### Kitchen Mate Relevant Skills (All Referenced Files Verified)
| Scope | Skill | Key Referenced Files Verified | Status |
| --- | --- | --- | --- |
| Project (`.agents/skills/`) | `omnivoice` | `D:\OmniVoice`, `.venv\Scripts\python.exe`, `.hf-cache`, `api_server.py`, `start_server.ps1`, `voices/` (empty), `app.py`, `src/voice/mayaTtsAdapter.ts`, `mayaSuperEngine.ts`, `mayaHttpRouter.ts`, `.env` — all exist | **WORKING** (minor path-format drift between workspace root, `food project/`, and global copy) |
| Project (new) | `kitchen-mate-orchestrator` | Added at `food project/.agents/skills/kitchen-mate-orchestrator/SKILL.md` | **WORKING** |
| Global (`~/.gemini/config/skills/`) | `react-bits` | `references/catalog.md` exists (use Workflow 2 — vanilla port — for Express/Nunjucks) | **WORKING** |
| Global | `antigravity-obsidian` | `scripts/obsidian.js` exists; vault `Goutham.K` connected (`2` memories, `3` skills, `19` projects, `35` sessions) | **WORKING** (CLI; MCP unregistered) |
| Plugin (`github`) | `github` | `scripts/gh.cmd` exists; authenticated as `goutham2027eg` (`ADMIN`) | **WORKING** |
| Plugin (`vercel-plugin`) | `vercel-cli`, `deployments-cicd`, `env-vars`, `verification`, `react-best-practices`, `client-side-security`, `auth`, `vercel-functions` | `references/monitoring-and-debugging.md`, `deployment.md`, `projects-and-teams.md` — all exist | **WORKING** (MCP verified; local `vercel` CLI absent) |
| Plugin (`firebase`) | `firestore-rules-creation`, `firebase-security-rules-auditor`, `firebase-auth-basics`, `firebase-basics` | `SKILL.md` and `references/` — all exist | **WORKING** (guidance; CLI missing) |
| Plugin (`chrome-devtools-plugin`) | `chrome-devtools`, `a11y-debugging`, `debug-optimize-lcp`, `cookie-debugging`, `memory-leak-debugging` | `SKILL.md` — all exist | **WORKING** |
| Plugin (`figma`) | `figma-design-to-code` | `SKILL.md` exists | **WORKING** |
| Plugin (`modern-web-guidance-plugin`) | `modern-web-guidance` | `SKILL.md` exists | **WORKING** |
| Plugin (`spannercg`) | `spannercg` | `SKILL.md` exists | **WORKING** (repo not indexed) |

### Agents & Rules
- **Built-in subagents:** `self`, `research`, `browser`, `image-generator` (**WORKING**).
- **Plugin specialist agents:** `firestore-rules-author` (firebase), `ai-architect`, `deployment-expert`, `performance-optimizer` (vercel-plugin).
- **Global custom agents (`~/.gemini/config/agents`):** none.
- **Global rules:** `obsidian-brain.md` (`always_on`), `remote-env-auth.md` (`always_on`), `workers.md` (`model_decision`), `graphify.md` (`model_decision`), `spannercg/rules/AGENTS.md`.
- **Workspace rules (REPAIRED):**
  - `d:\Final Year project 1\.agents\rules\project-rules.md` — added `trigger: always_on` frontmatter + core tool/safety policy.
  - `d:\Final Year project 1\food project\.agents\rules\project-rules.md` — added `trigger: always_on` frontmatter + core tool/safety policy.
  - `d:\Final Year project 1\AGENTS.md` — added root pointer.
  - `d:\Final Year project 1\food project\AGENTS.md` — added full 9-step orchestration workflow, tool-selection matrix, approval gates, and verified script reference.
  - Note: `.agents/` is listed in `food project/.gitignore` (line 48), so `.agents/` stays local; `AGENTS.md` and this report sit untracked in `food project/` awaiting explicit commit instruction.

---

## 5. GitHub Integration Status

| Check | Result | Status |
| --- | --- | --- |
| Standalone `github` MCP (`goutham2027eg/KitchenMate`) | ID `1413001980`, public, default branch `main`, owner `goutham2027eg`, pushed `2026-12-25T09:01:17Z` | **WORKING** |
| Commits (`list_commits`) | Returned `main` commits (`0d5d4cb`, `467522b`, etc.) | **WORKING** |
| Branches (`git ls-remote --heads origin`) | `main`, `vercel-deploy`, `ai/health-audit`, `ai/automation-bootstrap`, `cleanup-audit`, `feature/price-intelligence` | **WORKING** |
| Remote file read (`get_file_contents`) | Read `package.json` on `main` (size `1708` bytes) | **WORKING** |
| Open Pull Requests (`list_pull_requests`) | PR #1 (`chore: bootstrap AI development workflow`, base `main`, status `pending`, 0 statuses); PR #2 (`docs(audit): KM-AI-001 initial repository health audit`, base `vercel-deploy`, status `pending`, 0 statuses) | **WORKING** |
| Issues (`list_issues`) | Returned PR #1 & #2 (0 standalone issues) | **WORKING** |
| PR write / merge / push permissions | Intentionally not tested (non-destructive audit + local-only git policy) | Not exercised |
| GitHub plugin `gh` CLI (`gh auth status`) | Signed in as `goutham2027eg` (`GH_TOKEN` via Antigravity plugin; scopes `gist, read:org, repo, workflow`, `viewerPermission: ADMIN`, rate limit `4993/5000` remaining) | **WORKING** |
| `gh repo view`, `gh api .../branches`, `gh pr list`, `gh pr checks`, `gh run list`, `gh run view --log-failed` | Verified live: all 6 branches returned directly via API; PR #1 CI (`Lint, test, and build`, runs `51755019696` and `51755031427`) **FAILED** at `npm ci` (`EUSAGE`: `package.json` and `package-lock.json` out of sync — missing `@firebase/eslint-plugin-security-rules`, `@types/nodemailer`, `@types/web-push`, `@types/ws`, `eslint`, `firebase`, `nodemailer`, `web-push`, and `ws` mismatch); Graphify PR #1 checks **PASSED**. | **WORKING** |
| Standalone system `gh.exe` | Not installed separately (`where.exe gh` resolves to Antigravity plugin shim, which is now authenticated) | Not needed |

Local git hygiene observations (read-only):
- Local branch `feature/maya-full-app-intelligence` @ `3c6fe34` is ahead of `origin/ai/health-audit` and has no remote tracking branch.
- Two untracked files already existed before this audit: `reports/MAYA_FULL_APP_INTELLIGENCE_AUDIT.md` (0 bytes) and `src/utils/storageZone.ts`.

---

## 6. Vercel Integration Status

| Check | Result | Status |
| --- | --- | --- |
| Account connection (`vercel-plugin_vercel` MCP) | Signed in as `goutham2027eg-8501` (`goutham2027eg@gmail.com`), plan `hobby`, status `active`, team `team_MEptyHLiLjAno2qW6EhNZcaB` | **WORKING** |
| Project (`get_project` / `list_projects`) | `kitchen-mate` (`prj_APeEJccnZcKk4OO5fAYyYts7Ide7`), framework `express`, **`nodeVersion: 26.x`**, fluid compute `true`, region `iad1`, timeout `300s`, domains `kitchen-mate-seven.vercel.app`, `kitchen-mate-goutham2027eg-8501.vercel.app` | **WORKING** |
| Deployment history (`list_deployments`) | 5 production deployments: `dpl_Fjm6x5iqv2ZAwo626JNwK7GnY8VP` (`READY`, `vercel-deploy` @ `73ecdde`), `dpl_HqRuQpTSWhXMUPGj4AkG5VFkX5Ge` (`READY`), `dpl_FiH6ywTGquH6X44o8Z2GjgJD5bFD` (`READY`), `dpl_4NSpgcdGJBtg6XATWkmuRixeiiFc` (`ERROR`), `dpl_2TUjUQgusU1RbBC71Bw7ytZ7uv2k` (`ERROR`, `main` @ `0d5d4cb`) | **WORKING** |
| Build logs (`list_deployment_events`) | Verified on `dpl_Fjm6x5iqv2ZAwo626JNwK7GnY8VP` (`iad1`, `bld_p7gfjlslb`, Vercel CLI `69.7.0`). **Notable finding:** custom install command fetches GitHub tarball pinned to `73ecdde` (behind `vercel-deploy` HEAD `9995f58`), deletes `vercel.json`, and runs `npm install --no-audit --no-fund` (bypassing out-of-sync lockfile). | **WORKING** |
| Runtime logs (`get_runtime_logs`) | Verified with `since: "30m"` (`No logs found for the specified criteria`). Note: Hobby plan retains max 1 hour (`since: "60m"` returns `400 invalid_request`). | **WORKING** |
| Local Vercel CLI (`vercel` / `vc`) | Not installed globally; no local `auth.json` or `VERCEL_TOKEN` env var (not needed for MCP reads) | **NOT AVAILABLE** |
| Linked project metadata (`.vercel/project.json`) | Matches live Vercel project (`prj_APeEJccnZcKk4OO5fAYyYts7Ide7` / `team_MEptyHLiLjAno2qW6EhNZcaB`) | Verified |
| `vercel.json` | Minimal: `{"$schema": "https://openapi.vercel.sh/vercel.json"}` | Verified |
| Runtime/architecture drift (`KM-AUD-004` + Node) | 3-way Node version mismatch: Vercel `26.x`, `package.json` `engines` `24.x`, `Dockerfile` `node:22-bookworm-slim`. Also `server.ts` disables listen, WebSockets, notification scheduler, and email queue when `process.env.VERCEL` is set, and SQLite falls back to ephemeral `/tmp/kitchenmate.db`. | Warning |

---

## 7. Terminal, Database & Local Runtime Capabilities

| Capability | Result | Status |
| --- | --- | --- |
| Node.js / npm / npx | Node `v24.14.1`, npm `11.11.0`, `npx` working | **WORKING** |
| Python / pytest / Git | Python `3.12.10`, `pytest` installed, Git `2.53.0.windows.1` | **WORKING** |
| `npm run lint` (`tsc --noEmit`) | Exited `0` in `food project/` | **WORKING** |
| `npm run lint:rules` (`eslint firestore.rules`) | Verified in final validation | **WORKING** |
| `node:sqlite` | Verified import OK (`DatabaseSync`, `Session`, `StatementSync`, `backup`, `constants`) with Node 24 experimental warning | **WORKING** |
| Database MCP server | None configured | **NOT AVAILABLE** |
| Local `kitchenmate.db` | `537.3 MB` (matches `KM-AUD-001` `notification_events` bloat; tracked migrations `001`–`009`) | Present (read-only) |
| Firebase config | `firebase-applet-config.json` (`projectId: proven-form-mx30v`, `firestoreDatabaseId: ai-studio-kitchenmate-825c10d0-e9c7-4970-a6bd-4de5e385f956`) + `firestore.rules` | Present (`firebase` CLI missing) |
| OmniVoice (`127.0.0.1:3900`) | Installed at `D:\OmniVoice` (`voices/` empty); currently **OFFLINE**; `ffmpeg` missing on `PATH` | **NOT AVAILABLE** (offline) |
| Ollama (`127.0.0.1:11434`) | Binary installed (`C:\Users\gouth\AppData\Local\Programs\Ollama\ollama.exe`); currently **OFFLINE** | **NOT AVAILABLE** (offline) |
| Mailpit (`127.0.0.1:8025`) | Currently **OFFLINE** | **NOT AVAILABLE** (offline) |
| Kitchen Mate server (`127.0.0.1:5000`) | Currently **OFFLINE** | **NOT AVAILABLE** (offline) |
| Obsidian CLI (`obsidian.js status`) | Connected to `Goutham.K` (`C:\Obsidian\Goutham.K`) | **WORKING** |
| Missing CLIs | `vercel`, `vc`, `firebase`, `wrangler`, `cf`, `canva`, `android`, `adb`, `docker`, `sqlite3`, `ffmpeg`, `obsidian`, standalone `gh` | **NOT AVAILABLE** |

---

## 8. Authentication Failures Summary

1. `canva_canva` — Plugin sign-in required; log reports `canva is not installed for local clients on the server` (standalone `canva` MCP works).
2. `cloudflare_cloudflare` — Plugin sign-in required; log reports `cloudflare is not installed for local clients on the server`.
3. `graphify_graphify` — Plugin sign-in required.
4. `stitch_StitchMCP` — Plugin `api_key` not connected.
5. `adobe-creativity` — Dynamic client registration failed: `invalid_redirect_uri`.

*(Resolved during this session: `github` plugin `gh` CLI is authenticated as `goutham2027eg` with `ADMIN` permission, and `vercel-plugin_vercel` MCP is authenticated as `goutham2027eg-8501`.)*

---

## 9. Missing Permissions & Unavailable Integrations

- **GitHub write/PR creation/merge scopes:** Not verified via live write call (per non-destructive policy and local-first git rule). Verify token scopes (`repo`, `workflow`, `read:org`) in GitHub settings if future write actions fail.
- **Figma editing:** `figma_figma` reports `seat: "View"` on starter tier — read/inspect works, edits may be restricted by seat tier.
- **No database MCP server:** Neither SQLite MCP nor Firestore MCP is configured.
- **Vercel Hobby plan log retention:** `get_runtime_logs` retains max 1 hour (`since: "30m"` works; `since: "60m"` can hit `400 invalid_request`).
- **No `ffmpeg` on PATH:** Browser `.webm` audio transcription through OmniVoice cannot decode `.webm` until `ffmpeg` is installed.
- **No `firebase` CLI:** `firestore.rules.test.ts` emulator suite cannot run locally until `firebase-tools` is installed.
- **Unindexed code graphs:** `food project` has neither `.spannercg/` nor `spannercg.json`.
- **No CI workflow on `main` or `vercel-deploy` yet:** `.github/workflows/kitchenmate-ci.yml` lives on open PR #1 (`ai/automation-bootstrap`).

---

## 10. Recommended Fixes (Prioritized, Approval Required Before Global Changes)

### Safe Local Repairs Already Completed
1. Added `trigger: always_on` YAML frontmatter + core tool/safety policy to both `d:\Final Year project 1\.agents\rules\project-rules.md` and `d:\Final Year project 1\food project\.agents\rules\project-rules.md` (resolves `Invalid rule trigger: CORTEX_MEMORY_TRIGGER_UNSPECIFIED`).
2. Created `d:\Final Year project 1\AGENTS.md` (root workspace router).
3. Created `d:\Final Year project 1\food project\AGENTS.md` (9-step orchestration workflow, task-based tool-selection matrix, exact verified tool names, approval gates).
4. Created `d:\Final Year project 1\food project\.agents\skills\kitchen-mate-orchestrator\SKILL.md` (progressive-disclosure multi-tool runbook).
5. Created this report (`food project/KITCHEN_MATE_TOOL_HEALTH_REPORT.md`).

### Pending User Actions (Global Config / Auth / Installs)
1. **Optional plugin sign-ins:** Both primary Kitchen Mate plugins (**GitHub** and **Vercel**) are now authenticated and verified. Only `canva_canva` (redundant with working standalone `canva`), `cloudflare_cloudflare`, `graphify_graphify`, and `stitch_StitchMCP` remain unsigned.
2. **Clean up duplicate/broken entries in `C:\Users\gouth\.gemini\config\mcp_config.json` (manual approval recommended):**
   - Keep **one** GitHub MCP entry (remove duplicate `github-mcp-server` or `github`) to stop shutdown errors (`exit status 1`).
   - Remove redundant `figma-dev-mode-mcp-server` (use working `figma_figma` plugin).
   - Remove or fix `adobe-creativity` (broken DCR `invalid_redirect_uri`) and verify whether `mabl` is still needed.
   - Fix `rea` (if you want to keep it): change `"args"` from a string to a JSON array with `"--mcp"`:
     ```json
     "rea": {
       "command": "node",
       "args": ["C:/Users/gouth/.gemini/tools/rea/scripts/rea.mjs", "--mcp"],
       "env": {}
     }
     ```
   - Register `antigravity-obsidian` MCP (if you want direct `obsidian_read`/`obsidian_save` tool calls instead of CLI fallback):
     ```json
     "antigravity-obsidian": {
       "command": "node",
       "args": ["C:/Users/gouth/.gemini/config/skills/antigravity-obsidian/scripts/mcp-server.js"],
       "env": {}
     }
     ```
3. **Install Kitchen Mate runtime CLIs when needed (explicit approval):**
   - `ffmpeg` (enables OmniVoice `.webm` ASR decoding)
   - `firebase-tools` (enables `firestore.rules.test.ts` emulator suite)
   - `vercel` (if plugin MCP stays blocked by server-side local-client restriction)
4. **Harmonize `omnivoice/SKILL.md` drift:** Consolidate the minor differences between `d:\Final Year project 1\.agents\skills\omnivoice\SKILL.md`, `food project\.agents\skills\omnivoice\SKILL.md`, and global `C:\Users\gouth\.gemini\config\skills\omnivoice\SKILL.md`.
5. **Kitchen Mate repository follow-ups (separate tasks — do NOT start until approved):**
   - Review/merge PR #1 (`ai/automation-bootstrap`) and PR #2 (`ai/health-audit`) when ready. Note: PR #1 CI (`Lint, test, and build`) currently fails at `npm ci` (`package.json` / `package-lock.json` out of sync — verified via `gh run view 51755031427 --log-failed`).
   - Address `KM-AUD-001` (`kitchenmate.db` is `537.3 MB` from `notification_events` bloat), `KM-AUD-004` (Vercel serverless vs stateful SQLite/WS/scheduler mismatch), the 3-way Node version mismatch (Vercel `26.x` vs `package.json` `24.x` vs `Dockerfile` `22`), and the stale pinned-tarball install command on Vercel (`73ecdde` vs `vercel-deploy` `9995f58`).
   - Note untracked empty file `reports/MAYA_FULL_APP_INTELLIGENCE_AUDIT.md` (`0` bytes).
   - Update `parallel-search` URL from `https://search.parallel.ai/mcp` to `https://mcp.parallel.ai/mcp` when convenient.
