/**
 * Maya AI 5.0 — Provider-Independent Neural TTS Adapter
 *
 * Supports optional cloud providers (strictly server-side API keys, never exposed):
 *   1. elevenlabs   — Optional premium multilingual TTS (streaming + low-latency Flash/v2.5)
 *   2. azure_speech — Azure Cognitive Services Neural (en-IN-NeerjaNeural + ta-IN-PallaviNeural + SSML)
 *   3. gemini_tts   — Google Gemini native TTS (Aoede / Kore)
 *   4. cartesia     — Cartesia Sonic multilingual streaming TTS
 *   5. google_tts   — Google Cloud TTS (en-IN-Neural2-A + ta-IN-Wavenet-A)
 *   6. omnivoice    — Local OmniVoice Studio server (646 languages incl. Tamil, zero-shot / voice design, $0)
 *   7. browser      — Zero-cost local Web Speech API fallback (always available)
 *
 * Includes:
 *   - Consistent young adult Indian female speaker identity across languages
 *   - Persistent SQLite audio caching with automatic TTL/size pruning
 *   - Per-provider circuit breaker on failure so turns never stall repeatedly
 *   - Real streaming chunk pass-through when supported by the provider
 *   - Graceful fallback to browser speech synthesis with normalized `tts_text` & `tts_lang`
 */

import crypto from 'crypto';
import { getAudioGeminiClient, getGeminiApiKey, MAYA_TTS_MODEL } from '../geminiClient.js';
import { sqliteClient } from '../db/sqliteClient.js';
import { normalizeForDisplayAndSpeech } from './mayaSpeechNormalizer.js';
import type { MayaLanguageMode } from './mayaLanguageEngine.js';

export type MayaEmotion = 'warm' | 'cheerful' | 'helpful' | 'calm' | 'alert' | 'apologetic';

export interface TtsPresetProfile {
  key: string;
  label: string;
  gender: 'girl' | 'boy';
  geminiVoice: string;
  azureVoiceEn: string;
  azureVoiceTa: string;
  googleVoiceEn: string;
  googleVoiceTa: string;
  elevenLabsDefaultVoiceId: string;
  cartesiaDefaultVoiceId: string;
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
    geminiVoice: 'Aoede',
    azureVoiceEn: 'en-IN-NeerjaNeural',
    azureVoiceTa: 'ta-IN-PallaviNeural',
    googleVoiceEn: 'en-IN-Neural2-A',
    googleVoiceTa: 'ta-IN-Wavenet-A',
    elevenLabsDefaultVoiceId: '21m00Tcm4TlvDq8ikWAM',
    cartesiaDefaultVoiceId: '694f9389-aac1-45b6-b726-9d9369183238',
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
    geminiVoice: 'Aoede',
    azureVoiceEn: 'en-IN-NeerjaExpressiveNeural',
    azureVoiceTa: 'ta-IN-PallaviNeural',
    googleVoiceEn: 'en-IN-Neural2-D',
    googleVoiceTa: 'ta-IN-Wavenet-C',
    elevenLabsDefaultVoiceId: 'EXAVITQu4vr4xnSDxMaL',
    cartesiaDefaultVoiceId: '694f9389-aac1-45b6-b726-9d9369183238',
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
    geminiVoice: 'Kore',
    azureVoiceEn: 'en-IN-NeerjaNeural',
    azureVoiceTa: 'ta-IN-PallaviNeural',
    googleVoiceEn: 'en-IN-Neural2-A',
    googleVoiceTa: 'ta-IN-Wavenet-A',
    elevenLabsDefaultVoiceId: '21m00Tcm4TlvDq8ikWAM',
    cartesiaDefaultVoiceId: '694f9389-aac1-45b6-b726-9d9369183238',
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
    geminiVoice: 'Aoede',
    azureVoiceEn: 'en-IN-NeerjaNeural',
    azureVoiceTa: 'ta-IN-PallaviNeural',
    googleVoiceEn: 'en-IN-Neural2-A',
    googleVoiceTa: 'ta-IN-Wavenet-A',
    elevenLabsDefaultVoiceId: '21m00Tcm4TlvDq8ikWAM',
    cartesiaDefaultVoiceId: '694f9389-aac1-45b6-b726-9d9369183238',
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
    geminiVoice: 'Puck',
    azureVoiceEn: 'en-IN-PrabhatNeural',
    azureVoiceTa: 'ta-IN-ValluvarNeural',
    googleVoiceEn: 'en-IN-Neural2-B',
    googleVoiceTa: 'ta-IN-Wavenet-B',
    elevenLabsDefaultVoiceId: 'TxGEqnHWrfWFTfGW9XjX',
    cartesiaDefaultVoiceId: 'a0e99841-438c-4a64-b679-ae501e7d6091',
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
    geminiVoice: 'Fenrir',
    azureVoiceEn: 'en-IN-PrabhatNeural',
    azureVoiceTa: 'ta-IN-ValluvarNeural',
    googleVoiceEn: 'en-IN-Neural2-C',
    googleVoiceTa: 'ta-IN-Wavenet-D',
    elevenLabsDefaultVoiceId: 'TxGEqnHWrfWFTfGW9XjX',
    cartesiaDefaultVoiceId: 'a0e99841-438c-4a64-b679-ae501e7d6091',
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
}

const PROVIDER_COOLDOWN_MS = 60_000;
const CACHE_MAX_ENTRIES = 250;
const CACHE_MAX_AGE_DAYS = 7;

const providerFailures = new Map<string, number>();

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

function getTimeoutMs(): number {
  const raw = Number(process.env.TTS_TIMEOUT_MS || 4500);
  if (!Number.isFinite(raw) || raw < 500) return 4500;
  return Math.min(20000, Math.round(raw));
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

function pitchToAzurePct(lbl: 'low' | 'mid' | 'high'): string {
  if (lbl === 'low') return '-4%';
  if (lbl === 'high') return '+5%';
  return '+1%';
}

function pitchToSemitones(lbl: 'low' | 'mid' | 'high'): number {
  if (lbl === 'low') return -1.5;
  if (lbl === 'high') return 1.8;
  return 0.4;
}

function emotionToAzureStyle(emotion: MayaEmotion): string {
  switch (emotion) {
    case 'cheerful': return 'cheerful';
    case 'apologetic': return 'empathetic';
    case 'alert': return 'newscast-casual';
    case 'calm': return 'calm';
    default: return 'chat';
  }
}

function normalizeProviderId(raw?: string | null): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'auto' || s === 'default') return 'auto';
  if (s === 'eleven' || s === 'elevenlabs' || s === 'eleven_labs') return 'elevenlabs';
  if (s === 'azure' || s === 'azure_speech') return 'azure_speech';
  if (s === 'gemini' || s === 'gemini_tts') return 'gemini_tts';
  if (s === 'google' || s === 'google_tts') return 'google_tts';
  if (s === 'cartesia' || s === 'cartesia_sonic') return 'cartesia';
  if (s === 'omnivoice' || s === 'omni_voice' || s === 'omnivoice_studio') return 'omnivoice';
  if (s === 'browser' || s === 'local' || s === 'web_speech') return 'browser';
  return 'auto';
}

function escapeXml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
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
  const elevenKey = (process.env.ELEVENLABS_API_KEY || '').trim();
  const azureKey = (process.env.AZURE_SPEECH_KEY || '').trim();
  const googleKey = (process.env.GOOGLE_TTS_API_KEY || '').trim();
  const cartesiaKey = (process.env.CARTESIA_API_KEY || '').trim();
  const geminiKey = getGeminiApiKey();
  const omniUrl = getOmniVoiceApiUrl();
  const omniModel = getOmniVoiceModel();

  const providers: TtsProviderInfo[] = [
    {
      id: 'elevenlabs',
      label: 'ElevenLabs Multilingual Neural',
      configured: Boolean(elevenKey),
      free: false,
      supports_tamil: true,
      supports_streaming: true,
      supports_pitch: false,
      cooling_down: isCoolingDown('elevenlabs'),
      model: (process.env.ELEVENLABS_LOW_LATENCY === 'true'
        ? 'eleven_flash_v2_5'
        : process.env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2'),
    },
    {
      id: 'azure_speech',
      label: 'Azure Neural (Neerja & Pallavi)',
      configured: Boolean(azureKey),
      free: false,
      supports_tamil: true,
      supports_streaming: false,
      supports_pitch: true,
      cooling_down: isCoolingDown('azure_speech'),
      model: process.env.AZURE_TTS_VOICE_EN || 'en-IN-NeerjaNeural',
    },
    {
      id: 'gemini_tts',
      label: 'Gemini Native Neural TTS',
      configured: Boolean(geminiKey),
      free: false,
      supports_tamil: true,
      supports_streaming: false,
      supports_pitch: false,
      cooling_down: isCoolingDown('gemini_tts'),
      model: process.env.GEMINI_TTS_MODEL || MAYA_TTS_MODEL,
    },
    {
      id: 'cartesia',
      label: 'Cartesia Sonic Multilingual',
      configured: Boolean(cartesiaKey),
      free: false,
      supports_tamil: true,
      supports_streaming: true,
      supports_pitch: false,
      cooling_down: isCoolingDown('cartesia'),
      model: 'sonic-multilingual',
    },
    {
      id: 'google_tts',
      label: 'Google Cloud TTS (Neural2 / WaveNet)',
      configured: Boolean(googleKey),
      free: false,
      supports_tamil: true,
      supports_streaming: false,
      supports_pitch: true,
      cooling_down: isCoolingDown('google_tts'),
      model: process.env.GOOGLE_TTS_VOICE_EN || 'en-IN-Neural2-A',
    },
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

  const defaultOrder = ['elevenlabs', 'azure_speech', 'gemini_tts', 'cartesia', 'google_tts', 'omnivoice'];
  const ordered: string[] = [];

  if (normReq !== 'auto' && configured.has(normReq)) {
    ordered.push(normReq);
  }
  if (normEnv !== 'auto' && configured.has(normEnv) && !ordered.includes(normEnv)) {
    ordered.push(normEnv);
  }
  for (const id of defaultOrder) {
    if (configured.has(id) && !ordered.includes(id)) {
      ordered.push(id);
    }
  }
  return ordered;
}

// ── Concrete Provider Adapters ───────────────────────────────────────────────

async function synthElevenLabs(
  text: string,
  preset: TtsPresetProfile,
  speed: number,
  emotion: MayaEmotion,
  stream = false
): Promise<{ response?: globalThis.Response; buffer?: Buffer; mimeType: string }> {
  const apiKey = (process.env.ELEVENLABS_API_KEY || '').trim();
  if (!apiKey) throw new Error('ELEVENLABS_API_KEY not configured');
  const voiceId = (process.env.ELEVENLABS_VOICE_ID || '').trim() || preset.elevenLabsDefaultVoiceId;
  const lowLatency = String(process.env.ELEVENLABS_LOW_LATENCY || '').toLowerCase() === 'true';
  const modelId = lowLatency ? 'eleven_flash_v2_5' : (process.env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2').trim();
  const endpoint = stream
    ? `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream`
    : `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`;

  const style = emotion === 'cheerful' ? 0.35 : emotion === 'warm' ? 0.25 : 0.18;
  const stability = emotion === 'calm' ? 0.62 : 0.48;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify({
      text: text.slice(0, 1200),
      model_id: modelId,
      voice_settings: {
        stability,
        similarity_boost: 0.78,
        style,
        use_speaker_boost: true,
        speed: Math.max(0.75, Math.min(1.2, speed)),
      },
    }),
    signal: AbortSignal.timeout(getTimeoutMs()),
  });

  if (!resp.ok) {
    throw new Error(`ElevenLabs HTTP ${resp.status}`);
  }
  if (stream && resp.body) {
    return { response: resp, mimeType: 'audio/mpeg' };
  }
  const ab = await resp.arrayBuffer();
  return { buffer: Buffer.from(ab), mimeType: 'audio/mpeg' };
}

async function synthAzureSpeech(
  text: string,
  ttsLang: 'en-IN' | 'ta-IN',
  preset: TtsPresetProfile,
  speed: number,
  pitchLabel: 'low' | 'mid' | 'high',
  emotion: MayaEmotion
): Promise<{ buffer: Buffer; mimeType: string }> {
  const apiKey = (process.env.AZURE_SPEECH_KEY || '').trim();
  const region = (process.env.AZURE_SPEECH_REGION || 'centralindia').trim();
  if (!apiKey) throw new Error('AZURE_SPEECH_KEY not configured');

  const voiceName =
    ttsLang === 'ta-IN'
      ? (process.env.AZURE_TTS_VOICE_TA || '').trim() || preset.azureVoiceTa
      : (process.env.AZURE_TTS_VOICE_EN || '').trim() || preset.azureVoiceEn;
  const ratePct = `${speed >= 1 ? '+' : ''}${Math.round((speed - 1) * 100)}%`;
  const pitchPct = pitchToAzurePct(pitchLabel);
  const style = emotionToAzureStyle(emotion);

  const inner = `<prosody rate="${ratePct}" pitch="${pitchPct}">${escapeXml(text.slice(0, 1200))}</prosody>`;
  const body = voiceName.includes('Neerja') && ttsLang === 'en-IN'
    ? `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="${ttsLang}"><voice name="${voiceName}"><mstts:express-as style="${style}" styledegree="0.85">${inner}</mstts:express-as></voice></speak>`
    : `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${ttsLang}"><voice name="${voiceName}">${inner}</voice></speak>`;

  const resp = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': apiKey,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'KitchenMate-Maya-5',
    },
    body,
    signal: AbortSignal.timeout(getTimeoutMs()),
  });

  if (!resp.ok) throw new Error(`Azure Speech HTTP ${resp.status}`);
  return { buffer: Buffer.from(await resp.arrayBuffer()), mimeType: 'audio/mpeg' };
}

async function synthGeminiTts(
  text: string,
  ttsLang: 'en-IN' | 'ta-IN',
  preset: TtsPresetProfile
): Promise<{ buffer: Buffer; mimeType: string }> {
  const audioAi = getAudioGeminiClient();
  if (!audioAi) throw new Error('GEMINI_API_KEY not configured');
  const model = (process.env.GEMINI_TTS_MODEL || MAYA_TTS_MODEL).trim();
  const voice = preset.geminiVoice || (process.env.GEMINI_TTS_VOICE || 'Aoede').trim();

  const interaction: any = await (audioAi as any).interactions.create({
    model,
    input: text.slice(0, 1200),
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [
        {
          language: ttsLang,
          voice,
        },
      ],
    },
  });

  const audioB64 = interaction?.output_audio?.data;
  if (!audioB64 || typeof audioB64 !== 'string') {
    throw new Error('Gemini TTS returned empty audio');
  }
  return {
    buffer: Buffer.from(audioB64, 'base64'),
    mimeType: interaction?.output_audio?.mime_type || 'audio/wav',
  };
}

async function synthCartesia(
  text: string,
  ttsLang: 'en-IN' | 'ta-IN',
  preset: TtsPresetProfile,
  speed: number,
  stream = false
): Promise<{ response?: globalThis.Response; buffer?: Buffer; mimeType: string }> {
  const apiKey = (process.env.CARTESIA_API_KEY || '').trim();
  if (!apiKey) throw new Error('CARTESIA_API_KEY not configured');
  const voiceId = (process.env.CARTESIA_VOICE_ID || '').trim() || preset.cartesiaDefaultVoiceId;

  const resp = await fetch('https://api.cartesia.ai/tts/bytes', {
    method: 'POST',
    headers: {
      'X-API-Key': apiKey,
      'Cartesia-Version': '2024-06-10',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model_id: 'sonic-multilingual',
      transcript: text.slice(0, 1200),
      voice: {
        mode: 'id',
        id: voiceId,
      },
      output_format: {
        container: 'mp3',
        sample_rate: 24000,
        bit_rate: 96000,
      },
      language: ttsLang === 'ta-IN' ? 'ta' : 'en',
      ...(speed !== 1.0 ? { __experimental_controls: { speed: speed < 0.92 ? 'slow' : speed > 1.08 ? 'fast' : 'normal' } } : {}),
    }),
    signal: AbortSignal.timeout(getTimeoutMs()),
  });

  if (!resp.ok) throw new Error(`Cartesia HTTP ${resp.status}`);
  if (stream && resp.body) {
    return { response: resp, mimeType: 'audio/mpeg' };
  }
  return { buffer: Buffer.from(await resp.arrayBuffer()), mimeType: 'audio/mpeg' };
}

async function synthGoogleCloudTts(
  text: string,
  ttsLang: 'en-IN' | 'ta-IN',
  preset: TtsPresetProfile,
  speed: number,
  pitchLabel: 'low' | 'mid' | 'high'
): Promise<{ buffer: Buffer; mimeType: string }> {
  const apiKey = (process.env.GOOGLE_TTS_API_KEY || '').trim();
  if (!apiKey) throw new Error('GOOGLE_TTS_API_KEY not configured');

  const voiceName =
    ttsLang === 'ta-IN'
      ? (process.env.GOOGLE_TTS_VOICE_TA || '').trim() || preset.googleVoiceTa
      : (process.env.GOOGLE_TTS_VOICE_EN || '').trim() || preset.googleVoiceEn;

  const resp = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      input: { text: text.slice(0, 1200) },
      voice: {
        languageCode: ttsLang,
        name: voiceName,
        ssmlGender: preset.gender === 'boy' ? 'MALE' : 'FEMALE',
      },
      audioConfig: {
        audioEncoding: 'MP3',
        speakingRate: Math.max(0.8, Math.min(1.25, speed)),
        pitch: pitchToSemitones(pitchLabel),
        sampleRateHertz: 24000,
      },
    }),
    signal: AbortSignal.timeout(getTimeoutMs()),
  });

  if (!resp.ok) throw new Error(`Google TTS HTTP ${resp.status}`);
  const data = (await resp.json()) as { audioContent?: string };
  if (!data?.audioContent) throw new Error('Google TTS returned empty audio');
  return { buffer: Buffer.from(data.audioContent, 'base64'), mimeType: 'audio/mpeg' };
}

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

  // Check SQLite cache across candidate order (zero network latency hit)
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
        mimeType: cached.mime_type || 'audio/mpeg',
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

  let lastReason = 'provider_unavailable';

  for (const providerId of candidates) {
    try {
      let out: { buffer: Buffer; mimeType: string } | null = null;
      if (providerId === 'elevenlabs') {
        const res = await synthElevenLabs(normalized.tts_text, preset, speed, emotion, false);
        if (res.buffer) out = { buffer: res.buffer, mimeType: res.mimeType };
      } else if (providerId === 'azure_speech') {
        out = await synthAzureSpeech(normalized.tts_text, normalized.tts_lang, preset, speed, pitchLabel, emotion);
      } else if (providerId === 'gemini_tts') {
        out = await synthGeminiTts(normalized.tts_text, normalized.tts_lang, preset);
      } else if (providerId === 'cartesia') {
        const res = await synthCartesia(normalized.tts_text, normalized.tts_lang, preset, speed, false);
        if (res.buffer) out = { buffer: res.buffer, mimeType: res.mimeType };
      } else if (providerId === 'google_tts') {
        out = await synthGoogleCloudTts(normalized.tts_text, normalized.tts_lang, preset, speed, pitchLabel);
      } else if (providerId === 'omnivoice') {
        out = await synthOmniVoice(normalized.tts_text, normalized.tts_lang, preset, speed, pitchLabel);
      }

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
      console.warn(`[MayaTTS] Provider ${providerId} failed, trying next fallback:`, err?.message || err);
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
 * Attempts real streaming audio synthesis (ElevenLabs / Cartesia) first.
 * Returns raw fetch Response stream when available, or buffered fallback result.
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
  const t0 = performance.now();
  const preset = resolvePresetProfile(req.presetKey);
  const speed = Math.max(0.8, Math.min(1.25, Number(req.speed ?? preset.defaultRate) || preset.defaultRate));
  const emotion: MayaEmotion = req.emotion || 'warm';
  const hasTamil = /[\u0B80-\u0BFF]/.test(req.text);
  const sourceLang: MayaLanguageMode = hasTamil ? 'ta' : (req.spokenLanguage || 'en');
  const candidates = getCandidateProviders(preset, req.providerOverride);

  const normalized = normalizeForDisplayAndSpeech({
    text: req.text,
    sourceLanguage: sourceLang,
    displayLanguage: req.displayLanguage || sourceLang,
    spokenLanguage: req.spokenLanguage || sourceLang,
    ttsProvider: candidates[0] || 'browser',
    tamilScriptForTts: candidates.length > 0 && (req.spokenLanguage === 'ta' || req.spokenLanguage === 'tanglish'),
    fullSpeech: req.fullSpeech,
  });

  const streamCandidate = candidates.find((id) => id === 'elevenlabs' || id === 'cartesia');
  if (streamCandidate && normalized.tts_text) {
    try {
      const res =
        streamCandidate === 'elevenlabs'
          ? await synthElevenLabs(normalized.tts_text, preset, speed, emotion, true)
          : await synthCartesia(normalized.tts_text, normalized.tts_lang, preset, speed, true);
      if (res.response && res.response.body) {
        clearProviderFailure(streamCandidate);
        return {
          streaming: true,
          streamResponse: res.response,
          mimeType: res.mimeType,
          provider: streamCandidate,
          tts_text: normalized.tts_text,
          tts_lang: normalized.tts_lang,
          latency_ms: Math.round(performance.now() - t0),
        };
      }
    } catch (err: any) {
      recordProviderFailure(streamCandidate);
      console.warn(`[MayaTTS] Streaming ${streamCandidate} failed, falling back:`, err?.message || err);
    }
  }

  const buffered = await synthesizeWithAdapter(req);
  return { streaming: false, ...buffered };
}
