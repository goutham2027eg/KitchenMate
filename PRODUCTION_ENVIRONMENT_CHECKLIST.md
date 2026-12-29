# Kitchen Mate — Production Environment Checklist

- **Date:** 2026-12-29
- **Branch:** `qa/full-app-audit`
- **Active Notification Mode:** Option B (`browser_popup_only`)
- **Rule:** Never commit `.env` files or paste secret values into code, markdown, logs, or screenshots.

---

## 1. Required Core Variables (Server-Side)

| Variable Name | Required in Prod? | Type / Format | Purpose | Current Local Status |
|---|---|---|---|---|
| `NODE_ENV` | YES | `production` | Enables strict startup validation, `Secure` cookies, HSTS, template caching, error sanitization | Set to dev locally |
| `PORT` | Platform-managed | Integer `1..65535` (default `3000`) | HTTP listen port for local/VPS/container hosting | Set locally |
| `SECRET_KEY` | YES | Random hex/base64, **>= 32 chars**, non-placeholder | Signs `km_session_id` HMAC cookies and derives per-session CSRF tokens (`envValidator.ts` & `sessionAuth.ts` enforce fail-closed in prod) | Present (64 chars) |
| `DEFAULT_TIMEZONE` | Recommended | Valid IANA timezone (default `Asia/Kolkata`) | Default timezone for expiry status & exact-time reminder scheduling | Defaults to `Asia/Kolkata` |
| `APP_BASE_URL` | Recommended | HTTPS origin (no trailing slash) | Canonical base URL for links & origin configuration | Local URL |

## 2. Database & Persistence Variables

| Variable Name | Required in Prod? | Type / Format | Purpose | Current Runtime Reality |
|---|---|---|---|---|
| `DATABASE_PATH` | VPS / Docker / Local | Filesystem path (e.g., `/var/lib/kitchenmate/kitchenmate.db`) | Persistent file path for `node:sqlite` (`DatabaseSync`) | Works on local/VPS; **ephemeral on Vercel (`/tmp/kitchenmate.db`)** |
| `BACKUP_DIR` | VPS / Docker / Local | Directory outside `static/` / `public/` | Target directory for `scripts/backup_sqlite.mjs` (`VACUUM INTO` + SHA-256 manifest) | Defaults to `../backups` |
| `DATABASE_URL` | Future (Vercel Postgres) | `postgresql://...` connection URI | Planned PostgreSQL target from [DATABASE_MIGRATION_PLAN.md](file:///d:/Final%20Year%20project%201/food%20project/DATABASE_MIGRATION_PLAN.md) | **NOT yet wired** in runtime (`envValidator.ts` emits warning if set) |

## 3. Firebase Auth & Client Cloud Sync

| Variable Name / File | Required? | Scope | Purpose | Notes |
|---|---|---|---|---|
| `FIREBASE_PROJECT_ID` | Optional | Server | Overrides `projectId` read from `firebase-applet-config.json` for RS256 ID token verification (`firebaseTokenVerifier.ts`) | Falls back to `firebase-applet-config.json` (`proven-form-mx30v`) |
| `firebase-applet-config.json` | YES (for Google Sign-In) | Client (public Web SDK config) | Project ID, Auth domain, Firestore database ID, public Web API key | Protected by `firestore.rules` (email-verified owner-only) |

## 4. Maya AI & Voice Providers

| Variable Name | Required? | Active in Runtime? | Purpose | Notes |
|---|---|---|---|---|
| `GEMINI_API_KEY` | Optional | **YES** (`geminiProvider.ts`) | Primary cloud LLM (`gemini-4-hydrogen`), Vision OCR/scanner, Search grounding, Live audio | Currently **EMPTY** locally; app safely falls back to deterministic mode |
| `GEMINI_MODEL` | Optional | **YES** | Overrides default `gemini-4-hydrogen` | Safe default active |
| `LOCAL_LLM_ENABLED` | Optional | **YES** (`ollamaProvider.ts`) | Set `false` on Vercel/serverless; `true` only on self-hosted machines running Ollama | Must be `false` on Vercel |
| `LOCAL_LLM_URL` / `OLLAMA_BASE_URL` | Optional | **YES** | Local Ollama server base URL (`http://127.0.0.1:11434`) | Self-hosted only |
| `OLLAMA_MODEL` / `LOCAL_LLM_MODEL` | Optional | **YES** | Installed Ollama model tag (e.g., `llama3.2`) | Self-hosted only |
| `OMNIVOICE_API_URL` | Optional | **YES** (`mayaTtsAdapter.ts`) | Self-hosted OmniVoice TTS/ASR server (646 languages incl. Tamil) | Falls back to browser Web Speech API when unreachable |
| `TTS_PROVIDER` | Optional | **YES** | `auto` or specific preset override | Safe default `auto` |
| `KM_INTERNAL_SECRET` | Optional | **YES** (`voiceBridge.ts`) | Random 32+ char secret authenticating loopback `/internal/km-bridge/*` | Falls back to ephemeral per-process secret |
| `GROQ_API_KEY` | **NO** | **NOT IMPLEMENTED** | Legacy/placeholder entry in local `.env` | **No Groq provider exists in `src/`; active chain is Gemini -> Ollama -> Deterministic.** |

## 5. Legacy / Inactive Notification Variables (Option B Active)

Under active **Option B (Browser-Popup-Only Exact-Time Reminders)**, server email, Gmail API OAuth, and closed-tab Web Push routes were removed in commit `a47547d`. Keep these empty in production unless you intentionally re-enable the full 4-channel stack from git commit `fcb95c4`:

- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
- `EMAIL_PROVIDER`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM`, `EMAIL_PORT`, `EMAIL_SECURE`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAILPIT_API_URL`, `EMAIL_WEBHOOK_SECRET`
- `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `GMAIL_TOKEN_ENCRYPTION_KEY`

## 6. External Catalog

| Variable Name | Required? | Purpose |
|---|---|---|
| `OPENFOODFACTS_USER_AGENT` | Optional | Identifying User-Agent header for OpenFoodFacts barcode lookup (default `KitchenMate/2.0`) |

## 7. Security Pre-Flight Checklist

- [ ] `SECRET_KEY` rotated to a fresh 32+ byte random secret (`openssl rand -hex 32`) in Vercel/host env vars.
- [ ] `NODE_ENV=production` verified on host (enables `Secure` cookies, HSTS, fail-closed secret check, sanitized 500 responses).
- [ ] `LOCAL_LLM_ENABLED=false` set on Vercel so serverless invocations never waste time probing `127.0.0.1:11434`.
- [ ] `GET /health` inspected after deploy: `db_foreign_keys: true`, `notification_mode: "browser_popup_only"`, `persistent_db_configured` understood.
- [ ] Firebase Authorized Domains in Google Cloud Console includes the production domain (`kitchen-mate-seven.vercel.app` and any custom domain).
- [ ] `firestore.rules` deployed and linted (`npm run lint:rules`).
- [ ] Zero `.env`, `*.db`, `*.pem`, or `backups/` files tracked in git or deployed via `.vercelignore`.
- [ ] Production smoke test uses a dedicated test Google account (never real customer data).
