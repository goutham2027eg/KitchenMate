export type VoiceEmotion =
  | 'greeting'
  | 'success'
  | 'warning'
  | 'recommendation'
  | 'explanation'
  | 'error';

export type DetectedVoiceLanguage = 'en' | 'ta' | 'ta-en';

export interface EmotionProsody {
  emotion: VoiceEmotion;
  rate: number;
  pitch: number;
  volume: number;
  azureStyle: 'friendly' | 'cheerful' | 'empathetic' | 'chat';
  styleDegree: number;
  geminiDirection: string;
}

export interface SpeechChunkDescriptor {
  index: number;
  text: string;
  language: 'en' | 'ta';
  emotion: VoiceEmotion;
  rate: number;
  pitch: number;
  pauseAfterMs: number;
}

export interface BilingualSegment {
  text: string;
  language: 'en-IN' | 'ta-IN';
}

export interface VoiceDirective {
  language: DetectedVoiceLanguage;
  emotion: VoiceEmotion;
  prosody: EmotionProsody;
  chunks: SpeechChunkDescriptor[];
  formattedText: string;
}

const EMOTION_PRESETS: Record<VoiceEmotion, EmotionProsody> = {
  greeting: {
    emotion: 'greeting',
    rate: 0.99,
    pitch: 1.04,
    volume: 1.0,
    azureStyle: 'friendly',
    styleDegree: 0.9,
    geminiDirection: 'Speak warmly, gently, and welcoming like a friendly smart-home host.',
  },
  success: {
    emotion: 'success',
    rate: 1.03,
    pitch: 1.05,
    volume: 1.0,
    azureStyle: 'cheerful',
    styleDegree: 0.95,
    geminiDirection: 'Speak lightly upbeat and pleased, natural and warm without sounding exaggerated.',
  },
  warning: {
    emotion: 'warning',
    rate: 0.94,
    pitch: 0.98,
    volume: 0.96,
    azureStyle: 'empathetic',
    styleDegree: 0.95,
    geminiDirection: 'Speak calmly, attentively, and caringly as a gentle kitchen safety reminder.',
  },
  recommendation: {
    emotion: 'recommendation',
    rate: 1.01,
    pitch: 1.03,
    volume: 1.0,
    azureStyle: 'friendly',
    styleDegree: 0.9,
    geminiDirection: 'Speak conversationally, warmly, and encouragingly as if sharing a helpful cooking idea.',
  },
  explanation: {
    emotion: 'explanation',
    rate: 1.0,
    pitch: 1.02,
    volume: 1.0,
    azureStyle: 'chat',
    styleDegree: 0.85,
    geminiDirection: 'Speak clearly, smoothly, and conversationally with natural Indian English warmth.',
  },
  error: {
    emotion: 'error',
    rate: 0.95,
    pitch: 0.98,
    volume: 0.95,
    azureStyle: 'empathetic',
    styleDegree: 0.9,
    geminiDirection: 'Speak softly, apologetically, and reassuringly.',
  },
};

const TAMIL_CHAR_RE = /[\u0B80-\u0BFF]/;
const TAMIL_GLOBAL_RE = /[\u0B80-\u0BFF]/g;
const LATIN_WORD_RE = /[A-Za-z]{2,}/g;
const TANGLISH_CUE_RE =
  /\b(?:irukku|irukkum|iruka|pannalam|pannunga|panna|aachu|aaguthu|epdi|eppadi|evlo|enna|illa|illai|venum|vendaam|nalla|sari|kaattu|sollu|saapadu|samayal|porutkal|thanni|paal|thakkali|vengayam|arisi)\b/i;

export function escapeSsmlText(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function detectEmotionProfile(
  text: string,
  intent = '',
  status = 'success',
  explicitEmotion?: VoiceEmotion
): EmotionProsody {
  if (explicitEmotion && EMOTION_PRESETS[explicitEmotion]) {
    return { ...EMOTION_PRESETS[explicitEmotion] };
  }

  const upperIntent = String(intent || '').toUpperCase();
  const lower = String(text || '').toLowerCase();

  if (
    status === 'error' ||
    upperIntent.includes('ERROR') ||
    upperIntent.includes('UNAVAILABLE') ||
    upperIntent === 'HELP' ||
    /\b(?:sorry|couldn't|failed|unable|unavailable|timed out|denied)\b/i.test(lower) ||
    /(?:மன்னிக்கவும்|முடியவில்லை|பிழை)/.test(lower)
  ) {
    return { ...EMOTION_PRESETS.error };
  }

  if (
    upperIntent.includes('GREETING') ||
    upperIntent === 'WAKE_WORD' ||
    /^(?:hello|hi\b|hey\b|good\s+(?:morning|afternoon|evening)|welcome|vanakkam|வணக்கம்|நான் கேட்கிறேன்)/i.test(
      lower.trim()
    )
  ) {
    return { ...EMOTION_PRESETS.greeting };
  }

  if (
    upperIntent.includes('WARN') ||
    upperIntent.includes('RISK') ||
    upperIntent.includes('CONFIRM') ||
    /\b(?:expir(?:ing|ed|es|e)|urgent|warning|avoid|allergen|allergy|over budget|discard|spoil|waste risk)\b/i.test(lower) ||
    /(?:காலாவதி|எச்சரிக்கை|விரைவில்)/.test(lower)
  ) {
    return { ...EMOTION_PRESETS.warning };
  }

  if (
    upperIntent.includes('ADD') ||
    upperIntent.includes('CONSUME') ||
    upperIntent.includes('CHECKOUT') ||
    upperIntent.includes('NAVIGATE') ||
    upperIntent.includes('TIMER') ||
    upperIntent.includes('MEMORY_SAVE') ||
    /^(?:added|removed|updated|completed|opening|done|saved)\b/i.test(lower.trim()) ||
    /(?:சேர்க்கப்பட்டது|திறக்கப்படுகிறது)/.test(lower)
  ) {
    return { ...EMOTION_PRESETS.success };
  }

  if (
    upperIntent.includes('RECIPE') ||
    upperIntent.includes('RESCUE') ||
    upperIntent.includes('MEAL') ||
    /\b(?:recommend|suggest|try making|cook|recipe|pair|you can make)\b/i.test(lower) ||
    /(?:சமைக்கலாம்|பரிந்துரை)/.test(lower)
  ) {
    return { ...EMOTION_PRESETS.recommendation };
  }

  return { ...EMOTION_PRESETS.explanation };
}

export function detectBilingualLanguage(text: string, hint = 'en'): DetectedVoiceLanguage {
  const s = String(text || '').trim();
  if (!s) return hint === 'ta' ? 'ta' : 'en';

  const tamilMatches = s.match(TAMIL_GLOBAL_RE) || [];
  const latinWords = s.match(LATIN_WORD_RE) || [];

  if (tamilMatches.length > 0 && latinWords.length > 0) {
    return 'ta-en';
  }
  if (tamilMatches.length > 0) {
    return 'ta';
  }
  if (TANGLISH_CUE_RE.test(s)) {
    return 'ta-en';
  }
  return hint === 'ta' ? 'ta' : 'en';
}

export function normalizeSpeechText(text: string, lang: DetectedVoiceLanguage = 'en'): string {
  let out = String(text || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[*_`#]+/g, ' ')
    .replace(/\{[\s\S]*?"tool_calls"[\s\S]*?\}/g, ' ')
    .trim();

  if (lang === 'ta') {
    out = out
      .replace(/₹\s*(\d[\d,]*)(?:\.00)?\b/g, (_, amt) => `${amt.replace(/,/g, '')} ரூபாய்`)
      .replace(/₹\s*(\d+(?:\.\d+)?)\b/g, '$1 ரூபாய்');
  } else {
    out = out
      .replace(/₹\s*(\d[\d,]*)(?:\.00)?\b/g, (_, amt) => `${amt.replace(/,/g, '')} rupees`)
      .replace(/₹\s*(\d+(?:\.\d+)?)\b/g, '$1 rupees');
  }

  out = out
    .replace(/\$\s*(\d+(?:\.\d+)?)\b/g, '$1 dollars')
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:kgs?)\b/gi, '$1 kilograms')
    .replace(/\b(\d+(?:\.\d+)?)\s*g\b/gi, '$1 grams')
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:ltrs?|l)\b/gi, '$1 liters')
    .replace(/\b(\d+(?:\.\d+)?)\s*ml\b/gi, '$1 milliliters')
    .replace(/\b(\d+(?:\.\d+)?)\s*pcs?\b/gi, '$1 pieces')
    .replace(/\bmins?\b/gi, 'minutes')
    .replace(/[\r\n]+/g, '. ')
    .replace(/\s*[•|]+\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();

  return out;
}

/**
 * Splits a single utterance into inline <en-IN> vs <ta-IN> runs so neural TTS
 * preserves natural Tamil flow while pronouncing English product/brand names cleanly.
 */
export function splitBilingualSegments(text: string, fallbackLang: 'en' | 'ta' = 'en'): BilingualSegment[] {
  const clean = String(text || '').trim();
  if (!clean) return [];

  if (!TAMIL_CHAR_RE.test(clean)) {
    return [{ text: clean, language: 'en-IN' }];
  }

  // Split by script runs while keeping punctuation/numbers attached smoothly
  const tokens = clean.split(/(\s+)/);
  const segments: BilingualSegment[] = [];

  for (const tok of tokens) {
    if (!tok) continue;
    if (/^\s+$/.test(tok)) {
      if (segments.length > 0) segments[segments.length - 1].text += tok;
      continue;
    }

    const hasTa = TAMIL_CHAR_RE.test(tok);
    const hasEn = /[A-Za-z]/.test(tok);
    const segLang: 'en-IN' | 'ta-IN' =
      hasTa ? 'ta-IN' : hasEn ? 'en-IN' : segments.length > 0 ? segments[segments.length - 1].language : fallbackLang === 'ta' ? 'ta-IN' : 'en-IN';

    const last = segments[segments.length - 1];
    if (last && last.language === segLang) {
      last.text += tok;
    } else {
      segments.push({ text: tok, language: segLang });
    }
  }

  return segments.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text.length > 0);
}

export function splitIntoSpeechChunks(
  text: string,
  detectedLang: DetectedVoiceLanguage,
  prosody: EmotionProsody,
  maxChunkChars = 165
): SpeechChunkDescriptor[] {
  const normalized = normalizeSpeechText(text, detectedLang);
  if (!normalized) return [];

  // Split along natural sentence boundaries while preserving delimiters
  const rawSentences = normalized
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const pieces: string[] = [];
  for (const sent of rawSentences) {
    if (sent.length <= maxChunkChars) {
      pieces.push(sent);
      continue;
    }
    // Split long clauses cleanly at comma/semicolon boundaries
    const clauses = sent.split(/(?<=[,;:])\s+/);
    let current = '';
    for (const cl of clauses) {
      if (!current) {
        current = cl;
      } else if (current.length + 1 + cl.length <= maxChunkChars) {
        current = `${current} ${cl}`;
      } else {
        pieces.push(current);
        current = cl;
      }
    }
    if (current) pieces.push(current);
  }

  return pieces.map((chunkText, idx) => {
    const chunkLang: 'en' | 'ta' = TAMIL_CHAR_RE.test(chunkText) ? 'ta' : 'en';
    const endsWithClause = /[,;:]$/.test(chunkText);
    return {
      index: idx,
      text: chunkText,
      language: chunkLang,
      emotion: prosody.emotion,
      rate: prosody.rate,
      pitch: prosody.pitch,
      pauseAfterMs: idx === pieces.length - 1 ? 0 : endsWithClause ? 95 : 145,
    };
  });
}

export function buildVoiceDirective(params: {
  text: string;
  languageHint?: string;
  intent?: string;
  status?: string;
  explicitEmotion?: VoiceEmotion;
}): VoiceDirective {
  const detectedLang = detectBilingualLanguage(params.text, params.languageHint || 'en');
  const prosody = detectEmotionProfile(
    params.text,
    params.intent || '',
    params.status || 'success',
    params.explicitEmotion
  );
  const formattedText = normalizeSpeechText(params.text, detectedLang);
  const chunks = splitIntoSpeechChunks(formattedText, detectedLang, prosody);

  return {
    language: detectedLang,
    emotion: prosody.emotion,
    prosody,
    chunks,
    formattedText,
  };
}

export function buildAzureSsml(params: {
  text: string;
  languageHint?: string;
  emotion?: VoiceEmotion;
  enVoiceName?: string;
  taVoiceName?: string;
}): string {
  const lang = detectBilingualLanguage(params.text, params.languageHint || 'en');
  const prosody = detectEmotionProfile(params.text, '', 'success', params.emotion);
  const normalized = normalizeSpeechText(params.text, lang);
  const enVoice = params.enVoiceName || 'en-IN-NeerjaNeural';
  const taVoice = params.taVoiceName || 'ta-IN-PallaviNeural';
  const primaryLang = lang === 'en' ? 'en-IN' : 'ta-IN';
  const primaryVoice = lang === 'en' ? enVoice : taVoice;
  const ratePct = `${prosody.rate >= 1 ? '+' : ''}${Math.round((prosody.rate - 1) * 100)}%`;
  const pitchPct = `${prosody.pitch >= 1 ? '+' : ''}${Math.round((prosody.pitch - 1) * 100)}%`;

  const segments = splitBilingualSegments(normalized, lang === 'en' ? 'en' : 'ta');
  const innerBody =
    segments.length > 0
      ? segments
          .map((seg) =>
            seg.language !== primaryLang
              ? `<lang xml:lang="${seg.language}">${escapeSsmlText(seg.text)}</lang>`
              : escapeSsmlText(seg.text)
          )
          .join(' ')
      : escapeSsmlText(normalized);

  const prosodyWrapped = `<prosody rate="${ratePct}" pitch="${pitchPct}">${innerBody}</prosody>`;
  const expressWrapped =
    primaryVoice === 'en-IN-NeerjaExpressiveNeural' || primaryLang === 'en-IN'
      ? `<mstts:express-as style="${prosody.azureStyle}" styledegree="${prosody.styleDegree}">${prosodyWrapped}</mstts:express-as>`
      : prosodyWrapped;

  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${primaryLang}"><voice name="${primaryVoice}">${expressWrapped}</voice></speak>`;
}

export function buildGoogleSsml(text: string, lang: DetectedVoiceLanguage, prosody: EmotionProsody): string {
  const normalized = normalizeSpeechText(text, lang);
  const ratePct = `${Math.round(prosody.rate * 100)}%`;
  const pitchSt = `${prosody.pitch >= 1 ? '+' : ''}${((prosody.pitch - 1) * 12).toFixed(1)}st`;
  return `<speak><prosody rate="${ratePct}" pitch="${pitchSt}">${escapeSsmlText(normalized)}</prosody></speak>`;
}
