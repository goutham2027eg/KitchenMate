import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from './001_ai_tables.js';

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  return rows.some((r) => String(r.name || '') === column);
}

export const migration006MayaVoiceV5: Migration = {
  version: 6,
  name: '006_maya_voice_v5',
  up(db: DatabaseSync) {
    const columns: Array<{ name: string; ddl: string }> = [
      { name: 'display_language', ddl: "TEXT NOT NULL DEFAULT 'auto'" },
      { name: 'spoken_language', ddl: "TEXT NOT NULL DEFAULT 'auto'" },
      { name: 'auto_detect_language', ddl: 'INTEGER NOT NULL DEFAULT 1' },
      { name: 'continuous_mode', ddl: 'INTEGER NOT NULL DEFAULT 1' },
      { name: 'wake_word_enabled', ddl: 'INTEGER NOT NULL DEFAULT 1' },
      { name: 'voice_personality', ddl: "TEXT NOT NULL DEFAULT 'warm_natural'" },
    ];

    for (const col of columns) {
      if (!hasColumn(db, 'voice_settings', col.name)) {
        db.exec(`ALTER TABLE voice_settings ADD COLUMN ${col.name} ${col.ddl};`);
      }
    }

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_voice_tts_cache_created
        ON voice_tts_cache(created_at);
    `);
  },
  down(db: DatabaseSync) {
    db.exec('DROP INDEX IF EXISTS idx_voice_tts_cache_created;');
  },
};
