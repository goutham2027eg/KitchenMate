import { FunctionDeclaration, ThinkingLevel, Type } from '@google/genai';
import {
  getGeminiClient,
  MAYA_TEXT_MODEL,
  MAYA_TRANSCRIBE_MODEL,
  MAYA_TTS_MODEL,
} from '../geminiClient.js';
import { store, todayDateStr } from '../store.js';
import { insightsService } from './insightsService.js';
import { inventoryService } from './inventoryService.js';
import { priceService } from './priceService.js';
import { checkUserMatch, productLookupService } from './productLookupService.js';
import { recipeService } from './recipeService.js';
import {
  addCartItem,
  clearCart,
  getCartItems,
  removeCartItem,
  replenishmentService,
} from './replenishmentService.js';
import { extractGroundingSources, GroundedSource } from './searchGroundingService.js';

interface MayaSessionContext {
  history: Array<{ user: string; maya: string; intent: string; entities: string[]; timestamp: string }>;
  lastEntities: string[];
  lastRecipe: any | null;
  pendingAction: {
    action_type: string;
    params: Record<string, any>;
    prompt: string;
    language: string;
  } | null;
}

class MayaContextService {
  private sessions = new Map<string, MayaSessionContext>();

  private getCtx(sessionId: string): MayaSessionContext {
    let ctx = this.sessions.get(sessionId);
    if (!ctx) {
      ctx = { history: [], lastEntities: [], lastRecipe: null, pendingAction: null };
      this.sessions.set(sessionId, ctx);
    }
    return ctx;
  }

  addTurn(sessionId: string, user: string, maya: string, intent: string, entities: string[] = []) {
    const ctx = this.getCtx(sessionId);
    ctx.history.push({ user, maya, intent, entities, timestamp: new Date().toISOString() });
    if (ctx.history.length > 30) ctx.history.shift();
  }

  getHistory(sessionId: string) {
    return [...this.getCtx(sessionId).history];
  }

  setLastEntities(sessionId: string, entities: string[]) {
    this.getCtx(sessionId).lastEntities = [...entities];
  }

  getLastEntities(sessionId: string): string[] {
    return this.getCtx(sessionId).lastEntities;
  }

  setLastRecipe(sessionId: string, recipe: any) {
    this.getCtx(sessionId).lastRecipe = recipe;
  }

  getLastRecipe(sessionId: string) {
    return this.getCtx(sessionId).lastRecipe;
  }

  setPendingAction(
    sessionId: string,
    actionType: string,
    params: Record<string, any>,
    prompt: string,
    language: string
  ) {
    this.getCtx(sessionId).pendingAction = { action_type: actionType, params, prompt, language };
  }

  getPendingAction(sessionId: string) {
    return this.getCtx(sessionId).pendingAction;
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
// Utilities
// ───────────────────────────────────────────────────────────────────────────

const NUM_WORDS: Record<string, number> = {
  one: 1.0, two: 2.0, three: 3.0, four: 4.0, five: 5.0, six: 6.0, ten: 10.0,
  half: 0.5, quarter: 0.25,
  'ஒன்று': 1.0, 'இரண்டு': 2.0, 'ரெண்டு': 2.0, 'மூன்று': 3.0, 'நான்கு': 4.0, 'ஐந்து': 5.0,
  'அரை': 0.5, 'கால்': 0.25,
  onnu: 1.0, rendu: 2.0, moonu: 3.0, naalu: 4.0, anju: 5.0, arai: 0.5, kaal: 0.25,
};

const UNITS_REGEX =
  /\b(kg|kilogram|kilograms|g|gram|grams|l|liter|liters|litre|litres|ml|milliliter|packets|packet|pack|packs|bottle|bottles|pcs|pieces|cup|cups|கிலோ|கிராம்|லிட்டர்|மில்லி|பாக்கெட்|டப்பா|kilo)\b/i;

function titleCase(str: string): string {
  return str
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function detectLanguage(text: string): string {
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 0x0b80 && code <= 0x0bff) return 'ta';
  }
  return 'en';
}

function cleanForSpeech(text: string): string {
  return String(text || '')
    .replace(/[*_`#>-]+/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripDataUri(b64: string, defaultMime = 'image/jpeg'): { mimeType: string; data: string } {
  const m = String(b64 || '').match(/^data:([^;]+);base64,(.+)$/);
  if (m) return { mimeType: m[1], data: m[2] };
  return { mimeType: defaultMime, data: String(b64 || '') };
}

function extractQuantityUnitName(text: string): [number | null, string, string] {
  let qty: number | null = null;
  let unit = 'pcs';
  let clean = text.trim();

  const tokens = clean.split(/\s+/);
  if (tokens.length > 0) {
    const first = tokens[0].toLowerCase();
    if (first in NUM_WORDS) {
      qty = NUM_WORDS[first];
      clean = tokens.slice(1).join(' ');
    } else if (!Number.isNaN(Number(first)) && first !== '') {
      qty = Number(first);
      clean = tokens.slice(1).join(' ');
    }
  }

  const uMatch = clean.match(UNITS_REGEX);
  if (uMatch) {
    const rawU = uMatch[1].toLowerCase();
    if (['kg', 'kilogram', 'kilograms', 'கிலோ', 'kilo'].includes(rawU)) unit = 'kg';
    else if (['g', 'gram', 'grams', 'கிராம்'].includes(rawU)) unit = 'g';
    else if (['l', 'liter', 'liters', 'litre', 'litres', 'லிட்டர்'].includes(rawU)) unit = 'L';
    else if (['ml', 'milliliter', 'மில்லி'].includes(rawU)) unit = 'ml';
    else if (['packet', 'packets', 'pack', 'packs', 'பாக்கெட்'].includes(rawU)) unit = 'pack';
    else if (['bottle', 'bottles', 'டப்பா'].includes(rawU)) unit = 'bottle';
    clean = clean.replace(uMatch[0], '').trim();
  }

  clean = clean
    .replace(/\b(?:of|a|an|the|to|my)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  return [qty, unit, clean];
}

// ───────────────────────────────────────────────────────────────────────────
// Gemini 4 Hydrogen Function Declarations (15 Live Kitchen Tools)
// ───────────────────────────────────────────────────────────────────────────

const MAYA_TOOLS: FunctionDeclaration[] = [
  {
    name: 'get_pantry_inventory',
    description: 'Get the list of active items in the user kitchen pantry with quantities, expiry status, days left, and costs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        category: { type: Type.STRING, description: 'Optional category filter (Dairy, Produce, Bakery, Pantry, Snacks, Beverages, etc.)' },
        search: { type: Type.STRING, description: 'Optional product name keyword to filter by.' },
      },
    },
  },
  {
    name: 'add_pantry_item',
    description: 'Add a grocery item to the user kitchen pantry inventory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Product name (e.g., Fresh Milk, Onions, Maggi Noodles).' },
        quantity: { type: Type.NUMBER, description: 'Numeric quantity (default 1).' },
        unit: { type: Type.STRING, description: 'Unit like kg, g, L, ml, pack, bottle, pcs.' },
        category: { type: Type.STRING, description: 'Category: Produce, Dairy, Bakery, Pantry, Snacks, Beverages, Spices, Frozen, Meat & Eggs, General.' },
        expiry_days_from_today: { type: Type.NUMBER, description: 'Optional number of days until expiry (e.g. 3 for 3 days from now, 0 for today).' },
        cost: { type: Type.NUMBER, description: 'Optional purchase price in INR.' },
        store_name: { type: Type.STRING, description: 'Optional store name (e.g., DMart, BigBasket, Local Market).' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_pantry_item',
    description: 'Update quantity, expiry date, or cost of an existing item in the pantry by name.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Existing product name to match.' },
        quantity: { type: Type.NUMBER, description: 'New remaining quantity.' },
        expiry_days_from_today: { type: Type.NUMBER, description: 'Updated days until expiry.' },
        cost: { type: Type.NUMBER, description: 'Updated cost in INR.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'consume_pantry_item',
    description: 'Mark a pantry item as consumed / cooked / finished (counts as Food Saved).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Product name in pantry to mark consumed.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'discard_pantry_item',
    description: 'Mark a spoiled or expired pantry item as discarded and log it in the food waste tracker.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Product name in pantry to discard.' },
        reason: { type: Type.STRING, description: 'Reason such as expired, spoiled, or leftover.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'request_delete_pantry_item',
    description: 'Request user confirmation before permanently deleting a pantry item.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Product name to delete.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_expiring_and_use_first',
    description: 'Get items that are expired, expiring today, or expiring soon (Use First priority list).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        scope: { type: Type.STRING, description: 'Optional: all, urgent, today, or expired.' },
      },
    },
  },
  {
    name: 'get_recipes_or_rescue',
    description: 'Find recipes matching current pantry ingredients or generate a custom zero-waste Food Rescue recipe for a specific expiring ingredient.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        generate_custom: { type: Type.BOOLEAN, description: 'Set true to generate a brand-new custom rescue recipe tailored to expiring items.' },
        focus_ingredient: { type: Type.STRING, description: 'Optional specific ingredient to cook with or rescue.' },
      },
    },
  },
  {
    name: 'get_smart_cart',
    description: 'Get all items in the Smart Replenishment Cart along with budget limit, total cost, and over-budget status.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'add_to_cart',
    description: 'Add one or more grocery items to the Smart Replenishment Cart. Automatically checks if already in pantry.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        items: {
          type: Type.ARRAY,
          description: 'List of items to add to cart.',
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
    name: 'remove_from_cart',
    description: 'Remove a specific item from the shopping cart by name.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Item name to remove from cart.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'set_cart_budget',
    description: 'Set or update the monthly grocery budget limit in INR for the Smart Cart Budget Protector.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        budget_limit: { type: Type.NUMBER, description: 'Budget limit amount in INR (e.g. 3000).' },
      },
      required: ['budget_limit'],
    },
  },
  {
    name: 'check_product_health',
    description: 'Run Kitchen Mate 18-group health & allergen safety check on any packaged food product against the user health profile (allergies, diabetes, hypertension, diet).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        product_name: { type: Type.STRING, description: 'Packaged product name, e.g., Maggi Noodles, Bournvita, Complan, Amul Milk, Lays.' },
      },
      required: ['product_name'],
    },
  },
  {
    name: 'get_price_and_insights',
    description: 'Get pantry total value, monthly grocery spending, inflation alerts, food saved vs wasted, and freshness score.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        product_name: { type: Type.STRING, description: 'Optional product name to check its purchase price history.' },
      },
    },
  },
  {
    name: 'navigate_or_set_timer',
    description: 'Navigate to a Kitchen Mate dashboard page or start a live hands-free kitchen cooking timer.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        page: {
          type: Type.STRING,
          description: 'Route path: /kitchen, /use-first, /food-rescue, /cart, /price-intelligence, /insights, or /settings.',
        },
        timer_minutes: { type: Type.NUMBER, description: 'Optional cooking timer duration in minutes (can be fractional like 0.5 for 30 sec).' },
        timer_label: { type: Type.STRING, description: 'Label for the cooking timer (e.g., Boil Dal, Steep Chai, Pressure Cooker).' },
      },
    },
  },
];

interface TurnArtifacts {
  actionsExecuted: string[];
  richCard: Record<string, any> | null;
  navigateTo: string | null;
  timer: { label: string; seconds: number } | null;
  refreshUi: boolean;
  requiresConfirmation: boolean;
  pendingPrompt: string | null;
  suggestions: string[];
}

// ───────────────────────────────────────────────────────────────────────────
// Maya AI 3.0 Supercharged Orchestrator
// ───────────────────────────────────────────────────────────────────────────

class MayaService {
  /**
   * Proactive Kitchen Briefing shown when opening Maya or asking for a status overview.
   */
  getKitchenBriefing(sessionId: string, lang = 'en') {
    const useFirst = inventoryService.getUseFirstItems(sessionId);
    const stats = inventoryService.getStats(sessionId);
    const budget = replenishmentService.getBudgetSummary(sessionId);
    const urgent = useFirst.urgent || [];
    const expired = useFirst.expired || [];
    const profile = store.getOrCreateHealthProfile(sessionId);

    const urgentNames = urgent.slice(0, 3).map((i: any) => i.name);
    const aiReady = Boolean(getGeminiClient());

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
        ? [
            'எது காலாவதியாகிறது?',
            'இன்று என்ன சமைக்கலாம்?',
            'கார்ட் காட்டு',
            'மாத செலவு எவ்வளவு?',
          ]
        : [
            urgent.length > 0 ? `Rescue recipe for ${urgent[0].name}` : 'What can I cook today?',
            "What's expiring soon?",
            'Is Maggi safe for me?',
            'Set a 5 min cooking timer',
            'Kitchen spending summary',
          ];

    return {
      ai_powered: aiReady,
      model: aiReady ? MAYA_TEXT_MODEL : 'local-fast-engine',
      tts_available: aiReady,
      transcribe_available: aiReady,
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

  /**
   * Studio Neural TTS via Gemini 3.8 Flash Lite TTS (returns WAV base64).
   */
  async synthesizeSpeech(text: string, lang = 'en'): Promise<{ audio_base64: string; mime_type: string } | null> {
    const ai = getGeminiClient();
    if (!ai) return null;

    const clean = cleanForSpeech(text).slice(0, 550);
    if (!clean) return null;

    try {
      const response = await ai.models.generateContent({
        model: MAYA_TTS_MODEL,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: clean,
                speechMetadata: {
                  style:
                    lang === 'ta'
                      ? 'Warm, natural, friendly Tamil and English female kitchen voice assistant'
                      : 'Warm, articulate, friendly female kitchen assistant at a crisp conversational pace',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
        },
      });

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (base64Audio) {
        return { audio_base64: base64Audio, mime_type: 'audio/wav' };
      }
      return null;
    } catch (err) {
      console.warn('[Maya TTS] Falling back to browser speech synthesis:', (err as Error)?.message || err);
      return null;
    }
  }

  /**
   * Studio Audio Transcription via Gemini 3.5 Transcribe (supports English, Tamil, Tanglish).
   */
  async transcribeAudio(audioBase64: string, mimeType = 'audio/webm', lang = 'en'): Promise<string> {
    const ai = getGeminiClient();
    if (!ai) {
      throw new Error('Studio audio transcription requires GEMINI_API_KEY.');
    }
    const stripped = stripDataUri(audioBase64, mimeType);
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

  /**
   * Main entrypoint for voice, text, or multimodal photo commands.
   */
  async processQuery(
    sessionId: string,
    text: string,
    requestedLang = 'en',
    options: { pageContext?: string; imageBase64?: string | null } = {}
  ): Promise<Record<string, any>> {
    const rawText = (text || '').trim();
    const hasImage = Boolean(options.imageBase64);

    if (!rawText && !hasImage) {
      const msg =
        requestedLang === 'ta'
          ? 'நான் கேட்கிறேன். சமையலறையில் என்ன உதவி வேண்டும்?'
          : 'I am listening. How can I help you in the kitchen today?';
      return { spoken_text: msg, display_text: msg, language: requestedLang, state: 'IDLE' };
    }

    const effectiveText = rawText || 'Identify the food or label in this photo, check its safety for my profile, and tell me how to use it.';
    const lang = detectLanguage(effectiveText) === 'ta' ? 'ta' : requestedLang || 'en';

    // 1. Resolve Pending Sensitive Confirmations First (Deterministic Safety Gate)
    const pending = mayaContextService.getPendingAction(sessionId);
    if (pending && !hasImage) {
      const cleanLower = effectiveText.toLowerCase();
      if (/(?:^|\s)(?:yes|yep|sure|confirm|proceed|ok|okay|do it|ஆம்|சரி|ஆமாம்|kandippa|sari|aam)(?:$|\s|[.,!?])/.test(cleanLower)) {
        return this.executeConfirmedAction(sessionId, pending, lang);
      }
      if (/(?:^|\s)(?:no|nope|cancel|stop|nevermind|don't|dont|இல்லை|வேண்டாம்|vendaam|illai|venam)(?:$|\s|[.,!?])/.test(cleanLower)) {
        mayaContextService.clearPendingAction(sessionId);
        const spoken =
          lang === 'ta' ? 'சரி, செயல்பாடு ரத்து செய்யப்பட்டது.' : 'Understood. The action has been cancelled.';
        mayaContextService.addTurn(sessionId, effectiveText, spoken, 'CONFIRMATION_NO');
        return {
          spoken_text: spoken,
          display_text: spoken,
          language: lang,
          state: 'IDLE',
          suggestions: ["What's expiring soon?", 'What can I cook today?'],
        };
      }
    }

    // 2. High-sensitivity Reset Data gate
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

    // 3. Primary Path: Gemini 4 Hydrogen Agentic Orchestrator (with 15 Live Kitchen Tools + Vision)
    const ai = getGeminiClient();
    if (ai) {
      try {
        return await this.runGeminiAgent(sessionId, effectiveText, lang, options);
      } catch (err) {
        console.warn('[Maya Gemini Agent] Error, falling back to local engine:', (err as Error)?.message || err);
      }
    }

    // 4. Deterministic Local Smart Engine (Instant fallback when offline or no GEMINI_API_KEY)
    return this.runLocalSmartEngine(sessionId, effectiveText, lang);
  }

  /**
   * Executes a multi-step Gemini 4 Hydrogen tool-calling loop with real Kitchen Mate state mutations.
   */
  private async runGeminiAgent(
    sessionId: string,
    userText: string,
    lang: string,
    options: { pageContext?: string; imageBase64?: string | null }
  ): Promise<Record<string, any>> {
    const ai = getGeminiClient()!;
    const artifacts: TurnArtifacts = {
      actionsExecuted: [],
      richCard: null,
      navigateTo: null,
      timer: null,
      refreshUi: false,
      requiresConfirmation: false,
      pendingPrompt: null,
      suggestions: [],
    };

    const user = store.ensureUserSession(sessionId);
    const healthProfile = store.getOrCreateHealthProfile(sessionId);
    const recentHistory = mayaContextService.getHistory(sessionId).slice(-6);

    const systemInstruction = `You are Maya AI 3.0, the super-intelligent voice & kitchen assistant built into Kitchen Mate.
Today's date is ${todayDateStr(0)}. Current page: ${options.pageContext || '/kitchen'}.
User health profile: diet=${healthProfile.diet || user.diet_mode}, allergies=${JSON.stringify(healthProfile.allergies || [])}, conditions=${JSON.stringify(healthProfile.conditions || [])}.

Capabilities & Rules:
- Always call the real Kitchen Mate tools to read or modify pantry inventory, expiry items, recipes, smart cart, budget, product health verdicts, price history, timers, or navigation. Never invent pantry items or prices.
- Use Google Search whenever the user asks about live supermarket prices, food safety recalls, USDA/FSSAI shelf-life rules, up-to-date nutrition facts, seasonal produce availability, or culinary techniques outside their local pantry.
- You can chain multiple tool calls in one turn (e.g., check expiring items -> generate a rescue recipe -> add missing items to cart).
- Be concise, warm, and voice-friendly: respond in 1 to 3 short spoken-friendly sentences with NO markdown asterisks, NO bullet syntax, and NO emojis in your response text so Text-to-Speech sounds completely natural.
- Respond in ${lang === 'ta' ? 'natural Tamil (தமிழ்) with clear kitchen terms' : 'clear, natural English'}.
- For prices, always use Indian Rupees (₹).
- If the user sent a photo, inspect it carefully for ingredients, packaged food labels, or expiry dates, and answer directly.`;

    const contents: any[] = [];
    for (const turn of recentHistory) {
      contents.push({ role: 'user', parts: [{ text: turn.user }] });
      contents.push({ role: 'model', parts: [{ text: turn.maya }] });
    }

    const userParts: any[] = [{ text: userText }];
    if (options.imageBase64) {
      const stripped = stripDataUri(options.imageBase64, 'image/jpeg');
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
        if (!groundingSourcesMap.has(s.uri)) {
          groundingSourcesMap.set(s.uri, s);
        }
      }

      const functionCalls = response.functionCalls;
      if (!functionCalls || functionCalls.length === 0) {
        finalReplyText = (response.text || '').trim();
        break;
      }

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) {
        contents.push(modelContent);
      }

      const toolResponseParts: any[] = [];
      for (const call of functionCalls) {
        const result = await this.executeTool(
          sessionId,
          call.name || '',
          (call.args || {}) as Record<string, any>,
          lang,
          artifacts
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
          ? 'நான் உதவ தயாராக உள்ளேன். சமையலறை பொருட்கள் அல்லது சமையல் குறிப்புகள் பற்றி கேளுங்கள்.'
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
      engine: MAYA_TEXT_MODEL,
      actions_executed: artifacts.actionsExecuted,
      grounding_sources: groundingSources,
      rich_card: artifacts.richCard,
      navigate_to: artifacts.navigateTo,
      timer: artifacts.timer,
      refresh_ui: artifacts.refreshUi,
      requires_confirmation: artifacts.requiresConfirmation,
      pending_prompt: artifacts.pendingPrompt,
      suggestions,
      state: artifacts.requiresConfirmation ? 'MAYA_SPEAKING' : 'IDLE',
    };
  }

  /**
   * Executes a single Kitchen Mate tool call and records UI artifacts.
   */
  private async executeTool(
    sessionId: string,
    name: string,
    args: Record<string, any>,
    lang: string,
    artifacts: TurnArtifacts
  ): Promise<any> {
    switch (name) {
      case 'get_pantry_inventory': {
        let items = inventoryService.getInventory(sessionId, args.category || null, 'active');
        if (args.search) {
          const q = String(args.search).toLowerCase();
          items = items.filter((i) => i.name.toLowerCase().includes(q));
        }
        mayaContextService.setLastEntities(sessionId, items.slice(0, 5).map((i) => i.name));
        artifacts.actionsExecuted.push(`Checked Pantry (${items.length} items)`);
        if (items.length > 0 && !artifacts.richCard) {
          artifacts.richCard = {
            type: 'pantry',
            title: `Active Pantry (${items.length})`,
            items: items.slice(0, 5).map((i) => ({
              name: i.name,
              qty: `${i.quantity} ${i.unit}`,
              badge: i.badge_text,
              urgency: i.urgency,
            })),
          };
        }
        return {
          count: items.length,
          items: items.slice(0, 20).map((i) => ({
            id: i.id,
            name: i.name,
            category: i.category,
            quantity: i.quantity,
            unit: i.unit,
            expiry_date: i.expiry_date,
            days_left: i.days_left,
            status: i.status,
            cost: i.cost,
          })),
        };
      }

      case 'add_pantry_item': {
        const itemName = titleCase(String(args.name || 'Grocery Item'));
        const qty = Number(args.quantity || 1) > 0 ? Number(args.quantity || 1) : 1;
        const unit = String(args.unit || 'pcs');
        const category = String(args.category || 'Pantry');
        const expDate =
          args.expiry_days_from_today !== undefined && args.expiry_days_from_today !== null
            ? todayDateStr(Math.round(Number(args.expiry_days_from_today)))
            : null;
        const added = inventoryService.addItem({
          sessionId,
          name: itemName,
          category,
          quantity: qty,
          unit,
          expiryDate: expDate,
          cost: Number(args.cost || 0) || 0,
          storeName: args.store_name || null,
          expirySource: 'maya_voice',
        });
        artifacts.actionsExecuted.push(`Added ${qty} ${unit} ${itemName} to Pantry`);
        artifacts.refreshUi = true;
        mayaContextService.setLastEntities(sessionId, [itemName]);
        return { added: { id: added.id, name: added.name, quantity: added.quantity, unit: added.unit, expiry_date: added.expiry_date } };
      }

      case 'update_pantry_item': {
        const q = String(args.name || '').toLowerCase();
        const items = inventoryService.getInventory(sessionId);
        const match = items.find((i) => i.name.toLowerCase().includes(q));
        if (!match) return { error: `Item '${args.name}' not found in pantry.` };
        const patch: Record<string, any> = {};
        if (args.quantity !== undefined) patch.quantity = Number(args.quantity);
        if (args.cost !== undefined) patch.cost = Number(args.cost);
        if (args.expiry_days_from_today !== undefined) {
          patch.expiry_date = todayDateStr(Math.round(Number(args.expiry_days_from_today)));
        }
        const updated = inventoryService.updateItem(sessionId, match.id, patch);
        artifacts.actionsExecuted.push(`Updated ${match.name}`);
        artifacts.refreshUi = true;
        return { updated };
      }

      case 'consume_pantry_item': {
        const q = String(args.name || '').toLowerCase();
        const items = inventoryService.getInventory(sessionId);
        const match = items.find((i) => i.name.toLowerCase().includes(q));
        if (!match) return { error: `Could not find '${args.name}' in active pantry.` };
        inventoryService.markItemConsumed(sessionId, match.id);
        artifacts.actionsExecuted.push(`Saved Food: ${match.name}`);
        artifacts.refreshUi = true;
        return { consumed: true, item_name: match.name };
      }

      case 'discard_pantry_item': {
        const q = String(args.name || '').toLowerCase();
        const items = inventoryService.getInventory(sessionId);
        const match = items.find((i) => i.name.toLowerCase().includes(q));
        if (!match) return { error: `Could not find '${args.name}' in active pantry.` };
        inventoryService.markItemDiscarded(sessionId, match.id, String(args.reason || 'expired'), match.cost || 0);
        artifacts.actionsExecuted.push(`Logged Waste: ${match.name}`);
        artifacts.refreshUi = true;
        return { discarded: true, item_name: match.name };
      }

      case 'request_delete_pantry_item': {
        const q = String(args.name || '').toLowerCase();
        const items = inventoryService.getInventory(sessionId);
        const match = items.find((i) => i.name.toLowerCase().includes(q));
        if (!match) return { error: `Could not find '${args.name}' in pantry.` };
        const prompt =
          lang === 'ta'
            ? `உங்கள் சமையலறையிலிருந்து ${match.name}-ஐ நீக்கவா?`
            : `Are you sure you want to remove ${match.name} from your pantry?`;
        mayaContextService.setPendingAction(sessionId, 'INVENTORY_DELETE', { id: match.id, name: match.name }, prompt, lang);
        artifacts.requiresConfirmation = true;
        artifacts.pendingPrompt = prompt;
        return { requires_confirmation: true, prompt };
      }

      case 'get_expiring_and_use_first': {
        const uf = inventoryService.getUseFirstItems(sessionId);
        const urgent = uf.urgent || [];
        const expired = uf.expired || [];
        const topNames = [...urgent, ...expired].slice(0, 4).map((i: any) => i.name);
        mayaContextService.setLastEntities(sessionId, topNames);
        artifacts.actionsExecuted.push(`Scanned Expiry Radar (${urgent.length} urgent)`);
        if (urgent.length > 0 || expired.length > 0) {
          artifacts.richCard = {
            type: 'pantry',
            title: `Use First Alerts (${urgent.length + expired.length})`,
            items: [...urgent, ...expired].slice(0, 4).map((i: any) => ({
              name: i.name,
              qty: `${i.quantity} ${i.unit}`,
              badge: i.badge_text,
              urgency: i.urgency,
            })),
          };
          artifacts.suggestions = [
            urgent[0] ? `Generate rescue recipe for ${urgent[0].name}` : 'What can I cook?',
            'Open Use First page',
          ];
        }
        return {
          urgent: urgent.map((i: any) => ({ name: i.name, days_left: i.days_left, expiry_date: i.expiry_date, status: i.status })),
          expired: expired.map((i: any) => ({ name: i.name, days_left: i.days_left, expiry_date: i.expiry_date })),
        };
      }

      case 'get_recipes_or_rescue': {
        let focusId: number | null = null;
        if (args.focus_ingredient) {
          const q = String(args.focus_ingredient).toLowerCase();
          const match = inventoryService.getInventory(sessionId).find((i) => i.name.toLowerCase().includes(q));
          if (match) focusId = match.id;
        }

        if (args.generate_custom || focusId !== null) {
          const rescue = await recipeService.generatePantryRescueRecipe(sessionId, focusId);
          mayaContextService.setLastRecipe(sessionId, rescue);
          artifacts.actionsExecuted.push(`Generated Recipe: ${rescue.title}`);
          artifacts.richCard = {
            type: 'recipe',
            title: rescue.title,
            cook_time: rescue.cooking_time_minutes,
            difficulty: rescue.difficulty,
            description: rescue.description,
            ingredients: (rescue.ingredients || []).slice(0, 5).map((ing: any) => ing.name || String(ing)),
            missing_items: [],
          };
          artifacts.suggestions = ['Open Food Rescue', 'Set a cooking timer'];
          return { generated_recipe: rescue };
        }

        const matched = recipeService.matchRecipesForUser(sessionId);
        if (matched.length > 0) {
          const top = matched[0];
          mayaContextService.setLastRecipe(sessionId, top);
          artifacts.actionsExecuted.push(`Matched ${matched.length} Recipes`);
          artifacts.richCard = {
            type: 'recipe',
            title: top.title || top.name,
            cook_time: top.cooking_time_minutes || top.cook_time || 20,
            difficulty: top.difficulty || 'Easy',
            match_pct: top.match_percentage,
            description: top.description,
            ingredients: (top.available_items || []).slice(0, 5),
            missing_items: (top.missing_items || []).slice(0, 4),
          };
          if (top.missing_items?.length > 0) {
            artifacts.suggestions = ['Add missing ingredients to cart', 'Generate custom rescue recipe'];
          }
          return {
            top_recipes: matched.slice(0, 3).map((r) => ({
              title: r.title,
              cook_time: r.cooking_time_minutes,
              match_percentage: r.match_percentage,
              available_items: r.available_items,
              missing_items: r.missing_items,
            })),
          };
        }

        const rescue = await recipeService.generatePantryRescueRecipe(sessionId);
        mayaContextService.setLastRecipe(sessionId, rescue);
        artifacts.actionsExecuted.push(`Generated Recipe: ${rescue.title}`);
        return { generated_recipe: rescue };
      }

      case 'get_smart_cart': {
        const items = getCartItems(sessionId);
        const budget = replenishmentService.getBudgetSummary(sessionId);
        artifacts.actionsExecuted.push(`Checked Smart Cart (${items.length} items)`);
        artifacts.richCard = {
          type: 'cart',
          title: `Smart Cart • ₹${Number(budget.total_cost || 0).toFixed(0)}`,
          status: budget.status_message,
          is_over_budget: budget.is_over_budget,
          items: items.slice(0, 5).map((i) => ({
            name: i.name,
            qty: `${i.quantity} ${i.unit}`,
            price: i.estimated_price > 0 ? `₹${i.item_total}` : 'Est.',
          })),
        };
        return { items_count: items.length, items: items.slice(0, 15), budget };
      }

      case 'add_to_cart': {
        const list = Array.isArray(args.items) ? args.items : [];
        const added: any[] = [];
        const warnings: string[] = [];
        for (const it of list) {
          const nm = titleCase(String(it.name || ''));
          if (!nm) continue;
          const awareness = replenishmentService.checkPantryAwareness(sessionId, nm);
          if (awareness.has_usable_stock && awareness.warning_message) {
            warnings.push(awareness.warning_message);
          }
          const row = addCartItem({
            sessionId,
            name: nm,
            quantity: Number(it.quantity || 1) || 1,
            unit: String(it.unit || 'pcs'),
          });
          added.push(row);
        }
        if (added.length > 0) {
          artifacts.actionsExecuted.push(`Added ${added.map((a) => a.name).join(', ')} to Cart`);
          artifacts.refreshUi = true;
        }
        const budget = replenishmentService.getBudgetSummary(sessionId);
        return { added_count: added.length, added, pantry_warnings: warnings, budget };
      }

      case 'remove_from_cart': {
        const q = String(args.name || '').toLowerCase();
        const items = getCartItems(sessionId);
        const match = items.find((i) => i.name.toLowerCase().includes(q));
        if (!match) return { error: `'${args.name}' is not in your shopping cart.` };
        removeCartItem(sessionId, match.id, true);
        artifacts.actionsExecuted.push(`Removed ${match.name} from Cart`);
        artifacts.refreshUi = true;
        return { removed: true, item_name: match.name };
      }

      case 'set_cart_budget': {
        const limit = Math.max(0, Number(args.budget_limit || 0));
        const updated = store.updateCartSettings(sessionId, { budget_limit: limit });
        const budget = replenishmentService.getBudgetSummary(sessionId);
        artifacts.actionsExecuted.push(`Set Cart Budget to ₹${limit}`);
        artifacts.refreshUi = true;
        return { settings: updated, budget };
      }

      case 'check_product_health': {
        const productName = String(args.product_name || '').trim();
        if (!productName) return { error: 'Product name is required.' };
        const info = await productLookupService.fetchIngredients(productName);
        const profile = store.getOrCreateHealthProfile(sessionId);
        const healthCheck = productLookupService.checkHealthProfile(
          info.classification || {},
          profile,
          info.nutrition || {}
        );
        const userMatch = checkUserMatch(info.verdict || {}, profile);
        artifacts.actionsExecuted.push(`Health Check: ${info.product_name}`);
        artifacts.richCard = {
          type: 'health',
          product_name: info.product_name,
          nutrition: info.nutrition,
          banner: userMatch.banner,
          user_in_avoid: userMatch.user_in_avoid,
          user_in_limit: userMatch.user_in_limit,
          avoid_count: (info.verdict?.avoid_for || []).length,
          limit_count: (info.verdict?.limit_for || []).length,
          safe_count: (info.verdict?.safe_for || []).length,
          allergy_alerts: healthCheck.allergy_alerts,
          condition_alerts: healthCheck.condition_alerts,
        };
        artifacts.suggestions = [`Add ${info.product_name} to pantry`, `Add ${info.product_name} to cart`];
        return {
          product_name: info.product_name,
          nutrition: info.nutrition,
          user_match: userMatch,
          health_check: healthCheck,
          avoid_groups: (info.verdict?.avoid_for || []).slice(0, 5).map((g: any) => `${g.group}: ${g.reason}`),
          limit_groups: (info.verdict?.limit_for || []).slice(0, 4).map((g: any) => `${g.group}: ${g.reason}`),
        };
      }

      case 'get_price_and_insights': {
        const insights = insightsService.getInsights(sessionId);
        const priceSummary = priceService.getPriceIntelligenceSummary(sessionId);
        let productHistory = null;
        if (args.product_name) {
          productHistory = priceService.getProductPriceHistory(sessionId, String(args.product_name));
        }
        artifacts.actionsExecuted.push('Analyzed Kitchen Insights & Prices');
        artifacts.richCard = {
          type: 'insights',
          title: 'Kitchen Intelligence',
          pantry_value: insights.kpis.total_pantry_value,
          freshness_score: insights.kpis.freshness_score,
          monthly_spending: priceSummary.spending.current_month_spending,
          food_saved_count: insights.kpis.food_saved_count,
          waste_cost: insights.kpis.waste_cost,
        };
        return {
          kpis: insights.kpis,
          spending: priceSummary.spending,
          rising_products: priceSummary.rising_products.slice(0, 3),
          product_history: productHistory,
        };
      }

      case 'navigate_or_set_timer': {
        const out: Record<string, any> = {};
        if (args.page) {
          const allowed = ['/kitchen', '/use-first', '/meal-planner', '/food-rescue', '/cart', '/price-intelligence', '/insights', '/settings'];
          const p = String(args.page).trim();
          if (allowed.includes(p)) {
            artifacts.navigateTo = p;
            artifacts.actionsExecuted.push(`Opening ${p}`);
            out.navigating_to = p;
          }
        }
        if (args.timer_minutes && Number(args.timer_minutes) > 0) {
          const secs = Math.max(5, Math.round(Number(args.timer_minutes) * 60));
          const label = String(args.timer_label || 'Kitchen Timer').trim();
          artifacts.timer = { label, seconds: secs };
          artifacts.actionsExecuted.push(`Timer: ${label} (${args.timer_minutes}m)`);
          out.timer_started = { label, seconds: secs };
        }
        return out;
      }

      default:
        return { error: `Unknown tool: ${name}` };
    }
  }

  private buildContextualSuggestions(artifacts: TurnArtifacts, lang: string): string[] {
    if (lang === 'ta') {
      return ['எது காலாவதியாகிறது?', 'என்ன சமைக்கலாம்?', 'கார்ட் காட்டு'];
    }
    if (artifacts.timer) return ['What can I cook now?', 'Open Food Rescue'];
    if (artifacts.richCard?.type === 'cart') return ['Set budget to ₹3000', 'Open Cart page'];
    if (artifacts.richCard?.type === 'insights') return ['Open Price Intelligence', 'Show expiring items'];
    return ["What's expiring soon?", 'Suggest a rescue recipe', 'Check my cart total'];
  }

  private executeConfirmedAction(sessionId: string, pending: any, lang: string) {
    const actionType = pending.action_type;
    const params = pending.params || {};
    mayaContextService.clearPendingAction(sessionId);

    if (actionType === 'INVENTORY_DELETE') {
      if (params.id) inventoryService.deleteItem(sessionId, params.id);
      const name = params.name || 'Product';
      const resp =
        lang === 'ta'
          ? `${name} சமையலறையிலிருந்து நீக்கப்பட்டது.`
          : `${name} has been removed from your pantry.`;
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

    if (actionType === 'CART_CLEAR') {
      clearCart(sessionId);
      const resp =
        lang === 'ta' ? 'கார்ட் வெற்றிகரமாக அழிக்கப்பட்டது.' : 'Your shopping cart has been emptied.';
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
      for (const n of names) {
        addCartItem({ sessionId, name: titleCase(n), quantity: 1.0, unit: 'pcs' });
      }
      const resp =
        lang === 'ta'
          ? `${names.join(', ')} கார்ட்டில் சேர்க்கப்பட்டன.`
          : `Added ${names.join(', ')} to your shopping cart.`;
      return {
        spoken_text: resp,
        display_text: resp,
        action_executed: actionType,
        actions_executed: [`Added ${names.length} items to Cart`],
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

  /**
   * Upgraded Local Fast Engine (handles timers, navigation, health checks, consume, budget, and all classic intents offline).
   */
  private async runLocalSmartEngine(sessionId: string, rawText: string, lang: string): Promise<Record<string, any>> {
    const clean = rawText
      .toLowerCase()
      .replace(/^(?:hey\s+maya|maya|ஹே\s*மாயா|மாயா)\s*[,:-]?\s*/i, '')
      .trim();

    const artifacts: TurnArtifacts = {
      actionsExecuted: [],
      richCard: null,
      navigateTo: null,
      timer: null,
      refreshUi: false,
      requiresConfirmation: false,
      pendingPrompt: null,
      suggestions: [],
    };

    // 1. Cooking Timer
    const timerMatch = clean.match(/(?:set|start)?\s*(?:a\s+)?(\d+(?:\.\d+)?)\s*(min|minute|minutes|sec|second|seconds)\s*(?:cooking\s+)?timer(?:\s+(?:for\s+)?(.+))?/i);
    if (timerMatch) {
      const val = Number(timerMatch[1]);
      const isSec = timerMatch[2].startsWith('sec');
      const mins = isSec ? val / 60 : val;
      const label = timerMatch[3] ? titleCase(timerMatch[3]) : 'Cooking Timer';
      await this.executeTool(sessionId, 'navigate_or_set_timer', { timer_minutes: mins, timer_label: label }, lang, artifacts);
      const resp =
        lang === 'ta'
          ? `${label} நேரக்கடிகாரம் ${val} ${isSec ? 'விநாடிகளுக்கு' : 'நிமிடங்களுக்கு'} தொடங்கப்பட்டது.`
          : `Started a ${val} ${isSec ? 'second' : 'minute'} timer for ${label}.`;
      mayaContextService.addTurn(sessionId, rawText, resp, 'TIMER');
      return {
        spoken_text: resp,
        display_text: resp,
        timer: artifacts.timer,
        actions_executed: artifacts.actionsExecuted,
        language: lang,
        engine: 'local-fast-engine',
        state: 'IDLE',
      };
    }

    // 2. Direct Navigation
    const navMap: Array<[RegExp, string, string]> = [
      [/\b(?:open|go to|show)\s+(?:my\s+)?(?:smart\s+)?cart\b/, '/cart', 'Smart Cart'],
      [/\b(?:open|go to|show)\s+use\s*first\b/, '/use-first', 'Use First'],
      [/\b(?:open|go to|show)\s+food\s*rescue\b/, '/food-rescue', 'Food Rescue'],
      [/\b(?:open|go to|show)\s+price\s*intelligence\b/, '/price-intelligence', 'Price Intelligence'],
      [/\b(?:open|go to|show)\s+insights\b/, '/insights', 'Kitchen Insights'],
      [/\b(?:open|go to|show)\s+settings\b/, '/settings', 'Settings'],
      [/\b(?:open|go to)\s+(?:my\s+)?kitchen\b/, '/kitchen', 'My Kitchen'],
    ];
    for (const [rx, path, label] of navMap) {
      if (rx.test(clean)) {
        const resp = `Opening ${label} for you.`;
        mayaContextService.addTurn(sessionId, rawText, resp, 'NAVIGATE');
        return {
          spoken_text: resp,
          display_text: resp,
          navigate_to: path,
          actions_executed: [`Opening ${label}`],
          language: lang,
          engine: 'local-fast-engine',
          state: 'IDLE',
        };
      }
    }

    // 3. Product Health Safety Check ("Is Maggi safe?", "Check Bournvita health")
    const healthMatch = clean.match(/(?:is\s+(.+?)\s+(?:safe|healthy|good|ok)|check\s+(?:health\s+(?:of|for)\s+)?(.+?)(?:\s+health|\s+safety|\s+for me)?$)/i);
    if (healthMatch && (clean.includes('safe') || clean.includes('healthy') || clean.includes('health') || clean.includes('diabetic') || clean.includes('allergy'))) {
      const prod = (healthMatch[1] || healthMatch[2] || '').replace(/\b(for me|to eat|product)\b/gi, '').trim();
      if (prod) {
        const res = await this.executeTool(sessionId, 'check_product_health', { product_name: prod }, lang, artifacts);
        const nut = res.nutrition || {};
        const warn = res.user_match?.banner
          ? `Warning: ${res.user_match.banner.replace(/[🔴🟡]/g, '').trim()}.`
          : 'No direct conflicts with your health profile.';
        const resp = `${res.product_name} has ${nut.sugar ?? 0}g sugar, ${nut.protein ?? 0}g protein, and ${nut.sodium ?? 0}mg sodium per 100g. ${warn}`;
        mayaContextService.addTurn(sessionId, rawText, resp, 'HEALTH_CHECK', [res.product_name]);
        return {
          spoken_text: resp,
          display_text: resp,
          rich_card: artifacts.richCard,
          actions_executed: artifacts.actionsExecuted,
          suggestions: artifacts.suggestions,
          language: lang,
          engine: 'local-fast-engine',
          state: 'IDLE',
        };
      }
    }

    // 4. Mark Consumed / Food Saved
    const consumeMatch = clean.match(/\b(?:i\s+)?(?:consumed|finished|used|cooked|ate)\s+(?:the\s+|my\s+)?(.+)/i);
    if (consumeMatch) {
      const target = consumeMatch[1].replace(/\b(in my pantry|from pantry|today)\b/gi, '').trim();
      const res = await this.executeTool(sessionId, 'consume_pantry_item', { name: target }, lang, artifacts);
      const resp = res.consumed
        ? `Awesome! Marked ${res.item_name} as consumed and counted toward Food Saved.`
        : `I could not find ${target} in your active pantry.`;
      mayaContextService.addTurn(sessionId, rawText, resp, 'CONSUME');
      return {
        spoken_text: resp,
        display_text: resp,
        actions_executed: artifacts.actionsExecuted,
        refresh_ui: artifacts.refreshUi,
        language: lang,
        engine: 'local-fast-engine',
        state: 'IDLE',
      };
    }

    // 5. Budget Limit Update
    const budgetMatch = clean.match(/(?:set|update|change)\s+(?:my\s+)?(?:grocery\s+|cart\s+)?budget\s+(?:to\s+)?(?:₹|rs\.?|rupees?\s*)?(\d+(?:\.\d+)?)/i);
    if (budgetMatch) {
      const amt = Number(budgetMatch[1]);
      await this.executeTool(sessionId, 'set_cart_budget', { budget_limit: amt }, lang, artifacts);
      const resp = `Updated your Smart Cart budget limit to ₹${amt}.`;
      return {
        spoken_text: resp,
        display_text: resp,
        actions_executed: artifacts.actionsExecuted,
        refresh_ui: true,
        language: lang,
        engine: 'local-fast-engine',
        state: 'IDLE',
      };
    }

    // 6. Expiring / Use First
    if (['expir', 'use first', 'காலாவதி', 'முதலில்'].some((w) => clean.includes(w))) {
      const res = await this.executeTool(sessionId, 'get_expiring_and_use_first', {}, lang, artifacts);
      const list = clean.includes('expired') ? res.expired : res.urgent;
      const resp =
        list.length > 0
          ? `${list.map((i: any) => i.name).slice(0, 4).join(', ')} need immediate attention. Would you like a rescue recipe?`
          : 'Good news! You have no urgent expiring items right now.';
      mayaContextService.addTurn(sessionId, rawText, resp, 'USE_FIRST');
      return {
        spoken_text: resp,
        display_text: resp,
        rich_card: artifacts.richCard,
        actions_executed: artifacts.actionsExecuted,
        suggestions: artifacts.suggestions,
        language: lang,
        engine: 'local-fast-engine',
        state: 'IDLE',
      };
    }

    // 7. Recipes / Food Rescue
    if (['cook', 'recipe', 'rescue', 'dinner', 'lunch', 'breakfast', 'சமைக்க', 'குறிப்பு'].some((w) => clean.includes(w))) {
      const focusM = clean.match(/(?:for|with|using)\s+([a-zA-Z\s]+)$/i);
      const res = await this.executeTool(
        sessionId,
        'get_recipes_or_rescue',
        { generate_custom: clean.includes('generate') || clean.includes('rescue'), focus_ingredient: focusM ? focusM[1].trim() : undefined },
        lang,
        artifacts
      );
      const rec = res.generated_recipe || res.top_recipes?.[0];
      const title = rec?.title || 'Pantry Rescue Dish';
      const mins = rec?.cooking_time_minutes || rec?.cook_time || 15;
      const resp = `I recommend making ${title}. It takes about ${mins} minutes using your kitchen ingredients.`;
      mayaContextService.addTurn(sessionId, rawText, resp, 'RECIPES', [title]);
      return {
        spoken_text: resp,
        display_text: resp,
        rich_card: artifacts.richCard,
        actions_executed: artifacts.actionsExecuted,
        suggestions: artifacts.suggestions,
        language: lang,
        engine: 'local-fast-engine',
        state: 'IDLE',
      };
    }

    // 8. Cart Add / List / Total / Clear
    if (clean.includes('clear cart') || clean.includes('empty cart')) {
      const prompt = 'Are you sure you want to clear your entire shopping cart?';
      mayaContextService.setPendingAction(sessionId, 'CART_CLEAR', {}, prompt, lang);
      return { spoken_text: prompt, display_text: prompt, requires_confirmation: true, pending_prompt: prompt, language: lang, state: 'MAYA_SPEAKING' };
    }
    const cartAdd = clean.match(/\b(?:add|buy)\s+(.+?)\s+(?:to\s+(?:my\s+)?(?:cart|shopping\s*list))\b/i);
    if (cartAdd) {
      const [qty, unit, name] = extractQuantityUnitName(cartAdd[1]);
      await this.executeTool(sessionId, 'add_to_cart', { items: [{ name, quantity: qty || 1, unit }] }, lang, artifacts);
      const resp = `Added ${qty || 1} ${unit} of ${titleCase(name)} to your Smart Cart.`;
      return { spoken_text: resp, display_text: resp, actions_executed: artifacts.actionsExecuted, refresh_ui: true, language: lang, engine: 'local-fast-engine', state: 'IDLE' };
    }
    if (clean.includes('cart') || clean.includes('shopping list') || clean.includes('கார்ட்')) {
      const res = await this.executeTool(sessionId, 'get_smart_cart', {}, lang, artifacts);
      const resp =
        res.items_count > 0
          ? `Your Smart Cart has ${res.items_count} items totaling ₹${Number(res.budget.total_cost || 0).toFixed(2)}.`
          : 'Your shopping cart is currently empty.';
      return { spoken_text: resp, display_text: resp, rich_card: artifacts.richCard, actions_executed: artifacts.actionsExecuted, language: lang, engine: 'local-fast-engine', state: 'IDLE' };
    }

    // 9. Add to Pantry
    const addPantry = clean.match(/\b(?:add|put)\s+(.+?)(?:\s+to\s+(?:my\s+)?(?:kitchen|pantry|fridge))?$/i);
    if (addPantry && clean.startsWith('add ')) {
      const [qty, unit, name] = extractQuantityUnitName(addPantry[1]);
      if (name) {
        await this.executeTool(sessionId, 'add_pantry_item', { name, quantity: qty || 1, unit }, lang, artifacts);
        const resp = `Added ${qty || 1} ${unit} of ${titleCase(name)} to your pantry.`;
        return { spoken_text: resp, display_text: resp, actions_executed: artifacts.actionsExecuted, refresh_ui: true, language: lang, engine: 'local-fast-engine', state: 'IDLE' };
      }
    }

    // 10. Insights / Spending / Briefing
    if (['spend', 'spending', 'price', 'summary', 'briefing', 'insight', 'waste', 'saved', 'செலவு', 'சுருக்கம்'].some((w) => clean.includes(w))) {
      const res = await this.executeTool(sessionId, 'get_price_and_insights', {}, lang, artifacts);
      const resp = `Your pantry holds ${res.kpis.total_active_items} items worth ₹${Number(res.kpis.total_pantry_value || 0).toFixed(0)} with a ${res.kpis.freshness_score}% freshness score. Monthly spending is ₹${Number(res.spending.current_month_spending || 0).toFixed(0)}.`;
      return { spoken_text: resp, display_text: resp, rich_card: artifacts.richCard, actions_executed: artifacts.actionsExecuted, language: lang, engine: 'local-fast-engine', state: 'IDLE' };
    }

    // 11. Pantry List
    if (['pantry', 'kitchen', 'inventory', 'have', 'பொருட்கள்'].some((w) => clean.includes(w))) {
      const res = await this.executeTool(sessionId, 'get_pantry_inventory', {}, lang, artifacts);
      const names = res.items.slice(0, 5).map((i: any) => i.name).join(', ');
      const resp =
        res.count > 0
          ? `You have ${res.count} items in your kitchen including ${names}.`
          : 'Your pantry is currently empty.';
      return { spoken_text: resp, display_text: resp, rich_card: artifacts.richCard, actions_executed: artifacts.actionsExecuted, language: lang, engine: 'local-fast-engine', state: 'IDLE' };
    }

    // 12. Friendly Help / Greeting
    const resp =
      lang === 'ta'
        ? 'வணக்கம்! நான் மாயா AI 3.0. காலாவதியாகும் பொருட்கள், சமையல் குறிப்புகள், உணவு பாதுகாப்பு, கார்ட் அல்லது சமையல் டைமர் பற்றி கேளுங்கள்.'
        : 'Hi! I am Maya AI 3.0. Ask me to check expiring items, generate rescue recipes, verify packaged food health, manage your pantry or cart, or start a cooking timer.';
    mayaContextService.addTurn(sessionId, rawText, resp, 'HELP');
    return {
      spoken_text: resp,
      display_text: resp,
      language: lang,
      engine: 'local-fast-engine',
      suggestions: ["What's expiring soon?", 'Suggest a rescue recipe', 'Is Maggi safe for me?', 'Set a 5 min timer'],
      state: 'IDLE',
    };
  }
}

export const mayaService = new MayaService();
