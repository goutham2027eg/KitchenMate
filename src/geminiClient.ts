import { GoogleGenAI } from '@google/genai';

export const MAYA_TEXT_MODEL = 'gemini-4-hydrogen';
export const MAYA_LIVE_MODEL = 'gemini-4-live';
export const MAYA_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const MAYA_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

let cachedClient: GoogleGenAI | null = null;
let cachedKey: string | null = null;

let cachedBetaClient: GoogleGenAI | null = null;
let cachedBetaKey: string | null = null;

export function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || '').trim();
}

export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  if (cachedClient && cachedKey === apiKey) {
    return cachedClient;
  }
  cachedKey = apiKey;
  cachedClient = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return cachedClient;
}

/**
 * Live API (`gemini-4-live`), Neural TTS (`gemini-3.8-flash-lite-tts`),
 * and Transcription (`gemini-3.5-transcribe`) require `apiVersion: 'v1beta'`.
 */
export function getBetaGeminiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  if (cachedBetaClient && cachedBetaKey === apiKey) {
    return cachedBetaClient;
  }
  cachedBetaKey = apiKey;
  cachedBetaClient = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return cachedBetaClient;
}

export function getLiveGeminiClient(): GoogleGenAI | null {
  return getBetaGeminiClient();
}

export function getAudioGeminiClient(): GoogleGenAI | null {
  return getBetaGeminiClient();
}
