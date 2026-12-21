/**
 * Maya AI 5.0 — Intelligent Speech Normalization Pipeline
 * Separates Display Text, Spoken Text, and TTS-Optimized Script independently.
 * NEVER mutates underlying tool actions or parameters.
 * Converts Thanglish grammar/helper tokens to Tamil Unicode when required by a Tamil TTS voice,
 * while strictly preserving English product names, quantities, measurements, and technical terms.
 */

import type { MayaLanguageMode } from './mayaLanguageEngine.js';

export interface SpeechNormalizationInput {
  text: string;
  sourceLanguage: MayaLanguageMode;
  displayLanguage?: MayaLanguageMode;
  spokenLanguage?: MayaLanguageMode;
  ttsProvider?: string;
  tamilScriptForTts?: boolean;
  maxSpokenChars?: number;
  fullSpeech?: boolean;
}

export interface SpeechNormalizationOutput {
  original_text: string;
  display_text: string;
  spoken_text: string;
  tts_text: string;
  tts_lang: 'ta-IN' | 'en-IN';
  display_language: MayaLanguageMode;
  spoken_language: MayaLanguageMode;
  script_converted: boolean;
}

/**
 * High-precision Tamil -> Thanglish phrase replacements for natural display/spoken separation
 * when a Tamil-script internal response is spoken or shown in Thanglish mode.
 */
const TAMIL_PHRASE_TO_THANGLISH: Array<[RegExp, string]> = [
  [/உங்கள்\s+shopping\s+cart-?ல்\s+(.+?)\s+சேர்க்கப்பட்டுள்ளது\.?/gi, 'Unga shopping cart-la $1 add panniten!'],
  [/உங்கள்\s+Smart\s+Cart-?ல்\s+(.+?)\s+சேர்க்கப்பட்டுள்ளது\.?/gi, 'Unga Smart Cart-la $1 add panniten!'],
  [/உங்கள்\s+சமையலறையில்/g, 'Unga pantry-la'],
  [/கையிருப்பில்\s+இருக்கு/g, 'pantry-la irukku'],
  [/காலாவதி\s+ஆகிவிட்டது,?\s*சமைக்க\s+பயன்படுத்த\s+வேண்டாம்\.?/g, 'expire aayiduchu, cook panna use pannadheenga.'],
  [/இதை\s+இன்று\s+சீக்கிரம்\s+சமைத்து\s+பயன்படுத்துங்கள்!?/g, 'Idhai inniku seekiram samaichu use pannunga!'],
  [/இப்போது\s+நன்றாகவும்\s+ஃபிரெஷ்ஷாகவும்\s+இருக்கிறது\.?/g, 'Ippo nalla fresh-ah irukku.'],
  [/சரி,?\s*நிறுத்திவிட்டேன்\.?/g, 'Seri, niruthitten.'],
  [/கவனிப்பதை\s+நிறுத்திவிட்டேன்\.?/g, 'Listening pause panniten.'],
  [/மீண்டும்\s+கவனிக்கிறேன்\.?/g, 'Marupadiyum kekuren!'],
  [/வணக்கம்!\s*சொல்லுங்க,?\s*சமையலறையில்\s+என்ன\s+பார்க்கலாம்\??/g, 'Vanakkam! Sollunga, kitchen-la enna paakkalaam?'],
  [/வணக்கம்!\s*உங்கள்\s+சமையலறை\s+விவரங்களைப்\s+பார்க்கவா\??/g, 'Vanakkam! Unga pantry details paakkalaama?'],
  [/உங்களுக்கு\s+என்ன\s+சமைக்கணும்\??/g, 'Unga mind-la enna samaikkanum?'],
  [/சேர்க்கப்பட்டுள்ளது\.?/g, 'add panniten!'],
  [/நீக்கப்பட்டுள்ளது\.?/g, 'remove panniten!'],
  [/புதுப்பிக்கப்பட்டுள்ளது\.?/g, 'update panniten!'],
  [/வணக்கம்/g, 'Vanakkam'],
  [/சரி/g, 'Seri'],
  [/உங்கள்/g, 'Unga'],
  [/உங்களுக்கு/g, 'Ungalukku'],
  [/எனக்கு/g, 'Enakku'],
  [/என்ன/g, 'Enna'],
  [/இருக்கு/g, 'irukku'],
  [/இல்லை/g, 'illa'],
  [/பொருட்கள்/g, 'items'],
  [/பொருள்/g, 'item'],
  [/பால்/g, 'milk'],
  [/தக்காளி/g, 'tomatoes'],
  [/வெங்காயம்/g, 'onions'],
  [/முட்டை/g, 'eggs'],
  [/அரிசி/g, 'rice'],
  [/தயிர்/g, 'curd'],
  [/சிக்கன்/g, 'chicken'],
  [/கோழி/g, 'chicken'],
];

/**
 * Thanglish grammar/conversational tokens -> accurate Tamil Unicode script
 * used ONLY when feeding Thanglish sentences to a Tamil-script TTS voice.
 * Notice: English product names, measurements, and tech terms are NOT in this map,
 * so "chicken", "shopping cart", "2 kg", "500 ml", "Smart Cart", "Amul Milk" stay intact!
 */
const THANGLISH_TO_TAMIL_SCRIPT: Record<string, string> = {
  seri: 'சரி',
  sari: 'சரி',
  vanakkam: 'வணக்கம்',
  nandri: 'நன்றி',
  aama: 'ஆமா',
  ama: 'ஆமா',
  illa: 'இல்ல',
  illai: 'இல்லை',
  unga: 'உங்க',
  ungalukku: 'உங்களுக்கு',
  unakku: 'உனக்கு',
  enakku: 'எனக்கு',
  enaku: 'எனக்கு',
  ennoda: 'என்னோட',
  innaiku: 'இன்னைக்கு',
  inniku: 'இன்னிக்கு',
  naalaiku: 'நாளைக்கு',
  nethu: 'நேத்து',
  enna: 'என்ன',
  evlo: 'எவ்ளோ',
  evalavu: 'எவ்வளவு',
  ethana: 'எத்தனை',
  epdi: 'எப்படி',
  eppadi: 'எப்படி',
  enga: 'எங்க',
  inga: 'இங்க',
  anga: 'அங்க',
  ippo: 'இப்போ',
  samaikka: 'சமைக்க',
  samaikkanum: 'சமைக்கணும்',
  samaikkalaam: 'சமைக்கலாம்',
  samaichiten: 'சமைச்சிட்டேன்',
  samaichu: 'சமைச்சு',
  poringa: 'போறீங்க',
  porom: 'போறோம்',
  poren: 'போறேன்',
  sollu: 'சொல்லு',
  sollunga: 'சொல்லுங்க',
  solren: 'சொல்றேன்',
  irukku: 'இருக்கு',
  irukka: 'இருக்கா',
  irundha: 'இருந்தா',
  venum: 'வேணும்',
  vendam: 'வேண்டாம்',
  podu: 'போடு',
  podunga: 'போடுங்க',
  pannu: 'பண்ணு',
  panna: 'பண்ண',
  pannunga: 'பண்ணுங்க',
  panniten: 'பண்ணிட்டேன்',
  pannuren: 'பண்றேன்',
  panren: 'பண்றேன்',
  pannalaam: 'பண்ணலாம்',
  pannalam: 'பண்ணலாம்',
  paakkalaam: 'பார்க்கலாம்',
  paaru: 'பாரு',
  paarunga: 'பாருங்க',
  kaattu: 'காட்டு',
  kaattunga: 'காட்டுங்க',
  kudu: 'குடு',
  kudunga: 'குடுங்க',
  perukku: 'பேருக்கு',
  peruku: 'பேருக்கு',
  per: 'பேர்',
  romba: 'ரொம்ப',
  konjam: 'கொஞ்சம்',
  nalla: 'நல்லா',
  nallaa: 'நல்லா',
  kandippa: 'கண்டிப்பா',
  niruthitten: 'நிறுத்திட்டேன்',
  niruthu: 'நிறுத்து',
  podhum: 'போதும்',
  pothum: 'போதும்',
  adutha: 'அடுத்த',
  munnaadi: 'முன்னாடி',
  appuram: 'அப்புறம்',
  apram: 'அப்புறம்',
  kooda: 'கூட',
  mela: 'மேல',
  keela: 'கீழ',
  satham: 'சாதம்',
  saadham: 'சாதம்',
  pottu: 'போட்டு',
  serthu: 'சேர்த்து',
  vadichidunga: 'வடிச்சிடுங்க',
  vadhakki: 'வதக்கி',
  ooravechu: 'ஊறவச்சு',
  moodi: 'மூடி',
  vachu: 'வச்சு',
  vechu: 'வச்சு',
  vidunga: 'விடுங்க',
  vaiyunga: 'வையுங்க',
  eduthu: 'எடுத்து',
  seekiram: 'சீக்கிரம்',
  maathiten: 'மாத்திட்டேன்',
  maathunga: 'மாத்துங்க',
  thedi: 'தேடி',
  paarthuten: 'பார்த்துட்டேன்',
  mudichiten: 'முடிச்சிட்டேன்',
  mudinchu: 'முடிஞ்சுது',
  vaanginen: 'வாங்கினேன்',
  kedaikum: 'கிடைக்கும்',
  thaniya: 'தனியா',
  oothunga: 'ஊத்துங்க',
  thalichu: 'தாளிச்சு',
  varuthu: 'வறுத்து',
  puli: 'புளி',
  idhai: 'இதை',
  athai: 'அதை',
};

const THANGLISH_SUFFIX_TO_TAMIL: Array<[RegExp, string]> = [
  [/\b([A-Za-z][A-Za-z\s]{0,24}?)-la\b/gi, '$1-ல'],
  [/\b([A-Za-z][A-Za-z\s]{0,24}?)-ku\b/gi, '$1-க்கு'],
  [/\b([A-Za-z][A-Za-z\s]{0,24}?)-kku\b/gi, '$1-க்கு'],
  [/\b([A-Za-z][A-Za-z\s]{0,24}?)-oda\b/gi, '$1-ஓட'],
  [/\b([A-Za-z][A-Za-z\s]{0,24}?)-ah\b/gi, '$1-ஆ'],
];

/**
 * Strips markdown, URLs, HTML tags, and emojis while preserving natural spoken punctuation.
 */
export function stripFormattingForSpeech(text: string): string {
  if (!text) return '';
  return String(text)
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/#{1,6}\s+/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[•\-\*]\s+/gm, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Expands kitchen abbreviations, currency symbols, and units so voices pronounce them naturally.
 */
export function expandKitchenProsody(text: string, lang: 'en-IN' | 'ta-IN'): string {
  if (!text) return '';
  const currencyWord = lang === 'ta-IN' ? 'ரூபாய்' : 'rupees';
  const kgWord = lang === 'ta-IN' ? 'கிலோ' : 'kilograms';
  const gWord = lang === 'ta-IN' ? 'கிராம்' : 'grams';
  const lWord = lang === 'ta-IN' ? 'லிட்டர்' : 'litres';
  const pcsWord = lang === 'ta-IN' ? 'எண்ணிக்கை' : 'pieces';

  return String(text)
    .replace(/₹\s*(\d+(?:\.\d+)?)/g, `$1 ${currencyWord}`)
    .replace(/\b(\d+(?:\.\d+)?)\s*kgs?\b/gi, `$1 ${kgWord}`)
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:gms?|g)\b/gi, `$1 ${gWord}`)
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:ltrs?|litres?|l)\b/gi, `$1 ${lWord}`)
    .replace(/\b(\d+(?:\.\d+)?)\s*pcs?\b/gi, `$1 ${pcsWord}`)
    .replace(/<=\s*(\d+)/g, lang === 'ta-IN' ? '$1 அல்லது குறைவு' : '$1 or fewer')
    .replace(/\b(\d+)\s*-\s*(\d+)\b/g, lang === 'ta-IN' ? '$1 முதல் $2' : '$1 to $2')
    .replace(/\s*[—;]\s*/g, ', ')
    .replace(/:\s+/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Converts a Tamil-script internal response into natural conversational Thanglish
 * while preserving English product names, brands, measurements, and numbers.
 */
export function convertTamilToNaturalThanglish(input: string): string {
  let out = String(input || '').trim();
  if (!out || !/[\u0B80-\u0BFF]/.test(out)) return out;

  for (const [rx, replacement] of TAMIL_PHRASE_TO_THANGLISH) {
    out = out.replace(rx, replacement);
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Converts Thanglish grammar/helper tokens into Tamil Unicode script for Tamil-script TTS engines.
 * Strictly preserves English nouns/brands/product names/units/quantities.
 */
export function convertThanglishToTamilScript(input: string): { text: string; converted: boolean } {
  const source = String(input || '').trim();
  if (!source) return { text: '', converted: false };

  let converted = false;
  let out = source;

  // Replace case suffixes on English/Thanglish nouns ("cart-la" -> "cart-ல", "chicken-ah" -> "chicken-ஆ")
  for (const [rx, repl] of THANGLISH_SUFFIX_TO_TAMIL) {
    const next = out.replace(rx, (full, stem: string) => {
      const trimmedStem = String(stem || '').trim();
      if (!trimmedStem) return full;
      // Preserve multi-word English noun phrases like "shopping cart-la" -> "shopping cart-ல"
      converted = true;
      return repl.replace('$1', trimmedStem);
    });
    out = next;
  }

  // Replace standalone Thanglish conversational tokens while keeping English terms untouched
  const tokens = out.split(/(\s+|[.,!?;:()]+)/);
  const mapped = tokens.map((tok) => {
    if (!tok || /^\s+$/.test(tok) || /^[.,!?;:()]+$/.test(tok)) return tok;

    // Handle hyphenated case forms where stem might also be Thanglish ("pantry-ல" stays "pantry-ல")
    if (tok.includes('-')) {
      const [stem, ...rest] = tok.split('-');
      const stemLow = stem.toLowerCase();
      if (THANGLISH_TO_TAMIL_SCRIPT[stemLow]) {
        converted = true;
        return `${THANGLISH_TO_TAMIL_SCRIPT[stemLow]}-${rest.join('-')}`;
      }
      return tok;
    }

    const low = tok.toLowerCase();
    if (THANGLISH_TO_TAMIL_SCRIPT[low]) {
      converted = true;
      return THANGLISH_TO_TAMIL_SCRIPT[low];
    }
    return tok;
  });

  return {
    text: mapped.join('').replace(/\s+/g, ' ').trim(),
    converted,
  };
}

/**
 * Adds gentle, human-like sentence pause smoothing and summarizes overly long non-recipe replies.
 */
function smoothForSpokenLength(text: string, maxChars: number, fullSpeech: boolean): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (fullSpeech || clean.length <= maxChars) return clean;

  const sentences = clean.match(/[^.!?]+[.!?]+/g);
  if (sentences && sentences.length > 0) {
    let summary = '';
    for (const s of sentences) {
      if ((summary + s).length <= maxChars) {
        summary += s + ' ';
      } else {
        break;
      }
    }
    if (summary.trim().length > 25) {
      return summary.trim();
    }
  }
  return clean.slice(0, Math.max(120, maxChars - 40)).replace(/\s+\S*$/, '') + '. Full details are on your screen.';
}

/**
 * Master speech normalization pipeline:
 * 1. Keeps original response untouched (`original_text`).
 * 2. Computes `display_text` and `spoken_text` independently based on user config.
 * 3. Produces `tts_text` + `tts_lang` optimized for the selected TTS provider.
 */
export function normalizeForDisplayAndSpeech(input: SpeechNormalizationInput): SpeechNormalizationOutput {
  const original = String(input.text || '').trim();
  const displayLang = input.displayLanguage || input.sourceLanguage;
  const spokenLang = input.spokenLanguage || input.sourceLanguage;
  const maxChars = input.maxSpokenChars ?? 280;

  let displayText = original;
  if (displayLang === 'tanglish' && /[\u0B80-\u0BFF]/.test(original)) {
    displayText = convertTamilToNaturalThanglish(original);
  }

  let spokenText = original;
  if (spokenLang === 'tanglish' && /[\u0B80-\u0BFF]/.test(original)) {
    spokenText = convertTamilToNaturalThanglish(original);
  }
  spokenText = stripFormattingForSpeech(spokenText);

  const hasTamilScript = /[\u0B80-\u0BFF]/.test(spokenText);
  const provider = String(input.ttsProvider || 'browser').toLowerCase();
  const providerSupportsNativeTamilScript =
    provider.includes('azure') ||
    provider.includes('google') ||
    provider.includes('gemini') ||
    provider.includes('elevenlabs') ||
    provider.includes('cartesia') ||
    provider.includes('omnivoice') ||
    Boolean(input.tamilScriptForTts);

  let ttsText = spokenText;
  let scriptConverted = false;
  let ttsLang: 'ta-IN' | 'en-IN' = hasTamilScript || spokenLang === 'ta' ? 'ta-IN' : 'en-IN';

  // Convert Thanglish helper grammar tokens to Tamil script only when requested for Tamil TTS engines
  if (
    spokenLang === 'tanglish' &&
    input.tamilScriptForTts &&
    providerSupportsNativeTamilScript &&
    !hasTamilScript
  ) {
    const res = convertThanglishToTamilScript(spokenText);
    if (res.converted) {
      ttsText = res.text;
      scriptConverted = true;
      ttsLang = 'ta-IN';
    }
  } else if (spokenLang === 'ta' && !hasTamilScript) {
    const res = convertThanglishToTamilScript(spokenText);
    if (res.converted) {
      ttsText = res.text;
      scriptConverted = true;
      ttsLang = 'ta-IN';
    }
  }

  ttsText = expandKitchenProsody(ttsText, ttsLang);
  ttsText = smoothForSpokenLength(ttsText, maxChars, Boolean(input.fullSpeech));
  spokenText = smoothForSpokenLength(spokenText, maxChars, Boolean(input.fullSpeech));

  return {
    original_text: original,
    display_text: displayText,
    spoken_text: spokenText,
    tts_text: ttsText,
    tts_lang: ttsLang,
    display_language: displayLang,
    spoken_language: spokenLang,
    script_converted: scriptConverted,
  };
}
