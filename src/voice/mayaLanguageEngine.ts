/**
 * Maya AI 5.0 — Dedicated Multilingual & Thanglish Language Engine
 * Supports Tamil (ta), Thanglish (tanglish), and Indian English (en)
 * with code-switching detection, regional colloquial Tamil normalization,
 * and idiom-aware response formatting (no blind literal translation).
 */

export type MayaLanguageMode = 'en' | 'tanglish' | 'ta';
export type MayaLanguagePreference = 'auto' | MayaLanguageMode;

export interface LanguageDetectionResult {
  detected: MayaLanguageMode;
  effective: MayaLanguageMode;
  mixed: boolean;
  confidence: number;
  script: 'tamil' | 'latin' | 'mixed';
  tamilChars: number;
  thanglishHits: number;
  englishHits: number;
}

const TAMIL_CHAR_RE = /[\u0B80-\u0BFF]/g;

/**
 * Colloquial, urban Chennai, Madurai, Coimbatore/Kongu, and everyday spoken Thanglish markers.
 * Carefully excludes ambiguous English words like "a", "in", "on", "to", "me", "is", "no", "all".
 */
const THANGLISH_MARKERS = new Set([
  // Pronouns & address terms
  'enakku', 'enaku', 'ennaku', 'ennakku', 'unakku', 'unaku', 'ungalukku', 'unga', 'engalukku',
  'engitta', 'ungitta', 'ennoda', 'unnoda', 'avanga', 'ivanga', 'athai', 'idhai', 'atha', 'idha',
  'avan', 'aval', 'naan', 'naa', 'neenga', 'nee', 'namma', 'naama', 'machan', 'machi', 'akka',
  'anna', 'thambi', 'thangachi', 'amma', 'appa', 'paati', 'thatha', 'yaar',
  // Verbs & auxiliaries (colloquial + regional)
  'sollu', 'sollunga', 'sollungo', 'solren', 'solra', 'solla', 'samaikka', 'samaikkanum',
  'samaikkalaam', 'samaikalam', 'samaichiten', 'samaichu', 'seiya', 'seiyanum', 'seiyalam',
  'senju', 'poringa', 'porom', 'poren', 'poga', 'poganum', 'pogudhu', 'poguthu', 'varen', 'varum',
  'varuma', 'vaanga', 'ponga', 'irunga', 'irukku', 'iruku', 'irukka', 'irukura', 'irukkura',
  'irundha', 'irundhuchu', 'illai', 'illa', 'illaingala', 'illapa', 'venum', 'venuma', 'vendam',
  'vendaam', 'podu', 'podunga', 'podalam', 'pannu', 'panna', 'panniten', 'pannalaam', 'pannalam',
  'pannunga', 'pannuren', 'panren', 'panla', 'pannanum', 'panniko', 'kudu', 'kudunga', 'kodunga',
  'kaattu', 'kaattunga', 'kattu', 'thora', 'thira', 'vaanginen', 'vaangalam', 'vaangu', 'eduthu',
  'edunga', 'vechu', 'vachu', 'vaikkanum', 'vaikalam', 'serthu', 'serkka', 'niruthu', 'niruthunga',
  'pesadha', 'pesatha', 'podhum', 'pothum', 'kelu', 'kekka', 'kekuratha', 'mudinchu', 'mudichiten',
  'mudiyuma', 'kedaikum', 'kedaikkuma', 'paakkalam', 'paaru', 'paarunga', 'saapda', 'saapadu',
  'sapadu', 'sapda', 'pasikkudhu', 'pasikudhu', 'aagura', 'aagudhu', 'aaguthu', 'maathu', 'maathunga',
  'aachu', 'aayiduchu', 'thedu', 'thedunga', 'padi', 'padikka', 'padichitu', 'theriyuma', 'theriyala',
  // Question words, connectors & discourse markers
  'enna', 'evlo', 'evalavu', 'ethana', 'epdi', 'eppadi', 'eppo', 'enga', 'inga', 'anga', 'edhuku',
  'ethukku', 'yen', 'appuram', 'apram', 'aana', 'ana', 'illana', 'seri', 'sari', 'aama', 'aamaam',
  'ama', 'kandippa', 'romba', 'konjam', 'konjo', 'nalla', 'nallaa', 'perukku', 'peruku', 'pathi',
  'patti', 'inniku', 'innaiku', 'indru', 'naalaiku', 'nalai', 'nethu', 'kaalila', 'kaalai',
  'madhiyam', 'saayangalam', 'raathiri', 'rathiri', 'ippo', 'ippove', 'inime', 'adutha', 'munnaadi',
  'pinnaadi', 'thevai', 'theva', 'nandri', 'vanakkam', 'marupadiyum', 'veetla', 'samayal',
  'theeppa', 'keeda', 'kettupogum', 'keedapoguthu', 'puthusu', 'pazhaya', 'chinnadhu', 'periyadhu',
  // Tamil food words in Latin script
  'arisi', 'thakkali', 'venkayam', 'vengayam', 'paal', 'thayir', 'muttai', 'urulaikizhangu',
  'kizhangu', 'keerai', 'paruppu', 'enney', 'ennai', 'sakkarai', 'uppu', 'vennai', 'nei',
  'koli', 'kozhi', 'meen', 'aatu', 'eral', 'poondu', 'inji', 'milagai', 'thengai', 'kothumalli',
  'karuveppilai', 'pachai', 'mor', 'kuzhambu', 'kozhambu', 'saadham', 'satham', 'sambhar',
  'sambar', 'rasam', 'thosai', 'dosai', 'dosa', 'idli', 'idly', 'pongal', 'upma', 'aval',
  'chutney', 'poriyal', 'kootu', 'kurma', 'biryani', 'briyani', 'pulav', 'pulao', 'vellam',
  'kaigari', 'kaai', 'pazham', 'puli', 'jeeragam', 'milagu', 'manjal', 'kadugu',
]);

const THANGLISH_SUFFIX_RE = /(?:^|\s)[a-z]+(?:-(?:la|ku|kku|oda|na|nu|ah|um|thaan|a)|la|kku|ukku|irukku|pannu|sollu)(?:\s|$|[,.!?])/i;

const ENGLISH_COMMON_WORDS = new Set([
  'the', 'is', 'are', 'was', 'were', 'what', 'how', 'when', 'where', 'why', 'who', 'which',
  'show', 'list', 'open', 'add', 'remove', 'delete', 'update', 'change', 'set', 'get', 'check',
  'find', 'search', 'tell', 'give', 'make', 'cook', 'recipe', 'recipes', 'cart', 'shopping',
  'pantry', 'kitchen', 'inventory', 'items', 'item', 'please', 'thanks', 'thank', 'hello',
  'stop', 'pause', 'resume', 'cancel', 'clear', 'today', 'tomorrow', 'expiring', 'expire',
  'milk', 'rice', 'tomato', 'tomatoes', 'onion', 'onions', 'chicken', 'egg', 'eggs', 'bread',
  'four', 'two', 'three', 'five', 'people', 'servings', 'minutes', 'price', 'prices', 'compare',
  'meal', 'plan', 'budget', 'notifications', 'notification', 'alerts', 'settings', 'dark', 'light',
  'mode', 'theme', 'back', 'scroll', 'down', 'up', 'for', 'my', 'me', 'in', 'to', 'from', 'of',
  'with', 'and', 'then', 'about', 'left', 'remaining', 'fresh', 'much', 'many', 'can', 'should',
  'would', 'could', 'want', 'need', 'like', 'good', 'sure', 'okay', 'yes', 'no', 'more', 'all',
]);

/**
 * Rich bilingual food vocabulary mapping Tamil Unicode & Thanglish -> Canonical English ingredient/item name.
 */
export const MULTILINGUAL_ITEM_MAP: Record<string, string> = {
  // Thanglish
  arisi: 'Rice',
  saadham: 'Rice',
  aval: 'Poha',
  thakkali: 'Tomatoes',
  venkayam: 'Onions',
  vengayam: 'Onions',
  paal: 'Milk',
  thayir: 'Curd',
  mor: 'Buttermilk',
  muttai: 'Eggs',
  motta: 'Eggs',
  urulaikizhangu: 'Potatoes',
  kizhangu: 'Potatoes',
  keerai: 'Spinach',
  paruppu: 'Moong Dal',
  thuvaramparuppu: 'Toor Dal',
  enney: 'Oil',
  ennai: 'Oil',
  sakkarai: 'Sugar',
  seeni: 'Sugar',
  vellam: 'Jaggery',
  uppu: 'Salt',
  vennai: 'Butter',
  nei: 'Ghee',
  kozhi: 'Chicken',
  koli: 'Chicken',
  meen: 'Fish',
  eral: 'Prawns',
  aatu: 'Mutton',
  poondu: 'Garlic',
  inji: 'Ginger',
  milagai: 'Green Chillies',
  thengai: 'Coconut',
  kothumalli: 'Coriander',
  karuveppilai: 'Curry Leaves',
  puli: 'Tamarind',
  manjal: 'Turmeric',
  milagu: 'Black Pepper',
  jeeragam: 'Cumin',
  kadugu: 'Mustard Seeds',
  // Tamil Unicode (including common accusative/colloquial forms)
  'பால்': 'Milk',
  'பாலை': 'Milk',
  'பாலைப்': 'Milk',
  'பாலு': 'Milk',
  'தக்காளி': 'Tomatoes',
  'தக்காளியை': 'Tomatoes',
  'வெங்காயம்': 'Onions',
  'வெங்காயத்தை': 'Onions',
  'முட்டை': 'Eggs',
  'முட்டையை': 'Eggs',
  'அரிசி': 'Rice',
  'அரிசியை': 'Rice',
  'தயிர்': 'Curd',
  'தயிரை': 'Curd',
  'மோர்': 'Buttermilk',
  'உருளைக்கிழங்கு': 'Potatoes',
  'கீரை': 'Spinach',
  'பருப்பு': 'Moong Dal',
  'எண்ணெய்': 'Oil',
  'சர்க்கரை': 'Sugar',
  'வெல்லம்': 'Jaggery',
  'உப்பு': 'Salt',
  'வெண்ணெய்': 'Butter',
  'நெய்': 'Ghee',
  'ரொட்டி': 'Bread',
  'பிரெட்': 'Bread',
  'கோழி': 'Chicken',
  'சிக்கன்': 'Chicken',
  'சிக்கனை': 'Chicken',
  'மீன்': 'Fish',
  'ஆட்டிறைச்சி': 'Mutton',
  'மட்டன்': 'Mutton',
  'இறால்': 'Prawns',
  'பூண்டு': 'Garlic',
  'இஞ்சி': 'Ginger',
  'மிளகாய்': 'Green Chillies',
  'தேங்காய்': 'Coconut',
  'கொத்தமல்லி': 'Coriander',
  'கருவேப்பிலை': 'Curry Leaves',
  'புளி': 'Tamarind',
  'மஞ்சள்': 'Turmeric',
  'மிளகு': 'Black Pepper',
  'சீரகம்': 'Cumin',
  'கடுகு': 'Mustard Seeds',
  'கேரட்': 'Carrots',
  'பீன்ஸ்': 'Beans',
  'அவல்': 'Poha',
  'தோசை': 'Dosa',
  'மாவு': 'Batter',
  'பனீர்': 'Paneer',
  'சீஸ்': 'Cheese',
};

export const TAMIL_NUMBER_WORDS: Record<string, number> = {
  oru: 1, onnu: 1, 'ஒன்று': 1, 'ஒரு': 1, 'ஒண்ணு': 1, one: 1,
  rendu: 2, irandu: 2, 'இரண்டு': 2, 'ரெண்டு': 2, two: 2,
  moonu: 3, moondru: 3, 'மூன்று': 3, 'மூணு': 3, three: 3,
  naalu: 4, naangu: 4, 'நான்கு': 4, 'நாலு': 4, four: 4,
  anju: 5, aindhu: 5, 'ஐந்து': 5, 'அஞ்சு': 5, five: 5,
  aaru: 6, 'ஆறு': 6, six: 6,
  ezhu: 7, 'ஏழு': 7, seven: 7,
  ettu: 8, 'எட்டு': 8, eight: 8,
  onbadhu: 9, ombadhu: 9, 'ஒன்பது': 9, nine: 9,
  patthu: 10, pathu: 10, 'பத்து': 10, ten: 10,
  half: 0.5, arai: 0.5, ara: 0.5, 'அரை': 0.5,
  quarter: 0.25, kaal: 0.25, 'கால்': 0.25,
};

/**
 * Recipe dish aliases mapping colloquial Tamil / Thanglish dish names to canonical English queries.
 */
export const RECIPE_ALIAS_MAP: Record<string, string> = {
  'ரசம்': 'rasam',
  'தக்காளி ரசம்': 'tomato rasam',
  'தக்காளி': 'tomato',
  'தோசை': 'dosa',
  'thosai': 'dosa',
  'dosai': 'dosa',
  'பருப்பு சாதம்': 'dal rice',
  'பருப்பு': 'dal',
  'சாம்பார்': 'sambar',
  'அவல்': 'poha',
  'அவல் உப்புமா': 'poha',
  'உருளைக்கிழங்கு': 'aloo jeera',
  'உருளைக்கிழங்கு வறுவல்': 'aloo jeera',
  'urulaikizhangu': 'aloo jeera',
  'டீ': 'masala chai',
  'சாய்': 'masala chai',
  'தேநீர்': 'masala chai',
  'chai': 'masala chai',
  'tea': 'masala chai',
  'பிரியாணி': 'biryani',
  'சிக்கன் பிரியாணி': 'chicken biryani',
  'briyani': 'biryani',
  'kozhi biryani': 'chicken biryani',
  'koli biryani': 'chicken biryani',
  'பொங்கல்': 'pongal',
  'உப்புமா': 'upma',
  'இட்லி': 'idli',
  'idly': 'idli',
  'பனீர்': 'paneer',
  'chicken briyani': 'chicken biryani',
  'mutton briyani': 'mutton biryani',
  'thakkali rasam': 'tomato rasam',
  'paruppu saadham': 'dal rice',
  'paruppu satham': 'dal rice',
  'paruppu': 'dal',
};

export function normalizeLanguagePref(raw?: string | null): MayaLanguagePreference {
  const s = String(raw || 'auto').trim().toLowerCase();
  if (s === 'ta' || s === 'ta-in' || s === 'tamil') return 'ta';
  if (s === 'tanglish' || s === 'thanglish' || s === 'ta-en' || s === 'ta-latn') return 'tanglish';
  if (s === 'en' || s === 'en-in' || s === 'en-us' || s === 'english') return 'en';
  return 'auto';
}

export function normalizeLanguageMode(raw?: string | null, fallback: MayaLanguageMode = 'en'): MayaLanguageMode {
  const pref = normalizeLanguagePref(raw);
  return pref === 'auto' ? fallback : pref;
}

export function toSpeechLocale(mode: MayaLanguageMode): 'ta-IN' | 'en-IN' {
  return mode === 'ta' ? 'ta-IN' : 'en-IN';
}

/**
 * Strips leading wake words cleanly across English, Thanglish, and Tamil.
 */
export function stripWakeWord(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^(?:hey\s+|hi\s+|hello\s+|ok\s+|okay\s+|please\s+|ஏய்\s+|ஹே\s+|ஹாய்\s+|ஹலோ\s+)?(?:maya|ravi|jarvis|மாயா|ரவி)[\s,:\-!.]+/i, '')
    .trim();
}

export function hasWakeWord(raw: string): boolean {
  return /^(?:(?:hey|hi|hello|ok|okay|ஏய்|ஹே|ஹாய்|ஹலோ)\s+)?(?:maya|ravi|jarvis|மாயா|ரவி)(?:\b|[\s,:\-!.]|$)/i.test(
    String(raw || '').trim()
  );
}

/**
 * Detects whether the user spoke Tamil Unicode, Thanglish (code-switched romanized Tamil),
 * or English, and honors user preference when auto-detection is disabled.
 */
export function detectLanguage(
  text: string,
  preference: MayaLanguagePreference = 'auto',
  autoDetect = true,
  previousMode: MayaLanguageMode = 'en'
): LanguageDetectionResult {
  const clean = String(text || '').trim();
  const tamilMatches = clean.match(TAMIL_CHAR_RE) || [];
  const tamilChars = tamilMatches.length;

  const latinTokens = clean
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  let thanglishHits = 0;
  let englishHits = 0;
  for (const tok of latinTokens) {
    const base = tok.split('-')[0];
    if (THANGLISH_MARKERS.has(tok) || THANGLISH_MARKERS.has(base)) {
      thanglishHits += 1;
    } else if (ENGLISH_COMMON_WORDS.has(tok) || ENGLISH_COMMON_WORDS.has(base)) {
      englishHits += 1;
    }
    if (/-?(?:la|ku|kku|oda|ah)$/i.test(tok) && tok.length >= 4 && !/^(?:vanilla|cola|bella|formula|area|idea|extra)$/i.test(tok)) {
      if (tok.includes('-')) thanglishHits += 1;
    }
  }

  const hasSuffixHint = THANGLISH_SUFFIX_RE.test(clean);
  if (hasSuffixHint && thanglishHits === 0) {
    thanglishHits = 1;
  }

  const script: 'tamil' | 'latin' | 'mixed' =
    tamilChars > 0 && latinTokens.length > 0 ? 'mixed' : tamilChars > 0 ? 'tamil' : 'latin';

  let detected: MayaLanguageMode = previousMode;
  let confidence = 0.55;
  const mixed = (tamilChars > 0 && englishHits > 0) || (thanglishHits > 0 && englishHits > 0);

  if (tamilChars >= 2) {
    detected = 'ta';
    confidence = latinTokens.length > 0 && englishHits > 0 ? 0.85 : 0.96;
  } else if (thanglishHits >= 1) {
    detected = 'tanglish';
    confidence = Math.min(0.95, 0.72 + thanglishHits * 0.08);
  } else if (englishHits >= 1) {
    // Keep neutral short follow-ups like "four people" / "for 4" / "yes" in previous language if it was tanglish/ta
    const cleanFollowup = clean.replace(/[.!?]+$/g, '').trim();
    const isShortFollowup =
      latinTokens.length <= 4 &&
      /^(?:(?:for|make\s+it|around)\s+)?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|yes|yeah|ok|okay|sure|no|nope)(?:\s+(?:people|persons?|servings?|members?|guests?|per|perukku))?$/i.test(cleanFollowup);
    if (isShortFollowup && (previousMode === 'tanglish' || previousMode === 'ta')) {
      detected = previousMode;
      confidence = 0.65;
    } else {
      detected = 'en';
      confidence = Math.min(0.95, 0.7 + englishHits * 0.06);
    }
  } else {
    detected = preference !== 'auto' ? preference : previousMode;
    confidence = 0.45;
  }

  const effective: MayaLanguageMode =
    !autoDetect && preference !== 'auto'
      ? preference
      : preference !== 'auto' && confidence < 0.72
      ? preference
      : detected;

  return {
    detected,
    effective,
    mixed,
    confidence: Number(confidence.toFixed(2)),
    script,
    tamilChars,
    thanglishHits,
    englishHits,
  };
}

/**
 * Normalizes Tamil/Thanglish food item names into canonical Kitchen Mate English names
 * while preserving real English brand/product names verbatim.
 */
export function normalizeMultilingualItemName(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^(?:the|my|konjam|oru|some)\s+/i, '')
    .replace(/[-_](?:la|ku|kku|oda|ai|um)$/i, '')
    .trim();
  if (!cleaned) return '';

  const low = cleaned.toLowerCase();
  if (MULTILINGUAL_ITEM_MAP[low]) return MULTILINGUAL_ITEM_MAP[low];

  return cleaned
    .split(/\s+/)
    .map((w) => {
      const wLow = w.toLowerCase();
      if (MULTILINGUAL_ITEM_MAP[wLow]) return MULTILINGUAL_ITEM_MAP[wLow];
      if (MULTILINGUAL_ITEM_MAP[w]) return MULTILINGUAL_ITEM_MAP[w];
      // Preserve Tamil Unicode if unmapped
      if (/[\u0B80-\u0BFF]/.test(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(' ');
}

export function normalizeRecipeQuery(raw: string): string {
  let clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\b(?:recipe|recipes|eppadi|epdi|seirathu|seiyanum|seiyalam|samaikka|sollu|sollunga|kaattu|kaattunga|open|pannu|panna|please|enakku|enaku|oru|the|a|me|for|my)\b/gi, ' ')
    .replace(/(?:ரெசிபி|செய்முறை|சொல்லு|சொல்லுங்க|காட்டு|திற|எனக்கு|சமைக்க|எப்படி)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (RECIPE_ALIAS_MAP[clean]) return RECIPE_ALIAS_MAP[clean];
  for (const [alias, target] of Object.entries(RECIPE_ALIAS_MAP)) {
    if (clean.includes(alias)) {
      clean = clean.replace(alias, target);
    }
  }
  return clean.replace(/\s+/g, ' ').trim();
}

export function parseServingCount(raw: string): number | null {
  const s = String(raw || '').toLowerCase().replace(/[.!?]+$/g, '').trim();
  // Numeric match e.g. "4", "4 people", "4 per", "4 perukku", "for 4"
  const numMatch = s.match(/(?:^|\b(?:for|to|make\s+it|around)\s+)?(\d{1,2})\s*(?:people|persons?|servings?|members?|guests?|per|perukku|peruku|பேர்|பேருக்கு|நபர்)?\b/);
  if (numMatch) {
    const val = Number(numMatch[1]);
    if (Number.isFinite(val) && val >= 1 && val <= 40) return val;
  }

  for (const [word, num] of Object.entries(TAMIL_NUMBER_WORDS)) {
    if (num < 1) continue;
    const rx = /[\u0B80-\u0BFF]/.test(word) ? new RegExp(word) : new RegExp(`\\b${word}\\b`, 'i');
    if (rx.test(s)) return num;
  }
  return null;
}

/**
 * Picks a natural idiom-aware phrasing for the active language mode (never blind word translation).
 */
export function pickByLanguage(
  mode: MayaLanguageMode,
  variants: { en: string; tanglish: string; ta: string }
): string {
  if (mode === 'ta') return variants.ta;
  if (mode === 'tanglish') return variants.tanglish;
  return variants.en;
}

export function isColloquialRecipeAsk(text: string): boolean {
  const s = text.toLowerCase();
  return (
    /\brecipe\b|\bhow\s+to\s+(?:make|cook|prepare)\b|\bsamaikka\b|\bseiyanum\b|\bseirathu\b|ரெசிபி|செய்முறை|சமைக்க/i.test(s)
  );
}

/**
 * Extracts dish name from natural Tamil, Thanglish, or English recipe requests.
 * Examples:
 *  - "Maya, enakku chicken biryani recipe sollu." -> "chicken biryani"
 *  - "tomato rasam eppadi seiyanum" -> "tomato rasam"
 *  - "தக்காளி ரசம் ரெசிபி சொல்லு" -> "tomato rasam"
 *  - "how to make crispy golden dosa" -> "crispy golden dosa"
 */
export function extractRecipeRequestDish(rawText: string): string | null {
  const cleaned = stripWakeWord(rawText).replace(/[.!?]+$/g, '').trim();
  const patterns: RegExp[] = [
    /(?:enakku|enaku|ennakku)?\s*(?:oru\s+)?(.+?)\s+(?:recipe|recipes)\s*(?:sollu|sollunga|sollungo|kaattu|kaattunga|kudu|kudunga|venum|thevai|please|open|pannu)?$/i,
    /^(?:give\s+me|tell\s+me|show\s+me|find|search|get|share)\s+(?:the\s+|a\s+)?(.+?)\s+recipe$/i,
    /^recipe\s+(?:for|of)\s+(.+)$/i,
    /^how\s+to\s+(?:make|cook|prepare)\s+(.+)$/i,
    /^(.+?)\s+(?:eppadi|epdi)\s+(?:seiyanum|seirathu|seiyalam|samaikka|pannanum|pannuradhu|pannurathu)$/i,
    /^(.+?)\s+(?:ரெசிபி|செய்முறை)\s*(?:சொல்லு|சொல்லுங்க|காட்டு|வேணும்|குடு|கொடு)?$/,
    /^(.+?)\s+(?:எப்படி)\s+(?:செய்றது|செய்யணும்|சமைக்கணும்|செய்யலாம்)$/,
  ];

  for (const rx of patterns) {
    const m = cleaned.match(rx);
    if (m && m[1]) {
      const candidate = normalizeRecipeQuery(m[1]);
      if (candidate && candidate.length >= 2 && !/^(?:a|the|some|any|me|good|easy|quick|enna|what)$/i.test(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Formats a concise, authentic Indian culinary recipe guide scaled to N servings
 * when a dish isn't yet saved in the user's Kitchen Mate recipe catalog.
 * Always honestly labeled as a guided recipe (not pretending to open a saved DB page).
 */
export interface GuidedRecipeTemplate {
  key: string;
  displayName: string;
  aliases: string[];
  baseServings: number;
  cookMinutes: number;
  ingredients: Array<{ name: string; qty: number; unit: string; pantryKey?: string }>;
  stepsEn: string[];
  stepsTanglish: string[];
  stepsTa: string[];
}

export const GUIDED_INDIAN_RECIPES: GuidedRecipeTemplate[] = [
  {
    key: 'chicken_biryani',
    displayName: 'Chicken Biryani',
    aliases: ['chicken biryani', 'chicken briyani', 'kozhi biryani', 'koli biryani', 'சிக்கன் பிரியாணி'],
    baseServings: 4,
    cookMinutes: 45,
    ingredients: [
      { name: 'Chicken', qty: 600, unit: 'g', pantryKey: 'chicken' },
      { name: 'Basmati Rice', qty: 2, unit: 'cups', pantryKey: 'rice' },
      { name: 'Onions (sliced)', qty: 2, unit: 'medium', pantryKey: 'onion' },
      { name: 'Tomatoes', qty: 2, unit: 'medium', pantryKey: 'tomato' },
      { name: 'Curd', qty: 0.5, unit: 'cup', pantryKey: 'curd' },
      { name: 'Ginger-Garlic Paste', qty: 2, unit: 'tbsp', pantryKey: 'garlic' },
      { name: 'Biryani Masala & Whole Spices', qty: 2, unit: 'tsp' },
      { name: 'Mint & Coriander Leaves', qty: 1, unit: 'handful', pantryKey: 'coriander' },
      { name: 'Ghee & Oil', qty: 3, unit: 'tbsp', pantryKey: 'ghee' },
    ],
    stepsEn: [
      'Marinate the chicken with curd, ginger-garlic paste, turmeric, chilli powder, and salt for 20 minutes.',
      'Soak basmati rice for 20 minutes, then parboil to 70 percent cooked with whole spices and drain.',
      'Sauté sliced onions in ghee and oil until golden, add tomatoes and biryani masala, then cook the marinated chicken until tender.',
      'Layer rice, fried onions, mint, coriander, and a drizzle of ghee over the chicken.',
      'Cover tightly and dum cook on low flame for 12 to 15 minutes. Fluff gently and serve warm with raita!',
    ],
    stepsTanglish: [
      'Chicken-a curd, ginger-garlic paste, manjal, milagai thool, uppu pottu 20 minutes marinate pannunga.',
      'Basmati rice 20 minutes ooravechu, whole spices pottu 70 percent vendha odane vadichidunga.',
      'Ghee & oil-la sliced onions golden-ah vadhakki, tomatoes, biryani masala, marinated chicken serthu nalla cook pannunga.',
      'Mela rice, pudina, kothumalli, konjam ghee layer pannunga.',
      'Moodi vachu low flame-la 12 to 15 minutes dum vidunga. Raita kooda hot-ah serve pannunga!',
    ],
    stepsTa: [
      'கோழியை தயிர், இஞ்சி-பூண்டு விழுது, மஞ்சள், மிளகாய் தூள், உப்பு சேர்த்து 20 நிமிடம் ஊறவையுங்கள்.',
      'பாஸ்மதி அரிசியை 20 நிமிடம் ஊறவைத்து, முழு மசாலாவுடன் 70 சதவீதம் வேகவைத்து வடிகட்டுங்கள்.',
      'நெய் மற்றும் எண்ணெயில் வெங்காயம் பொன்னிறமாக வதக்கி, தக்காளி, பிரியாணி மசாலா, கோழி சேர்த்து வேகவையுங்கள்.',
      'அதன் மேல் சாதம், புதினா, கொத்தமல்லி மற்றும் சிறிது நெய் சேர்த்து அடுக்குங்கள்.',
      'மூடிவைத்து குறைந்த தீயில் 12 முதல் 15 நிமிடம் தம் போட்டு, ரைத்தாவுடன் சூடாக பரிமாறுங்கள்!',
    ],
  },
  {
    key: 'egg_fried_rice',
    displayName: 'Egg Fried Rice',
    aliases: ['egg fried rice', 'muttai sadam', 'முட்டை சாதம்', 'egg rice'],
    baseServings: 2,
    cookMinutes: 15,
    ingredients: [
      { name: 'Cooked Rice', qty: 2, unit: 'cups', pantryKey: 'rice' },
      { name: 'Eggs', qty: 3, unit: 'pcs', pantryKey: 'egg' },
      { name: 'Onion', qty: 1, unit: 'medium', pantryKey: 'onion' },
      { name: 'Carrots & Beans', qty: 0.75, unit: 'cup', pantryKey: 'carrot' },
      { name: 'Garlic (chopped)', qty: 4, unit: 'cloves', pantryKey: 'garlic' },
      { name: 'Soy Sauce & Pepper', qty: 1.5, unit: 'tsp' },
      { name: 'Oil', qty: 1.5, unit: 'tbsp', pantryKey: 'oil' },
    ],
    stepsEn: [
      'Heat oil in a wok on high flame and scramble the eggs with a pinch of salt and pepper; set aside.',
      'Sauté garlic, onions, and finely chopped carrots and beans for 2 to 3 minutes until crisp-tender.',
      'Toss in cooled cooked rice, soy sauce, and pepper on high heat for 2 minutes.',
      'Fold the scrambled eggs back in, mix well, and serve hot!',
    ],
    stepsTanglish: [
      'Wok-la oil soodaaki, eggs-a konjam uppu, milagu pottu scramble pannitu thaniya eduthu vaiyunga.',
      'Garlic, onions, chopped carrots & beans pottu 2 to 3 minutes high flame-la toss pannunga.',
      'Cooked rice, soy sauce, pepper serthu 2 minutes nalla stir-fry pannunga.',
      'Scrambled eggs mix panni hot-ah serve pannunga!',
    ],
    stepsTa: [
      'கடாயில் எண்ணெய் சூடாக்கி, முட்டையை உப்பு, மிளகு சேர்த்து பொரித்து தனியாக வைக்கவும்.',
      'பூண்டு, வெங்காயம், கேரட் மற்றும் பீன்ஸை 2 முதல் 3 நிமிடம் அதிக தீயில் வதக்கவும்.',
      'வடித்த சாதம், சோயா சாஸ், மிளகு தூள் சேர்த்து 2 நிமிடம் நன்கு கிளறவும்.',
      'முட்டையை சேர்த்து கலந்து சூடாக பரிமாறவும்!',
    ],
  },
  {
    key: 'pongal',
    displayName: 'Ven Pongal',
    aliases: ['ven pongal', 'pongal', 'பொங்கல்', 'வெண் பொங்கல்'],
    baseServings: 4,
    cookMinutes: 25,
    ingredients: [
      { name: 'Raw Rice', qty: 1, unit: 'cup', pantryKey: 'rice' },
      { name: 'Moong Dal', qty: 0.5, unit: 'cup', pantryKey: 'dal' },
      { name: 'Ghee', qty: 3, unit: 'tbsp', pantryKey: 'ghee' },
      { name: 'Black Pepper & Cumin', qty: 1, unit: 'tsp each' },
      { name: 'Ginger (grated)', qty: 1, unit: 'tsp', pantryKey: 'ginger' },
      { name: 'Curry Leaves & Cashews', qty: 1, unit: 'handful' },
    ],
    stepsEn: [
      'Dry roast moong dal until aromatic, wash with rice, and pressure cook with 4.5 cups water and salt for 4 whistles.',
      'Mash lightly while hot for a creamy consistency.',
      'Temper black pepper, cumin, ginger, cashews, and curry leaves in warm ghee.',
      'Pour sizzling tadka over the pongal, stir well, and serve with coconut chutney!',
    ],
    stepsTanglish: [
      'Moong dal-a light-ah dry roast pannitu, rice kooda wash panni 4.5 cups water-la 4 whistles cook pannunga.',
      'Hot-ah irukum pothe nalla mash pannunga.',
      'Ghee-la milagu, jeeragam, inji, munthiri, karuveppilai thalichu oothunga.',
      'Nalla mix panni coconut chutney kooda serve pannunga!',
    ],
    stepsTa: [
      'பாசிப்பருப்பை லேசாக வறுத்து, அரிசியுடன் சேர்த்து 4.5 கப் தண்ணீர் மற்றும் உப்புடன் 4 விசில் வேகவைக்கவும்.',
      'சூடாக இருக்கும்போதே நன்கு மசிக்கவும்.',
      'நெய்யில் மிளகு, சீரகம், இஞ்சி, முந்திரி, கருவேப்பிலை தாளித்து ஊற்றவும்.',
      'நன்கு கலந்து தேங்காய் சட்னியுடன் பரிமாறவும்!',
    ],
  },
];

export function findGuidedRecipe(rawDish: string): GuidedRecipeTemplate | null {
  const rawLow = String(rawDish || '').trim().toLowerCase();
  if (!rawLow) return null;
  const byKey = GUIDED_INDIAN_RECIPES.find((g) => g.key.toLowerCase() === rawLow);
  if (byKey) return byKey;
  const needle = normalizeRecipeQuery(rawLow.replace(/_/g, ' ')).toLowerCase();
  if (!needle) return null;
  return (
    GUIDED_INDIAN_RECIPES.find((g) => g.aliases.some((a) => a.toLowerCase() === needle || needle.includes(a.toLowerCase()))) ||
    null
  );
}

export function scaleGuidedIngredientQty(qty: number, factor: number): string {
  const scaled = qty * factor;
  if (Number.isInteger(scaled)) return String(scaled);
  return String(Number(scaled.toFixed(1)));
}
