import crypto from 'crypto';
import { FunctionDeclaration, ThinkingLevel, Type } from '@google/genai';
import { aiAuditLogger } from '../ai/orchestrator/auditLogger.js';
import { aiOrchestrator } from '../ai/orchestrator/aiOrchestrator.js';
import { detectSpokenLanguage } from '../ai/orchestrator/intentClassifier.js';
import { memoryService } from '../ai/memory/memoryService.js';
import { groqProvider } from '../ai/providers/groqProvider.js';
import { ttsManager } from '../ai/providers/ttsManager.js';
import { AIMode, AIProviderName } from '../ai/types.js';
import { wrapUntrustedBlock } from '../security/promptGuard.js';
import { stripBase64DataUri } from '../utils/common.js';
import {
  getGeminiClient,
  MAYA_TEXT_MODEL,
  MAYA_TRANSCRIBE_MODEL,
} from '../geminiClient.js';
import { store, todayDateStr } from '../store.js';
import { inventoryService } from './inventoryService.js';
import { clearCart, replenishmentService } from './replenishmentService.js';
import { extractGroundingSources, GroundedSource } from './searchGroundingService.js';
import {
  listCommandMetadata,
  MayaCommandContext,
  MayaTurnArtifacts,
  MayaUserRole,
  runRegisteredCommand,
} from './mayaCommandRegistry.js';

interface PendingSlotState {
  flow: 'ADD_PANTRY' | 'UPDATE_PANTRY' | 'ADD_CART';
  step: 'await_name' | 'await_quantity' | 'await_update_value';
  data: Record<string, any>;
  language: string;
}

interface MayaSessionContext {
  history: Array<{ user: string; maya: string; intent: string; entities: string[]; timestamp: string }>;
  lastEntities: string[];
  lastList: { kind: 'pantry' | 'cart' | 'recipe' | 'rescue'; items: any[]; offset: number } | null;
  lastRecipe: any | null;
  lastSpokenResponse: string | null;
  pendingSlot: PendingSlotState | null;
  pendingAction: {
    confirmId: string;
    action_type: string;
    params: Record<string, any>;
    prompt: string;
    language: string;
    createdAt?: number;
  } | null;
}

class MayaContextService {
  private sessions = new Map<string, MayaSessionContext>();

  private getCtx(sessionId: string): MayaSessionContext {
    let ctx = this.sessions.get(sessionId);
    if (!ctx) {
      if (this.sessions.size >= 500) {
        const oldest = this.sessions.keys().next().value;
        if (oldest) this.sessions.delete(oldest);
      }
      ctx = {
        history: [],
        lastEntities: [],
        lastList: null,
        lastRecipe: null,
        lastSpokenResponse: null,
        pendingSlot: null,
        pendingAction: null,
      };
      this.sessions.set(sessionId, ctx);
    }
    return ctx;
  }

  addTurn(sessionId: string, user: string, maya: string, intent: string, entities: string[] = []) {
    const ctx = this.getCtx(sessionId);
    ctx.history.push({ user, maya, intent, entities, timestamp: new Date().toISOString() });
    ctx.lastSpokenResponse = maya;
    if (ctx.history.length > 30) ctx.history.shift();
  }

  getHistory(sessionId: string) {
    return [...this.getCtx(sessionId).history];
  }

  getLastSpokenResponse(sessionId: string): string | null {
    return this.getCtx(sessionId).lastSpokenResponse;
  }

  setLastEntities(sessionId: string, entities: string[]) {
    this.getCtx(sessionId).lastEntities = [...entities];
  }

  getLastEntities(sessionId: string): string[] {
    return this.getCtx(sessionId).lastEntities;
  }

  setLastListItems(
    sessionId: string,
    kind: 'pantry' | 'cart' | 'recipe' | 'rescue',
    items: any[],
    offset = 0
  ) {
    this.getCtx(sessionId).lastList = { kind, items: [...items], offset };
  }

  getLastList(sessionId: string) {
    return this.getCtx(sessionId).lastList;
  }

  setLastRecipe(sessionId: string, recipe: any) {
    this.getCtx(sessionId).lastRecipe = recipe;
  }

  getLastRecipe(sessionId: string) {
    return this.getCtx(sessionId).lastRecipe;
  }

  setPendingSlot(sessionId: string, slot: PendingSlotState | null) {
    this.getCtx(sessionId).pendingSlot = slot;
  }

  getPendingSlot(sessionId: string): PendingSlotState | null {
    return this.getCtx(sessionId).pendingSlot;
  }

  setPendingAction(
    sessionId: string,
    actionType: string,
    params: Record<string, any>,
    prompt: string,
    language: string
  ) {
    this.getCtx(sessionId).pendingAction = {
      confirmId: crypto.randomBytes(8).toString('hex'),
      action_type: actionType,
      params,
      prompt,
      language,
      createdAt: Date.now(),
    };
  }

  getPendingAction(sessionId: string) {
    const p = this.getCtx(sessionId).pendingAction;
    if (!p) return null;
    if (p.createdAt && Date.now() - p.createdAt > 5 * 60 * 1000) {
      this.getCtx(sessionId).pendingAction = null;
      return null;
    }
    return p;
  }

  clearPendingAction(sessionId: string) {
    this.getCtx(sessionId).pendingAction = null;
  }

  clearContext(sessionId: string) {
    this.sessions.delete(sessionId);
  }
}

export const mayaContextService = new MayaContextService();

// ───────────────────────────────────────────────────────────────────────────
// Multilingual & Parameter Extraction Utilities
// ───────────────────────────────────────────────────────────────────────────

const NUM_WORDS: Record<string, number> = {
  one: 1.0,
  two: 2.0,
  three: 3.0,
  four: 4.0,
  five: 5.0,
  six: 6.0,
  seven: 7.0,
  eight: 8.0,
  nine: 9.0,
  ten: 10.0,
  half: 0.5,
  quarter: 0.25,
  'ஒன்று': 1.0,
  'ஒரு': 1.0,
  'இரண்டு': 2.0,
  'ரெண்டு': 2.0,
  'மூன்று': 3.0,
  'நான்கு': 4.0,
  'ஐந்து': 5.0,
  'அரை': 0.5,
  'கால்': 0.25,
  onnu: 1.0,
  oru: 1.0,
  rendu: 2.0,
  moonu: 3.0,
  naalu: 4.0,
  anju: 5.0,
  arai: 0.5,
  kaal: 0.25,
};

const UNITS_REGEX =
  /\b(kg|kilogram|kilograms|kilo|g|gram|grams|l|liter|liters|litre|litres|ml|milliliter|milliliters|packets|packet|pack|packs|bottle|bottles|pcs|piece|pieces|cup|cups|dozen|box|boxes|கிலோ|கிராம்|லிட்டர்|மில்லி|பாக்கெட்|டப்பா)\b/i;

function titleCase(str: string): string {
  return String(str || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function cleanForSpeech(text: string): string {
  return String(text || '')
    .replace(/[*_`#>-]+/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferCategory(name: string): string {
  const n = name.toLowerCase();
  if (['milk', 'curd', 'yogurt', 'paneer', 'cheese', 'butter', 'ghee'].some((w) => n.includes(w))) return 'Dairy';
  if (['tomato', 'onion', 'potato', 'carrot', 'apple', 'banana', 'spinach', 'lemon', 'greens'].some((w) => n.includes(w))) return 'Produce';
  if (['bread', 'bun', 'cake', 'toast', 'biscuit'].some((w) => n.includes(w))) return 'Bakery';
  if (['tea', 'coffee', 'chai', 'juice', 'soda'].some((w) => n.includes(w))) return 'Beverages';
  if (['chips', 'lays', 'maggi', 'noodle', 'snack'].some((w) => n.includes(w))) return 'Snacks';
  if (['turmeric', 'chilli', 'pepper', 'masala', 'cumin', 'mustard', 'cardamom', 'spice'].some((w) => n.includes(w))) return 'Spices';
  return 'Pantry';
}

function extractQuantityUnitName(text: string): { qty: number | null; unit: string; name: string } {
  let qty: number | null = null;
  let unit = 'pcs';
  let clean = text.trim();

  // Match inline number + optional unit anywhere at start or inside phrase
  const tokens = clean.split(/\s+/);
  if (tokens.length > 0) {
    const numFirst = tokens[0].toLowerCase().replace(/[,]/g, '');
    const attachedMatch = numFirst.match(/^(\d+(?:\.\d+)?)(kg|g|l|ml|pcs|pack)$/i);
    if (attachedMatch) {
      qty = Number(attachedMatch[1]);
      const u = attachedMatch[2].toLowerCase();
      unit = u === 'l' ? 'L' : u;
      clean = tokens.slice(1).join(' ');
    } else if (numFirst in NUM_WORDS) {
      qty = NUM_WORDS[numFirst];
      clean = tokens.slice(1).join(' ');
    } else if (!Number.isNaN(Number(numFirst)) && numFirst !== '') {
      qty = Number(numFirst);
      clean = tokens.slice(1).join(' ');
    }
  }

  const uMatch = clean.match(UNITS_REGEX);
  if (uMatch) {
    const rawU = uMatch[1].toLowerCase();
    if (['kg', 'kilogram', 'kilograms', 'kilo', 'கிலோ'].includes(rawU)) unit = 'kg';
    else if (['g', 'gram', 'grams', 'கிராம்'].includes(rawU)) unit = 'g';
    else if (['l', 'liter', 'liters', 'litre', 'litres', 'லிட்டர்'].includes(rawU)) unit = 'L';
    else if (['ml', 'milliliter', 'milliliters', 'மில்லி'].includes(rawU)) unit = 'ml';
    else if (['packet', 'packets', 'pack', 'packs', 'பாக்கெட்'].includes(rawU)) unit = 'pack';
    else if (['bottle', 'bottles', 'டப்பா'].includes(rawU)) unit = 'bottle';
    else if (['dozen'].includes(rawU)) unit = 'dozen';
    else if (['box', 'boxes'].includes(rawU)) unit = 'box';
    clean = clean.replace(uMatch[0], '').trim();
  }

  clean = clean
    .replace(/\b(?:of|a|an|the|to|my|products|product|pantry|kitchen|items|item|in|into)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  return { qty, unit, name: clean };
}

// ───────────────────────────────────────────────────────────────────────────
// Gemini 4 Hydrogen Function Declarations (Bound 1:1 to Command Registry)
// ───────────────────────────────────────────────────────────────────────────

const MAYA_TOOLS: FunctionDeclaration[] = [
  {
    name: 'get_pantry_inventory',
    description: 'Search, filter, sort, or list active/consumed/discarded pantry items.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        category: { type: Type.STRING, description: 'Optional category filter (Dairy, Produce, Bakery, Pantry, Snacks, Beverages, Spices).' },
        search: { type: Type.STRING, description: 'Optional product name search keyword.' },
        sort: { type: Type.STRING, description: 'Optional sort field: expiry, name, or price.' },
        status: { type: Type.STRING, description: 'Optional status: active, consumed, or discarded.' },
        apply_ui_filter: { type: Type.BOOLEAN, description: 'Set true when filtering/sorting the live Kitchen page.' },
      },
    },
  },
  {
    name: 'add_pantry_item',
    description: 'Add a grocery item to the user kitchen pantry inventory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING },
        quantity: { type: Type.NUMBER },
        unit: { type: Type.STRING },
        category: { type: Type.STRING },
        expiry_days_from_today: { type: Type.NUMBER },
        cost: { type: Type.NUMBER },
        store_name: { type: Type.STRING },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_pantry_item',
    description: 'Update quantity, unit, price/cost, or expiry date of an existing item in the pantry.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING },
        quantity: { type: Type.NUMBER },
        unit: { type: Type.STRING },
        expiry_days_from_today: { type: Type.NUMBER },
        cost: { type: Type.NUMBER },
      },
      required: ['name'],
    },
  },
  {
    name: 'consume_pantry_item',
    description: 'Mark a pantry item (or specific quantity) as consumed / cooked (counts as Food Saved).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING },
        quantity: { type: Type.NUMBER },
      },
      required: ['name'],
    },
  },
  {
    name: 'discard_pantry_item',
    description: 'Mark a spoiled or expired pantry item as discarded and log in food waste.',
    parameters: {
      type: Type.OBJECT,
      properties: { name: { type: Type.STRING }, reason: { type: Type.STRING } },
      required: ['name'],
    },
  },
  {
    name: 'request_delete_pantry_item',
    description: 'Request user confirmation before permanently deleting a pantry product.',
    parameters: {
      type: Type.OBJECT,
      properties: { name: { type: Type.STRING } },
      required: ['name'],
    },
  },
  {
    name: 'get_expiring_and_use_first',
    description: 'Get products expiring today, tomorrow, this week, expired items, alerts, or expiry history.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        scope: { type: Type.STRING, description: 'today, tomorrow, week, expired, alerts, history, urgent, or all.' },
      },
    },
  },
  {
    name: 'get_rescue_surplus',
    description: 'Show safe non-expired surplus food suitable for Food Rescue or sharing/donation.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'mark_food_rescued',
    description: 'Mark a safe, non-expired pantry product (optionally partial quantity) as rescued/donated and update inventory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING },
        quantity: { type: Type.NUMBER },
        rescue_type: { type: Type.STRING, description: 'donated, shared, cooked, or preserved' },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_shopping_recommendations',
    description: 'Suggest products to buy based on low-stock inventory and expiring items.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'get_recipes_or_rescue',
    description: 'Search rescue opportunities, match recipes, or generate custom Food Rescue recipes.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        generate_custom: { type: Type.BOOLEAN },
        focus_ingredient: { type: Type.STRING },
        query: { type: Type.STRING },
      },
    },
  },
  {
    name: 'get_meal_plan',
    description: 'View or generate the 7-day weekly meal plan.',
    parameters: {
      type: Type.OBJECT,
      properties: { generate: { type: Type.BOOLEAN }, focus: { type: Type.STRING } },
    },
  },
  {
    name: 'get_food_waste_analytics',
    description: 'Show food waste statistics, financial loss breakdown, and waste history.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'get_smart_cart',
    description: 'Get Smart Replenishment Cart / shopping list items and budget summary.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'add_to_cart',
    description: 'Add one or more grocery items to the shopping list / Smart Cart.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              quantity: { type: Type.NUMBER },
              unit: { type: Type.STRING },
            },
            required: ['name'],
          },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'mark_cart_item_completed',
    description: 'Mark a shopping list item as completed or uncompleted.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING },
        completed: { type: Type.BOOLEAN },
      },
      required: ['name'],
    },
  },
  {
    name: 'clear_completed_cart_items',
    description: 'Request confirmation to clear completed items from the shopping list.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'remove_from_cart',
    description: 'Remove an item from the shopping list.',
    parameters: {
      type: Type.OBJECT,
      properties: { name: { type: Type.STRING } },
      required: ['name'],
    },
  },
  {
    name: 'request_clear_cart',
    description: 'Request confirmation to clear the entire shopping cart.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'set_cart_budget',
    description: 'Set the monthly grocery budget limit in INR.',
    parameters: {
      type: Type.OBJECT,
      properties: { budget_limit: { type: Type.NUMBER } },
      required: ['budget_limit'],
    },
  },
  {
    name: 'check_product_health',
    description: 'Run 18-group health & allergen check on a packaged food product.',
    parameters: {
      type: Type.OBJECT,
      properties: { product_name: { type: Type.STRING } },
      required: ['product_name'],
    },
  },
  {
    name: 'get_price_and_insights',
    description: 'Get pantry value, monthly spending, inflation alerts, insights, or product price history.',
    parameters: {
      type: Type.OBJECT,
      properties: { product_name: { type: Type.STRING } },
    },
  },
  {
    name: 'navigate_or_set_timer',
    description: 'Navigate to a Kitchen Mate route, go back, scroll up/down, or set a live cooking timer.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        page: { type: Type.STRING, description: '/kitchen, /use-first, /food-rescue, /meal-planner, /cart, /price-intelligence, /insights, /settings' },
        ui_action: { type: Type.STRING, description: 'go_back, scroll_down, or scroll_up' },
        timer_minutes: { type: Type.NUMBER },
        timer_label: { type: Type.STRING },
      },
    },
  },
  {
    name: 'app_control',
    description: 'Control app theme (dark, light, sunset), notifications, help, language, preferences, or Maya speech/window controls (close_maya, stop_speaking, stop_listening, repeat_last).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'set_theme, set_preference, show_notifications, open_help, close_maya, stop_speaking, stop_listening, repeat_last' },
        theme: { type: Type.STRING, description: 'dark, light, or sunset' },
        diet_mode: { type: Type.STRING },
        language: { type: Type.STRING },
      },
      required: ['action'],
    },
  },
];

// ───────────────────────────────────────────────────────────────────────────
// Maya AI 3.0 Orchestrator
// ───────────────────────────────────────────────────────────────────────────

class MayaService {
  private createArtifacts(): MayaTurnArtifacts {
    return {
      actionsExecuted: [],
      selectedActionIds: [],
      richCard: null,
      navigateTo: null,
      uiActions: [],
      timer: null,
      refreshUi: false,
      requiresConfirmation: false,
      pendingPrompt: null,
      suggestions: [],
    };
  }

  private createCommandContext(
    sessionId: string,
    lang: string,
    pageContext: string,
    artifacts: MayaTurnArtifacts,
    userRole: MayaUserRole = 'member'
  ): MayaCommandContext {
    return {
      sessionId,
      userRole,
      lang,
      pageContext,
      artifacts,
      setLastEntities: (entities) => mayaContextService.setLastEntities(sessionId, entities),
      setLastListItems: (kind, items, offset = 0) =>
        mayaContextService.setLastListItems(sessionId, kind, items, offset),
      setLastRecipe: (recipe) => mayaContextService.setLastRecipe(sessionId, recipe),
      setPendingAction: (actionType, params, prompt, l) =>
        mayaContextService.setPendingAction(sessionId, actionType, params, prompt, l),
    };
  }

  getCommandRegistryMetadata() {
    return listCommandMetadata();
  }

  getKitchenBriefing(sessionId: string, lang = 'en') {
    const useFirst = inventoryService.getUseFirstItems(sessionId);
    const stats = inventoryService.getStats(sessionId);
    const budget = replenishmentService.getBudgetSummary(sessionId);
    const urgent = useFirst.urgent || [];
    const expired = useFirst.expired || [];
    const profile = store.getOrCreateHealthProfile(sessionId);

    const urgentNames = urgent.slice(0, 3).map((i: any) => i.name);
    const aiReady = Boolean(getGeminiClient() || groqProvider.isConfigured());
    const ttsReady = ttsManager.isCloudTtsAvailable();
    const prefs = memoryService.getAiPreferences(sessionId);

    let headline: string;
    if (urgent.length > 0) {
      headline =
        lang === 'ta'
          ? `${urgent.length} பொருட்கள் விரைவில் காலாவதியாகின்றன (${urgentNames.join(', ')}). இன்று என்ன சமைக்கலாம்?`
          : `${urgent.length} item${urgent.length > 1 ? 's' : ''} need attention (${urgentNames.join(', ')}). Want a quick rescue recipe?`;
    } else if (expired.length > 0) {
      headline =
        lang === 'ta'
          ? `${expired.length} பொருட்கள் காலாவதியாகிவிட்டன. அவற்றை சரிபார்க்கவும்.`
          : `${expired.length} expired item${expired.length > 1 ? 's' : ''} found in your pantry. Say "show expired" to review.`;
    } else {
      headline =
        lang === 'ta'
          ? `உங்கள் சமையலறையில் ${stats.total_items} பொருட்கள் நன்றாக உள்ளன. நான் எப்படி உதவலாம்?`
          : `Your kitchen has ${stats.total_items} active items worth ₹${Number(stats.total_pantry_value || 0).toFixed(0)}. How can I help?`;
    }

    const quickPrompts =
      lang === 'ta'
        ? ['எது காலாவதியாகிறது?', 'இன்று என்ன சமைக்கலாம்?', 'கார்ட் காட்டு', 'மாத செலவு எவ்வளவு?']
        : [
            urgent.length > 0 ? `Rescue recipe for ${urgent[0].name}` : 'What can I cook today?',
            "What's expiring soon?",
            'Show food waste summary',
            'Is Maggi safe for me?',
            'Set a 5 min cooking timer',
          ];

    return {
      ai_powered: aiReady,
      model: aiReady ? MAYA_TEXT_MODEL : 'local-fast-engine',
      tts_available: ttsReady,
      transcribe_available: Boolean(getGeminiClient()),
      ai_mode_preference: prefs.ai_mode_preference,
      headline,
      urgent_count: urgent.length,
      expired_count: expired.length,
      total_items: stats.total_items,
      pantry_value: stats.total_pantry_value,
      cart_count: budget.total_items_count,
      cart_total: budget.total_cost,
      has_health_profile: (profile.allergies?.length || 0) > 0 || (profile.conditions?.length || 0) > 0,
      quick_prompts: quickPrompts.slice(0, 5),
    };
  }

  async synthesizeSpeech(text: string, lang = 'en'): Promise<{ audio_base64: string; mime_type: string; provider?: string } | null> {
    const clean = cleanForSpeech(text).slice(0, 550);
    if (!clean) return null;
    try {
      return await ttsManager.synthesize(clean, lang);
    } catch (err) {
      console.warn('[Maya TTS] Falling back to browser speech synthesis:', (err as Error)?.message || err);
      return null;
    }
  }

  async transcribeAudio(audioBase64: string, mimeType = 'audio/webm', lang = 'en'): Promise<string> {
    const ai = getGeminiClient();
    if (!ai) {
      throw new Error('Studio audio transcription requires GEMINI_API_KEY.');
    }
    const stripped = stripBase64DataUri(audioBase64, mimeType);
    const prompt =
      lang === 'ta'
        ? 'Transcribe this kitchen voice command accurately in Tamil or English (or Tanglish as spoken). Return ONLY the exact transcript text with no explanation.'
        : 'Transcribe this kitchen voice command accurately. Return ONLY the exact transcript text with no explanation.';

    const response = await ai.models.generateContent({
      model: MAYA_TRANSCRIBE_MODEL,
      contents: {
        parts: [
          { inlineData: { mimeType: stripped.mimeType, data: stripped.data } },
          { text: prompt },
        ],
      },
    });
    return (response.text || '').trim();
  }

  async processQuery(
    sessionId: string,
    text: string,
    requestedLang = 'en',
    options: {
      pageContext?: string;
      imageBase64?: string | null;
      privacyMode?: boolean;
      userRole?: MayaUserRole;
    } = {}
  ): Promise<Record<string, any>> {
    const t0 = Date.now();
    const rawText = (text || '').trim();
    const hasImage = Boolean(options.imageBase64);
    const pageContext = options.pageContext || '/kitchen';
    const userRole = options.userRole || 'member';

    if (!rawText && !hasImage) {
      const msg =
        requestedLang === 'ta'
          ? 'நான் கேட்கிறேன். சமையலறையில் என்ன உதவி வேண்டும்?'
          : 'Hello! How can I help you in the kitchen today?';
      return {
        spoken_text: msg,
        display_text: msg,
        language: requestedLang,
        ai_mode: 'offline_deterministic',
        ai_provider: 'deterministic',
        state: 'IDLE',
      };
    }

    const effectiveText =
      rawText ||
      'Identify the food or label in this photo, check its safety for my profile, and tell me how to use it.';
    const lang = detectSpokenLanguage(effectiveText, requestedLang);

    // 0. Strip wake-word prefix to check bare greetings ("Hey Maya")
    const strippedWake = effectiveText
      .toLowerCase()
      .replace(/^(?:hey\s+maya|hai\s+maya|maya|ஹே\s*மாயா|மாயா)[,:\s.!?]*/i, '')
      .trim();
    if (!strippedWake && !hasImage) {
      const msgEn = "Yes, I'm listening. How can I help?";
      const msg =
        lang === 'ta'
          ? 'வணக்கம்! நான் கேட்கிறேன். எப்படி உதவலாம்?'
          : msgEn;
      mayaContextService.addTurn(sessionId, effectiveText, msg, 'GREETING');
      return aiOrchestrator.finalizeResponse({
        sessionId,
        userText: effectiveText,
        aiMode: 'offline_deterministic',
        aiProvider: 'deterministic',
        durationMs: Date.now() - t0,
        response: {
          spoken_text: msg,
          spoken_text_en: msgEn,
          display_text: msg,
          language: lang,
          detected_language: lang,
          engine: 'local-fast-engine',
          detected_intent: 'GREETING',
          selected_action: 'greeting',
          action_result: { status: 'success' },
          state: 'IDLE',
        },
      });
    }

    // 0a. Central AI Orchestrator Pre-Checks (Prompt Guard, Workflows, Batch Delete Expired, Personal Memory)
    if (!hasImage) {
      const pre = await aiOrchestrator.handleSpecialFlows({
        sessionId,
        rawText: effectiveText,
        fallbackLang: lang,
        privacyMode: Boolean(options.privacyMode),
        onRequestConfirmation: (actionType, actionParams, prompt, l) => {
          mayaContextService.setPendingAction(sessionId, actionType, actionParams, prompt, l);
          mayaContextService.addTurn(sessionId, effectiveText, prompt, actionType);
        },
      });
      if (pre.handled && pre.response) {
        return aiOrchestrator.finalizeResponse({
          sessionId,
          userText: effectiveText,
          aiMode: pre.response.ai_mode || 'offline_deterministic',
          aiProvider: pre.response.ai_provider || 'deterministic',
          durationMs: Date.now() - t0,
          response: pre.response,
        });
      }
    }

    // 0b. Immediate "Stop Maya" override even when a slot or confirmation is pending
    const preLower = effectiveText.toLowerCase().trim();
    if (['stop maya', 'maya stop', 'quiet maya', 'நிறுத்து மாயா', 'மாயா நிறுத்து'].some((p) => preLower === p || preLower.includes(p))) {
      mayaContextService.clearPendingAction(sessionId);
      mayaContextService.setPendingSlot(sessionId, null);
      const artifacts = this.createArtifacts();
      const cmdCtx = this.createCommandContext(sessionId, lang, pageContext, artifacts, userRole);
      await runRegisteredCommand('app_control', { action: 'stop_maya' }, cmdCtx);
      const msgEn = 'Maya paused. Say Hey Maya anytime.';
      const msg = lang === 'ta' ? 'மாயா நிறுத்தப்பட்டது.' : msgEn;
      return {
        spoken_text: msg,
        spoken_text_en: msgEn,
        display_text: msg,
        detected_intent: 'APP_STOP_MAYA',
        selected_action: 'app_control',
        action_result: { status: 'success', actions: artifacts.actionsExecuted },
        actions_executed: artifacts.actionsExecuted,
        ui_actions: artifacts.uiActions,
        language: lang,
        detected_language: lang,
        silent_tts: true,
        engine: 'local-fast-engine',
        state: 'IDLE',
      };
    }

    // 1. Resolve Pending Sensitive Confirmations First
    const pending = mayaContextService.getPendingAction(sessionId);
    if (pending && !hasImage) {
      const cleanLower = effectiveText.toLowerCase();
      if (
        /(?:^|\s)(?:yes|yep|yeah|sure|confirm|proceed|ok|okay|do it|add it|delete it|ஆம்|சரி|ஆமாம்|kandippa|sari|aam)(?:$|\s|[.,!?])/.test(
          cleanLower
        )
      ) {
        return this.executeConfirmedAction(sessionId, pending, lang, pageContext, userRole);
      }
      if (
        /(?:^|\s)(?:no|nope|cancel|stop|nevermind|don't|dont|இல்லை|வேண்டாம்|vendaam|illai|venam)(?:$|\s|[.,!?])/.test(
          cleanLower
        )
      ) {
        mayaContextService.clearPendingAction(sessionId);
        mayaContextService.setPendingSlot(sessionId, null);
        const spokenEn = 'Understood. The action has been cancelled.';
        const spoken =
          lang === 'ta' ? 'சரி, செயல்பாடு ரத்து செய்யப்பட்டது.' : spokenEn;
        mayaContextService.addTurn(sessionId, effectiveText, spoken, 'CONFIRMATION_NO');
        return {
          spoken_text: spoken,
          spoken_text_en: spokenEn,
          display_text: spoken,
          detected_intent: 'CONFIRMATION_NO',
          selected_action: 'cancel_pending',
          action_result: { status: 'cancelled' },
          language: lang,
          detected_language: lang,
          state: 'IDLE',
          suggestions: ["What's expiring soon?", 'What can I cook today?'],
        };
      }
    }

    // 2. Resolve Multi-Turn Slot-Filling (e.g., "Add milk" -> "Two litres" -> "Should I add 2 L of Milk?")
    const pendingSlot = mayaContextService.getPendingSlot(sessionId);
    if (pendingSlot && !hasImage) {
      const lower = effectiveText.toLowerCase().trim();
      const isTopicSwitchCommand =
        /^(?:what|which|show|list|open|go to|help|how|why)\b/i.test(lower) ||
        /\b(?:to|from)\s+(?:my\s+)?(?:cart|shopping\s*list|pantry|kitchen|inventory)\b/i.test(lower) ||
        /^(?:update|change|set|delete|remove|mark|rescue|cook)\s+.+/i.test(lower);
      if (isTopicSwitchCommand) {
        mayaContextService.setPendingSlot(sessionId, null);
      } else if (/(?:^|\s)(?:cancel|stop|nevermind|இல்லை|வேண்டாம்)(?:$|\s|[.,!?])/.test(lower)) {
        mayaContextService.setPendingSlot(sessionId, null);
        const spoken = lang === 'ta' ? 'சரி, ரத்து செய்யப்பட்டது.' : 'Okay, cancelled.';
        mayaContextService.addTurn(sessionId, effectiveText, spoken, 'SLOT_CANCELLED');
        return { spoken_text: spoken, display_text: spoken, language: lang, state: 'IDLE' };
      }

      const activeSlot = mayaContextService.getPendingSlot(sessionId);
      if (activeSlot && activeSlot.flow === 'ADD_PANTRY' && activeSlot.step === 'await_name') {
        const parsed = extractQuantityUnitName(effectiveText);
        if (parsed.name && parsed.qty) {
          mayaContextService.setPendingSlot(sessionId, null);
          const itemName = titleCase(parsed.name);
          const cat = inferCategory(itemName);
          const prompt =
            lang === 'ta'
              ? `${parsed.qty} ${parsed.unit} ${itemName} சமையலறையில் சேர்க்கவா?`
              : `Should I add ${parsed.qty} ${parsed.unit} of ${itemName} to your pantry?`;
          mayaContextService.setPendingAction(
            sessionId,
            'ADD_PANTRY_CONFIRM',
            { name: itemName, quantity: parsed.qty, unit: parsed.unit, category: cat },
            prompt,
            lang
          );
          mayaContextService.addTurn(sessionId, effectiveText, prompt, 'SLOT_CONFIRM');
          return {
            spoken_text: prompt,
            display_text: prompt,
            requires_confirmation: true,
            pending_prompt: prompt,
            language: lang,
            state: 'MAYA_SPEAKING',
          };
        } else if (parsed.name) {
          pendingSlot.step = 'await_quantity';
          pendingSlot.data.name = titleCase(parsed.name);
          pendingSlot.data.category = inferCategory(pendingSlot.data.name);
          mayaContextService.setPendingSlot(sessionId, pendingSlot);
          const askEn = `What quantity of ${pendingSlot.data.name} should I add?`;
          const ask =
            lang === 'ta'
              ? `${pendingSlot.data.name} எவ்வளவு அளவு சேர்க்க வேண்டும்?`
              : askEn;
          mayaContextService.addTurn(sessionId, effectiveText, ask, 'SLOT_ASK_QTY');
          return {
            spoken_text: ask,
            spoken_text_en: askEn,
            display_text: ask,
            detected_intent: 'SLOT_ASK_QTY',
            selected_action: 'slot_fill',
            action_result: { status: 'needs_input' },
            language: lang,
            detected_language: lang,
            state: 'IDLE',
          };
        }
      }

      if (activeSlot && activeSlot.flow === 'ADD_PANTRY' && activeSlot.step === 'await_quantity') {
        const parsed = extractQuantityUnitName(effectiveText);
        const qty = parsed.qty;
        if (qty !== null && qty > 0 && qty <= 100000) {
          const itemName = pendingSlot.data.name;
          const unit = parsed.unit || pendingSlot.data.unit || 'pcs';
          const category = pendingSlot.data.category || inferCategory(itemName);
          mayaContextService.setPendingSlot(sessionId, null);

          const promptEn = `Should I add ${qty} ${unit} of ${itemName} to your pantry?`;
          const prompt =
            lang === 'ta'
              ? `${qty} ${unit} ${itemName} சமையலறையில் சேர்க்கவா?`
              : promptEn;
          mayaContextService.setPendingAction(
            sessionId,
            'ADD_PANTRY_CONFIRM',
            { name: itemName, quantity: qty, unit, category },
            prompt,
            lang
          );
          mayaContextService.addTurn(sessionId, effectiveText, prompt, 'SLOT_CONFIRM');
          return {
            spoken_text: prompt,
            display_text: prompt,
            requires_confirmation: true,
            pending_prompt: prompt,
            language: lang,
            state: 'MAYA_SPEAKING',
          };
        } else {
          // If user gave another explicit command instead of a quantity, clear pendingSlot and process normally
          const looksLikeQuantity = /\d|one|two|three|four|five|half|quarter|ஒன்று|இரண்டு/i.test(lower);
          if (looksLikeQuantity) {
            const retry =
              lang === 'ta'
                ? 'தயவுசெய்து சரியான அளவை கூறவும் (எ.கா: 2 லிட்டர் அல்லது 1 கிலோ).'
                : `Please give a valid positive quantity for ${pendingSlot.data.name}, like 2 litres or 500 grams.`;
            return { spoken_text: retry, display_text: retry, language: lang, state: 'IDLE' };
          }
          mayaContextService.setPendingSlot(sessionId, null);
        }
      }

      if (activeSlot && activeSlot.flow === 'UPDATE_PANTRY') {
        if (activeSlot.step === 'await_name') {
          const parsed = extractQuantityUnitName(effectiveText);
          const candidateName = parsed.name ? titleCase(parsed.name) : titleCase(effectiveText);
          const activeItems = inventoryService.getInventory(sessionId);
          const match = activeItems.find(
            (i) => i.name.toLowerCase() === candidateName.toLowerCase() || i.name.toLowerCase().includes(candidateName.toLowerCase())
          );
          if (!match) {
            mayaContextService.setPendingSlot(sessionId, null);
            const msg = `Could not find '${candidateName}' in your active inventory.`;
            return { spoken_text: msg, display_text: msg, language: lang, state: 'IDLE' };
          }
          if (parsed.qty && parsed.qty > 0) {
            mayaContextService.setPendingSlot(sessionId, null);
            const res = await runRegisteredCommand(
              'update_pantry_item',
              { name: match.name, quantity: parsed.qty, unit: parsed.unit || match.unit },
              this.createCommandContext(sessionId, lang, pageContext, this.createArtifacts(), userRole)
            );
            const msg = res.error
              ? res.error
              : `Updated ${res.updated.name} quantity to ${res.updated.quantity} ${res.updated.unit}.`;
            mayaContextService.addTurn(sessionId, effectiveText, msg, 'INVENTORY_UPDATE_QTY', [match.name]);
            return { spoken_text: msg, display_text: msg, refresh_ui: !res.error, language: lang, state: 'IDLE' };
          }
          pendingSlot.step = 'await_update_value';
          pendingSlot.data = { name: match.name, unit: match.unit };
          mayaContextService.setPendingSlot(sessionId, pendingSlot);
          const ask = `What new quantity should I set for ${match.name} (currently ${match.quantity} ${match.unit})?`;
          return { spoken_text: ask, display_text: ask, language: lang, state: 'IDLE' };
        }

        if (activeSlot.step === 'await_update_value') {
          const parsed = extractQuantityUnitName(effectiveText);
          if (parsed.qty !== null && parsed.qty > 0 && parsed.qty <= 100000) {
            const targetName = pendingSlot.data.name;
            mayaContextService.setPendingSlot(sessionId, null);
            const res = await runRegisteredCommand(
              'update_pantry_item',
              { name: targetName, quantity: parsed.qty, unit: parsed.unit || pendingSlot.data.unit },
              this.createCommandContext(sessionId, lang, pageContext, this.createArtifacts(), userRole)
            );
            const msg = res.error
              ? res.error
              : `Updated ${res.updated.name} quantity to ${res.updated.quantity} ${res.updated.unit}.`;
            mayaContextService.addTurn(sessionId, effectiveText, msg, 'INVENTORY_UPDATE_QTY', [targetName]);
            return { spoken_text: msg, display_text: msg, refresh_ui: !res.error, language: lang, state: 'IDLE' };
          }
          mayaContextService.setPendingSlot(sessionId, null);
        }
      }

      if (activeSlot && activeSlot.flow === 'ADD_CART' && activeSlot.step === 'await_name') {
        mayaContextService.setPendingSlot(sessionId, null);
        const rawItems = effectiveText
          .split(/,|\band\b/i)
          .map((s) => s.trim())
          .filter(Boolean);
        const parsedItems = rawItems
          .map((chunk) => extractQuantityUnitName(chunk))
          .filter((p) => p.name && !/^(?:ingredients?|items?|products?|something)$/i.test(p.name));
        if (parsedItems.length === 0) {
          const retry = 'Please tell me the exact item names you want to add to your shopping list, like Milk and Bread.';
          return { spoken_text: retry, display_text: retry, language: lang, state: 'IDLE' };
        }
        const artifacts = this.createArtifacts();
        const cmdCtx = this.createCommandContext(sessionId, lang, pageContext, artifacts, userRole);
        const res = await runRegisteredCommand(
          'add_to_cart',
          { items: parsedItems.map((p) => ({ name: p.name, quantity: p.qty || 1, unit: p.unit || 'pcs' })) },
          cmdCtx
        );
        if (res.error) return { spoken_text: res.error, display_text: res.error, language: lang, state: 'ERROR' };
        const namesList = res.added.map((a: any) => `${a.quantity} ${a.unit} ${a.name}`).join(', ');
        const msg = `Added ${namesList} to your shopping list.`;
        mayaContextService.addTurn(sessionId, effectiveText, msg, 'CART_ADD');
        return {
          spoken_text: msg,
          display_text: msg,
          actions_executed: artifacts.actionsExecuted,
          refresh_ui: true,
          language: lang,
          state: 'IDLE',
        };
      }
    }

    // 3. Deterministic High-Sensitivity Gate for "reset data"
    if (
      !hasImage &&
      ['reset data', 'reset all data', 'wipe everything', 'delete all data', 'எல்லாவற்றையும் அழி'].some((w) =>
        effectiveText.toLowerCase().includes(w)
      )
    ) {
      const en = 'Are you sure you want to reset all your kitchen data? This will clear your inventory and cart.';
      const ta = 'உங்கள் சமையலறை மற்றும் கார்ட் தரவை முழுமையாக அழிக்க விரும்புகிறீர்களா?';
      const prompt = lang === 'ta' ? ta : en;
      mayaContextService.setPendingAction(sessionId, 'RESET_DATA', {}, prompt, lang);
      mayaContextService.addTurn(sessionId, effectiveText, prompt, 'RESET_DATA');
      return {
        spoken_text: prompt,
        spoken_text_en: en,
        display_text: prompt,
        language: lang,
        requires_confirmation: true,
        pending_prompt: prompt,
        state: 'MAYA_SPEAKING',
      };
    }

    // 4. Respect Voice Privacy Mode OR use Hybrid Cloud / Local Ollama when available
    const memoryContext = memoryService.buildMemoryContextSummary(sessionId);
    const ai = options.privacyMode ? null : getGeminiClient();
    if (ai) {
      try {
        const res = await this.runGeminiAgent(sessionId, effectiveText, lang, {
          pageContext,
          imageBase64: options.imageBase64,
          userRole,
          memoryContext,
        });
        res.privacy_mode = false;
        return aiOrchestrator.finalizeResponse({
          sessionId,
          userText: effectiveText,
          aiMode: 'online_cloud',
          aiProvider: 'gemini',
          durationMs: Date.now() - t0,
          response: res,
        });
      } catch (err) {
        console.warn('[Maya Gemini Agent] Error, falling back to hybrid chain:', (err as Error)?.message || err);
      }
    }

    // 5. Offline / Privacy-First Deterministic Local Smart Engine
    const localRes = await this.runLocalSmartEngine(sessionId, effectiveText, lang, pageContext, userRole);
    localRes.privacy_mode = Boolean(options.privacyMode);

    let finalAiMode: AIMode = 'offline_deterministic';
    let finalProvider: AIProviderName = 'deterministic';

    // If deterministic engine only returned generic HELP on open-ended questions, try hybrid Groq / Ollama fallback with tool verification
    if (localRes.detected_intent === 'HELP' && !hasImage) {
      const hybrid = await aiOrchestrator.runHybridLlm({
        privacyMode: Boolean(options.privacyMode),
        systemInstruction: `You are Maya AI 3.0 inside Kitchen Mate. Respond concisely (1-3 sentences, plain text, Indian Rupees ₹). Remembered preferences: ${memoryContext}. Language: ${lang === 'ta' ? 'Tamil or Tanglish' : 'English'}. Never invent pantry stock, actions executed, or allergy safety guarantees.`,
        messages: [{ role: 'user', content: effectiveText }],
      });
      if (hybrid.result && hybrid.result.text) {
        let verifiedText = hybrid.result.text;
        // Support structured optional JSON tool call from Groq/Ollama, validated strictly through registry
        const toolJsonM = verifiedText.match(/^\s*\{\s*"tool"\s*:\s*"([^"]+)"[\s\S]*\}\s*$/);
        if (toolJsonM) {
          try {
            const parsed = JSON.parse(verifiedText);
            const hArt = this.createArtifacts();
            const hCtx = this.createCommandContext(sessionId, lang, pageContext, hArt, userRole);
            const cmdRes = await runRegisteredCommand(String(parsed.tool), parsed.args || {}, hCtx);
            if (cmdRes && cmdRes.error) {
              verifiedText = String(cmdRes.error);
              localRes.action_result = { status: 'error' };
            } else {
              verifiedText = String(parsed.reply || (hArt.actionsExecuted.length ? `Done: ${hArt.actionsExecuted.join(', ')}.` : verifiedText));
              localRes.actions_executed = hArt.actionsExecuted;
              localRes.navigate_to = hArt.navigateTo;
              localRes.ui_actions = hArt.uiActions;
              localRes.refresh_ui = hArt.refreshUi;
              localRes.rich_card = hArt.richCard;
            }
          } catch {
            // Keep natural text if JSON parse fails
          }
        }
        localRes.spoken_text = cleanForSpeech(verifiedText);
        localRes.display_text = verifiedText;
        localRes.detected_intent = 'HYBRID_CONVERSATION';
        localRes.selected_action = `llm:${hybrid.result.provider}`;
        localRes.engine = hybrid.result.model;
        finalAiMode = hybrid.activeMode;
        finalProvider = hybrid.activeProvider;
      } else {
        finalAiMode = hybrid.activeMode;
        finalProvider = hybrid.activeProvider;
      }
    } else {
      const resolved = await aiOrchestrator.resolveModeAndProvider(Boolean(options.privacyMode));
      finalAiMode = resolved.aiMode;
      finalProvider = resolved.aiProvider;
    }

    return aiOrchestrator.finalizeResponse({
      sessionId,
      userText: effectiveText,
      aiMode: finalAiMode,
      aiProvider: finalProvider,
      durationMs: Date.now() - t0,
      response: localRes,
    });
  }

  private async runGeminiAgent(
    sessionId: string,
    userText: string,
    lang: string,
    options: { pageContext: string; imageBase64?: string | null; userRole: MayaUserRole; memoryContext?: string }
  ): Promise<Record<string, any>> {
    const ai = getGeminiClient()!;
    const artifacts = this.createArtifacts();
    const cmdCtx = this.createCommandContext(sessionId, lang, options.pageContext, artifacts, options.userRole);

    const user = store.ensureUserSession(sessionId);
    const healthProfile = store.getOrCreateHealthProfile(sessionId);
    const recentHistory = mayaContextService.getHistory(sessionId).slice(-6);

    const systemInstruction = `You are Maya AI 3.0, the voice-controlled kitchen assistant built into Kitchen Mate.
Today's date is ${todayDateStr(0)}. Current page: ${options.pageContext}.
User health profile: diet=${healthProfile.diet || user.diet_mode}, allergies=${JSON.stringify(healthProfile.allergies || [])}, conditions=${JSON.stringify(healthProfile.conditions || [])}.
User remembered kitchen preferences: ${options.memoryContext || 'None recorded'}.

Capabilities & Rules:
- Always call the real Kitchen Mate tools to read/modify pantry items, expiry filters, recipes, meal plans, food waste, smart cart, product health verdicts, price history, theme/UI controls, timers, or navigation. Never invent pantry items or prices.
- If user asks to add a product without specifying quantity (e.g. "add milk"), ask conversationally "What quantity should I add?" before executing.
- Use Google Search only when asked for live external market prices, USDA/FSSAI rules, or recipes beyond local pantry data.
- Respond concisely in 1 to 3 spoken-friendly sentences with NO markdown asterisks, NO bullet lists, and NO emojis.
- Respond in ${lang === 'ta' ? 'natural Tamil (தமிழ்) with clear kitchen terms' : 'clear, natural English'}.
- Always use Indian Rupees (₹) for currency.`;

    const contents: any[] = [];
    for (const turn of recentHistory) {
      contents.push({ role: 'user', parts: [{ text: turn.user }] });
      contents.push({ role: 'model', parts: [{ text: turn.maya }] });
    }

    const userParts: any[] = [{ text: wrapUntrustedBlock('user_voice_or_chat', userText) }];
    if (options.imageBase64) {
      const stripped = stripBase64DataUri(options.imageBase64, 'image/jpeg');
      userParts.push({ inlineData: { mimeType: stripped.mimeType, data: stripped.data } });
    }
    contents.push({ role: 'user', parts: userParts });

    let finalReplyText = '';
    const groundingSourcesMap = new Map<string, GroundedSource>();
    const maxSteps = 4;

    for (let step = 0; step < maxSteps; step++) {
      const response = await ai.models.generateContent({
        model: MAYA_TEXT_MODEL,
        contents,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          tools: [{ googleSearch: {} }, { functionDeclarations: MAYA_TOOLS }],
          toolConfig: { includeServerSideToolInvocations: true } as any,
        },
      });

      const { sources } = extractGroundingSources(response);
      for (const s of sources) {
        if (!groundingSourcesMap.has(s.uri)) groundingSourcesMap.set(s.uri, s);
      }

      const functionCalls = response.functionCalls;
      if (!functionCalls || functionCalls.length === 0) {
        finalReplyText = (response.text || '').trim();
        break;
      }

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) contents.push(modelContent);

      const toolResponseParts: any[] = [];
      for (const call of functionCalls) {
        const result = await runRegisteredCommand(
          call.name || '',
          (call.args || {}) as Record<string, any>,
          cmdCtx
        );
        toolResponseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name,
            response: { result },
          },
        });
      }
      contents.push({ role: 'user', parts: toolResponseParts });
    }

    if (!finalReplyText) {
      finalReplyText =
        artifacts.pendingPrompt ||
        (artifacts.actionsExecuted.length > 0
          ? `Done! I completed: ${artifacts.actionsExecuted.join(', ')}.`
          : lang === 'ta'
          ? 'நான் உதவ தயாராக உள்ளேன். சமையலறை பொருட்கள் பற்றி கேளுங்கள்.'
          : 'I am ready to help with your pantry, recipes, cart, or food safety checks.');
    }

    const spoken = cleanForSpeech(finalReplyText);
    const suggestions =
      artifacts.suggestions.length > 0
        ? artifacts.suggestions.slice(0, 3)
        : this.buildContextualSuggestions(artifacts, lang);

    mayaContextService.addTurn(
      sessionId,
      userText,
      spoken,
      artifacts.actionsExecuted[0] || 'GEMINI_AGENT',
      artifacts.actionsExecuted
    );

    const groundingSources = Array.from(groundingSourcesMap.values()).slice(0, 6);
    if (groundingSources.length > 0 && !artifacts.actionsExecuted.includes('Grounded with Google Search')) {
      artifacts.actionsExecuted.push('Grounded with Google Search');
    }

    return {
      spoken_text: spoken,
      display_text: finalReplyText,
      language: lang,
      detected_intent: artifacts.actionsExecuted[0] || 'GEMINI_AGENT',
      selected_action: artifacts.selectedActionIds[0] || 'gemini_agent',
      action_result: {
        status: artifacts.requiresConfirmation ? 'confirmation_required' : 'success',
        actions_count: artifacts.actionsExecuted.length,
      },
      engine: MAYA_TEXT_MODEL,
      actions_executed: artifacts.actionsExecuted,
      grounding_sources: groundingSources,
      rich_card: artifacts.richCard,
      navigate_to: artifacts.navigateTo,
      ui_actions: artifacts.uiActions,
      timer: artifacts.timer,
      refresh_ui: artifacts.refreshUi,
      requires_confirmation: artifacts.requiresConfirmation,
      pending_prompt: artifacts.pendingPrompt,
      suggestions,
      state: artifacts.requiresConfirmation ? 'MAYA_SPEAKING' : 'IDLE',
    };
  }

  private async executeConfirmedAction(
    sessionId: string,
    pending: any,
    lang: string,
    pageContext: string,
    userRole: MayaUserRole
  ) {
    const actionType = pending.action_type;
    const confirmId = String(pending.confirmId || '');
    const params = pending.params || {};
    mayaContextService.clearPendingAction(sessionId);

    // Single-use confirmation nonce + idempotency replay protection
    const idemKey = confirmId ? `confirm_nonce:${confirmId}` : `confirm:${actionType}:${JSON.stringify(params)}`;
    if (aiAuditLogger.checkAndMarkIdempotent(sessionId, idemKey, 600_000)) {
      return {
        spoken_text: 'That confirmed action was already processed.',
        display_text: 'That confirmed action was already processed.',
        language: lang,
        ai_mode: 'offline_deterministic',
        ai_provider: 'deterministic',
        state: 'IDLE',
      };
    }

    aiAuditLogger.resolveLatestConfirmation(sessionId, 'COMPLETED');

    const artifacts = this.createArtifacts();
    const cmdCtx = this.createCommandContext(sessionId, lang, pageContext, artifacts, userRole);

    if (actionType === 'BATCH_DELETE_EXPIRED_CONFIRM') {
      const res = await runRegisteredCommand('batch_delete_expired_pantry', {}, { ...cmdCtx, confirmedSensitive: true });
      const deletedCount = Number(res.deleted_count || 0);
      const resp =
        lang === 'ta'
          ? `காலாவதியான ${deletedCount} பொருட்கள் நீக்கப்பட்டன.`
          : `Deleted ${deletedCount} expired product${deletedCount !== 1 ? 's' : ''} from your pantry.`;
      mayaContextService.addTurn(sessionId, 'yes', resp, 'BATCH_DELETE_EXPIRED_CONFIRMED');
      return aiOrchestrator.finalizeResponse({
        sessionId,
        userText: 'yes',
        aiMode: 'offline_deterministic',
        aiProvider: 'deterministic',
        durationMs: 1,
        response: {
          spoken_text: resp,
          display_text: resp,
          detected_intent: 'BATCH_DELETE_EXPIRED_CONFIRMED',
          selected_action: 'batch_delete_expired_pantry',
          action_result: { status: 'success', deleted_count: deletedCount },
          actions_executed: artifacts.actionsExecuted,
          refresh_ui: true,
          language: lang,
          state: 'IDLE',
        },
      });
    }

    if (actionType === 'ADD_PANTRY_CONFIRM') {
      const res = await runRegisteredCommand('add_pantry_item', params, cmdCtx);
      if (res.error) {
        return { spoken_text: res.error, display_text: res.error, language: lang, state: 'ERROR' };
      }
      const added = res.added;
      const resp =
        lang === 'ta'
          ? `${added.name} (${added.quantity} ${added.unit}) சமையலறையில் சேர்க்கப்பட்டது.`
          : `${added.name} has been added successfully (${added.quantity} ${added.unit}).`;
      mayaContextService.addTurn(sessionId, 'yes', resp, 'ADD_PANTRY_CONFIRMED', [added.name]);
      return {
        spoken_text: resp,
        display_text: resp,
        actions_executed: artifacts.actionsExecuted,
        refresh_ui: true,
        language: lang,
        state: 'IDLE',
      };
    }

    if (actionType === 'INVENTORY_DELETE') {
      const deleted = params.id ? inventoryService.deleteItem(sessionId, Number(params.id)) : false;
      const name = params.name || 'Product';
      if (!deleted) {
        const errResp = `${name} could not be deleted because it was not found in your active pantry.`;
        return {
          spoken_text: errResp,
          display_text: errResp,
          action_executed: actionType,
          refresh_ui: false,
          language: lang,
          state: 'ERROR',
        };
      }
      const resp =
        lang === 'ta'
          ? `${name} சமையலறையிலிருந்து நீக்கப்பட்டது.`
          : `${name} has been removed from your pantry.`;
      mayaContextService.addTurn(sessionId, 'yes', resp, 'INVENTORY_DELETE_CONFIRMED', [name]);
      return {
        spoken_text: resp,
        display_text: resp,
        action_executed: actionType,
        actions_executed: [`Removed ${name} from Pantry`],
        refresh_ui: true,
        language: lang,
        state: 'IDLE',
      };
    }

    if (actionType === 'CART_CLEAR_COMPLETED') {
      const completed = store.shoppingList.filter((c) => c.session_id === sessionId && c.is_checked === 1);
      store.shoppingList = store.shoppingList.filter(
        (c) => !(c.session_id === sessionId && c.is_checked === 1)
      );
      const resp =
        lang === 'ta'
          ? `முடிக்கப்பட்ட ${completed.length} பொருட்கள் கார்ட்டிலிருந்து நீக்கப்பட்டன.`
          : `Cleared ${completed.length} completed item${completed.length !== 1 ? 's' : ''} from your shopping list.`;
      mayaContextService.addTurn(sessionId, 'yes', resp, 'CART_CLEAR_COMPLETED_CONFIRMED');
      return {
        spoken_text: resp,
        display_text: resp,
        actions_executed: [`Cleared ${completed.length} Completed Cart Items`],
        refresh_ui: true,
        language: lang,
        state: 'IDLE',
      };
    }

    if (actionType === 'CART_CLEAR') {
      clearCart(sessionId, true);
      const resp =
        lang === 'ta' ? 'கார்ட் வெற்றிகரமாக அழிக்கப்பட்டது.' : 'Your shopping cart has been emptied.';
      mayaContextService.addTurn(sessionId, 'yes', resp, 'CART_CLEAR_CONFIRMED');
      return {
        spoken_text: resp,
        display_text: resp,
        action_executed: actionType,
        actions_executed: ['Cleared Smart Cart'],
        refresh_ui: true,
        language: lang,
        state: 'IDLE',
      };
    }

    if (actionType === 'CART_ADD_MULTIPLE') {
      const names: string[] = params.names || [];
      await runRegisteredCommand(
        'add_to_cart',
        { items: names.map((n) => ({ name: titleCase(n), quantity: 1, unit: 'pcs' })) },
        cmdCtx
      );
      const resp =
        lang === 'ta'
          ? `${names.join(', ')} கார்ட்டில் சேர்க்கப்பட்டன.`
          : `Added ${names.join(', ')} to your shopping cart.`;
      return {
        spoken_text: resp,
        display_text: resp,
        action_executed: actionType,
        actions_executed: artifacts.actionsExecuted,
        refresh_ui: true,
        language: lang,
        state: 'IDLE',
      };
    }

    if (actionType === 'RESET_DATA') {
      store.resetSession(sessionId);
      const resp =
        lang === 'ta'
          ? 'அனைத்து தரவுகளும் அழிக்கப்பட்டு மீட்டமைக்கப்பட்டன.'
          : 'All your kitchen data has been reset to defaults.';
      mayaContextService.addTurn(sessionId, 'yes', resp, 'RESET_DATA_CONFIRMED');
      return {
        spoken_text: resp,
        display_text: resp,
        action_executed: actionType,
        actions_executed: ['Reset Kitchen Data'],
        refresh_ui: true,
        language: lang,
        state: 'IDLE',
      };
    }

    const resp = lang === 'ta' ? 'செயல்பாடு நிறைவேற்றப்பட்டது.' : 'The confirmed action was executed.';
    return { spoken_text: resp, display_text: resp, language: lang, state: 'IDLE' };
  }

  private buildContextualSuggestions(artifacts: MayaTurnArtifacts, lang: string): string[] {
    if (lang === 'ta') {
      return ['எது காலாவதியாகிறது?', 'என்ன சமைக்கலாம்?', 'கார்ட் காட்டு'];
    }
    if (artifacts.timer) return ['What can I cook now?', 'Open Food Rescue'];
    if (artifacts.richCard?.type === 'cart') return ['Set budget to ₹3000', 'Open Cart page'];
    if (artifacts.richCard?.type === 'insights') return ['Open Price Intelligence', 'Show expiring items'];
    return ["What's expiring soon?", 'Suggest a rescue recipe', 'Check my cart total'];
  }

  /**
   * Deterministic Full-Website Control Engine (Offline / Privacy Mode / Zero-API-Key).
   * Routes all mutations and reads through MAYA_COMMAND_REGISTRY.
   */
  private async runLocalSmartEngine(
    sessionId: string,
    rawText: string,
    lang: string,
    pageContext: string,
    userRole: MayaUserRole
  ): Promise<Record<string, any>> {
    const clean = rawText
      .toLowerCase()
      .replace(/^(?:hey\s+maya|hai\s+maya|maya|ஹே\s*மாயா|மாயா)\s*[,:-]?\s*/i, '')
      .replace(/[?!.]+$/g, '')
      .trim();

    const artifacts = this.createArtifacts();
    const cmdCtx = this.createCommandContext(sessionId, lang, pageContext, artifacts, userRole);

    const reply = (
      spoken: string,
      intent: string,
      extra: Record<string, any> = {}
    ): Record<string, any> => {
      mayaContextService.addTurn(sessionId, rawText, spoken, intent, extra.entities || []);
      return {
        spoken_text: spoken,
        display_text: spoken,
        detected_intent: intent,
        selected_action: artifacts.selectedActionIds[0] || intent.toLowerCase(),
        action_result: extra.action_result || {
          status: artifacts.requiresConfirmation
            ? 'confirmation_required'
            : intent.includes('ERROR')
            ? 'error'
            : intent.startsWith('SLOT_ASK')
            ? 'needs_input'
            : 'success',
          actions: artifacts.actionsExecuted,
        },
        actions_executed: artifacts.actionsExecuted,
        rich_card: artifacts.richCard,
        navigate_to: artifacts.navigateTo,
        ui_actions: artifacts.uiActions,
        timer: artifacts.timer,
        refresh_ui: artifacts.refreshUi,
        requires_confirmation: artifacts.requiresConfirmation,
        pending_prompt: artifacts.pendingPrompt,
        suggestions:
          extra.suggestions ||
          (artifacts.suggestions.length ? artifacts.suggestions : undefined),
        language: lang,
        detected_language: lang,
        engine: 'local-fast-engine',
        state: artifacts.requiresConfirmation ? 'MAYA_SPEAKING' : 'IDLE',
        ...extra,
      };
    };

    // ── G. Application & Voice Playback Control ─────────────────────────────
    if (['repeat', 'repeat that', 'say that again', 'repeat the last response', 'thirumba sollu', 'மீண்டும் சொல்'].some((p) => clean === p || clean.includes('repeat the last'))) {
      const prev = mayaContextService.getLastSpokenResponse(sessionId);
      const textEn = prev || 'There is no previous response to repeat yet.';
      const text = prev || (lang === 'ta' ? 'மீண்டும் சொல்ல முந்தைய பதில் இல்லை.' : textEn);
      await runRegisteredCommand('app_control', { action: 'repeat_last' }, cmdCtx);
      return {
        spoken_text: text,
        spoken_text_en: textEn,
        display_text: text,
        detected_intent: 'APP_REPEAT',
        selected_action: 'app_control',
        action_result: { status: 'success', actions: artifacts.actionsExecuted },
        actions_executed: artifacts.actionsExecuted,
        ui_actions: artifacts.uiActions,
        language: lang,
        detected_language: lang,
        engine: 'local-fast-engine',
        state: 'IDLE',
      };
    }

    if (['stop speaking', 'be quiet', 'shut up', 'pesatha', 'நிறுத்து'].some((p) => clean === p || clean.includes('stop speaking'))) {
      await runRegisteredCommand('app_control', { action: 'stop_speaking' }, cmdCtx);
      return reply(lang === 'ta' ? 'நிறுத்தப்பட்டது.' : 'Stopped speaking.', 'APP_STOP_SPEAKING', {
        spoken_text_en: 'Stopped speaking.',
        silent_tts: true,
      });
    }

    if (['stop listening', 'disable wake word', 'turn off mic', 'கேட்பதை நிறுத்து'].some((p) => clean.includes(p))) {
      await runRegisteredCommand('app_control', { action: 'stop_listening' }, cmdCtx);
      return reply(lang === 'ta' ? 'குரல் கேட்பது நிறுத்தப்பட்டது.' : 'Microphone listening has been stopped.', 'APP_STOP_LISTENING', {
        spoken_text_en: 'Microphone listening has been stopped.',
      });
    }

    if (['close maya', 'hide maya', 'minimize maya', 'மாயாவை மூடு'].some((p) => clean.includes(p))) {
      await runRegisteredCommand('app_control', { action: 'close_maya' }, cmdCtx);
      return reply(lang === 'ta' ? 'மாயாவை மூடுகிறேன்.' : 'Closing Maya assistant.', 'APP_CLOSE_MAYA', {
        spoken_text_en: 'Closing Maya assistant.',
      });
    }

    if (/\b(?:enable|switch to|turn on|set)\s+dark\s*(?:mode|theme)\b/.test(clean) || clean.includes('dark mode')) {
      await runRegisteredCommand('app_control', { action: 'set_theme', theme: 'dark' }, cmdCtx);
      return reply(lang === 'ta' ? 'டார்க் மோடு இயக்கப்பட்டது.' : 'Dark mode enabled.', 'APP_SET_THEME', {
        spoken_text_en: 'Dark mode enabled.',
      });
    }

    if (/\b(?:enable|switch to|turn on|set)\s+light\s*(?:mode|theme)\b/.test(clean) || clean.includes('light mode')) {
      await runRegisteredCommand('app_control', { action: 'set_theme', theme: 'light' }, cmdCtx);
      return reply(lang === 'ta' ? 'லைட் மோடு இயக்கப்பட்டது.' : 'Light mode enabled.', 'APP_SET_THEME', {
        spoken_text_en: 'Light mode enabled.',
      });
    }

    if (clean.includes('sunset mode') || clean.includes('sunset theme')) {
      await runRegisteredCommand('app_control', { action: 'set_theme', theme: 'sunset' }, cmdCtx);
      return reply('Sunset theme enabled.', 'APP_SET_THEME');
    }

    if (['open help', 'help', 'what can you do', 'commands', 'உதவி'].some((p) => clean === p || clean === 'open help' || clean.includes('what can you do'))) {
      await runRegisteredCommand('app_control', { action: 'open_help' }, cmdCtx);
      return reply(
        lang === 'ta'
          ? 'பொருட்கள் சேர்க்க, காலாவதி பார்க்க, சமையல் குறிப்புகள், கார்ட், உணவு வீணாக்கல் மற்றும் தீம் மாற்றம் செய்ய என்னிடம் கூறலாம்.'
          : 'You can ask me to navigate pages, add or update pantry products, check expiring items, manage your shopping cart, check food waste, or toggle dark mode.',
        'APP_HELP'
      );
    }

    if (['show notifications', 'notifications', 'expiry alerts', 'upcoming expiry alerts', 'அறிவிப்புகள்'].some((p) => clean.includes(p))) {
      const res = await runRegisteredCommand('app_control', { action: 'show_notifications' }, cmdCtx);
      const count = res.alerts?.length || 0;
      const msg =
        count > 0
          ? `You have ${count} active kitchen alert${count > 1 ? 's' : ''}, starting with ${res.alerts[0].item_name}.`
          : 'You have no urgent kitchen notifications right now.';
      return reply(msg, 'APP_NOTIFICATIONS');
    }

    if (/\b(set|change|switch)\b.*\blanguage\b.*\btamil\b|\btamil mode\b/.test(clean)) {
      await runRegisteredCommand('app_control', { action: 'set_preference', language: 'ta' }, cmdCtx);
      return reply('தமிழ் மொழி தேர்ந்தெடுக்கப்பட்டது.', 'APP_LANGUAGE');
    }

    if (/\b(set|change|switch)\b.*\blanguage\b.*\benglish\b|\benglish mode\b/.test(clean)) {
      await runRegisteredCommand('app_control', { action: 'set_preference', language: 'en' }, cmdCtx);
      return reply('Language switched to English.', 'APP_LANGUAGE');
    }

    if (/\bset\b.*\bdiet\b.*\b(vegetarian|vegan|eggetarian|all)\b/.test(clean)) {
      const m = clean.match(/\b(vegetarian|vegan|eggetarian|all)\b/);
      await runRegisteredCommand('update_health_profile', { action: 'set_diet', diet: m![1] }, cmdCtx);
      return reply(`Updated your diet preference to ${m![1]}.`, 'HEALTH_PROFILE_UPDATE');
    }

    const allergyAddMatch = clean.match(/\badd\s+(.+?)\s+allergy\b/i);
    if (allergyAddMatch) {
      const res = await runRegisteredCommand(
        'update_health_profile',
        { action: 'add_allergy', allergy: allergyAddMatch[1].trim() },
        cmdCtx
      );
      return reply(`Added ${allergyAddMatch[1].trim()} to your allergy profile. Active allergies: ${res.allergies.join(', ')}.`, 'HEALTH_PROFILE_UPDATE');
    }

    const calTargetMatch = clean.match(/\bset\s+(?:daily\s+)?calorie\s+target\s+(?:to\s+)?(\d+)/i);
    if (calTargetMatch) {
      const res = await runRegisteredCommand('update_health_profile', { action: 'set_targets', calories: Number(calTargetMatch[1]) }, cmdCtx);
      return reply(`Updated your daily calorie target to ${res.daily_calorie_target} kcal.`, 'HEALTH_PROFILE_UPDATE');
    }

    if (/\b(?:show|check|what\s+are)\s+(?:my\s+)?(?:health\s+profile|allergies|diet\s+profile)\b/i.test(clean)) {
      const res = await runRegisteredCommand('update_health_profile', { action: 'get' }, cmdCtx);
      const algTxt = res.allergies.length > 0 ? res.allergies.join(', ') : 'none recorded';
      return reply(
        `Your active diet is ${res.diet}, daily target is ${res.daily_calorie_target} kcal, and recorded allergies are ${algTxt}.`,
        'HEALTH_PROFILE_GET'
      );
    }

    // ── Timer ───────────────────────────────────────────────────────────────
    const timerMatch = clean.match(
      /(?:set|start)?\s*(?:a\s+)?(\d+(?:\.\d+)?)\s*(min|minute|minutes|sec|second|seconds)\s*(?:cooking\s+)?timer(?:\s+(?:for\s+)?(.+))?/i
    );
    if (timerMatch) {
      const val = Number(timerMatch[1]);
      const isSec = timerMatch[2].startsWith('sec');
      const mins = isSec ? val / 60 : val;
      const label = timerMatch[3] ? titleCase(timerMatch[3]) : 'Cooking Timer';
      await runRegisteredCommand('navigate_or_set_timer', { timer_minutes: mins, timer_label: label }, cmdCtx);
      return reply(
        lang === 'ta'
          ? `${label} நேரக்கடிகாரம் ${val} ${isSec ? 'விநாடிகளுக்கு' : 'நிமிடங்களுக்கு'} தொடங்கப்பட்டது.`
          : `Started a ${val} ${isSec ? 'second' : 'minute'} timer for ${label}.`,
        'TIMER'
      );
    }

    // ── Follow-Up Context Commands ("show more", "open first one", "its price", "edit that") ─
    if (['show more', 'more items', 'next items', 'மேலும் காட்டு'].some((p) => clean === p || clean === 'show more')) {
      const lastList = mayaContextService.getLastList(sessionId);
      if (!lastList || lastList.items.length <= lastList.offset) {
        return reply('There are no additional items to show from your last query.', 'FOLLOWUP_MORE');
      }
      const nextSlice = lastList.items.slice(lastList.offset, lastList.offset + 5);
      mayaContextService.setLastListItems(sessionId, lastList.kind, lastList.items, lastList.offset + nextSlice.length);
      artifacts.richCard = {
        type: lastList.kind === 'cart' ? 'cart' : 'pantry',
        title: `More Items (${nextSlice.length})`,
        items: nextSlice.map((i: any) => ({
          id: i.id,
          name: i.name || i.title,
          qty: i.quantity ? `${i.quantity} ${i.unit}` : '',
          badge: i.badge_text || i.status || '',
          urgency: i.urgency,
        })),
      };
      return reply(
        `Showing next ${nextSlice.length}: ${nextSlice.map((i: any) => i.name || i.title).join(', ')}.`,
        'FOLLOWUP_MORE'
      );
    }

    const ordMatch = clean.match(/\b(?:open|show|details?\s+(?:of|for)|select)\s+(?:the\s+)?(first|second|third|fourth|fifth|last)\s*(?:one|item|product|recipe)?\b/);
    if (ordMatch) {
      const idxMap: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4 };
      const lastList = mayaContextService.getLastList(sessionId);
      if (!lastList || lastList.items.length === 0) {
        return reply('Please list your products, cart, or recipes first before selecting an item.', 'FOLLOWUP_ORDINAL');
      }
      const idx = ordMatch[1] === 'last' ? lastList.items.length - 1 : (idxMap[ordMatch[1]] ?? 0);
      const item = lastList.items[idx];
      if (!item) {
        return reply(`There is no ${ordMatch[1]} item in the recent list.`, 'FOLLOWUP_ORDINAL');
      }
      const label = item.name || item.title;
      mayaContextService.setLastEntities(sessionId, [label]);
      if (lastList.kind === 'recipe' || lastList.kind === 'rescue') {
        artifacts.navigateTo = '/food-rescue';
        return reply(`Opening ${label}. It takes ${item.cooking_time_minutes || 20} minutes.`, 'FOLLOWUP_ORDINAL');
      }
      const priceText = Number(item.cost || item.estimated_price || 0) > 0 ? ` priced at ₹${item.cost || item.estimated_price}` : '';
      const expText = item.badge_text ? ` (${item.badge_text})` : '';
      return reply(`${label}: ${item.quantity || 1} ${item.unit || 'pcs'}${priceText}${expText}.`, 'FOLLOWUP_ORDINAL', {
        entities: [label],
      });
    }

    if (/\b(tell me|what is|what's)\s+(its|that|the)\s+price\b|\bhow much does (?:it|that) cost\b/.test(clean)) {
      const ents = mayaContextService.getLastEntities(sessionId);
      const targetName = ents[0];
      if (!targetName) {
        return reply('Which product price would you like me to check?', 'FOLLOWUP_PRICE');
      }
      const res = await runRegisteredCommand('get_price_and_insights', { product_name: targetName }, cmdCtx);
      const items = inventoryService.getInventory(sessionId);
      const match = items.find((i) => i.name.toLowerCase().includes(targetName.toLowerCase()));
      const pCost = match ? Number(match.cost || 0) : 0;
      const hist = res.product_history;
      if (pCost > 0) {
        return reply(`${match!.name} has a recorded cost of ₹${pCost}.`, 'FOLLOWUP_PRICE');
      }
      if (hist && hist.records_count > 0 && hist.latest_price > 0) {
        return reply(`Latest purchase record for ${targetName} is ₹${hist.latest_price}.`, 'FOLLOWUP_PRICE');
      }
      return reply(`No purchase price has been recorded for ${targetName} yet.`, 'FOLLOWUP_PRICE');
    }

    if (/\b(?:edit|update|modify)\s+(?:that|this|the)\s*(?:product|item|one)?\b/.test(clean)) {
      const ents = mayaContextService.getLastEntities(sessionId);
      const targetName = ents[0];
      if (!targetName) {
        return reply('Which product would you like to edit?', 'FOLLOWUP_EDIT');
      }
      const match = inventoryService
        .getInventory(sessionId)
        .find((i) => i.name.toLowerCase().includes(targetName.toLowerCase()));
      if (match) {
        artifacts.uiActions.push({ type: 'open_edit_modal', payload: { id: match.id } });
        return reply(
          `Opening ${match.name} (${match.quantity} ${match.unit}). You can say "update ${match.name} quantity to 3" or "update ${match.name} price to 120".`,
          'FOLLOWUP_EDIT'
        );
      }
      return reply(`Could not find ${targetName} in your active pantry.`, 'FOLLOWUP_EDIT');
    }

    // ── A. Navigation & Scrolling Control ───────────────────────────────────
    if (['go back', 'previous page', 'back page', 'பின்னால் செல்'].some((p) => clean === p || clean === 'go back')) {
      await runRegisteredCommand('navigate_or_set_timer', { ui_action: 'go_back' }, cmdCtx);
      return reply(lang === 'ta' ? 'முந்தைய பக்கத்திற்கு செல்கிறேன்.' : 'Going back to the previous page.', 'NAVIGATE_BACK');
    }
    if (['scroll down', 'page down', 'கீழே நகர்த்து'].some((p) => clean.includes(p))) {
      await runRegisteredCommand('navigate_or_set_timer', { ui_action: 'scroll_down' }, cmdCtx);
      return reply('Scrolling down.', 'UI_SCROLL');
    }
    if (['scroll up', 'page up', 'scroll to top', 'மேலே நகர்த்து'].some((p) => clean.includes(p))) {
      await runRegisteredCommand('navigate_or_set_timer', { ui_action: 'scroll_up' }, cmdCtx);
      return reply('Scrolling up.', 'UI_SCROLL');
    }

    const navMap: Array<[RegExp, string, string]> = [
      [/\b(?:open|go to)\s+(?:my\s+)?(?:smart\s+)?(?:cart|shopping\s*list)\b|\b(?:smart\s+)?(?:cart|shopping\s*list)\s+(?:open|kaatu|kaattu|thira)\s*(?:pannu|panna|pannunga)?\b/, '/cart', 'Smart Cart'],
      [/\b(?:open|go to)\s+(?:use\s*first|expiry\s*tracker)\b|\b(?:use\s*first|expiry\s*tracker)\s+(?:open|kaatu|kaattu|thira)\s*(?:pannu|panna|pannunga)?\b/, '/use-first', 'Use First Expiry Tracker'],
      [/\b(?:open|go to)\s+food\s*rescue\b|\bfood\s*rescue\s+(?:open|kaatu|kaattu|thira)\s*(?:pannu|panna|pannunga)?\b/, '/food-rescue', 'Food Rescue'],
      [/\b(?:open|go to)\s+meal\s*planner\b|\bmeal\s*planner\s+(?:open|kaatu|kaattu|thira)\s*(?:pannu|panna|pannunga)?\b/, '/meal-planner', 'Meal Planner'],
      [/\b(?:open|go to)\s+(?:food\s*waste(?:\s+records)?|insights|analytics)\b|\b(?:food\s*waste|insights|analytics)\s+(?:open|kaatu|kaattu|thira)\s*(?:pannu|panna|pannunga)?\b/, '/insights', 'Kitchen Insights & Food Waste'],
      [/\b(?:open|go to)\s+price\s*(?:intelligence|intel)\b|\bprice\s*(?:intelligence|intel)\s+(?:open|kaatu|kaattu|thira)\s*(?:pannu|panna|pannunga)?\b/, '/price-intelligence', 'Price Intelligence'],
      [/\b(?:open|go to)\s+(?:my\s+)?(?:settings|preferences|profile)\b|\b(?:settings|preferences|profile)\s+(?:open|kaatu|kaattu|thira)\s*(?:pannu|panna|pannunga)?\b/, '/settings', 'Settings & Profile'],
      [/\b(?:open|go to)\s+(?:my\s+)?(?:kitchen|dashboard|home|products)\b|\b(?:my\s+)?(?:kitchen|dashboard|home|products)\s+(?:open|thira)\s*(?:pannu|panna|pannunga)?\b/, '/kitchen', 'My Kitchen Dashboard'],
    ];
    for (const [rx, navPath, label] of navMap) {
      if (rx.test(clean)) {
        await runRegisteredCommand('navigate_or_set_timer', { page: navPath }, cmdCtx);
        const enMsg = `Opening ${label} for you.`;
        return reply(
          lang === 'ta' ? `${label} திறக்கப்படுகிறது.` : enMsg,
          'NAVIGATE',
          { spoken_text_en: enMsg }
        );
      }
    }

    // ── F. Food Waste Statistics & History ──────────────────────────────────
    if (/\b(food\s*waste|waste\s*(?:stats|statistics|history|records|analytics|evlo|summary))\b/.test(clean) || clean.includes('வீணான')) {
      const res = await runRegisteredCommand('get_food_waste_analytics', {}, cmdCtx);
      const msg =
        res.waste_count > 0
          ? `You have ${res.waste_count} wasted item record${res.waste_count > 1 ? 's' : ''} totaling ₹${Number(res.waste_cost || 0).toFixed(0)}, with an overall ${res.efficiency_pct}% zero-waste efficiency ratio.`
          : `Great job! You have zero recorded food waste and ${res.food_saved_count} saved meals.`;
      return reply(msg, 'FOOD_WASTE_STATS');
    }

    // ── C. Expiry Management & Use First Priorities ──────────────────────────
    if (['expir', 'use first', 'eat first', 'காலாவதி', 'முதலில்', 'expire'].some((w) => clean.includes(w))) {
      let scope = 'urgent';
      let label = 'expiring soon';
      if (clean.includes('use first') || clean.includes('eat first')) {
        scope = 'use_first';
        label = 'prioritized to use first';
      } else if (clean.includes('today') || clean.includes('innaiku') || clean.includes('இன்று')) {
        scope = 'today';
        label = 'expiring today';
      } else if (clean.includes('tomorrow') || clean.includes('nalaiku') || clean.includes('நாளை')) {
        scope = 'tomorrow';
        label = 'expiring tomorrow';
      } else if (clean.includes('week') || clean.includes('வாரம்')) {
        scope = 'week';
        label = 'expiring this week';
      } else if (clean.includes('expired') || clean.includes('காலாவதியான')) {
        scope = 'expired';
        label = 'expired';
      } else if (clean.includes('history') || clean.includes('alert') || clean.includes('reminder')) {
        scope = 'alerts';
        label = 'in expiry alerts';
      }

      const res = await runRegisteredCommand('get_expiring_and_use_first', { scope }, cmdCtx);
      const count = res.chosen_count || 0;
      const names = (res.chosen_names || []).slice(0, 8);
      let enMsg =
        count > 0
          ? `You have ${count} item${count > 1 ? 's' : ''} ${label}: ${names.join(', ')}.`
          : `Good news! You have zero items ${label} right now.`;
      if (scope === 'use_first' && count > 0 && res.chosen_details?.[0]?.recommended_usage) {
        enMsg += ` Start with ${res.chosen_details[0].name} (${res.chosen_details[0].badge}): ${res.chosen_details[0].recommended_usage}`;
      }
      if (scope === 'use_first' && (res.expired || []).length > 0) {
        enMsg += ` Note: ${res.expired.length} expired item(s) were separated for safe disposal.`;
      }
      const msg =
        count > 0
          ? lang === 'ta'
            ? `${count} பொருட்கள் உள்ளன: ${names.join(', ')}.`
            : enMsg
          : lang === 'ta'
          ? 'இப்போது அவசரமாக காலாவதியாகும் பொருட்கள் எதுவும் இல்லை.'
          : enMsg;
      return reply(msg, 'EXPIRY_QUERY', { entities: names, spoken_text_en: enMsg });
    }

    // ── Product Health Safety Check ─────────────────────────────────────────
    const healthMatch = clean.match(
      /(?:is\s+(.+?)\s+(?:safe|healthy|good|ok)|check\s+(?:health\s+(?:of|for)\s+)?(.+?)(?:\s+health|\s+safety|\s+for me)?$)/i
    );
    if (healthMatch && (clean.includes('safe') || clean.includes('healthy') || clean.includes('health') || clean.includes('diabetic') || clean.includes('allergy'))) {
      const prod = (healthMatch[1] || healthMatch[2] || '').replace(/\b(for me|to eat|product)\b/gi, '').trim();
      if (prod) {
        const res = await runRegisteredCommand('check_product_health', { product_name: prod }, cmdCtx);
        const nut = res.nutrition || {};
        const warn = res.user_match?.banner
          ? `Warning: ${res.user_match.banner.replace(/[🔴🟡]/g, '').trim()}.`
          : 'No direct conflicts with your health profile.';
        return reply(
          `${res.product_name} has ${nut.sugar ?? 0}g sugar, ${nut.protein ?? 0}g protein, and ${nut.sodium ?? 0}mg sodium per 100g. ${warn}`,
          'HEALTH_CHECK',
          { entities: [res.product_name] }
        );
      }
    }

    // ── D. Shopping List Operations ─────────────────────────────────────────
    if (clean.includes('clear completed') || clean.includes('remove completed')) {
      const res = await runRegisteredCommand('clear_completed_cart_items', {}, cmdCtx);
      if (res.empty) return reply(res.message, 'CART_CLEAR_COMPLETED');
      return reply(res.prompt, 'CART_CLEAR_COMPLETED_CONFIRM');
    }

    if (clean.includes('clear cart') || clean.includes('empty cart') || clean.includes('clear shopping list')) {
      const res = await runRegisteredCommand('request_clear_cart', {}, cmdCtx);
      return reply(res.prompt, 'CART_CLEAR_CONFIRM');
    }

    const markDoneMatch = clean.match(/\b(?:mark|check\s*off|complete)\s+(.+?)\s+(?:as\s+)?(?:completed|done|bought|purchased)\b/i);
    if (markDoneMatch) {
      const target = markDoneMatch[1].replace(/\b(in\s+(?:cart|shopping\s*list)|item)\b/gi, '').trim();
      const res = await runRegisteredCommand('mark_cart_item_completed', { name: target, completed: true }, cmdCtx);
      return reply(
        res.error ? res.error : `Marked ${res.updated.name} as completed in your shopping list.`,
        'CART_MARK_COMPLETED'
      );
    }

    const cartRemove = clean.match(/\b(?:remove|delete)\s+(.+?)\s+(?:from\s+(?:my\s+)?(?:cart|shopping\s*list))\b/i);
    if (cartRemove) {
      const res = await runRegisteredCommand('remove_from_cart', { name: cartRemove[1].trim() }, cmdCtx);
      return reply(res.error ? res.error : `Removed ${res.item_name} from your shopping list.`, 'CART_REMOVE');
    }

    const cartAdd = clean.match(/\b(?:add|buy|put)\s+(.+?)\s+(?:to|on|in)\s+(?:my\s+)?(?:cart|shopping\s*list)\b/i);
    if (cartAdd) {
      const rawCartItem = cartAdd[1].replace(/\b(the|some|a|an|missing)\b/gi, '').trim();
      const isVaguePlaceholder = !rawCartItem || /^(?:ingredients?|items?|products?|something|stuff|things?)$/i.test(rawCartItem);
      const wantsMissingFromRecipe = /\bmissing\b/i.test(cartAdd[1]);

      if (wantsMissingFromRecipe) {
        const lastRec = mayaContextService.getLastRecipe(sessionId);
        const missing: string[] = Array.isArray(lastRec?.missing_items) ? lastRec.missing_items : [];
        if (missing.length > 0) {
          const res = await runRegisteredCommand(
            'add_to_cart',
            { items: missing.map((m) => ({ name: m, quantity: 1, unit: 'pack' })) },
            cmdCtx
          );
          if (res.error) return reply(res.error, 'CART_ADD_ERROR');
          return reply(`Added missing ingredients to your shopping list: ${missing.join(', ')}.`, 'CART_ADD');
        }
        return reply('No recent recipe missing ingredients found. Which specific ingredients would you like to add?', 'CART_ADD_CLARIFY');
      }

      if (isVaguePlaceholder) {
        mayaContextService.setPendingSlot(sessionId, {
          flow: 'ADD_CART',
          step: 'await_name',
          data: {},
          language: lang,
        });
        return reply(
          'Which ingredients or products would you like me to add to your shopping list?',
          'CART_ADD_CLARIFY'
        );
      }

      const parsed = extractQuantityUnitName(rawCartItem);
      if (parsed.name) {
        const res = await runRegisteredCommand(
          'add_to_cart',
          { items: [{ name: parsed.name, quantity: parsed.qty || 1, unit: parsed.unit }] },
          cmdCtx
        );
        if (res.error) return reply(res.error, 'CART_ADD_ERROR');
        const warn = res.pantry_warnings?.[0] ? ` Note: ${res.pantry_warnings[0]}` : '';
        return reply(
          `Added ${parsed.qty || 1} ${parsed.unit} of ${titleCase(parsed.name)} to your shopping list.${warn}`,
          'CART_ADD'
        );
      }
    }

    // ── What should I buy / Low-Stock Recommendations ───────────────────────
    if (/(?:what\s+(?:products?|items?|things?)\s+should\s+i\s+buy|what\s+to\s+buy|low\s*stock|running\s+out\s+of|running\s+low)/i.test(clean)) {
      const res = await runRegisteredCommand('get_shopping_recommendations', {}, cmdCtx);
      const recs = res.recommendations || [];
      if (recs.length === 0) {
        return reply(
          `Your pantry stock levels look good right now. You have ${res.pending_cart_count} pending item(s) in your shopping list.`,
          'SHOPPING_RECOMMENDATIONS'
        );
      }
      const summaryNames = recs.slice(0, 6).map((r: any) => `${r.name} (${r.reason})`).join(', ');
      return reply(
        `You should buy or restock ${recs.length} item${recs.length > 1 ? 's' : ''}: ${summaryNames}.`,
        'SHOPPING_RECOMMENDATIONS',
        { entities: recs.slice(0, 5).map((r: any) => r.name) }
      );
    }

    const budgetMatch = clean.match(
      /(?:set|update|change)\s+(?:my\s+)?(?:grocery\s+|cart\s+)?budget\s+(?:to\s+)?(?:₹|rs\.?|rupees?\s*)?(\d+(?:\.\d+)?)/i
    );
    if (budgetMatch) {
      const amt = Number(budgetMatch[1]);
      const res = await runRegisteredCommand('set_cart_budget', { budget_limit: amt }, cmdCtx);
      return reply(
        res.error ? res.error : `Updated your Smart Cart budget limit to ₹${amt}.`,
        'CART_BUDGET'
      );
    }

    if (['undo cart', 'undo last cart', 'restore cart item'].some((p) => clean.includes(p))) {
      const res = await runRegisteredCommand('cart_checkout_or_undo', { action: 'undo' }, cmdCtx);
      return reply(res.message || 'Checked cart undo history.', 'CART_UNDO');
    }

    if (['checkout cart', 'move cart to pantry', 'restock cart'].some((p) => clean.includes(p))) {
      const res = await runRegisteredCommand('cart_checkout_or_undo', { action: 'checkout' }, cmdCtx);
      return reply(
        res.error ? res.error : `Moved ${res.moved_count} item(s) from your cart into Kitchen Pantry: ${res.moved.join(', ')}.`,
        'CART_CHECKOUT'
      );
    }

    if (['cart', 'shopping list', 'கார்ட்'].some((w) => clean.includes(w))) {
      const res = await runRegisteredCommand('get_smart_cart', {}, cmdCtx);
      const msg =
        res.items_count > 0
          ? `Your shopping list has ${res.items_count} item${res.items_count > 1 ? 's' : ''} totaling ₹${Number(res.budget.total_cost || 0).toFixed(2)}.`
          : 'Your shopping list is currently empty.';
      return reply(msg, 'CART_SHOW');
    }

    // ── E. Meal Planner & Food Rescue ───────────────────────────────────────
    // ── E. Food Rescue Surplus, Mark Rescued, Meal Planner & Recipes ────────
    const rescueActionMatch = clean.match(/\bmark\s+(.+?)\s+as\s+rescued\b|\brescue\s+(?:the\s+|my\s+)?(.+?)$/i);
    if (rescueActionMatch && !clean.includes('recipe') && !clean.includes('suitable') && !clean.includes('opportunities')) {
      const rawTarget = (rescueActionMatch[1] || rescueActionMatch[2] || '').trim();
      const parsed = extractQuantityUnitName(rawTarget);
      if (parsed.name && !['food', 'items', 'surplus'].includes(parsed.name.toLowerCase())) {
        const res = await runRegisteredCommand(
          'mark_food_rescued',
          { name: parsed.name, quantity: parsed.qty ?? undefined, rescue_type: 'donated' },
          cmdCtx
        );
        return reply(
          res.error
            ? res.error
            : `Marked ${res.rescued_quantity} ${res.unit} of ${res.item_name} as rescued and updated your inventory (remaining: ${res.remaining_quantity} ${res.unit}).`,
          res.error ? 'FOOD_RESCUE_BLOCKED' : 'FOOD_RESCUE_COMPLETED'
        );
      }
    }

    if (
      clean.includes('suitable for rescue') ||
      clean.includes('food for rescue') ||
      clean.includes('surplus food') ||
      clean.includes('donate') ||
      clean.includes('rescue food')
    ) {
      const res = await runRegisteredCommand('get_rescue_surplus', {}, cmdCtx);
      const suitable = res.suitable_items || [];
      const excluded = res.excluded_unsafe || [];
      if (suitable.length === 0) {
        const expNote = excluded.length > 0 ? ` (${excluded.length} expired item(s) excluded for safety.)` : '';
        return reply(`No safe surplus or soon-expiring food is currently flagged for rescue.${expNote}`, 'FOOD_RESCUE_SURPLUS');
      }
      const listTxt = suitable
        .slice(0, 5)
        .map((s: any) => `${s.name} (${s.quantity} ${s.unit}, ${s.rescue_channel})`)
        .join(', ');
      const expNote = excluded.length > 0 ? ` ${excluded.length} expired item(s) were excluded as unsafe.` : '';
      return reply(
        `Found ${suitable.length} safe item${suitable.length > 1 ? 's' : ''} suitable for rescue: ${listTxt}.${expNote}`,
        'FOOD_RESCUE_SURPLUS',
        { entities: suitable.slice(0, 5).map((s: any) => s.name) }
      );
    }

    if (clean.includes('meal plan')) {
      const gen = clean.includes('generate') || clean.includes('create') || clean.includes('new');
      const res = await runRegisteredCommand('get_meal_plan', { generate: gen }, cmdCtx);
      const td = res.today;
      return reply(
        `${gen ? 'Generated a fresh weekly plan. ' : ''}Today's plan includes ${td.breakfast.title} for breakfast, ${td.lunch.title} for lunch, and ${td.dinner.title} for dinner.`,
        'MEAL_PLAN'
      );
    }

    if (['cook', 'recipe', 'rescue', 'dinner', 'lunch', 'breakfast', 'சமைக்க', 'குறிப்பு', 'samayal'].some((w) => clean.includes(w))) {
      const focusM = clean.match(/(?:for|with|using|rescue)\s+([a-zA-Z\s]+)$/i);
      const focusRaw = focusM ? focusM[1].trim() : '';
      const isGenericIngredientsPhrase = /^(?:available\s+ingredients?|my\s+ingredients?|pantry\s+ingredients?|kitchen\s+ingredients?)$/i.test(focusRaw);
      const res = await runRegisteredCommand(
        'get_recipes_or_rescue',
        {
          generate_custom: clean.includes('generate') || clean.includes('custom'),
          focus_ingredient: focusRaw && !isGenericIngredientsPhrase ? focusRaw : undefined,
          query: clean.includes('search') ? clean.replace(/search\s+rescue\s*(?:recipes?|opportunities|items)?/i, '').trim() : undefined,
        },
        cmdCtx
      );
      if (res.error) return reply(res.error, 'RECIPES_NONE');
      const rec = res.generated_recipe || res.top_recipes?.[0];
      if (!rec) {
        return reply('No matching recipes could be built from safe available ingredients right now.', 'RECIPES_NONE');
      }
      const title = rec.title || 'Pantry Rescue Dish';
      const mins = rec.cooking_time_minutes || rec.cook_time || 15;
      const availTxt = Array.isArray(rec.available_items) && rec.available_items.length > 0
        ? ` Uses your available ingredients: ${rec.available_items.slice(0, 4).join(', ')}.`
        : '';
      const missTxt = Array.isArray(rec.missing_items) && rec.missing_items.length > 0
        ? ` Missing: ${rec.missing_items.slice(0, 4).join(', ')}.`
        : ' All ingredients are available!';
      return reply(
        `I recommend ${title} (${mins} mins).${availTxt}${missTxt}`,
        'RECIPES',
        { entities: [title] }
      );
    }

    // ── B. Product Management (Delete, Update, Consume, Discard, Filter, Sort, Search, Add) ─
    const deleteMatch = clean.match(/^(?:delete|remove)\s+(?:product\s+|item\s+)?(.+?)(?:\s+from\s+(?:my\s+)?(?:kitchen|pantry|products))?$/i);
    if (deleteMatch) {
      const target = deleteMatch[1].trim();
      const res = await runRegisteredCommand('request_delete_pantry_item', { name: target }, cmdCtx);
      return reply(res.error ? res.error : res.prompt, 'INVENTORY_DELETE_CONFIRM');
    }

    const updateQtyMatch = clean.match(/(?:update|change|set)\s+(.+?)\s+quantity\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*([a-zA-Z]+)?/i);
    if (updateQtyMatch) {
      const res = await runRegisteredCommand(
        'update_pantry_item',
        {
          name: updateQtyMatch[1].trim(),
          quantity: Number(updateQtyMatch[2]),
          unit: updateQtyMatch[3] ? updateQtyMatch[3].trim() : undefined,
        },
        cmdCtx
      );
      return reply(
        res.error
          ? res.error
          : `Updated ${res.updated.name} quantity to ${res.updated.quantity} ${res.updated.unit}.`,
        'INVENTORY_UPDATE_QTY'
      );
    }

    // Clarify ambiguous "update product quantity" or "update milk quantity"
    const ambiguousUpdate = clean.match(/^(?:update|change|set)\s+(?:the\s+|my\s+)?(?:(.+?)\s+)?quantity$/i);
    if (ambiguousUpdate) {
      const prodHint = (ambiguousUpdate[1] || '').replace(/\b(product|item)\b/gi, '').trim();
      if (!prodHint) {
        mayaContextService.setPendingSlot(sessionId, {
          flow: 'UPDATE_PANTRY',
          step: 'await_name',
          data: {},
          language: lang,
        });
        return reply('Which product quantity would you like to update?', 'SLOT_UPDATE_ASK_NAME');
      }
      mayaContextService.setPendingSlot(sessionId, {
        flow: 'UPDATE_PANTRY',
        step: 'await_update_value',
        data: { name: titleCase(prodHint) },
        language: lang,
      });
      return reply(`What new quantity should I set for ${titleCase(prodHint)}?`, 'SLOT_UPDATE_ASK_QTY');
    }

    const updatePriceMatch = clean.match(/(?:update|change|set)\s+(.+?)\s+(?:price|cost)\s+(?:to\s+)?(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)/i);
    if (updatePriceMatch) {
      const res = await runRegisteredCommand(
        'update_pantry_item',
        { name: updatePriceMatch[1].trim(), cost: Number(updatePriceMatch[2]) },
        cmdCtx
      );
      return reply(
        res.error
          ? res.error
          : `Updated ${res.updated.name} price to ₹${res.updated.cost}.`,
        'INVENTORY_UPDATE_PRICE'
      );
    }

    const consumeMatch = clean.match(/\b(?:i\s+)?(?:consumed|finished|used|cooked|ate)\s+(?:the\s+|my\s+)?(.+)/i);
    if (consumeMatch) {
      const cleanedConsume = consumeMatch[1].replace(/\b(in my pantry|from pantry|today)\b/gi, '').trim();
      const parsedConsume = extractQuantityUnitName(cleanedConsume);
      const target = parsedConsume.name || cleanedConsume;
      const res = await runRegisteredCommand(
        'consume_pantry_item',
        { name: target, quantity: parsedConsume.qty ?? undefined },
        cmdCtx
      );
      return reply(
        res.error
          ? res.error
          : res.fully_consumed
          ? `Awesome! Marked ${res.item_name} as consumed and counted toward Food Saved.`
          : `Consumed ${res.consumed_quantity} ${res.unit} of ${res.item_name}. Remaining: ${res.remaining_quantity} ${res.unit}.`,
        'INVENTORY_CONSUME'
      );
    }

    const sortMatch = clean.match(/\bsort\s+(?:products?|pantry|items?)\s+(?:by\s+)?(expiry|name|price|cost)\b/i);
    if (sortMatch) {
      const sortKey = sortMatch[1].toLowerCase() === 'cost' ? 'price' : sortMatch[1].toLowerCase();
      const res = await runRegisteredCommand(
        'get_pantry_inventory',
        { sort: sortKey, apply_ui_filter: true },
        cmdCtx
      );
      return reply(
        `Sorted your ${res.count} products by ${sortKey}: ${res.items.slice(0, 4).map((i: any) => i.name).join(', ')}.`,
        'INVENTORY_SORT'
      );
    }

    const filterCatMatch = clean.match(/\bfilter\s+(?:products?|pantry|items?)\s+(?:by\s+)?([a-zA-Z& ]+)$/i);
    if (filterCatMatch) {
      const cat = titleCase(filterCatMatch[1].replace(/\bcategory\b/i, '').trim());
      const res = await runRegisteredCommand(
        'get_pantry_inventory',
        { category: cat, apply_ui_filter: true },
        cmdCtx
      );
      return reply(
        res.count > 0
          ? `Found ${res.count} item${res.count > 1 ? 's' : ''} in ${cat}: ${res.items.slice(0, 5).map((i: any) => i.name).join(', ')}.`
          : `No active products found in category ${cat}.`,
        'INVENTORY_FILTER'
      );
    }

    const searchProdMatch = clean.match(/^(?:search|find|lookup|show\s+product\s+details\s+(?:for|of))\s+(?:for\s+)?(?:product\s+)?(.+)$/i);
    if (searchProdMatch) {
      const kw = searchProdMatch[1].replace(/\b(?:in my kitchen|in pantry|details)\b/gi, '').trim();
      if (kw) {
        const res = await runRegisteredCommand('get_pantry_inventory', { search: kw, include_catalog: true, apply_ui_filter: true }, cmdCtx);
        if (res.count > 0) {
          const top = res.items[0];
          const priceTxt = top.cost > 0 ? `, cost ₹${top.cost}` : '';
          return reply(
            `Found ${res.count} match${res.count > 1 ? 'es' : ''} in your pantry: ${top.name} (${top.quantity} ${top.unit}${priceTxt}).`,
            'INVENTORY_SEARCH',
            { entities: [top.name] }
          );
        }
        // Fallback: Search Kitchen Mate Food Safety Catalog if product is packaged retail item (e.g., "Complan", "Maggi")
        if (res.catalog_matches && res.catalog_matches.length > 0) {
          const prodName = res.catalog_matches[0].product_name;
          const healthRes = await runRegisteredCommand('check_product_health', { product_name: prodName }, cmdCtx);
          const nut = healthRes.nutrition || {};
          return reply(
            `${healthRes.product_name} is in the food safety catalog: ${nut.sugar ?? 0}g sugar, ${nut.protein ?? 0}g protein per 100g. ${healthRes.user_match?.banner || ''}`.trim(),
            'PRODUCT_CATALOG_SEARCH',
            { entities: [healthRes.product_name] }
          );
        }
        return reply(`No matching product found for "${kw}" in your pantry or catalog.`, 'INVENTORY_SEARCH');
      }
    }

    // Add product with Multi-Turn Slot-Filling when quantity/name is missing!
    if (/^(?:add|put)\b/i.test(clean) || /^(.+?)\s+(?:add\s+pannu|podu)\b/i.test(clean)) {
      const sovAdd = clean.match(/^(.+?)\s+(?:add\s+pannu|podu)\b/i);
      const rawAfterAdd = sovAdd
        ? sovAdd[1].replace(/\b(?:products?|pantry|kitchen|inventory|la)\b/gi, '').trim()
        : clean
            .replace(/^(?:add|put)\s*/i, '')
            .replace(/\s+(?:to|in|into)\s+(?:my\s+)?(?:kitchen|pantry|fridge|products?|inventory|stock)$/i, '')
            .trim();
      if (!rawAfterAdd || ['a product', 'product', 'item', 'an item', 'something', 'new product'].includes(rawAfterAdd)) {
        mayaContextService.setPendingSlot(sessionId, {
          flow: 'ADD_PANTRY',
          step: 'await_name',
          data: {},
          language: lang,
        });
        const enMsg = 'Which product would you like to add to your pantry?';
        return reply(
          lang === 'ta'
            ? 'எந்த பொருளை சமையலறையில் சேர்க்க வேண்டும்?'
            : enMsg,
          'SLOT_ASK_NAME',
          { spoken_text_en: enMsg }
        );
      }

      const parsed = extractQuantityUnitName(rawAfterAdd);
      if (parsed.name && parsed.qty === null) {
        const itemName = titleCase(parsed.name);
        mayaContextService.setPendingSlot(sessionId, {
          flow: 'ADD_PANTRY',
          step: 'await_quantity',
          data: { name: itemName, category: inferCategory(itemName) },
          language: lang,
        });
        const enMsg = `What quantity should I add for ${itemName}?`;
        return reply(
          lang === 'ta'
            ? `${itemName} எவ்வளவு அளவு சேர்க்க வேண்டும்?`
            : enMsg,
          'SLOT_ASK_QTY',
          { spoken_text_en: enMsg }
        );
      }

      if (parsed.name && parsed.qty !== null) {
        const itemName = titleCase(parsed.name);
        const res = await runRegisteredCommand(
          'add_pantry_item',
          { name: itemName, quantity: parsed.qty, unit: parsed.unit, category: inferCategory(itemName) },
          cmdCtx
        );
        if (res.error) return reply(res.error, 'INVENTORY_ADD_ERROR');
        const enMsg = `Added ${res.added.quantity} ${res.added.unit} of ${res.added.name} to your pantry.`;
        return reply(
          lang === 'ta'
            ? `${res.added.quantity} ${res.added.unit} ${res.added.name} சமையலறையில் சேர்க்கப்பட்டது.`
            : enMsg,
          'INVENTORY_ADD',
          { entities: [res.added.name], spoken_text_en: enMsg }
        );
      }
    }

    // ── Insights / Spending / Summary ───────────────────────────────────────
    if (['spend', 'spending', 'price', 'summary', 'briefing', 'insight', 'saved', 'செலவு', 'சுருக்கம்', 'evlo'].some((w) => clean.includes(w))) {
      const res = await runRegisteredCommand('get_price_and_insights', {}, cmdCtx);
      return reply(
        `Your pantry holds ${res.kpis.total_active_items} items worth ₹${Number(res.kpis.total_pantry_value || 0).toFixed(0)} with a ${res.kpis.freshness_score}% freshness score. Monthly spending is ₹${Number(res.spending.current_month_spending || 0).toFixed(0)}.`,
        'INSIGHTS_SUMMARY'
      );
    }

    // ── Show All Products / Pantry List ─────────────────────────────────────
    if (['pantry', 'kitchen', 'inventory', 'products', 'items', 'have', 'பொருட்கள்'].some((w) => clean.includes(w))) {
      const res = await runRegisteredCommand('get_pantry_inventory', {}, cmdCtx);
      const names = res.items.slice(0, 8).map((i: any) => i.name).join(', ');
      const enMsg =
        res.count > 0
          ? `You have ${res.count} product${res.count > 1 ? 's' : ''} in your kitchen including ${names}.`
          : 'Your pantry is currently empty.';
      const msg =
        res.count > 0
          ? lang === 'ta'
            ? `உங்கள் சமையலறையில் ${res.count} பொருட்கள் உள்ளன: ${names}.`
            : enMsg
          : lang === 'ta'
          ? 'உங்கள் சமையலறையில் தற்போது பொருட்கள் எதுவும் இல்லை.'
          : enMsg;
      return reply(msg, 'INVENTORY_LIST', { spoken_text_en: enMsg });
    }

    // ── Friendly Fallback Greeting ──────────────────────────────────────────
    const helpFallbackEn =
      'Hi! I am Maya AI 3.0. Ask me to navigate pages, add or update products, check expiring items, manage your shopping cart, check food waste, or toggle dark mode.';
    return reply(
      lang === 'ta'
        ? 'வணக்கம்! நான் மாயா AI 3.0. பொருட்கள் சேர்க்க, காலாவதி பார்க்க, சமையல் குறிப்புகள், கார்ட் அல்லது சமையல் டைமர் பற்றி கேளுங்கள்.'
        : helpFallbackEn,
      'HELP',
      {
        spoken_text_en: helpFallbackEn,
        suggestions: ["What's expiring tomorrow?", 'Show my products', 'Add milk', 'Show food waste stats'],
      }
    );
  }
}

export const mayaService = new MayaService();
