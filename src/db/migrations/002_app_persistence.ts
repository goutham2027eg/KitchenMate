import type { DatabaseSync } from 'node:sqlite';
import { Migration } from './001_ai_tables.js';

export const migration002AppPersistence: Migration = {
  version: 2,
  name: '002_app_persistence',
  up(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS km_sessions (
        session_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'guest' CHECK(kind IN ('guest', 'firebase')),
        owner_uid TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_km_sessions_exp ON km_sessions(expires_at, revoked);

      CREATE TABLE IF NOT EXISTS km_session_state (
        session_id TEXT PRIMARY KEY,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS km_workflows (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        state TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        result_summary TEXT NOT NULL DEFAULT '',
        pending_confirmation_prompt TEXT,
        proposed_payload_json TEXT,
        error_message TEXT,
        expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_km_wf_session ON km_workflows(session_id, created_at);
    `);
  },

  down(db: DatabaseSync) {
    db.exec(`
      DROP TABLE IF EXISTS km_workflows;
      DROP TABLE IF EXISTS km_session_state;
      DROP TABLE IF EXISTS km_sessions;
    `);
  },
};
