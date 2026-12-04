import { getGeminiClient, MAYA_TTS_MODEL } from '../../geminiClient.js';

export interface TTSAudioOutput {
  audio_base64: string;
  mime_type: string;
  provider: 'gemini_tts' | 'google_tts' | 'cartesia';
}

export const ttsManager = {
  isCloudTtsAvailable(): boolean {
    return Boolean(
      process.env.GEMINI_API_KEY?.trim() ||
        process.env.GOOGLE_TTS_API_KEY?.trim() ||
        process.env.CARTESIA_API_KEY?.trim()
    );
  },

  async synthesize(text: string, language = 'en'): Promise<TTSAudioOutput | null> {
    const clean = String(text || '').trim().slice(0, 600);
    if (!clean) return null;

    // 1. Gemini TTS
    const gemini = getGeminiClient();
    if (gemini) {
      try {
        const model = process.env.GEMINI_TTS_MODEL?.trim() || MAYA_TTS_MODEL;
        const prompt =
          language === 'ta'
            ? `Speak warmly and clearly in natural Tamil: ${clean}`
            : `Speak naturally as Maya, a helpful kitchen voice assistant: ${clean}`;
        const resp = await gemini.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: 'Aoede' },
              },
            },
          } as any,
        });
        const candidates = (resp as any)?.candidates || [];
        for (const c of candidates) {
          for (const part of c?.content?.parts || []) {
            if (part?.inlineData?.data) {
              return {
                audio_base64: part.inlineData.data,
                mime_type: part.inlineData.mimeType || 'audio/wav',
                provider: 'gemini_tts',
              };
            }
          }
        }
      } catch {
        // Fall through to next provider
      }
    }

    // 2. Google Cloud Text-to-Speech API
    const googleTtsKey = process.env.GOOGLE_TTS_API_KEY?.trim();
    if (googleTtsKey) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(
          `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(googleTtsKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              input: { text: clean },
              voice: {
                languageCode: language === 'ta' ? 'ta-IN' : 'en-IN',
                ssmlGender: 'FEMALE',
              },
              audioConfig: { audioEncoding: 'MP3' },
            }),
            signal: controller.signal,
          }
        );
        if (res.ok) {
          const data = (await res.json()) as any;
          if (data?.audioContent) {
            return {
              audio_base64: data.audioContent,
              mime_type: 'audio/mp3',
              provider: 'google_tts',
            };
          }
        }
      } catch {
        // Fall through
      } finally {
        clearTimeout(timer);
      }
    }

    // 3. Cartesia TTS API
    const cartesiaKey = process.env.CARTESIA_API_KEY?.trim();
    if (cartesiaKey) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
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
            transcript: clean,
            voice: {
              mode: 'id',
              id: '694f9389-aac1-45b6-b726-9d9369183238',
            },
            output_format: {
              container: 'mp3',
              bit_rate: 128000,
              sample_rate: 24000,
            },
          }),
          signal: controller.signal,
        });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 0) {
            return {
              audio_base64: buf.toString('base64'),
              mime_type: 'audio/mp3',
              provider: 'cartesia',
            };
          }
        }
      } catch {
        // Fall through to Web Speech browser synthesis
      } finally {
        clearTimeout(timer);
      }
    }

    return null;
  },
};
