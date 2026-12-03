import { GoogleGenAI } from '@google/genai';

export const MAYA_TEXT_MODEL = 'gemini-4-hydrogen';
export const MAYA_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const MAYA_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

let cachedClient: GoogleGenAI | null = null;
let cachedKey: string | null = null;

export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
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
