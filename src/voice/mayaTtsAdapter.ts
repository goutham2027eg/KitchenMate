/**
 * Maya AI 5.0 — OmniVoice TTS Adapter (with Browser Speech Fallback)
 *
 * Uses OMNIVOICE_API_URL (100% local/self-hosted OmniVoice Studio server, 646 languages incl. Tamil)
 * with automatic fallback to zero-cost local Web Speech API in the browser.
 *
 * Includes:
 *   - Consistent young adult Indian female speaker identity across languages
 *   - Persistent SQLite audio caching with automatic TTL/size pruning
 *   - Per-provider circuit breaker on failure so turns never stall repeatedly
 *   - Graceful fallback to browser speech synthesis with normalized `tts_text` & `tts_lang`
 */

import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { normalizeForDisplayAndSpeech } from './mayaSpeechNormalizer.js';
import type { MayaLanguageMode } from './mayaLanguageEngine.js';

export type MayaEmotion = 'warm' | 'cheerful' | 'helpful' | 'calm' | 'alert' | 'apologetic';

export interface TtsPresetProfile {
  key: string;
  label: string;
  gender: 'girl' | 'boy';
  browserVoiceHints: string[];
  language: string;
  accent: string;
  description: string;
  defaultRate: number;
  defaultPitch: 'low' | 'mid' | 'high';
}

export const MAYA_VOICE_PRESETS: TtsPresetProfile[] = [
  {
    key: 'maya_young',
    label: 'Maya — Warm Indian Female (Default)',
    gender: 'girl',
    browserVoiceHints: ['Neerja', 'Heera', 'Veena', 'Aditi', 'Swara', 'Pallavi', 'Zira'],
    language: 'en-IN',
    accent: 'Indian English / Tamil',
    description: 'Soft, warm, friendly young adult female voice across English, Thanglish, and Tamil.',
    defaultRate: 0.98,
    defaultPitch: 'mid',
  },
  {
    key: 'ananya_warm',
    label: 'Ananya — Soft Melodic Female',
    gender: 'girl',
    browserVoiceHints: ['Neerja', 'Swara', 'Veena', 'Pallavi', 'Samantha', 'Heera'],
    language: 'en-IN',
    accent: 'Indian English / Tamil',
    description: 'Smooth storytelling cadence ideal for step-by-step recipes and gentle guidance.',
    defaultRate: 0.95,
    defaultPitch: 'mid',
  },
  {
    key: 'maya_clear',
    label: 'Maya — Crisp Assistant Female',
    gender: 'girl',
    browserVoiceHints: ['Heera', 'Neerja', 'Jenny', 'Zira', 'Pallavi'],
    language: 'en-IN',
    accent: 'Indian English / Tamil',
    description: 'Clear, confident young adult female voice suited for quick hands-free commands.',
    defaultRate: 1.02,
    defaultPitch: 'mid',
  },
  {
    key: 'maya_local',
    label: 'Maya — Free Local Browser Voice',
    gender: 'girl',
    browserVoiceHints: ['Neerja', 'Heera', 'Veena', 'Pallavi', 'Swara', 'Zira'],
    language: 'en-IN',
    accent: 'System / Edge Natural',
    description: 'Zero-cost instant local/browser synthesis using your device best female voice.',
    defaultRate: 0.98,
    defaultPitch: 'mid',
  },
  {
    key: 'ravi_young',
    label: 'Ravi — Friendly Male Buddy',
    gender: 'boy',
    browserVoiceHints: ['Prabhat', 'Ravi', 'Mark', 'David'],
    language: 'en-IN',
    accent: 'Indian English',
    description: 'Upbeat friendly male kitchen companion voice (legacy preset preserved).',
    defaultRate: 1.0,
    defaultPitch: 'mid',
  },
  {
    key: 'arjun_pro',
    label: 'Arjun — Precision Sous-Chef Male',
    gender: 'boy',
    browserVoiceHints: ['Prabhat', 'George', 'Daniel', 'David'],
    language: 'en-IN',
    accent: 'Indian English',
    description: 'Calm, confident male culinary guide for nutritional & safety briefings.',
    defaultRate: 0.96,
    defaultPitch: 'low',
  },
];

const PRESET_ALIASES: Record<string, string> = {
  maya_warm: 'ananya_warm',
  maya_gemini: 'maya_young',
  ravi_casual: 'ravi_young',
};

export function resolvePresetProfile(rawKey?: string | null): TtsPresetProfile {
  const key = PRESET_ALIASES[String(rawKey || '').trim()] || String(rawKey || '').trim();
  return MAYA_VOICE_PRESETS.find((p) => p.key === key) || MAYA_VOICE_PRESETS[0];
}

export interface TtsSynthesisRequest {
  text: string;
  presetKey?: string;
  providerOverride?: string;
  speed?: number;
  pitch?: 'low' | 'mid' | 'high' | number;
  emotion?: MayaEmotion;
  displayLanguage?: MayaLanguageMode;
  spokenLanguage?: MayaLanguageMode;
  fullSpeech?: boolean;
}

export interface TtsSynthesisResult {
  audioBuffer?: Buffer;
  mimeType?: string;
  provider: string;
  cached?: boolean;
  fallback_to_browser: boolean;
  reason?: string;
  latency_ms: number;
  tts_text: string;
  tts_lang: 'ta-IN' | 'en-IN';
  spoken_text: string;
  script_converted: boolean;
  recommended_gender: 'female' | 'male';
  recommended_rate: number;
  recommended_pitch: number;
  emotion: MayaEmotion;
}

export interface TtsProviderInfo {
  id: string;
  label: string;
  configured: boolean;
  free: boolean;
  supports_tamil: boolean;
  supports_streaming: boolean;
  supports_pitch: boolean;
  cooling_down: boolean;
  model?: string;
  reachable?: boolean;
  model_loaded?: boolean;
  model_loading?: boolean;
  device?: string | null;
  gpu_name?: string | null;
  ffmpeg_available?: boolean;
  voices?: string[];
}

const PROVIDER_COOLDOWN_MS = 60_000;
const CACHE_MAX_ENTRIES = 250;
const CACHE_MAX_AGE_DAYS = 7;
const HEALTH_CACHE_MS = 5_000;

const providerFailures = new Map<string, number>();
let cachedOmniHealth: { url: string; checkedAt: number; data: Partial<TtsProviderInfo> } | null = null;

async function probeOmniVoiceHealth(omniUrl: string): Promise<Partial<TtsProviderInfo>> {
  if (!omniUrl) return { reachable: false };
  if (process.env.KM_NO_LISTEN === '1') return {};
  const now = Date.now();
  if (cachedOmniHealth && cachedOmniHealth.url === omniUrl && now - cachedOmniHealth.checkedAt < HEALTH_CACHE_MS) {
    return cachedOmniHealth.data;
  }
  let data: Partial<TtsProviderInfo> = { reachable: false };
  try {
    const resp = await fetch(`${omniUrl}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(1500),
    });
    if (resp.ok) {
      const json: any = await resp.json().catch(() => ({}));
      data = {
        reachable: json?.status === 'ok',
        model_loaded: Boolean(json?.loaded),
        model_loading: Boolean(json?.loading),
        device: json?.device ? String(json.device) : null,
        gpu_name: json?.gpu_name ? String(json.gpu_name) : null,
        ffmpeg_available: Boolean(json?.ffmpeg_available),
        voices: Array.isArray(json?.voices) ? json.voices.map((v: unknown) => String(v)).slice(0, 32) : [],
      };
      if (data.reachable) {
        clearProviderFailure('omnivoice');
      }
    }
  } catch {
    data = { reachable: false };
  }
  cachedOmniHealth = { url: omniUrl, checkedAt: now, data };
  return data;
}

function isCoolingDown(providerId: string): boolean {
  const until = providerFailures.get(providerId) || 0;
  if (until <= Date.now()) {
    if (until > 0) providerFailures.delete(providerId);
    return false;
  }
  return true;
}

function recordProviderFailure(providerId: string): void {
  providerFailures.set(providerId, Date.now() + PROVIDER_COOLDOWN_MS);
}

function clearProviderFailure(providerId: string): void {
  providerFailures.delete(providerId);
}

export function resetTtsCircuitBreakers(): void {
  providerFailures.clear();
}

function getOmniVoiceApiUrl(): string {
  return (process.env.OMNIVOICE_API_URL || '').trim().replace(/\/+$/, '');
}

function getOmniVoiceModel(): string {
  return (process.env.OMNIVOICE_MODEL || 'omnivoice').trim() || 'omnivoice';
}

function getOmniVoiceTimeoutMs(): number {
  const raw = Number(process.env.OMNIVOICE_TIMEOUT_MS || 20000);
  if (!Number.isFinite(raw) || raw < 500) return 20000;
  return Math.min(60000, Math.round(raw));
}

function buildOmniVoiceInstruct(
  preset: TtsPresetProfile,
  pitchLabel: 'low' | 'mid' | 'high',
  ttsLang: 'en-IN' | 'ta-IN'
): string {
  const gender = preset.gender === 'boy' ? 'male' : 'female';
  const age = preset.key === 'arjun_pro' ? 'middle-aged' : 'young adult';
  const pitch = pitchLabel === 'low' ? 'low pitch' : pitchLabel === 'high' ? 'high pitch' : 'moderate pitch';
  // OmniVoice docs: English accents apply only when synthesis text is English.
  return ttsLang === 'en-IN' ? `${gender}, ${age}, ${pitch}, indian accent` : `${gender}, ${age}, ${pitch}`;
}

function normalizePitchLabel(pitch?: 'low' | 'mid' | 'high' | number): 'low' | 'mid' | 'high' {
  if (typeof pitch === 'number') {
    if (pitch < 0.99) return 'low';
    if (pitch > 1.09) return 'high';
    return 'mid';
  }
  const s = String(pitch || 'mid').toLowerCase();
  if (s === 'low' || s === 'high') return s;
  return 'mid';
}

function pitchToNumeric(pitch?: 'low' | 'mid' | 'high' | number): number {
  if (typeof pitch === 'number' && Number.isFinite(pitch)) {
    return Math.max(0.85, Math.min(1.22, Number(pitch.toFixed(2))));
  }
  const lbl = normalizePitchLabel(pitch);
  if (lbl === 'low') return 0.94;
  if (lbl === 'high') return 1.12;
  return 1.04;
}

function normalizeProviderId(raw?: string | null): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'auto' || s === 'default') return 'auto';
  if (s === 'omnivoice' || s === 'omni_voice' || s === 'omnivoice_studio') return 'omnivoice';
  if (s === 'browser' || s === 'local' || s === 'web_speech') return 'browser';
  return 'auto';
}

function pruneAudioCache(): void {
  try {
    const db = sqliteClient.getDb();
    const cutoff = new Date(Date.now() - CACHE_MAX_AGE_DAYS * 86_400_000).toISOString();
    db.prepare('DELETE FROM voice_tts_cache WHERE created_at < ?').run(cutoff);
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM voice_tts_cache').get() as { cnt?: number } | undefined;
    const total = Number(countRow?.cnt || 0);
    if (total > CACHE_MAX_ENTRIES) {
      const drop = total - CACHE_MAX_ENTRIES;
      db.prepare(
        `DELETE FROM voice_tts_cache
         WHERE cache_key IN (
           SELECT cache_key FROM voice_tts_cache ORDER BY created_at ASC LIMIT ?
         )`
      ).run(drop);
    }
  } catch {
    // Non-fatal cache housekeeping
  }
}

function getCacheStats(): { entries: number } {
  try {
    const db = sqliteClient.getDb();
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM voice_tts_cache').get() as { cnt?: number } | undefined;
    return { entries: Number(row?.cnt || 0) };
  } catch {
    return { entries: 0 };
  }
}

export function clearTtsAudioCache(): number {
  const db = sqliteClient.getDb();
  const res = db.prepare('DELETE FROM voice_tts_cache').run();
  return Number(res.changes || 0);
}

/**
 * Returns safe, non-secret provider availability metadata for UI & diagnostics.
 * NEVER exposes API keys or secrets.
 */
export function getTtsProviderStatus(): {
  active_env_provider: string;
  default_fallback: 'browser';
  cache_entries: number;
  providers: TtsProviderInfo[];
} {
  const envPref = normalizeProviderId(process.env.TTS_PROVIDER || 'auto');
  const omniUrl = getOmniVoiceApiUrl();
  const omniModel = getOmniVoiceModel();

  const providers: TtsProviderInfo[] = [
    {
      id: 'omnivoice',
      label: 'OmniVoice Local Studio (646 Languages)',
      configured: Boolean(omniUrl),
      free: true,
      supports_tamil: true,
      supports_streaming: false,
      supports_pitch: true,
      cooling_down: isCoolingDown('omnivoice'),
      model: omniModel,
    },
    {
      id: 'browser',
      label: 'Local / Browser Natural Speech (Free)',
      configured: true,
      free: true,
      supports_tamil: true,
      supports_streaming: false,
      supports_pitch: true,
      cooling_down: false,
      model: 'web-speech-api',
    },
  ];

  return {
    active_env_provider: envPref,
    default_fallback: 'browser',
    cache_entries: getCacheStats().entries,
    providers,
  };
}

export async function getTtsProviderStatusAsync(): Promise<ReturnType<typeof getTtsProviderStatus>> {
  const base = getTtsProviderStatus();
  const omniUrl = getOmniVoiceApiUrl();
  const omni = base.providers.find((p) => p.id === 'omnivoice');
  if (omni && omniUrl) {
    const live = await probeOmniVoiceHealth(omniUrl);
    Object.assign(omni, live);
    if (live.reachable === true) {
      omni.cooling_down = false;
    }
  }
  return base;
}

function getCandidateProviders(preset: TtsPresetProfile, requestedProvider?: string): string[] {
  if (preset.key === 'maya_local') return [];
  const normReq = normalizeProviderId(requestedProvider);
  const normEnv = normalizeProviderId(process.env.TTS_PROVIDER || 'auto');

  if (normReq === 'browser' || (normReq === 'auto' && normEnv === 'browser')) {
    return [];
  }

  const configured = new Set(
    getTtsProviderStatus()
      .providers.filter((p) => p.id !== 'browser' && p.configured && !p.cooling_down)
      .map((p) => p.id)
  );

  return configured.has('omnivoice') ? ['omnivoice'] : [];
}

// ── OmniVoice Provider Adapter ───────────────────────────────────────────────

async function synthOmniVoice(
  text: string,
  ttsLang: 'en-IN' | 'ta-IN',
  preset: TtsPresetProfile,
  speed: number,
  pitchLabel: 'low' | 'mid' | 'high'
): Promise<{ buffer: Buffer; mimeType: string }> {
  const baseUrl = getOmniVoiceApiUrl();
  if (!baseUrl) throw new Error('OMNIVOICE_API_URL not configured');

  const model = getOmniVoiceModel();
  const voice = (process.env.OMNIVOICE_VOICE_ID || '').trim() || 'default';
  const language = ttsLang === 'ta-IN' ? 'ta' : 'en';
  const instruct = buildOmniVoiceInstruct(preset, pitchLabel, ttsLang);

  const payload: Record<string, any> = {
    model,
    input: text.slice(0, 1200),
    voice,
    response_format: 'wav',
    speed: Math.max(0.5, Math.min(2.0, speed)),
    language,
  };
  if (model === 'omnivoice') {
    payload.instruct = instruct;
  }
  const envSteps = Number(process.env.OMNIVOICE_NUM_STEP || 0);
  if (Number.isInteger(envSteps) && envSteps >= 8 && envSteps <= 64) {
    payload.num_step = envSteps;
  }

  const resp = await fetch(`${baseUrl}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(getOmniVoiceTimeoutMs()),
  });

  if (!resp.ok) throw new Error(`OmniVoice HTTP ${resp.status}`);
  const ct = (resp.headers.get('content-type') || 'audio/wav').split(';')[0].trim() || 'audio/wav';
  const buf = Buffer.from(await resp.arrayBuffer());
  if (buf.length === 0) throw new Error('OmniVoice returned empty audio');
  return { buffer: buf, mimeType: ct };
}

// ── Public Adapter API ───────────────────────────────────────────────────────

export async function synthesizeWithAdapter(req: TtsSynthesisRequest): Promise<TtsSynthesisResult> {
  const t0 = performance.now();
  const preset = resolvePresetProfile(req.presetKey);
  const speed = Math.max(0.8, Math.min(1.25, Number(req.speed ?? preset.defaultRate) || preset.defaultRate));
  const pitchLabel = normalizePitchLabel(req.pitch ?? preset.defaultPitch);
  const pitchNum = pitchToNumeric(req.pitch ?? preset.defaultPitch);
  const emotion: MayaEmotion = req.emotion || 'warm';
  const hasTamil = /[\u0B80-\u0BFF]/.test(req.text);
  const sourceLang: MayaLanguageMode = hasTamil ? 'ta' : (req.spokenLanguage || 'en');

  const candidates = getCandidateProviders(preset, req.providerOverride);
  const primaryProvider = candidates[0] || 'browser';

  const normalized = normalizeForDisplayAndSpeech({
    text: req.text,
    sourceLanguage: sourceLang,
    displayLanguage: req.displayLanguage || sourceLang,
    spokenLanguage: req.spokenLanguage || sourceLang,
    ttsProvider: primaryProvider,
    tamilScriptForTts: primaryProvider !== 'browser' && (req.spokenLanguage === 'ta' || req.spokenLanguage === 'tanglish'),
    fullSpeech: req.fullSpeech,
  });

  if (!normalized.tts_text) {
    return {
      provider: 'browser',
      fallback_to_browser: true,
      reason: 'empty_text',
      latency_ms: Math.round(performance.now() - t0),
      tts_text: '',
      tts_lang: normalized.tts_lang,
      spoken_text: '',
      script_converted: false,
      recommended_gender: preset.gender === 'boy' ? 'male' : 'female',
      recommended_rate: speed,
      recommended_pitch: pitchNum,
      emotion,
    };
  }

  if (candidates.length === 0) {
    return {
      provider: 'browser',
      fallback_to_browser: true,
      reason: preset.key === 'maya_local' || normalizeProviderId(req.providerOverride) === 'browser'
        ? 'local_browser_selected'
        : 'provider_unavailable',
      latency_ms: Math.round(performance.now() - t0),
      tts_text: normalized.tts_text,
      tts_lang: normalized.tts_lang,
      spoken_text: normalized.spoken_text,
      script_converted: normalized.script_converted,
      recommended_gender: preset.gender === 'boy' ? 'male' : 'female',
      recommended_rate: speed,
      recommended_pitch: pitchNum,
      emotion,
    };
  }

  const db = sqliteClient.getDb();

  for (const providerId of candidates) {
    const cacheKey = crypto
      .createHash('sha256')
      .update(`v5:${providerId}:${preset.key}:${normalized.tts_lang}:${speed}:${pitchLabel}:${emotion}:${normalized.tts_text}`)
      .digest('hex');
    const cached = db
      .prepare('SELECT mime_type, audio_base64, provider FROM voice_tts_cache WHERE cache_key = ?')
      .get(cacheKey) as { mime_type?: string; audio_base64?: string; provider?: string } | undefined;
    if (cached?.audio_base64) {
      return {
        audioBuffer: Buffer.from(cached.audio_base64, 'base64'),
        mimeType: cached.mime_type || 'audio/wav',
        provider: cached.provider || providerId,
        cached: true,
        fallback_to_browser: false,
        latency_ms: Math.round(performance.now() - t0),
        tts_text: normalized.tts_text,
        tts_lang: normalized.tts_lang,
        spoken_text: normalized.spoken_text,
        script_converted: normalized.script_converted,
        recommended_gender: preset.gender === 'boy' ? 'male' : 'female',
        recommended_rate: speed,
        recommended_pitch: pitchNum,
        emotion,
      };
    }
  }

  const omniBaseUrl = getOmniVoiceApiUrl();
  if (candidates.includes('omnivoice') && omniBaseUrl && process.env.KM_NO_LISTEN !== '1') {
    const live = await probeOmniVoiceHealth(omniBaseUrl);
    if (live.reachable === false) {
      return {
        provider: 'browser',
        fallback_to_browser: true,
        reason: 'provider_unreachable',
        latency_ms: Math.round(performance.now() - t0),
        tts_text: normalized.tts_text,
        tts_lang: normalized.tts_lang,
        spoken_text: normalized.spoken_text,
        script_converted: normalized.script_converted,
        recommended_gender: preset.gender === 'boy' ? 'male' : 'female',
        recommended_rate: speed,
        recommended_pitch: pitchNum,
        emotion,
      };
    }
    if (live.model_loaded === false) {
      if (!live.model_loading) {
        void fetch(`${omniBaseUrl}/warmup`, { method: 'POST', signal: AbortSignal.timeout(1500) }).catch(() => {});
      }
      return {
        provider: 'browser',
        fallback_to_browser: true,
        reason: 'omnivoice_loading',
        latency_ms: Math.round(performance.now() - t0),
        tts_text: normalized.tts_text,
        tts_lang: normalized.tts_lang,
        spoken_text: normalized.spoken_text,
        script_converted: normalized.script_converted,
        recommended_gender: preset.gender === 'boy' ? 'male' : 'female',
        recommended_rate: speed,
        recommended_pitch: pitchNum,
        emotion,
      };
    }
  }

  let lastReason = 'provider_unavailable';

  for (const providerId of candidates) {
    try {
      const out = await synthOmniVoice(normalized.tts_text, normalized.tts_lang, preset, speed, pitchLabel);
      if (out && out.buffer.length > 0) {
        clearProviderFailure(providerId);
        const cacheKey = crypto
          .createHash('sha256')
          .update(`v5:${providerId}:${preset.key}:${normalized.tts_lang}:${speed}:${pitchLabel}:${emotion}:${normalized.tts_text}`)
          .digest('hex');
        try {
          db.prepare(
            `INSERT OR REPLACE INTO voice_tts_cache (cache_key, mime_type, audio_base64, provider, created_at)
             VALUES (?, ?, ?, ?, ?)`
          ).run(cacheKey, out.mimeType, out.buffer.toString('base64'), providerId, new Date().toISOString());
          pruneAudioCache();
        } catch {
          // Non-fatal cache write failure
        }

        return {
          audioBuffer: out.buffer,
          mimeType: out.mimeType,
          provider: providerId,
          cached: false,
          fallback_to_browser: false,
          latency_ms: Math.round(performance.now() - t0),
          tts_text: normalized.tts_text,
          tts_lang: normalized.tts_lang,
          spoken_text: normalized.spoken_text,
          script_converted: normalized.script_converted,
          recommended_gender: preset.gender === 'boy' ? 'male' : 'female',
          recommended_rate: speed,
          recommended_pitch: pitchNum,
          emotion,
        };
      }
    } catch (err: any) {
      lastReason = `${providerId}_error: ${String(err?.message || err).slice(0, 100)}`;
      recordProviderFailure(providerId);
      console.warn(`[MayaTTS] Provider ${providerId} failed, falling back to browser:`, err?.message || err);
    }
  }

  return {
    provider: 'browser',
    fallback_to_browser: true,
    reason: lastReason,
    latency_ms: Math.round(performance.now() - t0),
    tts_text: normalized.tts_text,
    tts_lang: normalized.tts_lang,
    spoken_text: normalized.spoken_text,
    script_converted: normalized.script_converted,
    recommended_gender: preset.gender === 'boy' ? 'male' : 'female',
    recommended_rate: speed,
    recommended_pitch: pitchNum,
    emotion,
  };
}

/**
 * Synthesizes audio via OmniVoice with buffered response or browser fallback.
 */
export async function synthesizeStreamWithAdapter(
  req: TtsSynthesisRequest
): Promise<
  | {
      streaming: true;
      streamResponse: globalThis.Response;
      mimeType: string;
      provider: string;
      tts_text: string;
      tts_lang: 'ta-IN' | 'en-IN';
      latency_ms: number;
    }
  | ({ streaming: false } & TtsSynthesisResult)
> {
  const buffered = await synthesizeWithAdapter(req);
  return { streaming: false, ...buffered };
}
