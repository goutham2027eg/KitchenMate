const STRONG_TANGLISH_MARKERS = [
  'enna', 'evlo', 'eppo', 'irukku', 'irukka', 'pannu', 'panna', 'pannunga',
  'podu', 'kaatu', 'kaattu', 'sollu', 'vendaam', 'venam', 'aagura', 'aaguthu',
  'kedaikum', 'samayal', 'nalaiku', 'innaiku', 'thirumba', 'pesatha',
  'thakkali', 'vengayam', 'paal', 'arisi', 'nyabagam',
];

const CONTEXT_TANGLISH_MARKERS = ['en', 'la', 'sari', 'aam', 'thaa', 'vaangu'];

export function detectSpokenLanguage(text: string, fallback = 'en'): 'en' | 'ta' {
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 0x0b80 && code <= 0x0bff) return 'ta';
  }
  const lower = text.toLowerCase();
  const strongHits = STRONG_TANGLISH_MARKERS.filter((m) => new RegExp(`\\b${m}\\b`, 'i').test(lower));
  if (strongHits.length >= 1) return 'ta';
  const contextHits = CONTEXT_TANGLISH_MARKERS.filter((m) => new RegExp(`\\b${m}\\b`, 'i').test(lower));
  if (contextHits.length >= 2) return 'ta';
  return fallback === 'ta' ? 'ta' : 'en';
}

export type HighLevelIntent =
  | 'STOP_MAYA'
  | 'SECURITY_BLOCKED'
  | 'WORKFLOW_FRIDGE_RESCUE'
  | 'WORKFLOW_WEEKLY_SHOPPING'
  | 'WORKFLOW_BUDGET_FORECAST'
  | 'BATCH_DELETE_EXPIRED'
  | 'MEMORY_SAVE'
  | 'MEMORY_LIST'
  | 'STANDARD';

export function classifySpecialIntent(cleanText: string): HighLevelIntent {
  const lower = cleanText.toLowerCase().trim();

  if (
    ['stop maya', 'maya stop', 'quiet maya', 'நிறுத்து மாயா', 'மாயா நிறுத்து'].some(
      (p) => lower === p || lower.includes(p)
    )
  ) {
    return 'STOP_MAYA';
  }

  // Batch delete expired confirmation gate
  if (
    /\b(?:delete|remove|clear|discard)\s+(?:all\s+)?expired\s+(?:products?|items?|stock|food)\b/i.test(lower)
  ) {
    return 'BATCH_DELETE_EXPIRED';
  }

  // Multi-step fridge inspection -> expiring -> recipes workflow
  if (
    /\b(?:check\s+(?:my\s+)?(?:fridge|pantry|kitchen)|find\s+items?\s+expiring).*(?:prepare|suggest|make|find|cook).*(?:recipes?|meals?|dishes?)\b/i.test(
      lower
    ) ||
    /\b(?:run|start)\s+(?:the\s+)?fridge\s+rescue\s+workflow\b/i.test(lower)
  ) {
    return 'WORKFLOW_FRIDGE_RESCUE';
  }

  // Multi-step weekly shopping prep workflow
  if (
    /\b(?:prepare|plan|build)\s+(?:my\s+)?weekly\s+(?:shopping|groceries|grocery\s+list)\b/i.test(lower) ||
    /\brun\s+weekly\s+shopping\s+workflow\b/i.test(lower)
  ) {
    return 'WORKFLOW_WEEKLY_SHOPPING';
  }

  // Budget + spending forecast workflow
  if (
    /\b(?:budget|spending)\s+(?:analysis|forecast|report|workflow)\b|\banalyze\s+my\s+grocery\s+budget\b/i.test(lower)
  ) {
    return 'WORKFLOW_BUDGET_FORECAST';
  }

  // Personal memory commands
  if (/\b(?:remember\s+(?:that\s+)?|save\s+preference\b|note\s+that\s+i\s+prefer)/i.test(lower)) {
    return 'MEMORY_SAVE';
  }
  if (/\b(?:what\s+do\s+you\s+remember|show\s+(?:my\s+)?(?:ai\s+)?memor(?:y|ies)|my\s+stored\s+preferences)\b/i.test(lower)) {
    return 'MEMORY_LIST';
  }

  return 'STANDARD';
}
