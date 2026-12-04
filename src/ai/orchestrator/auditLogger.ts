import { sqliteClient } from '../../db/sqliteClient.js';
import { sanitizeAiOutputText, sanitizeUntrustedInput } from '../../security/promptGuard.js';
import { AIMode, AIProviderName } from '../types.js';

class AiAuditLogger {
  private recentIdempotency = new Map<string, number>();

  private getOrCreateConversationId(sessionId: string): number {
    const db = sqliteClient.getDb();
    const existing = db
      .prepare('SELECT id FROM ai_conversations WHERE session_id = ? ORDER BY id DESC LIMIT 1')
      .get(sessionId) as { id: number } | undefined;
    if (existing) return Number(existing.id);

    const now = new Date().toISOString();
    const res = db
      .prepare('INSERT INTO ai_conversations (session_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(sessionId, 'Maya Kitchen Assistant', now, now);
    return Number(res.lastInsertRowid);
  }

  logMessage(params: {
    sessionId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    intent?: string;
    provider?: AIProviderName;
    aiMode?: AIMode;
  }): number {
    const db = sqliteClient.getDb();
    const convId = this.getOrCreateConversationId(params.sessionId);
    const now = new Date().toISOString();
    const safeContent =
      params.role === 'assistant'
        ? sanitizeAiOutputText(params.content)
        : sanitizeUntrustedInput(params.content, 1500);

    const res = db
      .prepare(
        'INSERT INTO ai_messages (conversation_id, session_id, role, content, intent, provider, ai_mode, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        convId,
        params.sessionId,
        params.role,
        safeContent,
        params.intent || null,
        params.provider || 'deterministic',
        params.aiMode || 'offline_deterministic',
        now
      );

    db.prepare('UPDATE ai_conversations SET updated_at = ? WHERE id = ?').run(now, convId);
    return Number(res.lastInsertRowid);
  }

  logToolExecution(params: {
    sessionId: string;
    toolName: string;
    args: Record<string, any>;
    status: string;
    provider: AIProviderName;
    aiMode: AIMode;
    durationMs: number;
    errorMessage?: string;
  }) {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const summary = sanitizeAiOutputText(JSON.stringify(params.args || {})).slice(0, 300);
    db.prepare(
      'INSERT INTO ai_execution_logs (session_id, tool_name, args_summary, status, provider, ai_mode, duration_ms, error_message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      params.sessionId,
      params.toolName,
      summary,
      params.status,
      params.provider,
      params.aiMode,
      Math.max(0, Math.round(params.durationMs)),
      params.errorMessage ? sanitizeAiOutputText(params.errorMessage).slice(0, 240) : null,
      now
    );
  }

  getExecutionLogs(sessionId: string, limit = 30) {
    const db = sqliteClient.getDb();
    return db
      .prepare(
        'SELECT id, tool_name, args_summary, status, provider, ai_mode, duration_ms, error_message, created_at FROM ai_execution_logs WHERE session_id = ? ORDER BY id DESC LIMIT ?'
      )
      .all(sessionId, Math.max(1, Math.min(100, limit)));
  }

  createConfirmationRecord(params: {
    sessionId: string;
    actionType: string;
    params: Record<string, any>;
    prompt: string;
    idempotencyKey?: string;
  }): number {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const res = db
      .prepare(
        'INSERT INTO ai_action_confirmations (session_id, action_type, params_json, prompt, status, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        params.sessionId,
        params.actionType,
        JSON.stringify(params.params || {}),
        params.prompt,
        'WAITING_FOR_CONFIRMATION',
        params.idempotencyKey || null,
        now
      );
    return Number(res.lastInsertRowid);
  }

  resolveLatestConfirmation(sessionId: string, status: 'COMPLETED' | 'CANCELLED' | 'FAILED') {
    const db = sqliteClient.getDb();
    const latest = db
      .prepare(
        "SELECT id FROM ai_action_confirmations WHERE session_id = ? AND status = 'WAITING_FOR_CONFIRMATION' ORDER BY id DESC LIMIT 1"
      )
      .get(sessionId) as { id: number } | undefined;
    if (!latest) return;
    db.prepare('UPDATE ai_action_confirmations SET status = ?, resolved_at = ? WHERE id = ?').run(
      status,
      new Date().toISOString(),
      latest.id
    );
  }

  checkAndMarkIdempotent(sessionId: string, key: string, ttlMs = 3000): boolean {
    if (!key) return false;
    const now = Date.now();
    const scoped = `${sessionId}:${key}`;
    const prev = this.recentIdempotency.get(scoped);
    if (prev && now - prev < ttlMs) {
      return true;
    }
    this.recentIdempotency.set(scoped, now);
    if (this.recentIdempotency.size > 500) {
      for (const [k, ts] of this.recentIdempotency.entries()) {
        if (now - ts >= ttlMs) this.recentIdempotency.delete(k);
      }
    }
    return false;
  }
}

export const aiAuditLogger = new AiAuditLogger();
