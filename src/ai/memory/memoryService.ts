import { sqliteClient } from '../../db/sqliteClient.js';
import { sanitizeUntrustedInput } from '../../security/promptGuard.js';
import { MemoryCategory } from '../types.js';

export interface MemoryRecord {
  id: number;
  session_id: string;
  category: MemoryCategory;
  mem_key: string;
  mem_value: string;
  confidence: number;
  source: string;
  created_at: string;
  updated_at: string;
}

export interface UserAiPreferences {
  session_id: string;
  preferred_language: string;
  voice_speed: number;
  voice_volume: number;
  wake_word_enabled: boolean;
  privacy_mode: boolean;
  ai_mode_preference: 'auto' | 'online_cloud' | 'local_ollama' | 'offline_deterministic';
  updated_at: string;
}

const VALID_CATEGORIES = new Set<MemoryCategory>([
  'language',
  'favorite_recipe',
  'food_preference',
  'shopping_preference',
  'budget',
  'frequent_product',
  'unit_preference',
  'interaction_preference',
]);

const SENSITIVE_KEY_WORDS = ['password', 'secret', 'token', 'api_key', 'apikey', 'credit_card', 'cvv', 'ssn'];

export function containsCredential(key: string, value: string) {
  return SENSITIVE_KEY_WORDS.some(word => key.includes(word)) ||
    /\b(?:password|secret|token|api[ _-]?key|credit[ _-]?card|cvv|ssn)\s*(?:[:=]|is\b)|\b(?:bearer\s+\S+|sk-[\w-]{16,}|AIza[\w-]{30,}|ghp_\w{30,})/i.test(key + ' ' + value);
}

class MemoryService {
  listMemories(sessionId: string, category?: string): MemoryRecord[] {
    const db = sqliteClient.getDb();
    if (category && VALID_CATEGORIES.has(category as MemoryCategory)) {
      return db
        .prepare(
          'SELECT id, session_id, category, mem_key, mem_value, confidence, source, created_at, updated_at FROM user_memory_records WHERE session_id = ? AND category = ? ORDER BY updated_at DESC, id DESC'
        )
        .all(sessionId, category) as unknown as MemoryRecord[];
    }
    return db
      .prepare(
        'SELECT id, session_id, category, mem_key, mem_value, confidence, source, created_at, updated_at FROM user_memory_records WHERE session_id = ? ORDER BY updated_at DESC, id DESC'
      )
      .all(sessionId) as unknown as MemoryRecord[];
  }

  upsertMemory(params: {
    sessionId: string;
    category: MemoryCategory;
    key: string;
    value: string;
    confidence?: number;
    source?: string;
  }): MemoryRecord {
    const db = sqliteClient.getDb();
    const category: MemoryCategory = VALID_CATEGORIES.has(params.category)
      ? params.category
      : 'food_preference';
    const key = sanitizeUntrustedInput(params.key, 80).toLowerCase();
    const val = sanitizeUntrustedInput(params.value, 240);
    if (!key || !val) {
      throw new Error('Memory key and value are required.');
    }
    if (containsCredential(key, val)) {
      throw new Error('Sensitive credentials cannot be stored in personal AI memory.');
    }

    const now = new Date().toISOString();
    const conf = Math.max(0.1, Math.min(1.0, Number(params.confidence ?? 0.95) || 0.95));
    const source = sanitizeUntrustedInput(params.source || 'user', 40) || 'user';

    db.prepare(
      `INSERT INTO user_memory_records (session_id, category, mem_key, mem_value, confidence, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, category, mem_key)
       DO UPDATE SET mem_value = excluded.mem_value, confidence = excluded.confidence, source = excluded.source, updated_at = excluded.updated_at`
    ).run(params.sessionId, category, key, val, conf, source, now, now);

    return db
      .prepare(
        'SELECT id, session_id, category, mem_key, mem_value, confidence, source, created_at, updated_at FROM user_memory_records WHERE session_id = ? AND category = ? AND mem_key = ?'
      )
      .get(params.sessionId, category, key) as unknown as MemoryRecord;
  }

  updateMemory(
    sessionId: string,
    recordId: number,
    patch: { value?: string; category?: MemoryCategory; key?: string }
  ): MemoryRecord | null {
    const db = sqliteClient.getDb();
    const existing = db
      .prepare(
        'SELECT id, session_id, category, mem_key, mem_value, confidence, source, created_at, updated_at FROM user_memory_records WHERE id = ? AND session_id = ?'
      )
      .get(recordId, sessionId) as unknown as MemoryRecord | undefined;
    if (!existing) return null;

    const nextCategory: MemoryCategory =
      patch.category && VALID_CATEGORIES.has(patch.category) ? patch.category : existing.category;
    const nextKey =
      patch.key !== undefined ? sanitizeUntrustedInput(patch.key, 80).toLowerCase() : existing.mem_key;
    const nextValue =
      patch.value !== undefined ? sanitizeUntrustedInput(patch.value, 240) : existing.mem_value;

    if (!nextKey || !nextValue) {
      throw new Error('Memory key and value cannot be empty.');
    }
    if (containsCredential(nextKey, nextValue)) {
      throw new Error('Sensitive credentials cannot be stored in personal AI memory.');
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE user_memory_records
       SET category = ?, mem_key = ?, mem_value = ?, source = 'user_edited', updated_at = ?
       WHERE id = ? AND session_id = ?`
    ).run(nextCategory, nextKey, nextValue, now, recordId, sessionId);

    return db
      .prepare(
        'SELECT id, session_id, category, mem_key, mem_value, confidence, source, created_at, updated_at FROM user_memory_records WHERE id = ? AND session_id = ?'
      )
      .get(recordId, sessionId) as unknown as MemoryRecord;
  }

  deleteMemory(sessionId: string, recordId: number): boolean {
    const db = sqliteClient.getDb();
    const res = db
      .prepare('DELETE FROM user_memory_records WHERE id = ? AND session_id = ?')
      .run(recordId, sessionId);
    return Number(res.changes || 0) > 0;
  }

  clearMemories(sessionId: string, category?: string): number {
    const db = sqliteClient.getDb();
    if (category && VALID_CATEGORIES.has(category as MemoryCategory)) {
      const res = db
        .prepare('DELETE FROM user_memory_records WHERE session_id = ? AND category = ?')
        .run(sessionId, category);
      return Number(res.changes || 0);
    }
    const res = db.prepare('DELETE FROM user_memory_records WHERE session_id = ?').run(sessionId);
    return Number(res.changes || 0);
  }

  retrieveRelevantMemories(sessionId: string, query?: string, limit = 8): MemoryRecord[] {
    const all = this.listMemories(sessionId);
    if (!all.length) return [];
    const safeLimit = Math.max(1, Math.min(25, limit));
    const q = String(query || '').trim().toLowerCase();
    if (!q) return all.slice(0, safeLimit);

    const queryTokens = q
      .replace(/[^a-z0-9\u0B80-\u0BFF\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    const scored = all.map((rec, idx) => {
      const hay = `${rec.category} ${rec.mem_key} ${rec.mem_value}`.toLowerCase();
      let score = Number(rec.confidence || 0.8) + Math.max(0, 0.3 - idx * 0.015);
      for (const tok of queryTokens) {
        if (rec.mem_key.toLowerCase().includes(tok)) score += 3.0;
        else if (rec.mem_value.toLowerCase().includes(tok)) score += 2.2;
        else if (rec.category.toLowerCase().includes(tok)) score += 1.5;
        else if (hay.includes(tok)) score += 1.0;
      }
      // Always give high-priority dietary/language preferences a small baseline boost
      if (rec.category === 'food_preference' || rec.category === 'language' || rec.category === 'budget') {
        score += 0.4;
      }
      return { rec, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, safeLimit).map((s) => s.rec);
  }

  recordTaskOutcome(sessionId: string, taskKey: string, outcomeSummary: string, allowLearning = true): MemoryRecord | null {
    if (!allowLearning) return null;
    const cleanKey = sanitizeUntrustedInput(taskKey, 50)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_');
    const cleanSummary = sanitizeUntrustedInput(outcomeSummary, 220);
    if (!cleanKey || !cleanSummary) return null;

    const saved = this.upsertMemory({
      sessionId,
      category: 'interaction_preference',
      key: `task:${cleanKey}`,
      value: cleanSummary,
      confidence: 0.92,
      source: 'autonomous_task',
    });

    // Keep task outcome memory bounded (max 8 task entries per user session)
    try {
      const db = sqliteClient.getDb();
      const taskRows = db
        .prepare(
          "SELECT id FROM user_memory_records WHERE session_id = ? AND mem_key LIKE 'task:%' ORDER BY updated_at DESC, id DESC"
        )
        .all(sessionId) as Array<{ id: number }>;
      if (taskRows.length > 8) {
        for (const stale of taskRows.slice(8)) {
          db.prepare('DELETE FROM user_memory_records WHERE id = ? AND session_id = ?').run(stale.id, sessionId);
        }
      }
    } catch {
      // Non-fatal pruning guard
    }

    return saved;
  }

  getRecentTaskHistory(sessionId: string, limit = 6): Array<{ key: string; summary: string; updated_at: string; source: string }> {
    const db = sqliteClient.getDb();
    const safeLimit = Math.max(1, Math.min(20, limit));
    const rows = db
      .prepare(
        "SELECT mem_key, mem_value, updated_at, source FROM user_memory_records WHERE session_id = ? AND mem_key LIKE 'task:%' ORDER BY updated_at DESC, id DESC LIMIT ?"
      )
      .all(sessionId, safeLimit) as Array<{ mem_key: string; mem_value: string; updated_at: string; source: string }>;
    return rows.map((r) => ({
      key: String(r.mem_key).replace(/^task:/, ''),
      summary: String(r.mem_value),
      updated_at: String(r.updated_at),
      source: String(r.source || 'autonomous_task'),
    }));
  }

  getAiPreferences(sessionId: string): UserAiPreferences {
    const db = sqliteClient.getDb();
    const row = db
      .prepare('SELECT * FROM user_ai_preferences WHERE session_id = ?')
      .get(sessionId) as any;
    if (!row) {
      return {
        session_id: sessionId,
        preferred_language: 'en',
        voice_speed: 1.02,
        voice_volume: 1.0,
        wake_word_enabled: false,
        privacy_mode: false,
        ai_mode_preference: 'auto',
        updated_at: new Date().toISOString(),
      };
    }
    return {
      session_id: String(row.session_id),
      preferred_language: String(row.preferred_language || 'en'),
      voice_speed: Number(row.voice_speed || 1.02),
      voice_volume: Number(row.voice_volume || 1.0),
      wake_word_enabled: Boolean(row.wake_word_enabled),
      privacy_mode: Boolean(row.privacy_mode),
      ai_mode_preference: (row.ai_mode_preference || 'auto') as UserAiPreferences['ai_mode_preference'],
      updated_at: String(row.updated_at),
    };
  }

  updateAiPreferences(
    sessionId: string,
    patch: Partial<Omit<UserAiPreferences, 'session_id' | 'updated_at'>>
  ): UserAiPreferences {
    const db = sqliteClient.getDb();
    const cur = this.getAiPreferences(sessionId);
    const nextLang = patch.preferred_language && ['en', 'ta'].includes(patch.preferred_language)
      ? patch.preferred_language
      : cur.preferred_language;
    const speed = patch.voice_speed !== undefined
      ? Math.max(0.7, Math.min(1.5, Number(patch.voice_speed) || cur.voice_speed))
      : cur.voice_speed;
    const vol = patch.voice_volume !== undefined
      ? Math.max(0.1, Math.min(1.0, Number(patch.voice_volume) || cur.voice_volume))
      : cur.voice_volume;
    const ww = patch.wake_word_enabled !== undefined ? (patch.wake_word_enabled ? 1 : 0) : cur.wake_word_enabled ? 1 : 0;
    const priv = patch.privacy_mode !== undefined ? (patch.privacy_mode ? 1 : 0) : cur.privacy_mode ? 1 : 0;
    const allowedModes = ['auto', 'online_cloud', 'local_ollama', 'offline_deterministic'];
    const modePref =
      patch.ai_mode_preference && allowedModes.includes(patch.ai_mode_preference)
        ? patch.ai_mode_preference
        : cur.ai_mode_preference;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO user_ai_preferences (session_id, preferred_language, voice_speed, voice_volume, wake_word_enabled, privacy_mode, ai_mode_preference, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id)
       DO UPDATE SET preferred_language = excluded.preferred_language, voice_speed = excluded.voice_speed, voice_volume = excluded.voice_volume, wake_word_enabled = excluded.wake_word_enabled, privacy_mode = excluded.privacy_mode, ai_mode_preference = excluded.ai_mode_preference, updated_at = excluded.updated_at`
    ).run(sessionId, nextLang, speed, vol, ww, priv, modePref, now);

    return this.getAiPreferences(sessionId);
  }

  buildMemoryContextSummary(sessionId: string, query?: string): string {
    const records = query
      ? this.retrieveRelevantMemories(sessionId, query, 10)
      : this.listMemories(sessionId).slice(0, 12);
    if (records.length === 0) return 'None recorded yet';
    return records.map((r) => `${r.category}:${r.mem_key}=${r.mem_value}`).join('; ');
  }

  recordFeedback(params: {
    sessionId: string;
    rating: 1 | -1;
    comment?: string;
    messageId?: number | null;
  }) {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const res = db
      .prepare(
        'INSERT INTO ai_feedback (session_id, message_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(
        params.sessionId,
        params.messageId ?? null,
        params.rating === 1 ? 1 : -1,
        params.comment ? sanitizeUntrustedInput(params.comment, 300) : null,
        now
      );
    return { id: Number(res.lastInsertRowid), created_at: now };
  }
}

export const memoryService = new MemoryService();
