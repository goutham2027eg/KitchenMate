import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
  down: (db: DatabaseSync) => void;
}

export const migration001AiTables: Migration = {
  version: 1,
  name: '001_ai_tables',
  up(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT 'Maya Conversation',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_conv_session ON ai_conversations(session_id, updated_at);

      CREATE TABLE IF NOT EXISTS ai_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
        content TEXT NOT NULL,
        intent TEXT,
        provider TEXT,
        ai_mode TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY(conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_ai_msg_session ON ai_messages(session_id, conversation_id, id);

      CREATE TABLE IF NOT EXISTS ai_action_confirmations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        params_json TEXT NOT NULL,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'WAITING_FOR_CONFIRMATION',
        idempotency_key TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_ai_conf_session ON ai_action_confirmations(session_id, status);

      CREATE TABLE IF NOT EXISTS ai_execution_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        args_summary TEXT NOT NULL,
        status TEXT NOT NULL,
        provider TEXT NOT NULL,
        ai_mode TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_logs_session ON ai_execution_logs(session_id, id);

      CREATE TABLE IF NOT EXISTS user_ai_preferences (
        session_id TEXT PRIMARY KEY,
        preferred_language TEXT NOT NULL DEFAULT 'en',
        voice_speed REAL NOT NULL DEFAULT 1.02,
        voice_volume REAL NOT NULL DEFAULT 1.0,
        wake_word_enabled INTEGER NOT NULL DEFAULT 0,
        privacy_mode INTEGER NOT NULL DEFAULT 0,
        ai_mode_preference TEXT NOT NULL DEFAULT 'auto',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_memory_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        category TEXT NOT NULL,
        mem_key TEXT NOT NULL,
        mem_value TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.9,
        source TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(session_id, category, mem_key)
      );
      CREATE INDEX IF NOT EXISTS idx_ai_mem_session ON user_memory_records(session_id, category);

      CREATE TABLE IF NOT EXISTS ai_feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        message_id INTEGER,
        rating INTEGER NOT NULL CHECK(rating IN (-1, 1)),
        comment TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_fb_session ON ai_feedback(session_id, id);
    `);
  },

  down(db: DatabaseSync) {
    db.exec(`
      DROP TABLE IF EXISTS ai_feedback;
      DROP TABLE IF EXISTS user_memory_records;
      DROP TABLE IF EXISTS user_ai_preferences;
      DROP TABLE IF EXISTS ai_execution_logs;
      DROP TABLE IF EXISTS ai_action_confirmations;
      DROP TABLE IF EXISTS ai_messages;
      DROP TABLE IF EXISTS ai_conversations;
    `);
  },
};
