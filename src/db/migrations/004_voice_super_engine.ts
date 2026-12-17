import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './001_ai_tables.js';

export const migration004VoiceSuperEngine: Migration = {
  version: 4,
  name: '004_voice_super_engine',
  up(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS voice_settings (
        session_id TEXT PRIMARY KEY,
        voice_preset TEXT NOT NULL DEFAULT 'maya_young',
        voice_speed REAL NOT NULL DEFAULT 1.0,
        voice_pitch TEXT NOT NULL DEFAULT 'mid',
        voice_provider TEXT NOT NULL DEFAULT 'gemini_tts',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS jarvis_preferences (
        session_id TEXT PRIMARY KEY,
        jarvis_mode TEXT NOT NULL DEFAULT 'full_control',
        allowed_tool_groups_json TEXT NOT NULL DEFAULT '[]',
        destructive_confirm_level TEXT NOT NULL DEFAULT 'always_ask',
        quiet_until TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS voice_complaints (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        complaint_text TEXT NOT NULL,
        appliance TEXT,
        urgency TEXT NOT NULL DEFAULT 'normal',
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_voice_complaints_session ON voice_complaints(session_id, status, id);

      CREATE TABLE IF NOT EXISTS voice_routines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        name TEXT NOT NULL,
        trigger_phrase TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_run_at TEXT,
        UNIQUE(session_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_voice_routines_session ON voice_routines(session_id, id);

      CREATE TABLE IF NOT EXISTS voice_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        companion TEXT NOT NULL DEFAULT 'Maya',
        started_at TEXT,
        ended_at TEXT,
        total_turns INTEGER NOT NULL DEFAULT 0,
        duration_seconds REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_voice_sessions_session ON voice_sessions(session_id, id);

      CREATE TABLE IF NOT EXISTS voice_transcripts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_voice_transcripts_session ON voice_transcripts(session_id, id);

      CREATE TABLE IF NOT EXISTS voice_chat_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        intent TEXT,
        sources_json TEXT,
        rich_card_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_voice_chat_session ON voice_chat_history(session_id, id);

      CREATE TABLE IF NOT EXISTS voice_tts_cache (
        cache_key TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL,
        audio_base64 TEXT NOT NULL,
        provider TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  },
  down(db: DatabaseSync) {
    db.exec(`
      DROP TABLE IF EXISTS voice_tts_cache;
      DROP TABLE IF EXISTS voice_chat_history;
      DROP TABLE IF EXISTS voice_transcripts;
      DROP TABLE IF EXISTS voice_sessions;
      DROP TABLE IF EXISTS voice_routines;
      DROP TABLE IF EXISTS voice_complaints;
      DROP TABLE IF EXISTS jarvis_preferences;
      DROP TABLE IF EXISTS voice_settings;
    `);
  },
};
