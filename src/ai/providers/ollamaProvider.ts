import { AIChatOptions, AIChatResult } from '../types.js';
import { buildToolPromptCatalog, extractNormalizedToolCalls } from '../orchestrator/toolCallAdapter.js';

export function getOllamaConfig() {
  const explicitEnabled = process.env.LOCAL_LLM_ENABLED?.trim().toLowerCase();
  const baseUrl = (process.env.LOCAL_LLM_URL?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const model = process.env.LOCAL_LLM_MODEL?.trim() || 'llama3.2';
  const timeoutMs = Math.max(1500, Number(process.env.LOCAL_LLM_TIMEOUT || 12000) || 12000);
  return {
    enabled: explicitEnabled !== 'false',
    baseUrl,
    model,
    timeoutMs,
  };
}

let cachedAvailability: { available: boolean; checkedAt: number } | null = null;

export const ollamaProvider = {
  resetHealthCache() {
    cachedAvailability = null;
  },

  async isAvailable(forceProbe = false): Promise<boolean> {
    const cfg = getOllamaConfig();
    if (!cfg.enabled) return false;

    const now = Date.now();
    if (!forceProbe && cachedAvailability && now - cachedAvailability.checkedAt < 25_000) {
      return cachedAvailability.available;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1100);
    try {
      const res = await fetch(`${cfg.baseUrl}/api/tags`, {
        method: 'GET',
        signal: controller.signal,
      });
      const ok = res.ok;
      cachedAvailability = { available: ok, checkedAt: now };
      return ok;
    } catch {
      cachedAvailability = { available: false, checkedAt: now };
      return false;
    } finally {
      clearTimeout(timer);
    }
  },

  async chat(opts: AIChatOptions): Promise<AIChatResult> {
    const cfg = getOllamaConfig();
    if (!cfg.enabled) {
      throw new Error('Local Ollama runtime is disabled (LOCAL_LLM_ENABLED=false)');
    }

    const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs;
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const messages: Array<{ role: string; content: string }> = [];
      const systemParts: string[] = [];
      if (opts.systemInstruction) systemParts.push(opts.systemInstruction);
      if (opts.tools && opts.tools.length > 0) {
        systemParts.push(buildToolPromptCatalog());
      }
      if (systemParts.length > 0) {
        messages.push({ role: 'system', content: systemParts.join('\n\n') });
      }
      for (const m of opts.messages.slice(-8)) {
        if (m.role !== 'system') {
          messages.push({ role: m.role, content: m.content });
        }
      }

      const res = await fetch(`${cfg.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          stream: false,
          ...(opts.jsonMode ? { format: 'json' } : {}),
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Ollama HTTP ${res.status}: ${body.slice(0, 120)}`);
      }

      const data = (await res.json()) as any;
      const rawText = String(data?.message?.content || data?.response || '').trim();
      const normalized = extractNormalizedToolCalls(rawText);
      return {
        provider: 'ollama',
        mode: 'local_ollama',
        model: cfg.model,
        text: normalized.usedStructuredEnvelope ? (normalized.cleanReplyText || '') : rawText,
        toolCalls: normalized.toolCalls,
        latencyMs: Date.now() - t0,
        fallbackUsed: false,
      };
    } finally {
      clearTimeout(timer);
    }
  },
};
