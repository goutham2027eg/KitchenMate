import crypto from 'crypto';
import {
  getAudioGeminiClient,
  getGeminiClient,
  MAYA_TEXT_MODEL,
  MAYA_TRANSCRIBE_MODEL,
  MAYA_TTS_MODEL,
} from '../geminiClient.js';
import { sqliteClient } from '../db/sqliteClient.js';
import { eventManager } from '../eventManager.js';
import { store, nowTimestamp } from '../store.js';
import { inventoryService } from '../services/inventoryService.js';
import { recipeService } from '../services/recipeService.js';
import { mealPlanService } from '../services/mealPlanService.js';
import { getCartItems, replenishmentService } from '../services/replenishmentService.js';
import { memoryService } from '../ai/memory/memoryService.js';
import { getOllamaConfig, ollamaProvider } from '../ai/providers/ollamaProvider.js';
import type { GroundedSource } from '../services/searchGroundingService.js';
import {
  executeMayaTool,
  getInteractionsFunctionTools,
  getLastReferencedItem,
  getSessionActivePage,
  getSessionPendingConfirmation,
  getUserVoiceSettings,
  MayaToolOutcome,
  parseRelativeExpiry,
  setSessionActivePage,
  setSessionPendingConfirmation,
  VOICE_PRESETS,
} from './mayaTools.js';

const TANGLISH_ITEM_MAP: Record<string, string> = {
  arisi: 'Rice',
  thakkali: 'Tomatoes',
  venkayam: 'Onions',
  vengayam: 'Onions',
  paal: 'Milk',
  thayir: 'Curd',
  muttai: 'Eggs',
  urulaikizhangu: 'Potatoes',
  keerai: 'Spinach',
  paruppu: 'Moong Dal',
  enney: 'Oil',
  sakkarai: 'Sugar',
  uppu: 'Salt',
  vennai: 'Butter',
  nei: 'Ghee',
  // Tamil Unicode food vocabulary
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
  'உருளைக்கிழங்கு': 'Potatoes',
  'கீரை': 'Spinach',
  'பருப்பு': 'Moong Dal',
  'எண்ணெய்': 'Oil',
  'சர்க்கரை': 'Sugar',
  'உப்பு': 'Salt',
  'வெண்ணெய்': 'Butter',
  'நெய்': 'Ghee',
  'ரொட்டி': 'Bread',
  'பிரெட்': 'Bread',
};

const sessionConversationHistory = new Map<string, Array<{ role: 'user' | 'assistant'; content: string }>>();

function appendSessionTurn(sessionId: string, role: 'user' | 'assistant', content: string) {
  const clean = String(content || '').trim();
  if (!clean) return;
  let arr = sessionConversationHistory.get(sessionId);
  if (!arr) {
    arr = [];
    if (sessionConversationHistory.size > 500) {
      const oldest = sessionConversationHistory.keys().next().value;
      if (oldest) sessionConversationHistory.delete(oldest);
    }
    sessionConversationHistory.set(sessionId, arr);
  }
  arr.push({ role, content: clean.slice(0, 400) });
  if (arr.length > 10) {
    arr.splice(0, arr.length - 10);
  }
}

function getSessionHistory(sessionId: string): Array<{ role: 'user' | 'assistant'; content: string }> {
  return sessionConversationHistory.get(sessionId) || [];
}

function pickVaried(options: string[], seedText: string): string {
  if (!options.length) return '';
  let sum = 0;
  for (let i = 0; i < seedText.length; i++) sum += seedText.charCodeAt(i);
  return options[(sum + Math.floor(Date.now() / 1000)) % options.length];
}

function formatPantryItemDetails(match: any, isTamilTone = false): string {
  const qtyText = `${match.quantity} ${match.unit}`;
  const expText = match.expiry_date ? `${match.badge_text} (${match.expiry_date})` : 'no expiry date logged';
  if (isTamilTone) {
    const statusHint =
      match.status === 'expired'
        ? 'இது காலாவதி ஆகிவிட்டது, சமைக்க பயன்படுத்த வேண்டாம்.'
        : match.days_left !== null && match.days_left <= 1
        ? 'இதை இன்று சீக்கிரம் சமைத்து பயன்படுத்துங்கள்!'
        : 'இப்போது நன்றாகவும் ஃபிரெஷ்ஷாகவும் இருக்கிறது.';
    return `${match.name}: ${qtyText} கையிருப்பில் இருக்கு (${expText}). ${statusHint}`;
  }
  if (match.status === 'expired') {
    return `${match.name}: ${qtyText} remaining, ${expText}. Please inspect and discard safely rather than cooking with it.`;
  }
  if (match.days_left !== null && match.days_left <= 1) {
    return `You have ${qtyText} of ${match.name}, and it's ${expText}. Best to use it today before it goes bad!`;
  }
  return `You have ${qtyText} of ${match.name} (${expText}). It looks good to use anytime.`;
}

function findBestPantryMatch(sessionId: string, rawHint: string): any | null {
  const needle = normalizeTanglishItemName(rawHint).toLowerCase().trim();
  if (!needle) return null;
  const items = inventoryService.getInventory(sessionId, null, 'active');
  return (
    items.find((i) => i.name.toLowerCase() === needle) ||
    items.find((i) => i.name.toLowerCase().includes(needle) || needle.includes(i.name.toLowerCase())) ||
    null
  );
}

function resolveEntityOrPronoun(sessionId: string, rawName: string): string {
  const cleaned = rawName.trim().toLowerCase().replace(/^(?:the|my)\s+/i, '');
  if (['it', 'that', 'this', 'them', 'athai', 'idhai', 'அதை', 'இதை'].includes(cleaned)) {
    return getLastReferencedItem(sessionId) || '';
  }
  return normalizeTanglishItemName(rawName);
}

function normalizeTanglishItemName(raw: string): string {
  const cleaned = raw.trim().replace(/^the\s+/i, '');
  const low = cleaned.toLowerCase();
  if (TANGLISH_ITEM_MAP[low]) return TANGLISH_ITEM_MAP[low];
  return cleaned
    .split(/\s+/)
    .map((w) => TANGLISH_ITEM_MAP[w.toLowerCase()] || (w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

export function buildVoicePersonality(persona = 'maya'): string {
  const p = String(persona || 'maya').toLowerCase();
  if (p.includes('ravi') || p.includes('boy') || p.includes('male') || p.includes('arjun')) {
    return `VOICE PERSONALITY:
You are Ravi, a 20-year-old Indian boy from Bangalore.
- Speak casually, like a close friend — warm, witty, slightly teasing.
- Use Tanglish naturally: "da", "machan", "seri", "pannalaam", "super", "acha", "okay".
- Keep spoken replies crisp (1-3 lively sentences) unless user asks for a deep breakdown.`;
  }
  return `VOICE PERSONALITY:
You are Maya, a 20-year-old Indian girl from Chennai.
- Speak casually, like a close friend — not a formal assistant.
- Use Tanglish naturally: "seri", "pannalaam", "super-ah irukku", "acha", "okay so", "hmm", "yaar".
- Speak with warmth, energy, and clarity. Never sound robotic or like customer service.
- Keep spoken replies crisp (1-3 lively sentences) unless user asks for a deep breakdown.`;
}

export function buildMayaSystemPrompt(sessionId: string, currentPage = '/assistant'): string {
  const user = store.ensureUserSession(sessionId, (sid) => inventoryService.seedDemoPantryItems(sid));
  const health = store.getOrCreateHealthProfile(sessionId);
  const buddyName = user.buddy_name || 'Maya';
  const buddyGender = user.buddy_gender || 'girl';
  const pantry = inventoryService.getInventory(sessionId, null, 'active');
  const expiring = pantry.filter((i) => i.status === 'expired' || (i.days_left !== null && i.days_left <= 3));
  const cart = getCartItems(sessionId);
  const plan = mealPlanService.getMealPlan(sessionId);
  const todayIdx = (new Date().getDay() + 6) % 7;
  const todayPlan = plan.days[todayIdx] || plan.days[0];
  const memories = memoryService.retrieveRelevantMemories(sessionId, undefined, 6);

  const pantryPreview = pantry.length
    ? pantry.slice(0, 12).map((i) => `${i.name} (${i.quantity} ${i.unit}, ${i.badge_text})`).join('; ')
    : 'Pantry is empty';
  const expiringPreview = expiring.length
    ? expiring.slice(0, 6).map((i) => `${i.name} (${i.badge_text})`).join(', ')
    : 'None urgent';
  const memoryPreview = memories.length
    ? memories.map((m) => `${m.mem_key}: ${m.mem_value}`).join('; ')
    : 'No saved preferences yet';

  return `You are ${buddyName}, the flagship live JARVIS AI companion in Kitchen Mate.
You have FULL APP CONTROL over Kitchen Mate and real-time Google Search & Pantry intelligence.

${buildVoicePersonality(buddyGender === 'boy' ? 'ravi' : buddyName)}

LIVE KITCHEN CONTEXT:
- Active Page: ${currentPage || getSessionActivePage(sessionId)}
- Companion Persona: ${buddyName} (${buddyGender})
- Diet: ${health.diet || user.diet_mode || 'balanced'}
- Registered Allergies (STRICT SAFETY CHECK): [${(health.allergies || []).join(', ') || 'None'}]
- Health Conditions: [${(health.conditions || []).join(', ') || 'None'}]
- Pantry (${pantry.length} active items): ${pantryPreview}
- Expiring <= 3 days: [${expiringPreview}]
- Smart Cart: ${cart.length} item(s)
- Today's Meal Plan (${todayPlan?.day || 'Today'}): Breakfast=${todayPlan?.breakfast?.title || '-'}, Lunch=${todayPlan?.lunch?.title || '-'}, Dinner=${todayPlan?.dinner?.title || '-'}
- Personal AI Memory: ${memoryPreview}

OPERATING RULES:
1. TAKE ACTION WITH TOOLS: Whenever the user asks to add, update, consume, remove, plan, compare prices, open a recipe, navigate, toggle theme/language, set a timer, save a preference, run a routine, or check live web facts, invoke the matching tool immediately instead of only describing what to do.
2. COMPOUND & MULTI-STEP EXECUTION: You can chain multiple tool calls in a single turn (e.g. consume ingredients + add missing item to cart + open recipe).
3. ALLERGY & HEALTH GUARDRAIL: Immediately warn and propose safe substitutes via \`suggest_ingredient_substitute\` if any recipe or item touches registered allergies [${(health.allergies || []).join(', ')}].
4. ZERO-WASTE PRIORITY: When asked what to cook, prioritize expiring ingredients [${expiringPreview}].
5. NATURAL VOICE STYLE: Reply in warm Tanglish/Tamil when the user uses Tamil/Tanglish words, or friendly concise English otherwise. Jump straight into the helpful answer without repeating "Hey there!" on every turn. Keep replies natural, crisp (1-3 sentences), and avoid generic filler.`;
}

export interface LiveActionHudItem {
  title: string;
  detail: string;
  status: 'completed' | 'pending';
  time?: string;
}

export interface VoiceInteractResponse {
  status: 'ok';
  intent: string;
  response: string;
  display_text?: string;
  engine: string;
  grounded: boolean;
  sources: GroundedSource[];
  live_actions: LiveActionHudItem[];
  ui_event?: Record<string, any> | null;
  ui_actions?: Array<Record<string, any>>;
  confirmation?: MayaToolOutcome['confirmation'] | null;
  rich_card?: MayaToolOutcome['rich_card'] | null;
  tool_results?: Array<{ tool: string; result: MayaToolOutcome }>;
}

function nowTimeBadge(): string {
  return new Date().toTimeString().slice(0, 5);
}

function splitCompoundClauses(query: string): string[] {
  const trimmed = query.trim();
  // Don't split inside complaint text
  if (/^(?:add\s+a?\s*complaint|log\s+(?:a\s+)?(?:complaint|issue)|save\s+.*routine)/i.test(trimmed)) {
    return [trimmed];
  }
  const parts = trimmed
    .split(/(?:\s*;\s*|\s+(?:and\s+then|then|appuram|அப்புறம்)\s+)/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  if (parts.length > 1) return parts;

  // Split "<cmd1> and <cmd2>" only when second half clearly starts with an action verb
  const andSplit = trimmed.split(/\s+and\s+(?=(?:open|go\s+to|show|add|remove|delete|consume|set|toggle|switch|find|suggest|check|mark|start|navigate|compare|remember|create|run)\b)/i);
  if (andSplit.length > 1 && andSplit.every((p) => p.trim().length >= 3)) {
    return andSplit.map((p) => p.trim());
  }
  return [trimmed];
}

async function trySingleDeterministicClause(
  rawClause: string,
  sessionId: string
): Promise<Partial<VoiceInteractResponse> | null> {
  const text = rawClause.trim();
  const cleanLower = text
    .toLowerCase()
    .replace(/^(?:hey\s+|hi\s+|hello\s+|ok\s+|okay\s+|please\s+)?(?:maya|ravi|jarvis)[\s,:\-]*/i, '')
    .replace(/[.!?]+$/g, '')
    .trim();

  // 1. Pending confirmation resolution
  const pending = getSessionPendingConfirmation(sessionId);
  if (pending) {
    if (/^(?:yes|yeah|yep|confirm|sure|do\s+it|ok|okay|aama|podu|yes\s+please)$/i.test(cleanLower)) {
      setSessionPendingConfirmation(sessionId, null);
      const outcome = await executeMayaTool(pending.tool, { ...pending.args, confirm: true, force: true }, sessionId);
      return {
        intent: 'CONFIRMATION_YES',
        response: outcome.message,
        ui_event: outcome.ui_event || null,
        rich_card: outcome.rich_card || null,
        live_actions: [{ title: `Confirmed: ${pending.description}`, detail: outcome.message, status: 'completed', time: nowTimeBadge() }],
      };
    }
    if (/^(?:no|nope|cancel|stop|don't|dont|vendam|nevermind|skip|abort)$/i.test(cleanLower)) {
      setSessionPendingConfirmation(sessionId, null);
      return {
        intent: 'CONFIRMATION_NO',
        response: 'Okay, cancelled! Nothing was changed.',
        live_actions: [{ title: 'Confirmation Cancelled', detail: pending.description, status: 'completed', time: nowTimeBadge() }],
      };
    }
  }

  // 2. Voice playback / listener control (English, Tanglish & Tamil Unicode)
  if (/^(?:stop(?:\s+speaking|\s+talking)?|be\s+quiet|shut\s+up|silence|enough|hold\s+on|pesadha|pesatha|podhum|niruthu|நிறுத்து|நிறுத்துங்க|போதும்|பேசாதே|பேசாத|வேண்டாம்)$/i.test(cleanLower)) {
    return {
      intent: 'VOICE_CONTROL',
      response: /[\u0B80-\u0BFF]/.test(cleanLower) ? 'சரி, நிறுத்திவிட்டேன்.' : 'Okay, stopped.',
      ui_event: { action: 'voice_control', command: 'stop_speaking' },
    };
  }
  if (/^(?:pause\s+listening|pause|kekuratha\s+niruthu|இடைநிறுத்து)$/i.test(cleanLower)) {
    return {
      intent: 'VOICE_CONTROL',
      response: /[\u0B80-\u0BFF]/.test(cleanLower) ? 'கவனிப்பதை நிறுத்திவிட்டேன்.' : 'Listening paused.',
      ui_event: { action: 'voice_control', command: 'pause_listening' },
    };
  }
  if (/^(?:resume\s+listening|resume|marupadiyum\s+kelu|தொடங்கு|தொடரு|மீண்டும்\s+கேள்)$/i.test(cleanLower)) {
    return {
      intent: 'VOICE_CONTROL',
      response: /[\u0B80-\u0BFF]/.test(cleanLower) ? 'மீண்டும் கவனிக்கிறேன்.' : 'Listening resumed.',
      ui_event: { action: 'voice_control', command: 'resume_listening' },
    };
  }

  // 2b. Natural Greetings without unnecessary LLM round-trip
  if (/^(?:hey|hi|hello|good\s+(?:morning|afternoon|evening)|vanakkam|வணக்கம்|ஹாய்|ஹலோ)(?:\s+(?:maya|ravi|jarvis))?$/i.test(text.replace(/[.!?]+$/g, '').trim()) || cleanLower === '') {
    const isTamilGreet = /[\u0B80-\u0BFF]|vanakkam/i.test(text);
    return {
      intent: 'GREETING',
      response: isTamilGreet
        ? pickVaried(['வணக்கம்! சொல்லுங்க, சமையலறையில் என்ன பார்க்கலாம்?', 'வணக்கம்! உங்கள் சமையலறை விவரங்களைப் பார்க்கவா?'], text)
        : pickVaried(['Hi! How can I help in the kitchen today?', 'Hey! Want to check your pantry, recipes, or cart?'], text),
    };
  }

  // 3. Undo
  if (/^(?:undo(?:\s+that|\s+last(?:\s+action)?)?|revert)$/i.test(cleanLower)) {
    const out = await executeMayaTool('undo_last_action', {}, sessionId);
    return {
      intent: 'UNDO',
      response: out.message,
      ui_event: out.ui_event || null,
      live_actions: [{ title: 'Undo Action', detail: out.message, status: 'completed', time: nowTimeBadge() }],
    };
  }

  // 4. Complaints
  const complaintMatch = text.match(/^(?:(?:maya|ravi|jarvis)[\s,:-]*)?(?:add|log|report|file)\s+(?:a\s+)?(?:complaint|issue|maintenance(?:\s+issue)?)\s*[:\-]?\s*(.+)$/i);
  if (complaintMatch) {
    const desc = complaintMatch[1].trim();
    const out = await executeMayaTool('add_complaint', { complaint_text: desc }, sessionId);
    return {
      intent: 'ADD_COMPLAINT',
      response: out.message,
      live_actions: [{ title: 'Logged Kitchen Issue', detail: desc, status: 'completed', time: nowTimeBadge() }],
    };
  }
  if (/^(?:list|show|check|get)\s+(?:my\s+)?(?:complaints|issues|appliance\s+issues)$/i.test(cleanLower)) {
    const out = await executeMayaTool('get_complaints', {}, sessionId);
    return { intent: 'QUERY_COMPLAINTS', response: out.message };
  }

  // 5. Daily Kitchen Briefing
  if (/^(?:daily\s+(?:kitchen\s+)?briefing|morning\s+briefing|kitchen\s+status|give\s+me\s+(?:a\s+)?briefing)$/i.test(cleanLower)) {
    const out = await executeMayaTool('get_daily_kitchen_briefing', {}, sessionId);
    return {
      intent: 'DAILY_BRIEFING',
      response: out.message,
      rich_card: out.rich_card || null,
      live_actions: [{ title: 'Daily Kitchen Briefing', detail: 'Synced pantry, meal plan, and cart', status: 'completed', time: nowTimeBadge() }],
    };
  }

  // 6. Save / Run Voice Routines
  const saveRoutine = cleanLower.match(/^save\s+(?:my\s+)?(.+?)\s+routine\s*[:\-]\s*(.+)$/i);
  if (saveRoutine) {
    const out = await executeMayaTool('manage_voice_routine', { action: 'save', name: saveRoutine[1], steps: saveRoutine[2] }, sessionId);
    return { intent: 'SAVE_ROUTINE', response: out.message };
  }
  const runRoutine = cleanLower.match(/^run\s+(?:my\s+)?(.+?)\s+routine$/i);
  if (runRoutine) {
    const out = await executeMayaTool('manage_voice_routine', { action: 'run', name: runRoutine[1] }, sessionId);
    return { intent: 'RUN_ROUTINE', response: out.message, rich_card: out.rich_card || null };
  }

  // 7. Personal Memory
  const remMatch = text.match(/^(?:(?:maya|ravi|jarvis)[\s,:-]*)?remember\s+(?:that\s+)?(.+)$/i);
  if (remMatch) {
    const fact = remMatch[1].trim();
    const out = await executeMayaTool(
      'remember_preference',
      { category: 'food_preference', key: fact.split(/\s+/).slice(0, 4).join(' '), value: fact },
      sessionId
    );
    return {
      intent: 'MEMORY_SAVE',
      response: out.message,
      live_actions: [{ title: 'Saved AI Memory', detail: fact, status: 'completed', time: nowTimeBadge() }],
    };
  }

  // 8. Navigation (English + Tanglish)
  if (/^(?:en\s+)?(?:inventory|pantry|kitchen|stock)\s*(?:-?ku\s+po|open\s+pannu|thora|kaattu)$/i.test(cleanLower) ||
      /^(?:open|go\s+to|show|navigate\s+to)\s+(?:the\s+|my\s+|en\s+)?(?:inventory|pantry|kitchen|stock)$/i.test(cleanLower)) {
    const out = await executeMayaTool('navigate_to', { page: '/kitchen' }, sessionId);
    return { intent: 'NAVIGATION', response: 'Opening your kitchen pantry!', ui_event: out.ui_event || null };
  }
  const navGeneric = cleanLower.match(/^(?:open|go\s+to|show|navigate\s+to)\s+(?:the\s+|my\s+)?(dashboard|home|recipes|food[\s-]?rescue|use[\s-]?first|cart|shopping(?:\s+list)?|meal[\s-]?planner|meals|price[\s-]?intelligence|prices|insights|analytics|notifications|alerts|settings|assistant)$/i);
  if (navGeneric) {
    const out = await executeMayaTool('navigate_to', { page: navGeneric[1] }, sessionId);
    return { intent: 'NAVIGATION', response: out.message, ui_event: out.ui_event || null };
  }
  if (/^(?:go\s+back|previous\s+page|pinnaadi\s+po)$/i.test(cleanLower)) {
    const out = await executeMayaTool('go_back', {}, sessionId);
    return { intent: 'NAVIGATION', response: out.message, ui_event: out.ui_event || null };
  }

  // 9. Theme & Language & Timers
  const themeMatch = cleanLower.match(/^(?:turn\s+on\s+|switch\s+to\s+|enable\s+|set\s+)?(dark|light)\s+(?:mode|theme)(?:\s+on)?$/i) ||
                     cleanLower.match(/^toggle\s+(?:the\s+)?theme$/i);
  if (themeMatch) {
    const mode = themeMatch[1] ? themeMatch[1].toLowerCase() : undefined;
    const out = await executeMayaTool('toggle_theme', { mode }, sessionId);
    return { intent: 'TOGGLE_THEME', response: out.message, ui_event: out.ui_event || null };
  }
  const timerMatch = cleanLower.match(/^(?:set|start)\s+(?:a\s+)?(?:cooking\s+)?timer\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(?:min|mins|minute|minutes|m)(?:\s+(?:for\s+)?(.+))?$/i);
  if (timerMatch) {
    const out = await executeMayaTool('set_recipe_timer', { minutes: Number(timerMatch[1]), label: timerMatch[2] || 'Kitchen Timer' }, sessionId);
    return {
      intent: 'SET_TIMER',
      response: out.message,
      ui_event: out.ui_event || null,
      live_actions: [{ title: `Timer: ${timerMatch[1]} min`, detail: timerMatch[2] || 'Kitchen Timer', status: 'completed', time: nowTimeBadge() }],
    };
  }
  if (/^(?:cancel|stop)\s+(?:the\s+)?timer$/i.test(cleanLower)) {
    const out = await executeMayaTool('cancel_recipe_timer', {}, sessionId);
    return { intent: 'CANCEL_TIMER', response: out.message, ui_event: out.ui_event || null };
  }

  // 10. Expiry queries (English + Tanglish)
  if (/expir|use[\s-]?first|inniku.*expire|innaiku.*expire|indru.*expire|keeda\s+poguthu/i.test(cleanLower) &&
      !cleanLower.startsWith('add ')) {
    const out = await executeMayaTool('check_pantry_expiry', { days_threshold: 3 }, sessionId);
    return {
      intent: 'QUERY_EXPIRY',
      response: out.message,
      rich_card: out.rich_card || null,
      live_actions: [{ title: 'Checked Expiring Stock', detail: out.message, status: 'completed', time: nowTimeBadge() }],
    };
  }

  // 11. Inventory Add (e.g. "add 2 kg tomatoes expiring tomorrow" / "add milk to pantry")
  const addInvMatch = cleanLower.match(
    /^(?:add|bought|got|stock|put|vaanginen)\s+(?:(\d+(?:\.\d+)?)\s*(kg|kgs|g|gm|gms|grams|l|ltr|liters|litres|ml|pcs|pc|pack|packs|bottles|bottle|dozen)?\s+)?(.+?)(?:\s+(?:to|in|into)\s+(?:my\s+)?(?:pantry|kitchen|inventory|fridge))?$/i
  );
  if (
    addInvMatch &&
    !/\b(?:shopping|cart|allergy|complaint)\b/i.test(cleanLower)
  ) {
    let rawBody = addInvMatch[3].trim();
    let expiryRaw: string | null = null;
    const expSplit = rawBody.match(/^(.+?)\s+(?:expiring(?:\s+in|\s+on)?|expires(?:\s+on)?|exp)\s+(.+)$/i);
    if (expSplit) {
      rawBody = expSplit[1].trim();
      expiryRaw = expSplit[2].trim();
    }
    const qty = Number(addInvMatch[1] || 1) || 1;
    const unit = addInvMatch[2] || 'pcs';
    const cleanName = normalizeTanglishItemName(rawBody);
    const out = await executeMayaTool(
      'add_inventory_item',
      { name: cleanName, quantity: qty, unit, expiry: parseRelativeExpiry(expiryRaw) || expiryRaw },
      sessionId
    );
    return {
      intent: 'ADD_INVENTORY',
      response: out.message,
      ui_event: out.ui_event || null,
      rich_card: out.rich_card || null,
      live_actions: [{ title: `Added ${cleanName}`, detail: `${qty} ${unit}`, status: 'completed', time: nowTimeBadge() }],
    };
  }

  // 12. Smart Cart Add (English + Tanglish + pronoun follow-up resolution)
  const addCartMatch =
    cleanLower.match(/^(?:add|put)\s+(?:(\d+(?:\.\d+)?)\s*(kg|g|l|ml|pcs|pack|packs)?\s+)?(.+?)\s+(?:to|in|into)\s+(?:my\s+)?(?:shopping(?:\s+list)?|cart)$/i) ||
    cleanLower.match(/^(.+?)\s+(?:shopping(?:\s+list)?-?la|cart-?la)\s+(?:podu|serthu|add\s+pannu)$/i);
  if (addCartMatch) {
    const qty = addCartMatch[1] && !isNaN(Number(addCartMatch[1])) ? Number(addCartMatch[1]) : 1;
    const unit = addCartMatch[2] && addCartMatch[3] ? addCartMatch[2] : 'pcs';
    const rawItem = addCartMatch[3] || addCartMatch[1];
    const resolvedName = resolveEntityOrPronoun(sessionId, rawItem);
    if (!resolvedName) {
      return { intent: 'CLARIFY', response: 'Which item should I add to your Smart Cart?' };
    }
    const out = await executeMayaTool('add_to_replenishment_cart', { name: resolvedName, quantity: qty, unit }, sessionId);
    return {
      intent: 'SHOPPING_ADD',
      response: out.message,
      ui_event: out.ui_event || null,
      confirmation: out.confirmation || null,
      live_actions: [{ title: `Smart Cart: ${resolvedName}`, detail: out.message, status: out.requires_confirmation ? 'pending' : 'completed', time: nowTimeBadge() }],
    };
  }

  // 12b. Multi-turn context follow-ups & specific item queries (English + Tamil + Tanglish)
  const correctionQtyMatch = cleanLower.match(/^(?:no,?\s*|actually,?\s*)?(?:make\s+it|change(?:\s+it)?\s+to|update(?:\s+it)?\s+to|set(?:\s+it)?\s+to)\s+(\d+(?:\.\d+)?)\s*(kg|g|l|ltr|ml|pcs|pack|packs)?$/i);
  if (correctionQtyMatch) {
    const targetName = getLastReferencedItem(sessionId);
    if (targetName) {
      const out = await executeMayaTool('update_inventory_item', { name: targetName, field: 'quantity', new_value: Number(correctionQtyMatch[1]) }, sessionId);
      return {
        intent: 'UPDATE_INVENTORY',
        response: out.message,
        ui_event: out.ui_event || null,
        live_actions: [{ title: `Updated ${targetName}`, detail: out.message, status: 'completed', time: nowTimeBadge() }],
      };
    }
  }

  if (/^(?:how\s+much(?:\s+is|\s+do\s+i\s+have)?\s+(?:left|remaining)|when\s+does\s+(?:it|that|this)\s+expire|is\s+(?:it|that|this)\s+(?:still\s+)?(?:fresh|good|safe|expired)|tell\s+me\s+more(?:\s+about\s+(?:it|that))?|what\s+about\s+(?:it|that))$/i.test(cleanLower)) {
    const last = getLastReferencedItem(sessionId);
    if (last) {
      const match = findBestPantryMatch(sessionId, last);
      if (match) {
        return {
          intent: 'ITEM_FOLLOWUP',
          response: formatPantryItemDetails(match, false),
          live_actions: [{ title: `Checked ${match.name}`, detail: `${match.quantity} ${match.unit}, ${match.badge_text}`, status: 'completed', time: nowTimeBadge() }],
        };
      }
    }
    return {
      intent: 'CLARIFY',
      response: 'Which pantry item would you like me to check?',
    };
  }

  const itemDetailMatch =
    cleanLower.match(/^(?:ok(?:ay)?,?\s*)?(?:tell\s+me\s+(?:more\s+)?about|check|how\s+is|what\s+about|status\s+of)\s+(?:the\s+|my\s+)?(.+)$/i) ||
    cleanLower.match(/^(.+?)\s+(?:pathi|patti|பற்றி)\s+(?:sollu|sollunga|சொல்லு|சொல்லுங்க)$/i);
  if (itemDetailMatch && !/^(?:it|that|this)$/i.test(itemDetailMatch[1].trim())) {
    const hint = itemDetailMatch[1].trim();
    const isTamilReq = /[\u0B80-\u0BFF]|pathi|sollu/i.test(cleanLower);
    const match = findBestPantryMatch(sessionId, hint);
    if (match) {
      const { setLastReferencedItem } = await import('./mayaTools.js');
      setLastReferencedItem(sessionId, match.name);
      return {
        intent: 'ITEM_DETAILS',
        response: formatPantryItemDetails(match, isTamilReq),
        live_actions: [{ title: `Pantry: ${match.name}`, detail: `${match.quantity} ${match.unit}, ${match.badge_text}`, status: 'completed', time: nowTimeBadge() }],
      };
    }
  }

  // 13. Consume / Use fraction ("used half of milk", "consumed paneer", "remove/delete tomatoes")
  const consumeFrac = cleanLower.match(/^(?:used|i\s+used|consumed|finished|cook(?:ed)?\s+with)\s+(?:(half|quarter)\s+of\s+(?:the\s+)?|(?:the\s+)?)?(.+)$/i);
  if (consumeFrac) {
    const frac = consumeFrac[1]?.toLowerCase();
    const targetName = normalizeTanglishItemName(consumeFrac[2]);
    if (frac) {
      const out = await executeMayaTool('update_inventory_item', { name: targetName, field: 'quantity', new_value: frac }, sessionId);
      return { intent: 'UPDATE_INVENTORY', response: out.message, ui_event: out.ui_event || null };
    }
    const out = await executeMayaTool('consume_inventory_item', { name: targetName }, sessionId);
    return { intent: 'CONSUME_INVENTORY', response: out.message, ui_event: out.ui_event || null };
  }

  const clearCartMatch =
    cleanLower.match(/^(?:clear|empty)\s+(?:the\s+|my\s+)?(?:shopping(?:\s+list)?|cart)$/i) ||
    cleanLower.match(/^(?:remove|delete|clear)\s+all(?:\s+the)?\s+(?:items?|products?)\s+(?:from|in)\s+(?:the\s+|my\s+)?(?:shopping(?:\s+list)?|cart|cartoon)$/i);
  if (clearCartMatch) {
    const out = await executeMayaTool('clear_shopping_cart', {}, sessionId);
    return {
      intent: 'CART_CLEAR',
      response: out.message,
      ui_event: out.ui_event || null,
      live_actions: [{ title: 'Smart Cart Cleared', detail: out.message, status: 'completed', time: nowTimeBadge() }],
    };
  }

  const removeCartMatch = cleanLower.match(/^(?:remove|delete)\s+(?:the\s+)?(.+?)\s+from\s+(?:the\s+|my\s+)?(?:shopping(?:\s+list)?|cart|cartoon)$/i);
  if (removeCartMatch) {
    const targetName = normalizeTanglishItemName(removeCartMatch[1]);
    const out = await executeMayaTool('remove_from_cart', { name: targetName }, sessionId);
    return {
      intent: 'CART_REMOVE',
      response: out.message,
      ui_event: out.ui_event || null,
      live_actions: [{ title: `Removed ${targetName}`, detail: out.message, status: 'completed', time: nowTimeBadge() }],
    };
  }

  const delMatch = cleanLower.match(/^(?:delete|remove)\s+(?:the\s+)?(.+?)(?:\s+from\s+(?:pantry|kitchen|inventory|fridge))?$/i);
  if (delMatch && !cleanLower.includes('cart')) {
    const itemName = normalizeTanglishItemName(delMatch[1]);
    const out = await executeMayaTool('remove_inventory_item', { name: itemName, confirm: false }, sessionId);
    return {
      intent: 'DELETE_INVENTORY',
      response: out.message,
      confirmation: out.confirmation || null,
      ui_event: out.ui_event || null,
    };
  }

  // 14. Query Inventory (English + natural product questions + Tamil)
  if (/^(?:what(?:'s|\s+is)\s+in\s+my\s+(?:pantry|fridge|kitchen)|what\s+(?:products|items|groceries)\s+(?:are\s+)?(?:available|in\s+stock|in\s+my\s+pantry)|which\s+(?:products|items)\s+do\s+i\s+have|(?:list|show)\s+(?:all\s+)?(?:my\s+)?(?:available\s+)?(?:pantry|inventory|stock|products|items)|pantry-?la\s+enna\s+irukku|என்ன\s+பொருட்கள்\s+இருக்கு|பொருட்கள்\s+காட்டு)$/i.test(cleanLower)) {
    const out = await executeMayaTool('list_inventory', {}, sessionId);
    return {
      intent: 'QUERY_INVENTORY',
      response: out.message,
      rich_card: out.rich_card || null,
      live_actions: [{ title: 'Inspected Pantry', detail: `${out.data?.count ?? 0} active items`, status: 'completed', time: nowTimeBadge() }],
    };
  }

  // 15. Substitutes
  const subMatch = cleanLower.match(/(?:substitute|replacement|alternative|instead\s+of|swap)\s+(?:for\s+)?([a-zA-Z\s]{2,30})$/i);
  if (subMatch) {
    const out = await executeMayaTool('suggest_ingredient_substitute', { ingredient: subMatch[1].trim() }, sessionId);
    return {
      intent: 'SUBSTITUTE_SUGGESTION',
      response: out.message,
      rich_card: out.rich_card || null,
    };
  }

  // 16. UI Scroll, Search & Notifications (Full-App Voice Control)
  const scrollMatch = cleanLower.match(/^scroll\s+(down|up|to\s+top|top|to\s+bottom|bottom)$/i);
  if (scrollMatch) {
    const dir = scrollMatch[1].toLowerCase().replace('to ', '');
    return {
      intent: 'UI_SCROLL',
      response: `Scrolling ${dir}.`,
      ui_event: { action: 'scroll_direction', direction: dir },
    };
  }
  const searchUiMatch = cleanLower.match(/^(?:open\s+search|search(?:\s+for)?\s+(.+))$/i);
  if (searchUiMatch && !/\b(?:web|google|internet|online|recipe)\b/i.test(cleanLower)) {
    const q = (searchUiMatch[1] || '').trim();
    return {
      intent: 'UI_SEARCH',
      response: q ? `Searching Kitchen Mate for ${q}.` : 'Opening global search.',
      ui_event: { action: 'search_query', query: q },
    };
  }
  if (/^(?:mark\s+all\s+(?:notifications?\s+)?read|clear\s+notifications?)$/i.test(cleanLower)) {
    return {
      intent: 'MARK_NOTIFICATIONS_READ',
      response: 'Marked all notifications as read.',
      ui_event: { action: 'mark_notifications_read' },
    };
  }

  // 17. Recipe Discovery, Opening & Cooking Mode Step Controls
  if (/^(?:what\s+can\s+i\s+cook|suggest\s+(?:me\s+)?(?:a\s+)?recipes?|find\s+recipes(?:\s+by\s+ingredients)?|recipe\s+ideas|innaiku\s+enna\s+samaikkalaam|enna\s+samaikkalaam|irukk?ura\s+ingredients\s+vechu\s+recipe\s+(?:sollu|kaattu))$/i.test(cleanLower)) {
    const out = await executeMayaTool('find_recipes_by_ingredients', {}, sessionId);
    return {
      intent: 'RECIPE_SUGGESTION',
      response: out.message,
      rich_card: out.rich_card || null,
      live_actions: [{ title: 'Matched Recipes', detail: out.message.slice(0, 80), status: 'completed', time: nowTimeBadge() }],
    };
  }
  const openRecipeMatch = cleanLower.match(/^(?:open\s+(?:the\s+)?(.+?)\s+recipe|start\s+cooking\s+(.+))$/i);
  if (openRecipeMatch) {
    const dishName = (openRecipeMatch[1] || openRecipeMatch[2] || '').trim();
    const out = await executeMayaTool('open_recipe', { recipe_name: dishName }, sessionId);
    return {
      intent: 'OPEN_RECIPE',
      response: out.message,
      ui_event: out.ui_event || null,
      live_actions: [{ title: `Cooking Mode: ${dishName}`, detail: out.message.slice(0, 80), status: 'completed', time: nowTimeBadge() }],
    };
  }
  if (/^(?:next|next\s+step|adutha\s+step)$/i.test(cleanLower)) {
    const out = await executeMayaTool('next_recipe_step', {}, sessionId);
    return { intent: 'COOKING_STEP', response: out.message, ui_event: out.ui_event || null };
  }
  if (/^(?:previous|prev|previous\s+step|munnaadi\s+step)$/i.test(cleanLower)) {
    const out = await executeMayaTool('previous_recipe_step', {}, sessionId);
    return { intent: 'COOKING_STEP', response: out.message, ui_event: out.ui_event || null };
  }
  if (/^(?:finish\s+cooking|complete\s+cooking|mark\s+recipe\s+complete|cooking\s+mudinchu)$/i.test(cleanLower)) {
    const out = await executeMayaTool('mark_recipe_complete', {}, sessionId);
    return { intent: 'COOKING_COMPLETE', response: out.message, ui_event: out.ui_event || null };
  }

  // 18. Smart Cart & Budget Inspection / Management
  if (/^(?:show|list|check|view|what(?:'s|\s+is)\s+in)\s+(?:my\s+)?(?:shopping(?:\s+list)?|cart)$/i.test(cleanLower)) {
    const out = await executeMayaTool('get_replenishment_cart', {}, sessionId);
    return {
      intent: 'CART_LIST',
      response: out.message,
      rich_card: out.rich_card || null,
      live_actions: [{ title: 'Smart Cart', detail: out.message.slice(0, 80), status: 'completed', time: nowTimeBadge() }],
    };
  }
  if (/^(?:budget\s+status|cart\s+budget|check\s+(?:my\s+)?budget|how\s+much\s+is\s+(?:my\s+)?cart)$/i.test(cleanLower)) {
    const out = await executeMayaTool('get_cart_budget_status', {}, sessionId);
    return { intent: 'CART_BUDGET', response: out.message };
  }
  if (/^(?:clear|empty)\s+(?:my\s+)?(?:shopping(?:\s+list)?|cart)$/i.test(cleanLower)) {
    const out = await executeMayaTool('clear_shopping_cart', {}, sessionId);
    return { intent: 'CART_CLEAR', response: out.message, ui_event: out.ui_event || null };
  }
  const rmCartMatch = cleanLower.match(/^(?:remove|delete)\s+(?:the\s+)?(.+?)\s+from\s+(?:my\s+)?(?:shopping(?:\s+list)?|cart)$/i);
  if (rmCartMatch) {
    const item = normalizeTanglishItemName(rmCartMatch[1]);
    const out = await executeMayaTool('remove_from_cart', { name: item }, sessionId);
    return { intent: 'CART_REMOVE', response: out.message, ui_event: out.ui_event || null };
  }

  // 19. Meal Planner & Price Intelligence
  if (/^(?:today(?:'s)?\s+meal\s+plan|what(?:'s|\s+is)\s+for\s+(?:breakfast|lunch|dinner)|show\s+(?:my\s+)?meal\s+plan)$/i.test(cleanLower)) {
    const out = await executeMayaTool('get_today_meal_plan', {}, sessionId);
    return {
      intent: 'MEAL_PLAN',
      response: out.message,
      rich_card: out.rich_card || null,
    };
  }
  const priceMatch = cleanLower.match(/^(?:compare\s+(?:the\s+)?prices?(?:\s+(?:of|for))?|price\s+(?:of|for)|how\s+much\s+is)\s+(.+)$/i);
  if (priceMatch && !/^(?:left|remaining|it|that|this|there)$/i.test(priceMatch[1].trim())) {
    const prod = normalizeTanglishItemName(priceMatch[1]);
    const out = await executeMayaTool('compare_store_prices', { product_name: prod }, sessionId);
    return {
      intent: 'PRICE_CHECK',
      response: out.message,
      live_actions: [{ title: `Price Check: ${prod}`, detail: out.message.slice(0, 80), status: 'completed', time: nowTimeBadge() }],
    };
  }

  // 20. Language Switch
  const langMatch = cleanLower.match(/^(?:switch\s+to\s+|speak\s+(?:in\s+)?|use\s+|set\s+language\s+(?:to\s+)?)(tamil|tanglish|english)(?:\s+mode)?$/i);
  if (langMatch) {
    const isTamil = /tamil/i.test(langMatch[1]);
    const out = await executeMayaTool('set_language', { language: isTamil ? 'ta' : 'en' }, sessionId);
    return { intent: 'SET_LANGUAGE', response: out.message, ui_event: out.ui_event || null };
  }

  // 21. Pronoun deletion / consume follow-up ("delete it")
  const lastRef = getLastReferencedItem(sessionId);
  if (lastRef && /^(?:delete\s+it|remove\s+it)$/i.test(cleanLower)) {
    const out = await executeMayaTool('remove_inventory_item', { name: lastRef, confirm: false }, sessionId);
    return { intent: 'DELETE_INVENTORY', response: out.message, confirmation: out.confirmation || null };
  }

  return null;
}

function selectToolGroupsForQuery(query: string, currentPage: string, deep: boolean): string[] | undefined {
  if (deep) return undefined; // Full tool suite in deep reasoning mode
  const q = query.toLowerCase();
  const page = String(currentPage || '').toLowerCase();
  const groups = new Set<string>(['navigation', 'pantry']);

  if (/recipe|cook|dish|step|timer|food[\s-]?rescue|sub|swap|make|eat|dinner|lunch|breakfast/.test(q) || /recipe|rescue|use-first/.test(page)) {
    groups.add('recipes');
  }
  if (/cart|shop|buy|restock|budget|bill|spend/.test(q) || /cart/.test(page)) {
    groups.add('cart');
  }
  if (/meal|plan|price|store|blinkit|bigbasket|dmart|autonomous|week/.test(q) || /meal|price/.test(page)) {
    groups.add('planning');
  }
  if (/allerg|diet|health|vegan|veg|diabet|hypertension|product|scan|label|safe|verdict/.test(q)) {
    groups.add('products');
    groups.add('health');
  }
  if (/theme|dark|light|lang|tamil|english|export|clear|quiet|undo/.test(q) || /settings/.test(page)) {
    groups.add('settings');
    groups.add('ambient');
  }
  if (/complaint|issue|fridge|stove|mixer|appliance/.test(q)) {
    groups.add('complaints');
  }
  if (/remember|memory|routine|briefing|notif|search|google|online|what is|who is|why|how/.test(q)) {
    groups.add('intelligence');
  }
  // Ensure at least recipes + cart + intelligence when query is broad
  if (groups.size <= 2) {
    groups.add('recipes');
    groups.add('cart');
    groups.add('intelligence');
  }
  return Array.from(groups);
}

function extractUrlCitations(outputs: any[]): GroundedSource[] {
  const seen = new Set<string>();
  const sources: GroundedSource[] = [];
  for (const item of outputs || []) {
    const annotations = Array.isArray(item?.annotations) ? item.annotations : [];
    for (const ann of annotations) {
      if (ann?.type === 'url_citation' && ann?.url) {
        const uri = String(ann.url).trim();
        if (!seen.has(uri)) {
          seen.add(uri);
          sources.push({ title: String(ann.title || uri).slice(0, 140), uri: uri.slice(0, 500) });
        }
      }
    }
  }
  return sources.slice(0, 8);
}

function buildOfflineSmartResponse(query: string, sessionId: string): VoiceInteractResponse {
  const low = query.toLowerCase();
  if (/time|clock|date/.test(low)) {
    const now = new Date();
    return {
      status: 'ok',
      intent: 'GENERAL_KNOWLEDGE',
      response: `It's ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} on ${now.toDateString()}. How can I help in your kitchen?`,
      engine: 'offline-deterministic',
      grounded: true,
      sources: [],
      live_actions: [],
    };
  }
  if (/recipe|cook|samayal|samaikkalaam|dinner|lunch|breakfast|hungry/i.test(low)) {
    const matched = recipeService.matchRecipesForUser(sessionId).slice(0, 3);
    const items = inventoryService.getInventory(sessionId, null, 'active');
    const urgent = items.filter((i) => i.status === 'expired' || (i.days_left !== null && i.days_left <= 3));
    const names = matched.map((r: any) => `${r.recipe_name || r.title} (${r.match_pct ?? 80}%)`).join(', ');
    const urgentHint = urgent.length ? ` Let's prioritize your expiring ${urgent[0].name}!` : '';
    return {
      status: 'ok',
      intent: 'RECIPE_SUGGESTION',
      response: matched.length
        ? `Based on your pantry, you can make ${names}.${urgentHint} Say "Open ${matched[0].recipe_name || matched[0].title}" to cook step-by-step!`
        : 'Add a few pantry ingredients and I can match instant zero-waste recipes for you!',
      engine: 'offline-pantry-engine',
      grounded: true,
      sources: [],
      live_actions: [{ title: 'Matched Pantry Recipes', detail: `${matched.length} dishes scored`, status: 'completed', time: nowTimeBadge() }],
      rich_card: matched.length
        ? {
            type: 'recipes',
            title: 'Top Kitchen Matches',
            items: matched.map((r: any) => ({
              title: r.recipe_name || r.title,
              meta: `${r.cooking_time_minutes || 20} mins`,
              badge: `${r.match_pct ?? 80}% match`,
            })),
          }
        : null,
    };
  }
  if (/meal\s*plan|week.*plan|today.*meal/i.test(low)) {
    const plan = mealPlanService.getMealPlan(sessionId);
    const idx = (new Date().getDay() + 6) % 7;
    const d = plan.days[idx] || plan.days[0];
    return {
      status: 'ok',
      intent: 'MEAL_PLAN',
      response: `${d.day}'s plan: Breakfast — ${d.breakfast.title}, Lunch — ${d.lunch.title}, Dinner — ${d.dinner.title}.`,
      engine: 'offline-planner-engine',
      grounded: true,
      sources: [],
      live_actions: [],
    };
  }
  const items = inventoryService.getInventory(sessionId, null, 'active');
  return {
    status: 'ok',
    intent: 'CONVERSATION',
    response: `I'm right here pa! You currently have ${items.length} pantry item${items.length === 1 ? '' : 's'} tracked. Ask me to add groceries, cook with expiring ingredients, plan meals, compare prices, or run your daily briefing!`,
    engine: 'offline-maya-assistant',
    grounded: true,
    sources: [],
    live_actions: [],
  };
}

export async function processVoiceInteract(params: {
  query: string;
  sessionId: string;
  currentPage?: string;
  deep?: boolean;
}): Promise<VoiceInteractResponse> {
  const { query, sessionId, currentPage = '/assistant', deep = false } = params;
  setSessionActivePage(sessionId, currentPage);

  const finalize = (res: VoiceInteractResponse): VoiceInteractResponse => {
    appendSessionTurn(sessionId, 'user', query);
    appendSessionTurn(sessionId, 'assistant', res.response);
    return res;
  };

  // Check compound clauses first when not explicitly asking for deep research
  if (!deep) {
    const clauses = splitCompoundClauses(query);
    if (clauses.length > 1) {
      const results: Array<Partial<VoiceInteractResponse>> = [];
      let allMatched = true;
      for (const c of clauses) {
        const res = await trySingleDeterministicClause(c, sessionId);
        if (!res) {
          allMatched = false;
          break;
        }
        results.push(res);
      }
      if (allMatched && results.length > 1) {
        const combinedActions = results.flatMap((r) => r.live_actions || []);
        const uiActions = results.map((r) => r.ui_event).filter((e): e is Record<string, any> => Boolean(e));
        const lastWithCard = [...results].reverse().find((r) => r.rich_card)?.rich_card || null;
        return finalize({
          status: 'ok',
          intent: 'COMPOUND_EXECUTION',
          response: results.map((r) => r.response).filter(Boolean).join(' '),
          engine: 'maya-compound-engine',
          grounded: true,
          sources: [],
          live_actions: combinedActions,
          ui_event: uiActions[uiActions.length - 1] || null,
          ui_actions: uiActions,
          rich_card: lastWithCard,
        });
      }
    } else {
      const single = await trySingleDeterministicClause(clauses[0], sessionId);
      if (single) {
        return finalize({
          status: 'ok',
          intent: single.intent || 'ACTION',
          response: single.response || 'Done!',
          engine: 'maya-instant-engine',
          grounded: true,
          sources: single.sources || [],
          live_actions: single.live_actions || [],
          ui_event: single.ui_event || null,
          ui_actions: single.ui_event ? [single.ui_event] : [],
          confirmation: single.confirmation || null,
          rich_card: single.rich_card || null,
        });
      }
    }
  }

  // Gemini 4 Hydrogen Interactions API with Google Search Grounding + URL Context + 40+ Kitchen Tools
  const ai = getGeminiClient();
  if (!ai) {
    const ollamaCfg = getOllamaConfig();
    if (ollamaCfg.enabled && process.env.KM_NO_LISTEN !== '1') {
      try {
        const historyMsgs = getSessionHistory(sessionId).slice(-6);
        const localRes = await ollamaProvider.chat({
          systemInstruction: buildMayaSystemPrompt(sessionId, currentPage),
          messages: [...historyMsgs, { role: 'user', content: query }],
          maxTokens: 160,
          temperature: 0.45,
          timeoutMs: 9000,
        });
        if (localRes?.text) {
          return finalize({
            status: 'ok',
            intent: 'LOCAL_OLLAMA_CHAT',
            response: localRes.text,
            display_text: localRes.text,
            engine: `ollama:${localRes.model}`,
            grounded: true,
            sources: [],
            live_actions: [
              {
                title: `Local AI (${localRes.model})`,
                detail: 'Responded via local Ollama',
                status: 'completed',
                time: nowTimeBadge(),
              },
            ],
          });
        }
      } catch (ollamaErr: any) {
        console.debug('[MayaSuperEngine] Local Ollama fallback skipped:', ollamaErr?.message || ollamaErr);
      }
    }
    return finalize(buildOfflineSmartResponse(query, sessionId));
  }

  const selectedGroups = selectToolGroupsForQuery(query, currentPage, deep);
  const tools = [
    { type: 'google_search' as const },
    { type: 'url_context' as const },
    ...getInteractionsFunctionTools(selectedGroups),
  ];

  const liveActions: LiveActionHudItem[] = [];
  const uiActions: Array<Record<string, any>> = [];
  const toolResults: Array<{ tool: string; result: MayaToolOutcome }> = [];
  const allSources: GroundedSource[] = [];
  let lastRichCard: MayaToolOutcome['rich_card'] | null = null;
  let lastConf: MayaToolOutcome['confirmation'] | null = null;

  try {
    const thinkingLevel = deep ? 'high' : 'low';
    const systemInstruction = buildMayaSystemPrompt(sessionId, currentPage);

    let interaction: any = await (ai as any).interactions.create({
      model: MAYA_TEXT_MODEL,
      system_instruction: systemInstruction,
      input: query,
      tools,
      generation_config: {
        thinking_level: thinkingLevel,
      },
    });

    for (let round = 0; round < 5; round++) {
      const outputs: any[] = Array.isArray(interaction?.outputs) ? interaction.outputs : [];
      const steps: any[] = Array.isArray(interaction?.steps) ? interaction.steps : [];

      for (const s of extractUrlCitations(outputs)) {
        if (!allSources.some((existing) => existing.uri === s.uri)) allSources.push(s);
      }

      const calls = [...steps, ...outputs].filter((item) => item?.type === 'function_call');
      if (!calls.length) break;

      const functionResults: any[] = [];
      for (const call of calls) {
        const fnName = String(call.name || '');
        const fnArgs = (call.arguments && typeof call.arguments === 'object') ? call.arguments : {};
        const outcome = await executeMayaTool(fnName, fnArgs, sessionId);
        toolResults.push({ tool: fnName, result: outcome });
        liveActions.push({
          title: fnName.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          detail: outcome.message.slice(0, 90),
          status: outcome.requires_confirmation ? 'pending' : 'completed',
          time: nowTimeBadge(),
        });
        if (outcome.ui_event) uiActions.push(outcome.ui_event);
        if (outcome.rich_card) lastRichCard = outcome.rich_card;
        if (outcome.confirmation) lastConf = outcome.confirmation;
        if (Array.isArray(outcome.sources)) {
          for (const s of outcome.sources) {
            if (!allSources.some((e) => e.uri === s.uri)) allSources.push(s);
          }
        }
        functionResults.push({
          type: 'function_result',
          call_id: call.id,
          name: fnName,
          result: JSON.stringify(outcome),
        });
      }

      interaction = await (ai as any).interactions.create({
        model: MAYA_TEXT_MODEL,
        previous_interaction_id: interaction.id,
        system_instruction: systemInstruction,
        input: functionResults,
        tools,
        generation_config: {
          thinking_level: thinkingLevel,
        },
      });
    }

    const finalOutputs: any[] = Array.isArray(interaction?.outputs) ? interaction.outputs : [];
    for (const s of extractUrlCitations(finalOutputs)) {
      if (!allSources.some((existing) => existing.uri === s.uri)) allSources.push(s);
    }

    const textParts = finalOutputs
      .filter((o) => o?.type === 'text' && typeof o.text === 'string')
      .map((o) => o.text.trim())
      .filter(Boolean);
    const finalText = String(interaction?.output_text || textParts.join('\n') || '').trim()
      || (toolResults.length ? toolResults.map((t) => t.result.message).join(' ') : 'Done!');

    return {
      status: 'ok',
      intent: toolResults.length ? toolResults[0].tool.toUpperCase() : (deep ? 'DEEP_REASONING' : 'GEMINI_4_AGENT'),
      response: finalText,
      display_text: finalText,
      engine: `${MAYA_TEXT_MODEL}${deep ? ':deep' : ''}`,
      grounded: true,
      sources: allSources,
      live_actions: liveActions,
      ui_event: uiActions[uiActions.length - 1] || null,
      ui_actions: uiActions,
      confirmation: lastConf,
      rich_card: lastRichCard,
      tool_results: toolResults,
    };
  } catch (err: any) {
    console.warn('[MayaSuperEngine] Gemini interaction error:', err?.message || err);
    throw err;
  }
}

export async function analyzeVisionSnapshot(params: {
  sessionId: string;
  imageBase64: string;
  mimeType?: string;
  prompt?: string;
}): Promise<VoiceInteractResponse> {
  const { sessionId, imageBase64, mimeType = 'image/jpeg', prompt = 'Identify these kitchen/food items, check freshness/expiry, flag any allergens against my profile, and recommend what I should add or cook.' } = params;
  const cleanB64 = String(imageBase64 || '').replace(/^data:image\/\w+;base64,/, '').trim();
  if (!cleanB64) {
    throw new Error('Image payload is empty.');
  }

  const ai = getGeminiClient();
  if (!ai) {
    return {
      status: 'ok',
      intent: 'VISION_OFFLINE',
      response: 'Camera snapshot received! Configure GEMINI_API_KEY in environment secrets to enable live Gemini 4 visual food & label recognition.',
      engine: 'offline-vision-notice',
      grounded: false,
      sources: [],
      live_actions: [],
    };
  }

  const health = store.getOrCreateHealthProfile(sessionId);
  const systemInstruction = `${buildMayaSystemPrompt(sessionId, '/kitchen')}
VISION MODE: You are inspecting a live camera snapshot from the user's kitchen, refrigerator, or packaged food label.
User allergies: [${(health.allergies || []).join(', ') || 'None'}]. Diet: ${health.diet}.
Be concrete: list visible ingredients/products, note any expiry dates or freshness signs, flag allergen warnings immediately, and call tools if the user asked you to add items to their pantry or suggest a recipe.`;

  const tools = [...getInteractionsFunctionTools(['pantry', 'recipes', 'products'])];
  let interaction: any = await (ai as any).interactions.create({
    model: MAYA_TEXT_MODEL,
    system_instruction: systemInstruction,
    input: [
      { type: 'image', data: cleanB64, mime_type: mimeType },
      { type: 'text', text: prompt },
    ],
    tools,
    generation_config: { thinking_level: 'low' },
  });

  const liveActions: LiveActionHudItem[] = [];
  const uiActions: Array<Record<string, any>> = [];
  let richCard: MayaToolOutcome['rich_card'] | null = null;

  for (let round = 0; round < 3; round++) {
    const steps: any[] = Array.isArray(interaction?.steps) ? interaction.steps : [];
    const outputs: any[] = Array.isArray(interaction?.outputs) ? interaction.outputs : [];
    const calls = [...steps, ...outputs].filter((i) => i?.type === 'function_call');
    if (!calls.length) break;

    const results: any[] = [];
    for (const c of calls) {
      const out = await executeMayaTool(c.name, c.arguments || c.args || {}, sessionId);
      liveActions.push({
        title: String(c.name).replace(/_/g, ' '),
        detail: out.message.slice(0, 90),
        status: 'completed',
        time: nowTimeBadge(),
      });
      if (out.ui_event) uiActions.push(out.ui_event);
      if (out.rich_card) richCard = out.rich_card;
      results.push({ type: 'function_result', call_id: c.id, name: c.name, result: JSON.stringify(out) });
    }

    interaction = await (ai as any).interactions.create({
      model: MAYA_TEXT_MODEL,
      previous_interaction_id: interaction.id,
      system_instruction: systemInstruction,
      input: results,
      tools,
    });
  }

  const text = String(interaction?.output_text || '').trim() || 'Analyzed your kitchen snapshot!';
  return {
    status: 'ok',
    intent: 'VISION_ANALYSIS',
    response: text,
    engine: `${MAYA_TEXT_MODEL}:vision`,
    grounded: true,
    sources: [],
    live_actions: liveActions,
    ui_event: uiActions[uiActions.length - 1] || null,
    ui_actions: uiActions,
    rich_card: richCard,
  };
}

export async function synthesizeMayaSpeech(params: {
  sessionId: string;
  text: string;
  presetKey?: string;
}): Promise<{ audioBuffer?: Buffer; mimeType?: string; provider?: string; fallback_to_browser?: boolean; reason?: string }> {
  const cleanText = String(params.text || '').trim();
  if (!cleanText) return { fallback_to_browser: true, reason: 'empty_text' };

  const settings = getUserVoiceSettings(params.sessionId);
  const presetKey = params.presetKey || settings.voice_preset || 'maya_young';
  const preset = VOICE_PRESETS.find((p) => p.key === presetKey) || VOICE_PRESETS[0];
  const isTamilScript = /[\u0B80-\u0BFF]/.test(cleanText);
  const language = isTamilScript ? 'ta-IN' : 'en-US';
  const cacheKey = crypto.createHash('sha256').update(`${MAYA_TTS_MODEL}:${preset.geminiVoice}:${language}:${cleanText}`).digest('hex');

  const db = sqliteClient.getDb();
  const cached = db
    .prepare('SELECT mime_type, audio_base64, provider FROM voice_tts_cache WHERE cache_key = ?')
    .get(cacheKey) as any;
  if (cached?.audio_base64) {
    return {
      audioBuffer: Buffer.from(cached.audio_base64, 'base64'),
      mimeType: cached.mime_type || 'audio/wav',
      provider: `${cached.provider}:cache`,
    };
  }

  const audioAi = getAudioGeminiClient();
  if (!audioAi) {
    return { fallback_to_browser: true, reason: 'provider_unavailable' };
  }

  try {
    const interaction: any = await (audioAi as any).interactions.create({
      model: MAYA_TTS_MODEL,
      input: cleanText.slice(0, 1200),
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language,
            voice: preset.geminiVoice,
          },
        ],
      },
    });
    const audioB64 = interaction?.output_audio?.data;
    if (audioB64 && typeof audioB64 === 'string') {
      const mimeType = interaction?.output_audio?.mime_type || 'audio/wav';
      db.prepare(
        `INSERT OR REPLACE INTO voice_tts_cache (cache_key, mime_type, audio_base64, provider, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(cacheKey, mimeType, audioB64, MAYA_TTS_MODEL, new Date().toISOString());
      return {
        audioBuffer: Buffer.from(audioB64, 'base64'),
        mimeType,
        provider: MAYA_TTS_MODEL,
      };
    }
    return { fallback_to_browser: true, reason: 'no_audio_output' };
  } catch (err: any) {
    console.warn('[MayaTTS] Falling back to browser speech:', err?.message || err);
    return { fallback_to_browser: true, reason: err?.message || 'tts_error' };
  }
}

export async function transcribeMayaAudio(params: {
  audioBuffer: Buffer;
  mimeType?: string;
  languageHint?: string;
}): Promise<{ text: string; provider: string }> {
  const { audioBuffer, mimeType = 'audio/webm', languageHint = 'en-IN' } = params;
  if (!audioBuffer || audioBuffer.length === 0) {
    throw new Error('Empty audio payload');
  }

  const audioAi = getAudioGeminiClient();
  if (audioAi) {
    const interaction: any = await (audioAi as any).interactions.create({
      model: MAYA_TRANSCRIBE_MODEL,
      input: [
        { type: 'audio', data: audioBuffer.toString('base64'), mime_type: mimeType },
        {
          type: 'text',
          text: `Transcribe the spoken kitchen command accurately. Language hint: ${languageHint} (may include English, Tamil, or Tanglish words). Return only the plain transcript.`,
        },
      ],
    });
    const transcript = String(interaction?.output_text || '').trim();
    return { text: transcript, provider: MAYA_TRANSCRIBE_MODEL };
  }

  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  if (groqKey) {
    const form = new FormData();
    form.append('model', 'whisper-large-v3-turbo');
    form.append('file', new Blob([new Uint8Array(audioBuffer)], { type: mimeType }), 'voice.webm');
    const resp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${groqKey}` },
      body: form,
    });
    if (resp.ok) {
      const json: any = await resp.json();
      return { text: String(json?.text || '').trim(), provider: 'groq-whisper' };
    }
  }

  throw new Error('Configure GEMINI_API_KEY or GROQ_API_KEY to transcribe recorded studio audio.');
}

export function saveChatExchange(params: {
  sessionId: string;
  userMessage: string;
  assistantMessage: string;
  intent?: string;
  sources?: GroundedSource[];
  richCard?: any;
}) {
  const db = sqliteClient.getDb();
  const now = nowTimestamp();
  db.prepare(
    'INSERT INTO voice_chat_history (session_id, role, content, intent, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(params.sessionId, 'user', params.userMessage, null, now);
  db.prepare(
    'INSERT INTO voice_chat_history (session_id, role, content, intent, sources_json, rich_card_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    params.sessionId,
    'assistant',
    params.assistantMessage,
    params.intent || null,
    params.sources?.length ? JSON.stringify(params.sources) : null,
    params.richCard ? JSON.stringify(params.richCard) : null,
    now
  );

  eventManager.broadcastToSession(params.sessionId, 'chat.message', {
    role: 'assistant',
    content: params.assistantMessage,
    intent: params.intent || 'CHAT',
  });
}

export function getChatHistoryRows(sessionId: string) {
  const db = sqliteClient.getDb();
  const rows = db
    .prepare(
      'SELECT id, role, content, intent, sources_json, rich_card_json, created_at FROM voice_chat_history WHERE session_id = ? ORDER BY id ASC LIMIT 60'
    )
    .all(sessionId) as any[];
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    content: r.content,
    intent: r.intent,
    sources: r.sources_json ? JSON.parse(r.sources_json) : [],
    rich_card: r.rich_card_json ? JSON.parse(r.rich_card_json) : null,
    created_at: r.created_at,
  }));
}

export function saveVoiceSessionRecord(params: {
  sessionId: string;
  companion?: string;
  startedAt?: string;
  endedAt?: string;
  totalTurns?: number;
  durationSeconds?: number;
  transcripts?: Array<{ role?: string; text?: string }>;
}) {
  const db = sqliteClient.getDb();
  const now = nowTimestamp();
  const res = db
    .prepare(
      'INSERT INTO voice_sessions (session_id, companion, started_at, ended_at, total_turns, duration_seconds, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      params.sessionId,
      params.companion || 'Maya',
      params.startedAt || now,
      params.endedAt || now,
      Number(params.totalTurns || 0),
      Number(params.durationSeconds || 0),
      now
    );

  const list = Array.isArray(params.transcripts) ? params.transcripts : [];
  for (const item of list) {
    if (item?.text) {
      db.prepare('INSERT INTO voice_transcripts (session_id, role, text, created_at) VALUES (?, ?, ?, ?)').run(
        params.sessionId,
        String(item.role || 'user'),
        String(item.text),
        now
      );
    }
  }
  return { session_row_id: Number(res.lastInsertRowid), saved_transcripts_count: list.length };
}

export function getVoiceTranscriptRows(sessionId: string) {
  const db = sqliteClient.getDb();
  return db
    .prepare('SELECT id, session_id, role, text, created_at FROM voice_transcripts WHERE session_id = ? ORDER BY id DESC LIMIT 100')
    .all(sessionId);
}
