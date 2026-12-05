import { AIChatOptions, AIChatResult, AIToolCall } from '../types.js';
import { buildToolPromptCatalog, extractNormalizedToolCalls } from '../orchestrator/toolCallAdapter.js';

export function getGroqModelName(): string {
  return process.env.GROQ_MODEL?.trim() || 'llama-3.3-70b-versatile';
}

export const groqProvider = {
  isConfigured(): boolean {
    return Boolean(process.env.GROQ_API_KEY?.trim());
  },

  async chat(opts: AIChatOptions): Promise<AIChatResult> {
    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) {
      throw new Error('GROQ_API_KEY is not configured');
    }

    const model = getGroqModelName();
    const timeoutMs = opts.timeoutMs ?? 12000;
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
      for (const m of opts.messages.slice(-10)) {
        if (m.role !== 'system') {
          messages.push({ role: m.role, content: m.content });
        }
      }

      const payload: Record<string, any> = {
        model,
        messages,
        temperature: opts.temperature ?? 0.2,
      };
      if (opts.jsonMode) {
        payload.response_format = { type: 'json_object' };
      }

      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (res.status === 429) {
        throw new Error('Groq rate limit exceeded (429)');
      }
      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        throw new Error(`Groq API error HTTP ${res.status}: ${errTxt.slice(0, 140)}`);
      }

      const data = (await res.json()) as any;
      const msgObj = data?.choices?.[0]?.message || {};
      const rawText = String(msgObj.content || '').trim();
      const nativeToolCalls: AIToolCall[] = Array.isArray(msgObj.tool_calls)
        ? msgObj.tool_calls.map((tc: any) => {
            let parsedArgs: Record<string, any> = {};
            try {
              parsedArgs = typeof tc?.function?.arguments === 'string'
                ? JSON.parse(tc.function.arguments)
                : (tc?.function?.arguments || {});
            } catch {
              parsedArgs = {};
            }
            return {
              id: tc?.id ? String(tc.id) : undefined,
              name: String(tc?.function?.name || ''),
              args: parsedArgs,
            };
          })
        : [];

      const normalized = extractNormalizedToolCalls(rawText, nativeToolCalls);
      return {
        provider: 'groq',
        mode: 'online_cloud',
        model,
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
