import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './001_ai_tables.js';

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  return rows.some((r) => String(r.name || '') === column);
}

export const migration009GmailApiOauth: Migration = {
  version: 9,
  name: '009_gmail_api_oauth',
  up(db: DatabaseSync) {
    // Extend oauth_states for PKCE (S256) encrypted verifier and safe same-origin return path
    const stateCols: Array<{ name: string; ddl: string }> = [
      { name: 'code_verifier_enc', ddl: 'TEXT' },
      { name: 'return_to', ddl: "TEXT NOT NULL DEFAULT '/notifications/settings'" },
    ];
    for (const col of stateCols) {
      if (!hasColumn(db, 'oauth_states', col.name)) {
        db.exec(`ALTER TABLE oauth_states ADD COLUMN ${col.name} ${col.ddl};`);
      }
    }

    // Extend gmail_oauth_connections with error code and daily quota limit tracking
    const connCols: Array<{ name: string; ddl: string }> = [
      { name: 'last_error_code', ddl: 'TEXT' },
      { name: 'daily_quota_limit', ddl: 'INTEGER NOT NULL DEFAULT 100' },
    ];
    for (const col of connCols) {
      if (!hasColumn(db, 'gmail_oauth_connections', col.name)) {
        db.exec(`ALTER TABLE gmail_oauth_connections ADD COLUMN ${col.name} ${col.ddl};`);
      }
    }
  },

  down(_db: DatabaseSync) {
    // SQLite ALTER TABLE columns are additive and backwards-compatible; preserve data safely.
  },
};
