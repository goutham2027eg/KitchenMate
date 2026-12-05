/**
 * Smart food name normalization, plural handling (including ASR split plurals like "tomato s"),
 * category synonym mapping, and typo-tolerant fuzzy pantry matching.
 */

const KEEP_PLURAL = new Set([
  'oats',
  'chips',
  'greens',
  'peas',
  'beans',
  'lentils',
  'spices',
  'herbs',
  'noodles',
  'cornflakes',
  'flakes',
  'fries',
  'grits',
  'hummus',
  'couscous',
  'molasses',
  'citrus',
  'asparagus',
]);

const CATEGORY_SYNONYMS: Record<string, string> = {
  dairy: 'Dairy',
  produce: 'Produce',
  vegetable: 'Produce',
  vegetables: 'Produce',
  veggie: 'Produce',
  veggies: 'Produce',
  fruit: 'Produce',
  fruits: 'Produce',
  bakery: 'Bakery',
  baked: 'Bakery',
  beverage: 'Beverages',
  beverages: 'Beverages',
  drink: 'Beverages',
  drinks: 'Beverages',
  snack: 'Snacks',
  snacks: 'Snacks',
  spice: 'Spices',
  spices: 'Spices',
  pantry: 'Pantry',
  staple: 'Pantry',
  staples: 'Pantry',
  grain: 'Pantry',
  grains: 'Pantry',
  grocery: 'Pantry',
  groceries: 'Pantry',
};

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'my', 'our', 'your', 'in', 'on', 'at', 'of', 'for', 'to', 'from', 'with',
  'is', 'are', 'was', 'were', 'be', 'do', 'does', 'did', 'have', 'has', 'had', 'got', 'there',
  'how', 'many', 'much', 'left', 'remaining', 'stock', 'available', 'currently', 'right', 'now',
  'kitchen', 'pantry', 'fridge', 'refrigerator', 'inventory', 'home', 'any', 'some', 'all',
  'please', 'tell', 'me', 'check', 'show', 'list', 'find', 'get', 'about', 'count', 'total',
  'number', 'quantity', 'qty', 'amount', 'i', 'we', 'you', 'still', 'fresh', 'good',
]);

export function singularizeWord(word: string): string {
  const w = String(word || '').toLowerCase().trim();
  if (!w || w.length <= 2 || KEEP_PLURAL.has(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith('oes') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('ves') && w.length > 4) return `${w.slice(0, -3)}f`;
  if (/(?:ch|sh|x|ss|z)es$/.test(w) && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && w.length > 3) {
    return w.slice(0, -1);
  }
  return w;
}

/**
 * Cleans speech-to-text / typo artifacts like "tomato s", "potato es", "onion's",
 * and returns a normalized lowercase string with singularized food tokens.
 */
export function normalizeFoodText(raw: string): string {
  let s = String(raw || '')
    .toLowerCase()
    .replace(/['’]s\b/g, 's')
    .replace(/[^a-z0-9\u0B80-\u0BFF\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Rejoin detached plural suffixes from voice/typing (e.g. "tomato s" -> "tomatos", "potato es" -> "potatoes")
  s = s.replace(/\b([a-z]{3,})\s+(?:s|es)\b/g, '$1s');

  return s
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => singularizeWord(tok))
    .join(' ');
}

export function extractFoodQueryTokens(raw: string): string[] {
  const norm = normalizeFoodText(raw);
  return norm
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

export function resolveCategorySynonym(raw: string): string | null {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .trim();
  if (!cleaned) return null;
  if (CATEGORY_SYNONYMS[cleaned]) return CATEGORY_SYNONYMS[cleaned];
  const tokens = cleaned.split(/\s+/);
  for (const t of tokens) {
    if (CATEGORY_SYNONYMS[t]) return CATEGORY_SYNONYMS[t];
  }
  return null;
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const m = a.length;
  const n = b.length;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function tokenMatches(qTok: string, targetTok: string): number {
  if (qTok === targetTok) return 1.0;
  if (qTok.length >= 3 && targetTok.startsWith(qTok)) return 0.9;
  if (targetTok.length >= 3 && qTok.startsWith(targetTok)) return 0.85;
  if (qTok.length >= 4 && targetTok.includes(qTok)) return 0.8;
  const maxDist = qTok.length >= 7 ? 2 : qTok.length >= 4 ? 1 : 0;
  if (maxDist > 0 && Math.abs(qTok.length - targetTok.length) <= maxDist) {
    const dist = levenshteinDistance(qTok, targetTok);
    if (dist <= maxDist) return dist === 1 ? 0.78 : 0.68;
  }
  return 0;
}

/**
 * Matches items by normalized name, brand, or category using exact, stem, substring,
 * and typo-tolerant fuzzy scoring. Returns items sorted by descending relevance.
 */
export function findMatchingPantryItems<
  T extends { name?: string; brand?: string | null; category?: string | null }
>(items: T[], rawQuery: string): T[] {
  const qNorm = normalizeFoodText(rawQuery);
  const qTokens = extractFoodQueryTokens(rawQuery);
  if (!qNorm && qTokens.length === 0) return [];

  const scored: Array<{ item: T; score: number }> = [];

  for (const item of items) {
    const nameNorm = normalizeFoodText(item.name || '');
    const brandNorm = normalizeFoodText(item.brand || '');
    const fullNorm = `${nameNorm} ${brandNorm}`.trim();
    const targetTokens = fullNorm.split(/\s+/).filter(Boolean);

    let score = 0;
    if (qNorm && nameNorm === qNorm) {
      score = 1.0;
    } else if (qNorm && qNorm.length >= 3 && (nameNorm.includes(qNorm) || fullNorm.includes(qNorm))) {
      score = 0.92;
    } else if (qTokens.length > 0 && targetTokens.length > 0) {
      let matched = 0;
      let sum = 0;
      for (const qt of qTokens) {
        let best = 0;
        for (const tt of targetTokens) {
          const s = tokenMatches(qt, tt);
          if (s > best) best = s;
        }
        if (best > 0) {
          matched += 1;
          sum += best;
        }
      }
      if (matched === qTokens.length) {
        score = sum / qTokens.length;
      } else if (qTokens.length >= 2 && matched >= Math.ceil(qTokens.length * 0.6)) {
        score = (sum / qTokens.length) * 0.85;
      }
    }

    if (score >= 0.65) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.item);
}
