import { getGeminiClient, MAYA_TTS_MODEL } from '../../geminiClient.js';
import {
  buildAzureSsml,
  buildGoogleSsml,
  buildVoiceDirective,
  DetectedVoiceLanguage,
  EmotionProsody,
  VoiceEmotion,
} from '../voice/voiceExpressionEngine.js';

export type TTSProviderId =
  | 'azure_neural'
  | 'elevenlabs'
  | 'gemini_tts'
  | 'google_tts'
  | 'cartesia';

export interface TTSAudioOutput {
  audio_base64: string;
  mime_type: string;
  provider: TTSProviderId;
  emotion?: VoiceEmotion;
  language?: DetectedVoiceLanguage;
  ttfa_ms?: number;
}

export interface TTSStreamOutput {
  stream: ReadableStream<Uint8Array>;
  mime_type: string;
  provider: TTSProviderId;
  emotion: VoiceEmotion;
  language: DetectedVoiceLanguage;
  ttfa_ms: number;
}

export interface TTSSynthesizeOptions {
  language?: string;
  emotion?: VoiceEmotion;
  intent?: string;
  status?: string;
  timeoutMs?: number;
  preferredProvider?: TTSProviderId | 'auto';
}

interface ProviderAttemptContext {
  rawText: string;
  formattedText: string;
  language: DetectedVoiceLanguage;
  prosody: EmotionProsody;
  timeoutMs: number;
}

interface ModularTTSAdapter {
  id: TTSProviderId;
  label: string;
  isConfigured(): boolean;
  synthesizeStream?(ctx: ProviderAttemptContext): Promise<{ stream: ReadableStream<Uint8Array>; mimeType: string } | null>;
  synthesizeBuffer(ctx: ProviderAttemptContext): Promise<{ buffer: Buffer; mimeType: string } | null>;
}

function getTtsTimeoutMs(explicit?: number): number {
  const parsed = Number(explicit ?? process.env.TTS_TIMEOUT_MS);
  if (Number.isFinite(parsed) && parsed >= 1500 && parsed <= 25000) return Math.round(parsed);
  return 6500;
}

async function readStreamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

const azureNeuralAdapter: ModularTTSAdapter = {
  id: 'azure_neural',
  label: 'Azure Neural Speech (Neerja / Pallavi)',
  isConfigured() {
    return Boolean(process.env.AZURE_SPEECH_KEY?.trim() && process.env.AZURE_SPEECH_REGION?.trim());
  },
  async synthesizeStream(ctx) {
    const key = process.env.AZURE_SPEECH_KEY?.trim();
    const region = process.env.AZURE_SPEECH_REGION?.trim();
    if (!key || !region) return null;

    const ssml = buildAzureSsml({
      text: ctx.formattedText,
      languageHint: ctx.language,
      emotion: ctx.prosody.emotion,
      enVoiceName: process.env.AZURE_TTS_VOICE_EN?.trim() || 'en-IN-NeerjaNeural',
      taVoiceName: process.env.AZURE_TTS_VOICE_TA?.trim() || 'ta-IN-PallaviNeural',
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
    try {
      const res = await fetch(`https://${encodeURIComponent(region)}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': key,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3',
          'User-Agent': 'KitchenMate-Maya/4.0',
        },
        body: ssml,
        signal: controller.signal,
      });
      if (!res.ok || !res.body) return null;
      return { stream: res.body, mimeType: 'audio/mpeg' };
    } finally {
      clearTimeout(timer);
    }
  },
  async synthesizeBuffer(ctx) {
    const res = await this.synthesizeStream!(ctx);
    if (!res) return null;
    const buffer = await readStreamToBuffer(res.stream);
    return buffer.length > 0 ? { buffer, mimeType: res.mimeType } : null;
  },
};

const elevenLabsAdapter: ModularTTSAdapter = {
  id: 'elevenlabs',
  label: 'ElevenLabs Multilingual Neural',
  isConfigured() {
    return Boolean(process.env.ELEVENLABS_API_KEY?.trim());
  },
  async synthesizeStream(ctx) {
    const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
    if (!apiKey) return null;

    // Default to soft conversational female voice (Rachel fallback or configured ID)
    const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || '21m00Tcm4TlvDq8ikWAM';
    const modelId =
      process.env.ELEVENLABS_MODEL_ID?.trim() ||
      (ctx.language === 'en' && process.env.ELEVENLABS_LOW_LATENCY === 'true'
        ? 'eleven_flash_v2_5'
        : 'eleven_multilingual_v2');

    const stability = ctx.prosody.emotion === 'warning' || ctx.prosody.emotion === 'error' ? 0.62 : 0.45;
    const style = ctx.prosody.emotion === 'success' ? 0.35 : ctx.prosody.emotion === 'greeting' ? 0.28 : 0.18;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
    try {
      const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?optimize_streaming_latency=3&output_format=mp3_22050_32`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'xi-api-key': apiKey,
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({
            text: ctx.formattedText,
            model_id: modelId,
            voice_settings: {
              stability,
              similarity_boost: 0.78,
              style,
              use_speaker_boost: true,
            },
          }),
          signal: controller.signal,
        }
      );
      if (!res.ok || !res.body) return null;
      return { stream: res.body, mimeType: 'audio/mpeg' };
    } finally {
      clearTimeout(timer);
    }
  },
  async synthesizeBuffer(ctx) {
    const res = await this.synthesizeStream!(ctx);
    if (!res) return null;
    const buffer = await readStreamToBuffer(res.stream);
    return buffer.length > 0 ? { buffer, mimeType: res.mimeType } : null;
  },
};

const geminiTtsAdapter: ModularTTSAdapter = {
  id: 'gemini_tts',
  label: 'Gemini Native Audio (Aoede)',
  isConfigured() {
    return Boolean(process.env.GEMINI_API_KEY?.trim());
  },
  async synthesizeBuffer(ctx) {
    const gemini = getGeminiClient();
    if (!gemini) return null;

    const model = process.env.GEMINI_TTS_MODEL?.trim() || MAYA_TTS_MODEL;
    const voiceName = process.env.GEMINI_TTS_VOICE?.trim() || 'Aoede';
    const langInstruction =
      ctx.language === 'ta'
        ? 'Speak naturally in soft, clear Indian Tamil.'
        : ctx.language === 'ta-en'
        ? 'Speak smoothly blending natural Indian English and Tamil words cleanly without stiff pauses.'
        : 'Speak smoothly in soft, friendly Indian English.';

    const prompt = `${langInstruction} ${ctx.prosody.geminiDirection} Say exactly: "${ctx.formattedText}"`;
    const resp = await gemini.models.generateContent({
      model,
      contents: prompt,
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
      } as any,
    });

    const candidates = (resp as any)?.candidates || [];
    for (const c of candidates) {
      for (const part of c?.content?.parts || []) {
        if (part?.inlineData?.data) {
          const buffer = Buffer.from(String(part.inlineData.data), 'base64');
          if (buffer.length > 0) {
            return {
              buffer,
              mimeType: String(part.inlineData.mimeType || 'audio/wav'),
            };
          }
        }
      }
    }
    return null;
  },
};

const googleTtsAdapter: ModularTTSAdapter = {
  id: 'google_tts',
  label: 'Google Cloud Neural2 / WaveNet (en-IN / ta-IN)',
  isConfigured() {
    return Boolean(process.env.GOOGLE_TTS_API_KEY?.trim());
  },
  async synthesizeBuffer(ctx) {
    const googleTtsKey = process.env.GOOGLE_TTS_API_KEY?.trim();
    if (!googleTtsKey) return null;

    const isTamil = ctx.language === 'ta';
    const languageCode = isTamil ? 'ta-IN' : 'en-IN';
    const voiceName = isTamil
      ? process.env.GOOGLE_TTS_VOICE_TA?.trim() || 'ta-IN-Wavenet-A'
      : process.env.GOOGLE_TTS_VOICE_EN?.trim() || 'en-IN-Neural2-A';

    const ssml = buildGoogleSsml(ctx.formattedText, ctx.language, ctx.prosody);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
    try {
      const res = await fetch(
        `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(googleTtsKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            input: { ssml },
            voice: {
              languageCode,
              name: voiceName,
              ssmlGender: 'FEMALE',
            },
            audioConfig: {
              audioEncoding: 'MP3',
              speakingRate: ctx.prosody.rate,
            },
          }),
          signal: controller.signal,
        }
      );
      if (!res.ok) return null;
      const data = (await res.json()) as any;
      if (data?.audioContent) {
        const buffer = Buffer.from(String(data.audioContent), 'base64');
        return buffer.length > 0 ? { buffer, mimeType: 'audio/mpeg' } : null;
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  },
};

const cartesiaAdapter: ModularTTSAdapter = {
  id: 'cartesia',
  label: 'Cartesia Sonic-2 Realtime',
  isConfigured() {
    return Boolean(process.env.CARTESIA_API_KEY?.trim());
  },
  async synthesizeStream(ctx) {
    const cartesiaKey = process.env.CARTESIA_API_KEY?.trim();
    if (!cartesiaKey) return null;
    const voiceId = process.env.CARTESIA_VOICE_ID?.trim() || '694f9389-aac1-45b6-b726-9d9369183238';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
    try {
      const res = await fetch('https://api.cartesia.ai/tts/bytes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': cartesiaKey,
          'Cartesia-Version': '2024-06-10',
        },
        body: JSON.stringify({
          model_id: 'sonic-2',
          transcript: ctx.formattedText,
          language: ctx.language === 'ta' ? 'ta' : 'en',
          voice: {
            mode: 'id',
            id: voiceId,
          },
          output_format: {
            container: 'mp3',
            bit_rate: 128000,
            sample_rate: 24000,
          },
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) return null;
      return { stream: res.body, mimeType: 'audio/mpeg' };
    } finally {
      clearTimeout(timer);
    }
  },
  async synthesizeBuffer(ctx) {
    const res = await this.synthesizeStream!(ctx);
    if (!res) return null;
    const buffer = await readStreamToBuffer(res.stream);
    return buffer.length > 0 ? { buffer, mimeType: res.mimeType } : null;
  },
};

const MODULAR_ADAPTERS: ModularTTSAdapter[] = [
  azureNeuralAdapter,
  elevenLabsAdapter,
  geminiTtsAdapter,
  googleTtsAdapter,
  cartesiaAdapter,
];

function resolveOrderedAdapters(preferred?: TTSProviderId | 'auto'): ModularTTSAdapter[] {
  const configuredPref = (preferred || process.env.TTS_PROVIDER || 'auto').trim().toLowerCase();
  const configuredOnly = MODULAR_ADAPTERS.filter((a) => a.isConfigured());
  if (configuredPref !== 'auto') {
    const chosen = configuredOnly.find((a) => a.id === configuredPref);
    if (chosen) {
      return [chosen, ...configuredOnly.filter((a) => a.id !== chosen.id)];
    }
  }
  return configuredOnly;
}

export const ttsManager = {
  isCloudTtsAvailable(): boolean {
    return MODULAR_ADAPTERS.some((a) => a.isConfigured());
  },

  getActiveProviderInfo() {
    const configured = resolveOrderedAdapters('auto');
    return {
      neural_tts_available: configured.length > 0,
      primary_provider: configured[0]?.id || 'browser_web_speech',
      primary_label: configured[0]?.label || 'Browser Incremental Web Speech (Indian Female Fallback)',
      configured_providers: configured.map((a) => ({ id: a.id, label: a.label })),
      supports_streaming: true,
      supports_bilingual_tamil_english: true,
      supported_emotions: ['greeting', 'success', 'warning', 'recommendation', 'explanation', 'error'],
    };
  },

  async synthesizeStream(text: string, opts: TTSSynthesizeOptions = {}): Promise<TTSStreamOutput | null> {
    const raw = String(text || '').trim().slice(0, 800);
    if (!raw) return null;

    const directive = buildVoiceDirective({
      text: raw,
      languageHint: opts.language || 'en',
      intent: opts.intent || '',
      status: opts.status || 'success',
      explicitEmotion: opts.emotion,
    });
    if (!directive.formattedText) return null;

    const ctx: ProviderAttemptContext = {
      rawText: raw,
      formattedText: directive.formattedText,
      language: directive.language,
      prosody: directive.prosody,
      timeoutMs: getTtsTimeoutMs(opts.timeoutMs),
    };

    const adapters = resolveOrderedAdapters(opts.preferredProvider);
    for (const adapter of adapters) {
      const t0 = Date.now();
      try {
        if (adapter.synthesizeStream) {
          const streamed = await adapter.synthesizeStream(ctx);
          if (streamed) {
            return {
              stream: streamed.stream,
              mime_type: streamed.mimeType,
              provider: adapter.id,
              emotion: directive.emotion,
              language: directive.language,
              ttfa_ms: Date.now() - t0,
            };
          }
        }
        const buffered = await adapter.synthesizeBuffer(ctx);
        if (buffered && buffered.buffer.length > 0) {
          const singleChunk = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(buffered.buffer));
              controller.close();
            },
          });
          return {
            stream: singleChunk,
            mime_type: buffered.mimeType,
            provider: adapter.id,
            emotion: directive.emotion,
            language: directive.language,
            ttfa_ms: Date.now() - t0,
          };
        }
      } catch {
        // Fall through to next neural provider cleanly
      }
    }

    return null;
  },

  async synthesize(
    text: string,
    languageOrOpts: string | TTSSynthesizeOptions = 'en',
    extraOpts: TTSSynthesizeOptions = {}
  ): Promise<TTSAudioOutput | null> {
    const opts: TTSSynthesizeOptions =
      typeof languageOrOpts === 'string'
        ? { ...extraOpts, language: languageOrOpts }
        : { ...languageOrOpts };

    const raw = String(text || '').trim().slice(0, 800);
    if (!raw) return null;

    const directive = buildVoiceDirective({
      text: raw,
      languageHint: opts.language || 'en',
      intent: opts.intent || '',
      status: opts.status || 'success',
      explicitEmotion: opts.emotion,
    });
    if (!directive.formattedText) return null;

    const ctx: ProviderAttemptContext = {
      rawText: raw,
      formattedText: directive.formattedText,
      language: directive.language,
      prosody: directive.prosody,
      timeoutMs: getTtsTimeoutMs(opts.timeoutMs),
    };

    const adapters = resolveOrderedAdapters(opts.preferredProvider);
    for (const adapter of adapters) {
      const t0 = Date.now();
      try {
        const res = await adapter.synthesizeBuffer(ctx);
        if (res && res.buffer.length > 0) {
          return {
            audio_base64: res.buffer.toString('base64'),
            mime_type: res.mimeType,
            provider: adapter.id,
            emotion: directive.emotion,
            language: directive.language,
            ttfa_ms: Date.now() - t0,
          };
        }
      } catch {
        // Fall through cleanly to next provider
      }
    }

    return null;
  },
};
