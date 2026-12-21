# Kitchen Mate — Backup, Retention & Secret Rotation Guide

## 1. Protected Files & Packaging Exclusions

The following files must never be committed to Git, included in Docker build contexts, bundled into release ZIP archives, or served via HTTP:

- `.env` and any populated environment files (keep `.env.example` placeholder-only)
- SQLite databases and sidecars: `*.db`, `*.db-wal`, `*.db-shm`, `*.sqlite`, `*.sqlite3`, `voice_backend/*.db`
- Backups and archives: `backups/`, `*.bak`, `*.zip`, `*.tar.gz`
- Private keys and certificates: `*.pem`, `*.key`, `*.p12`
- Runtime artifacts: `cookies.txt`, `*.log`, `reports/`, `.agents/`

Express enforces defense-in-depth HTTP blocking for requests targeting sensitive paths (`/.env`, `*.db*`, `*.sqlite*`, `*.bak`, `/backups/*`, `/.git/*`).

## 2. Verified SQLite Backup & Restore Procedure

Backups use SQLite `VACUUM INTO` to produce an atomic, WAL-consistent snapshot outside `static/` and `public/`, followed by `PRAGMA integrity_check` and a SHA-256 manifest.

### Create Backup
```powershell
cd "d:\Final Year project 1\food project"
npm run backup:db
# Or target a specific DB and directory:
node scripts/backup_sqlite.mjs backup --db ./kitchenmate.db --out "d:\Final Year project 1\backups"
```

### Verify Backup
```powershell
node scripts/backup_sqlite.mjs verify --db "d:\Final Year project 1\backups\<backup-file>.db"
```

### Restore Backup (requires explicit `--confirm`)
Stop the running server before restoring. The restore script verifies the source backup, captures a pre-restore safety snapshot of the existing target database, clears stale `-wal`/`-shm` sidecars, copies the backup, and re-runs `PRAGMA integrity_check`.

```powershell
node scripts/backup_sqlite.mjs restore --from "d:\Final Year project 1\backups\<backup-file>.db" --to ./kitchenmate.db --confirm
```

## 3. Backup Retention Policy

- **Pre-migration backups:** Retain at least the last 3 pre-migration snapshots permanently until release sign-off.
- **Daily automated/manual snapshots:** Retain 14 days rolling.
- **Weekly archive snapshots:** Retain 8 weeks outside the workspace web root (encrypted at rest when stored on cloud drives).
- **Sanitized test/demo fixtures:** Never ship populated user databases in project archives; automated tests default to `:memory:` SQLite unless `KM_FORCE_DISK_DB=1` is explicitly set against a temp path.

## 4. File Permissions

- **Windows:** Keep `backups/` and `kitchenmate.db` restricted to the owning user account (`icacls <path> /inheritance:r /grant:r "$($env:USERNAME):(F)"`).
- **Linux/macOS:** `backup_sqlite.mjs` applies `0600` automatically to generated backups and manifests; run `chmod 600 .env kitchenmate.db` in deployment environments.

## 5. Staged Secret Rotation Plan (For Archives With Prior `.env` Values)

Rotating secrets is manual so existing user sessions and push subscriptions are not invalidated unexpectedly:

1. **`SECRET_KEY` (32+ byte random hex):**
   - Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
   - Impact: Invalidates all signed `km_session_id` cookies, HMAC-derived CSRF tokens, and existing notification unsubscribe links. Users sign in again with Google cleanly without data loss.
   - Deployment: Set new `SECRET_KEY` in hosting secret manager / `.env`, restart server during low traffic.
2. **`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`:**
   - Generate: `npx web-push generate-vapid-keys`
   - Impact: Existing browser push subscriptions stop receiving pushes until users revisit `/notifications/settings` and re-enable browser push.
3. **`EMAIL_WEBHOOK_SECRET`:**
   - Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
   - Impact: Update any webhook sender simultaneously to avoid `401` rejections.
4. **`KM_INTERNAL_SECRET`:**
   - Generate a 32-byte hex string if using the optional Python voice backend proxy.
5. **External API / SMTP credentials (`GEMINI_API_KEY`, `GROQ_API_KEY`, `EMAIL_PASS`, `SMTP_PASS`):**
   - If any key was ever committed or shared in a zip archive, revoke and regenerate it in the provider console and place only in local/deployment `.env`.
   - Note: `NODE_ENV=production` refuses startup if `SECRET_KEY` is missing, placeholder, or shorter than 32 characters.
