import { AIChatOptions, AIChatResult } from '../types.js';
import { buildToolPromptCatalog, extractNormalizedToolCalls } from '../orchestrator/toolCallAdapter.js';

function normalizeOllamaBaseUrl(rawUrl?: string): string {
  const candidate = String(rawUrl || 'http://127.0.0.1:11434').trim();
  const withoutTrailingSlash = candidate.replace(/\/+$/, '');
  const strippedEndpoint = withoutTrailingSlash.replace(/\/api\/(generate|chat|tags)$/i, '');
  const strippedApi = strippedEndpoint.replace(/\/api$/i, '');
  return (strippedApi || 'http://127.0.0.1:11434').replace(/\/+$/, '');
}

function normalizeOllamaTimeoutMs(rawVal?: string): number {
  const parsed = Number(rawVal);
  if (!Number.isFinite(parsed) || parsed <= 0) return 30_000;
  // Legacy Python config sets LOCAL_LLM_TIMEOUT in seconds (e.g. 20.0); Node uses ms.
  const ms = parsed < 1000 ? Math.round(parsed * 1000) : Math.round(parsed);
  return Math.max(2000, Math.min(120_000, ms));
}

function logOllamaDebug(event: string, data: Record<string, unknown>) {
  if (process.env.NODE_ENV === 'production' || process.env.KM_NO_LISTEN === '1') return;
  console.debug(`[MayaPipeline:Ollama] ${event}`, data);
}

export function getOllamaConfig() {
  const explicitEnabled = process.env.LOCAL_LLM_ENABLED?.trim().toLowerCase();
  const rawUrl =
    process.env.OLLAMA_BASE_URL?.trim() ||
    process.env.LOCAL_LLM_URL?.trim() ||
    process.env.OLLAMA_HOST?.trim() ||
    'http://127.0.0.1:11434';
  const baseUrl = normalizeOllamaBaseUrl(rawUrl);
  const configuredModel = (
    process.env.OLLAMA_MODEL?.trim() ||
    process.env.LOCAL_LLM_MODEL?.trim() ||
    ''
  ).trim();
  const timeoutMs = normalizeOllamaTimeoutMs(
    process.env.OLLAMA_TIMEOUT?.trim() || process.env.LOCAL_LLM_TIMEOUT?.trim()
  );
  const keepAlive = process.env.OLLAMA_KEEP_ALIVE?.trim() || '30m';
  return {
    enabled: explicitEnabled !== 'false',
    baseUrl,
    model: configuredModel,
    timeoutMs,
    keepAlive,
  };
}

let cachedAvailability: { available: boolean; models: string[]; checkedAt: number } | null = null;

function matchInstalledModel(configuredModel: string, installed: string[]): string | null {
  if (!configuredModel) return installed[0] || null;
  const lowerTarget = configuredModel.toLowerCase();
  const exact = installed.find((m) => m.toLowerCase() === lowerTarget);
  if (exact) return exact;
  if (!lowerTarget.includes(':')) {
    const withLatest = installed.find((m) => m.toLowerCase() === `${lowerTarget}:latest`);
    if (withLatest) return withLatest;
    const prefix = installed.find((m) => m.toLowerCase().startsWith(`${lowerTarget}:`));
    if (prefix) return prefix;
  }
  return null;
}

export const ollamaProvider = {
  resetHealthCache() {
    cachedAvailability = null;
  },

  async listModels(forceProbe = false): Promise<string[]> {
    const cfg = getOllamaConfig();
    if (!cfg.enabled) return [];

    const now = Date.now();
    if (!forceProbe && cachedAvailability && now - cachedAvailability.checkedAt < 25_000) {
      return cachedAvailability.models;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    try {
      const res = await fetch(`${cfg.baseUrl}/api/tags`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) {
        cachedAvailability = { available: false, models: [], checkedAt: now };
        return [];
      }
      const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
      const models = Array.isArray(data?.models)
        ? data.models.map((m) => String(m?.name || m?.model || '').trim()).filter(Boolean)
        : [];
      cachedAvailability = { available: models.length > 0, models, checkedAt: now };
      return models;
    } catch {
      cachedAvailability = { available: false, models: [], checkedAt: now };
      return [];
    } finally {
      clearTimeout(timer);
    }
  },

  async resolveModel(forceProbe = false): Promise<{
    baseUrl: string;
    configuredModel: string;
    resolvedModel: string | null;
    installedModels: string[];
  }> {
    const cfg = getOllamaConfig();
    const installedModels = await this.listModels(forceProbe);
    const resolvedModel = matchInstalledModel(cfg.model, installedModels);
    return {
      baseUrl: cfg.baseUrl,
      configuredModel: cfg.model,
      resolvedModel,
      installedModels,
    };
  },

  async isAvailable(forceProbe = false): Promise<boolean> {
    const cfg = getOllamaConfig();
    if (!cfg.enabled) return false;
    const installed = await this.listModels(forceProbe);
    return installed.length > 0;
  },

  async warmup(): Promise<{ ok: boolean; model?: string; loadMs?: number; reason?: string }> {
    const cfg = getOllamaConfig();
    if (!cfg.enabled) return { ok: false, reason: 'disabled' };
    const t0 = Date.now();
    try {
      const { resolvedModel, installedModels } = await this.resolveModel(true);
      if (installedModels.length === 0 || !resolvedModel) {
        return { ok: false, reason: 'no_model' };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(25_000, cfg.timeoutMs));
      try {
        const res = await fetch(`${cfg.baseUrl}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: resolvedModel,
            keep_alive: cfg.keepAlive,
            options: { num_ctx: 4096 },
          }),
          signal: controller.signal,
        });
        if (!res.ok) return { ok: false, model: resolvedModel, reason: `http_${res.status}` };
        const data = (await res.json().catch(() => ({}))) as any;
        const loadMs = data?.load_duration ? Math.round(data.load_duration / 1e6) : Date.now() - t0;
        logOllamaDebug('warmup_ready', { model: resolvedModel, loadMs, keepAlive: cfg.keepAlive });
        return { ok: true, model: resolvedModel, loadMs };
      } finally {
        clearTimeout(timer);
      }
    } catch (err: any) {
      return { ok: false, reason: err?.message || 'warmup_failed' };
    }
  },

  _buildChatMessages(opts: AIChatOptions): Array<{ role: string; content: string }> {
    const messages: Array<{ role: string; content: string }> = [];
    const systemParts: string[] = [];
    if (opts.systemInstruction) systemParts.push(opts.systemInstruction);
    if (
      opts.tools &&
      opts.tools.length > 0 &&
      !opts.systemInstruction?.includes('Approved Kitchen Mate tools')
    ) {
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
    return messages;
  },

  _extractMetrics(data: any) {
    const loadMs = data?.load_duration ? Math.round(data.load_duration / 1e6) : undefined;
    const promptEvalMs = data?.prompt_eval_duration ? Math.round(data.prompt_eval_duration / 1e6) : undefined;
    const evalMs = data?.eval_duration ? Math.round(data.eval_duration / 1e6) : undefined;
    const promptTokens = typeof data?.prompt_eval_count === 'number' ? data.prompt_eval_count : undefined;
    const evalTokens = typeof data?.eval_count === 'number' ? data.eval_count : undefined;
    const tokensPerSec =
      data?.eval_duration && typeof data?.eval_count === 'number'
        ? Number((data.eval_count / (data.eval_duration / 1e9)).toFixed(1))
        : undefined;
    return { loadMs, promptEvalMs, evalMs, promptTokens, evalTokens, tokensPerSec };
  },

  async chat(opts: AIChatOptions): Promise<AIChatResult> {
    const cfg = getOllamaConfig();
    if (!cfg.enabled) {
      throw new Error('Local Ollama runtime is disabled (LOCAL_LLM_ENABLED=false)');
    }

    const { resolvedModel, installedModels } = await this.resolveModel(false);
    if (installedModels.length === 0) {
      throw new Error(`Ollama server at ${cfg.baseUrl} is unreachable or has no installed models`);
    }
    if (!resolvedModel) {
      throw new Error(
        `Configured Ollama model "${cfg.model}" is not installed (available: ${installedModels.join(', ')})`
      );
    }

    const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs;
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const messages = this._buildChatMessages(opts);

      const res = await fetch(`${cfg.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: resolvedModel,
          messages,
          stream: false,
          keep_alive: cfg.keepAlive,
          options: {
            num_ctx: opts.numCtx ?? 4096,
            num_predict: opts.maxTokens ?? 180,
            temperature: opts.temperature ?? 0.35,
          },
          ...(opts.jsonMode ? { format: 'json' } : {}),
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        if (res.status === 404) {
          throw new Error(`Ollama model "${resolvedModel}" not found at ${cfg.baseUrl}`);
        }
        throw new Error(`Ollama HTTP ${res.status}: ${body.slice(0, 140)}`);
      }

      const data = (await res.json()) as any;
      const rawText = String(data?.message?.content || data?.response || '').trim();
      const normalized = extractNormalizedToolCalls(rawText);
      const replyText = normalized.usedStructuredEnvelope ? (normalized.cleanReplyText || '') : rawText;

      if (!replyText && normalized.toolCalls.length === 0) {
        logOllamaDebug('empty_response', { model: resolvedModel, durationMs: Date.now() - t0 });
        throw new Error(`Ollama (${resolvedModel}) returned an empty response`);
      }

      const metrics = this._extractMetrics(data);
      logOllamaDebug('chat_success', {
        model: resolvedModel,
        durationMs: Date.now() - t0,
        loadMs: metrics.loadMs,
        promptEvalMs: metrics.promptEvalMs,
        evalMs: metrics.evalMs,
        promptTokens: metrics.promptTokens,
        evalTokens: metrics.evalTokens,
        tokensPerSec: metrics.tokensPerSec,
        replyLength: replyText.length,
        toolCalls: normalized.toolCalls.length,
      });

      return {
        provider: 'ollama',
        mode: 'local_ollama',
        model: resolvedModel,
        text: replyText,
        toolCalls: normalized.toolCalls,
        latencyMs: Date.now() - t0,
        fallbackUsed: false,
        metrics,
      };
    } catch (err: any) {
      if (err && err.name === 'AbortError') {
        logOllamaDebug('chat_timeout', { model: resolvedModel, timeoutMs });
        throw new Error(`Ollama (${resolvedModel}) timed out after ${timeoutMs}ms`);
      }
      const msg = String(err?.cause?.code || err?.message || err || '');
      if (/ECONNREFUSED|fetch failed|Failed to fetch|ENOTFOUND/i.test(msg)) {
        logOllamaDebug('connection_error', { baseUrl: cfg.baseUrl, model: resolvedModel, reason: msg.slice(0, 80) });
        throw new Error(`Cannot connect to Ollama server at ${cfg.baseUrl} (${msg.slice(0, 80)})`);
      }
      logOllamaDebug('chat_failure', { model: resolvedModel, error: msg.slice(0, 120) });
      throw err;
    } finally {
      clearTimeout(timer);
    }
  },

  async chatStream(opts: AIChatOptions, onToken: (delta: string) => void): Promise<AIChatResult> {
    const cfg = getOllamaConfig();
    if (!cfg.enabled) {
      throw new Error('Local Ollama runtime is disabled (LOCAL_LLM_ENABLED=false)');
    }
    const { resolvedModel, installedModels } = await this.resolveModel(false);
    if (installedModels.length === 0) {
      throw new Error(`Ollama server at ${cfg.baseUrl} is unreachable or has no installed models`);
    }
    if (!resolvedModel) {
      throw new Error(
        `Configured Ollama model "${cfg.model}" is not installed (available: ${installedModels.join(', ')})`
      );
    }

    const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs;
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const messages = this._buildChatMessages(opts);
      const res = await fetch(`${cfg.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: resolvedModel,
          messages,
          stream: true,
          keep_alive: cfg.keepAlive,
          options: {
            num_ctx: opts.numCtx ?? 4096,
            num_predict: opts.maxTokens ?? 180,
            temperature: opts.temperature ?? 0.35,
          },
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const body = await res.text().catch(() => '');
        throw new Error(`Ollama HTTP ${res.status}: ${body.slice(0, 140)}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let finalChunkData: any = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx = buffer.indexOf('\n');
        while (nlIdx !== -1) {
          const line = buffer.slice(0, nlIdx).trim();
          buffer = buffer.slice(nlIdx + 1);
          if (line) {
            try {
              const parsed = JSON.parse(line);
              const delta = String(parsed?.message?.content || parsed?.response || '');
              if (delta) {
                fullText += delta;
                onToken(delta);
              }
              if (parsed?.done) {
                finalChunkData = parsed;
              }
            } catch {
              // Ignore partial non-JSON lines
            }
          }
          nlIdx = buffer.indexOf('\n');
        }
      }

      const rawText = fullText.trim();
      const normalized = extractNormalizedToolCalls(rawText);
      const replyText = normalized.usedStructuredEnvelope ? (normalized.cleanReplyText || '') : rawText;
      if (!replyText && normalized.toolCalls.length === 0) {
        throw new Error(`Ollama (${resolvedModel}) returned an empty stream`);
      }

      const metrics = this._extractMetrics(finalChunkData);
      logOllamaDebug('chat_stream_success', {
        model: resolvedModel,
        durationMs: Date.now() - t0,
        loadMs: metrics.loadMs,
        promptEvalMs: metrics.promptEvalMs,
        evalMs: metrics.evalMs,
        tokensPerSec: metrics.tokensPerSec,
        replyLength: replyText.length,
      });

      return {
        provider: 'ollama',
        mode: 'local_ollama',
        model: resolvedModel,
        text: replyText,
        toolCalls: normalized.toolCalls,
        latencyMs: Date.now() - t0,
        fallbackUsed: false,
        metrics,
      };
    } catch (err: any) {
      if (err && err.name === 'AbortError') {
        throw new Error(`Ollama (${resolvedModel}) timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  },
};
