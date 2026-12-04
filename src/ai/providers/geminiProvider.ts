import { FunctionDeclaration, ThinkingLevel } from '@google/genai';
import { getGeminiClient, MAYA_TEXT_MODEL } from '../../geminiClient.js';
import { AIChatOptions, AIChatResult } from '../types.js';

export function getGeminiModelName(): string {
  return process.env.GEMINI_MODEL?.trim() || MAYA_TEXT_MODEL;
}

function stripDataUri(b64: string, defaultMime = 'image/jpeg'): { mimeType: string; data: string } {
  const m = String(b64 || '').match(/^data:([^;]+);base64,(.+)$/);
  if (m) return { mimeType: m[1], data: m[2] };
  return { mimeType: defaultMime, data: String(b64 || '') };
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

    const lastUser = [...opts.messages].reverse().find((m) => m.role === 'user');
    const historyLines = opts.messages
      .slice(-8)
      .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
      .join('\n');

    const parts: any[] = [{ text: historyLines || lastUser?.content || '' }];
    if (lastUser?.imageBase64) {
      const parsed = stripDataUri(lastUser.imageBase64);
      parts.push({
        inlineData: {
          mimeType: parsed.mimeType,
          data: parsed.data,
        },
      });
    }

    const functionDeclarations: FunctionDeclaration[] | undefined =
      opts.tools && opts.tools.length > 0
        ? opts.tools.map((t) => ({
            name: t.name,
            description: t.description,
            ...(t.parametersSchema ? { parameters: t.parametersSchema as any } : {}),
          }))
        : undefined;

    const response = await withTimeout(
      ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: opts.systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          ...(opts.jsonMode ? { responseMimeType: 'application/json' } : {}),
          ...(functionDeclarations ? { tools: [{ functionDeclarations }] } : {}),
          ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
        },
      }),
      timeoutMs,
      'Gemini request'
    );

    const fCalls = Array.isArray((response as any).functionCalls)
      ? (response as any).functionCalls.map((fc: any) => ({
          name: String(fc.name || ''),
          args: (fc.args || {}) as Record<string, any>,
        }))
      : [];

    return {
      provider: 'gemini',
      mode: 'online_cloud',
      model,
      text: String(response.text || '').trim(),
      toolCalls: fCalls,
      latencyMs: Date.now() - t0,
      fallbackUsed: false,
    };
  },
};
