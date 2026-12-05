import { FunctionDeclaration, ThinkingLevel } from '@google/genai';
import { getGeminiClient, MAYA_TEXT_MODEL } from '../../geminiClient.js';
import { extractGroundingSources } from '../../services/searchGroundingService.js';
import { stripBase64DataUri } from '../../utils/common.js';
import { AIChatOptions, AIChatResult, AIThinkingLevel } from '../types.js';

export function getGeminiModelName(): string {
  return process.env.GEMINI_MODEL?.trim() || MAYA_TEXT_MODEL;
}

function resolveThinkingLevel(level?: AIThinkingLevel): ThinkingLevel {
  if (level === 'HIGH') return ThinkingLevel.HIGH;
  if (level === 'MEDIUM') return ThinkingLevel.MEDIUM;
  return ThinkingLevel.LOW;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export const geminiProvider = {
  isConfigured(): boolean {
    return Boolean(process.env.GEMINI_API_KEY?.trim());
  },

  async chat(opts: AIChatOptions): Promise<AIChatResult> {
    const ai = getGeminiClient();
    if (!ai) {
      throw new Error('GEMINI_API_KEY is not configured');
    }
    const model = getGeminiModelName();
    const timeoutMs = opts.timeoutMs ?? 15000;
    const t0 = Date.now();

    const recentMessages = opts.messages.filter((m) => m.role !== 'system').slice(-10);
    const contents: any[] = [];
    for (const msg of recentMessages) {
      const role = msg.role === 'assistant' ? 'model' : 'user';
      const parts: any[] = [];
      if (msg.content) parts.push({ text: msg.content });
      if (msg.imageBase64) {
        const parsed = stripBase64DataUri(msg.imageBase64);
        parts.push({
          inlineData: {
            mimeType: parsed.mimeType,
            data: parsed.data,
          },
        });
      }
      if (parts.length > 0) {
        contents.push({ role, parts });
      }
    }
    if (contents.length === 0) {
      contents.push({ role: 'user', parts: [{ text: '' }] });
    }

    const functionDeclarations: FunctionDeclaration[] | undefined =
      opts.tools && opts.tools.length > 0
        ? opts.tools.map((t) => ({
            name: t.name,
            description: t.description,
            ...(t.parametersSchema ? { parameters: t.parametersSchema as any } : {}),
          }))
        : undefined;

    const tools: any[] = [];
    if (opts.enableGoogleSearch) tools.push({ googleSearch: {} });
    if (functionDeclarations) tools.push({ functionDeclarations });

    const isGemini4 = /^gemini-4-/i.test(model);
    const config: Record<string, any> = {
      systemInstruction: opts.systemInstruction,
      thinkingConfig: { thinkingLevel: resolveThinkingLevel(opts.thinkingLevel) },
      ...(opts.jsonMode ? { responseMimeType: 'application/json' } : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(opts.enableGoogleSearch && functionDeclarations
        ? { toolConfig: { includeServerSideToolInvocations: true } }
        : {}),
    };
    if (!isGemini4 && opts.temperature !== undefined) {
      config.temperature = opts.temperature;
    }

    const response = await withTimeout(
      ai.models.generateContent({
        model,
        contents,
        config,
      }),
      timeoutMs,
      'Gemini request'
    );

    const fCalls = Array.isArray((response as any).functionCalls)
      ? (response as any).functionCalls.map((fc: any) => ({
          id: fc.id ? String(fc.id) : undefined,
          name: String(fc.name || ''),
          args: (fc.args || {}) as Record<string, any>,
        }))
      : [];

    const { sources } = extractGroundingSources(response);

    return {
      provider: 'gemini',
      mode: 'online_cloud',
      model,
      text: String(response.text || '').trim(),
      toolCalls: fCalls,
      groundingSources: sources,
      latencyMs: Date.now() - t0,
      fallbackUsed: false,
    };
  },
};
