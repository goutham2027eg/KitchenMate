import { sqliteClient } from '../db/sqliteClient.js';
import { eventManager } from '../eventManager.js';
import { store, todayDateStr, nowTimestamp } from '../store.js';
import { inventoryService } from '../services/inventoryService.js';
import { expiryReminderService } from '../services/expiryReminderService.js';
import { parseReminderNaturalLanguage } from './expiryReminderParser.js';
import { recipeService } from '../services/recipeService.js';
import { checkUserMatch, productLookupService } from '../services/productLookupService.js';
import {
  addCartItem,
  applyCartUndo,
  clearCart,
  getCartItems,
  replenishmentService,
  removeCartItem,
  updateCartItem,
} from '../services/replenishmentService.js';
import { mealPlanService } from '../services/mealPlanService.js';
import { priceService } from '../services/priceService.js';
import { insightsService } from '../services/insightsService.js';
import { memoryService } from '../ai/memory/memoryService.js';
import { autonomousPlanner } from '../ai/planner/autonomousPlanner.js';
import { searchGroundingService, GroundedSource } from '../services/searchGroundingService.js';
import { sanitizeUntrustedInput } from '../security/promptGuard.js';
import { MAYA_VOICE_PRESETS } from './mayaTtsAdapter.js';
import { normalizeLanguagePref, type MayaLanguageMode, type MayaLanguagePreference } from './mayaLanguageEngine.js';

export interface VoicePreset {
  key: string;
  label: string;
  gender: 'girl' | 'boy';
  language: string;
  description: string;
  accent?: string;
  defaultRate?: number;
  defaultPitch?: 'low' | 'mid' | 'high';
  browserVoiceHints?: string[];
}

export const VOICE_PRESETS: VoicePreset[] = MAYA_VOICE_PRESETS.map((p) => ({
  key: p.key,
  label: p.label,
  gender: p.gender,
  language: p.language,
  description: p.description,
  accent: p.accent,
  defaultRate: p.defaultRate,
  defaultPitch: p.defaultPitch,
  browserVoiceHints: p.browserVoiceHints,
}));

export const MAYA_TOOL_GROUPS: Record<string, string[]> = {
  pantry: [
    'add_inventory_item',
    'remove_inventory_item',
    'update_inventory_item',
    'list_inventory',
    'search_inventory',
    'consume_inventory_item',
    'check_pantry_expiry',
    'get_kitchen_insights',
    'list_expiry_reminders',
    'schedule_expiry_reminder',
    'cancel_expiry_reminder',
  ],
  recipes: [
    'find_recipes_by_ingredients',
    'open_recipe',
    'get_recipe_details',
    'next_recipe_step',
    'previous_recipe_step',
    'set_recipe_timer',
    'cancel_recipe_timer',
    'mark_recipe_complete',
    'filter_recipes_diet_allergies',
    'calculate_ingredient_quantities',
    'manage_family_recipes',
    'recommend_food_rescue',
    'suggest_ingredient_substitute',
  ],
  products: ['lookup_product_ingredients', 'get_product_verdict', 'check_allergens'],
  health: ['add_allergy', 'remove_allergy', 'update_health_profile', 'get_health_profile'],
  navigation: ['navigate_to', 'go_back', 'close_modal', 'open_modal', 'scroll_to_section'],
  settings: ['toggle_theme', 'set_language', 'export_data', 'clear_chat_history'],
  ambient: ['set_quiet_mode', 'cancel_quiet_mode', 'set_jarvis_mode', 'undo_last_action'],
  cart: [
    'get_replenishment_cart',
    'add_to_replenishment_cart',
    'update_cart_item_quantity',
    'remove_from_cart',
    'clear_shopping_cart',
    'explain_cart_replacements',
    'explain_restock_removals',
    'get_cart_budget_status',
    'undo_cart_change',
  ],
  complaints: ['add_complaint', 'get_complaints', 'resolve_complaint'],
  planning: [
    'get_today_meal_plan',
    'generate_weekly_meal_plan',
    'set_meal_plan_slot',
    'compare_store_prices',
    'record_purchase_price',
    'create_autonomous_plan',
  ],
  intelligence: [
    'remember_preference',
    'recall_memories',
    'manage_voice_routine',
    'get_daily_kitchen_briefing',
    'web_research',
  ],
};

export interface MayaToolDeclaration {
  name: string;
  group: string;
  side_effects: 'read' | 'write' | 'destructive';
  requires_confirmation: boolean;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required: string[];
  };
}

export const MAYA_TOOLS_REGISTRY: MayaToolDeclaration[] = [
  // PANTRY
  {
    name: 'add_inventory_item',
    group: 'pantry',
    side_effects: 'write',
    requires_confirmation: false,
    description:
      'Adds an ingredient or grocery item to the user pantry inventory with quantity, unit, category, and optional expiry date (YYYY-MM-DD or +Nd).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Ingredient or product name, e.g. Tomatoes, Amul Milk, Paneer.' },
        quantity: { type: 'number', description: 'Numeric quantity (default 1).' },
        unit: { type: 'string', description: 'Unit such as kg, g, L, ml, pcs, pack (default pcs).' },
        category: { type: 'string', description: 'Produce, Dairy, Pantry, Bakery, Spices, Meat & Eggs, Frozen, Beverages, Snacks, General.' },
        expiry: { type: 'string', description: 'Expiry date YYYY-MM-DD or relative +3d / tomorrow.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'remove_inventory_item',
    group: 'pantry',
    side_effects: 'destructive',
    requires_confirmation: true,
    description: 'Deletes an item from the user pantry. Requires explicit user confirmation (confirm: true).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of item to remove.' },
        confirm: { type: 'boolean', description: 'Must be true once user confirms deletion.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_inventory_item',
    group: 'pantry',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Updates quantity (including relative deltas like -0.5 or "half"), unit, category, or expiry_date of an existing pantry item.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the pantry item.' },
        field: { type: 'string', description: "One of 'quantity', 'unit', 'category', 'expiry_date'." },
        new_value: { type: 'string', description: 'New value (or delta/fraction like -1 or half for quantity).' },
      },
      required: ['name', 'field', 'new_value'],
    },
  },
  {
    name: 'list_inventory',
    group: 'pantry',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Lists active items currently in the pantry/fridge with quantities and expiry status.',
    parameters: {
      type: 'object',
      properties: {
        filter_category: { type: 'string', description: 'Optional category filter (Produce, Dairy, All, etc.).' },
      },
      required: [],
    },
  },
  {
    name: 'search_inventory',
    group: 'pantry',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Searches pantry inventory by partial item name.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keyword.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'consume_inventory_item',
    group: 'pantry',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Marks a pantry item (or specific quantity) as used/consumed so Food Saved stats update.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Item name consumed.' },
        quantity: { type: 'number', description: 'Optional quantity consumed.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'check_pantry_expiry',
    group: 'pantry',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Returns expired and soon-to-expire pantry items sorted by urgency.',
    parameters: {
      type: 'object',
      properties: {
        days_threshold: { type: 'number', description: 'Days ahead to check (default 3).' },
      },
      required: [],
    },
  },
  {
    name: 'get_kitchen_insights',
    group: 'pantry',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Gets kitchen efficiency, food saved vs wasted cost, and waste breakdown insights.',
    parameters: {
      type: 'object',
      properties: {
        range: { type: 'string', description: 'all, 7d, or 30d.' },
      },
      required: [],
    },
  },

  // RECIPES & COOKING
  {
    name: 'find_recipes_by_ingredients',
    group: 'recipes',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Matches Kitchen Mate recipes to the user pantry and expiring ingredients while honoring allergies and diet.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional ingredient or dish keyword.' },
      },
      required: [],
    },
  },
  {
    name: 'open_recipe',
    group: 'recipes',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Starts interactive voice Cooking Mode for a recipe by name or ID.',
    parameters: {
      type: 'object',
      properties: {
        recipe_name: { type: 'string', description: 'Name of the dish or recipe.' },
        recipe_id: { type: 'number', description: 'Optional recipe numeric ID.' },
      },
      required: [],
    },
  },
  {
    name: 'get_recipe_details',
    group: 'recipes',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Fetches ingredients, prep time, and full step instructions for a recipe.',
    parameters: {
      type: 'object',
      properties: {
        recipe_name: { type: 'string', description: 'Recipe name to inspect.' },
      },
      required: ['recipe_name'],
    },
  },
  {
    name: 'next_recipe_step',
    group: 'recipes',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Advances the active Cooking Mode overlay to the next step.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'previous_recipe_step',
    group: 'recipes',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Goes back to the previous step in active Cooking Mode.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'set_recipe_timer',
    group: 'recipes',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Starts an on-screen audible cooking timer in the browser.',
    parameters: {
      type: 'object',
      properties: {
        minutes: { type: 'number', description: 'Duration in minutes.' },
        label: { type: 'string', description: 'Timer label, e.g. Simmer Dal.' },
      },
      required: ['minutes'],
    },
  },
  {
    name: 'cancel_recipe_timer',
    group: 'recipes',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Cancels the active browser cooking timer.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'mark_recipe_complete',
    group: 'recipes',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Completes the active Cooking Mode session.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'filter_recipes_diet_allergies',
    group: 'recipes',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Filters recipes strictly removing user allergies and applying diet preference.',
    parameters: {
      type: 'object',
      properties: {
        diet_mode: { type: 'string', description: 'veg, vegan, non-veg, keto, etc.' },
        allergens: { type: 'string', description: 'Comma-separated allergens to exclude.' },
      },
      required: [],
    },
  },
  {
    name: 'calculate_ingredient_quantities',
    group: 'recipes',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Scales recipe ingredient amounts to a target number of servings.',
    parameters: {
      type: 'object',
      properties: {
        recipe_name: { type: 'string', description: 'Recipe name.' },
        servings: { type: 'number', description: 'Desired servings count.' },
      },
      required: ['recipe_name', 'servings'],
    },
  },
  {
    name: 'manage_family_recipes',
    group: 'recipes',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Lists or adds family heirloom recipes.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'list or filter.' },
        source_person: { type: 'string', description: 'Family member name filter.' },
      },
      required: [],
    },
  },
  {
    name: 'recommend_food_rescue',
    group: 'recipes',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Generates immediate Food Rescue recipe recommendations for expiring ingredients.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'suggest_ingredient_substitute',
    group: 'recipes',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Suggests culinary substitutes for a missing or allergenic ingredient cross-checked with pantry stock and user allergies.',
    parameters: {
      type: 'object',
      properties: {
        ingredient: { type: 'string', description: 'Missing or unwanted ingredient (e.g. curd, buttermilk, egg, ghee, paneer).' },
      },
      required: ['ingredient'],
    },
  },

  // PRODUCT SAFETY & HEALTH
  {
    name: 'lookup_product_ingredients',
    group: 'products',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Looks up packaged food ingredients, nutrition, additives, and allergen profile.',
    parameters: {
      type: 'object',
      properties: {
        product_name: { type: 'string', description: 'Product name or brand.' },
      },
      required: ['product_name'],
    },
  },
  {
    name: 'get_product_verdict',
    group: 'products',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Evaluates whether a packaged food is Safe, Limit, or Avoid for this user health profile.',
    parameters: {
      type: 'object',
      properties: {
        product_name: { type: 'string', description: 'Product name.' },
      },
      required: ['product_name'],
    },
  },
  {
    name: 'check_allergens',
    group: 'products',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Checks a list of ingredients or dish against the user registered allergies.',
    parameters: {
      type: 'object',
      properties: {
        ingredients_text: { type: 'string', description: 'Dish or comma-separated ingredients.' },
      },
      required: ['ingredients_text'],
    },
  },
  {
    name: 'add_allergy',
    group: 'health',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Adds a food allergy to the user persistent health profile.',
    parameters: {
      type: 'object',
      properties: {
        allergy: { type: 'string', description: 'Allergen to add (e.g. peanuts, dairy, gluten).' },
      },
      required: ['allergy'],
    },
  },
  {
    name: 'remove_allergy',
    group: 'health',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Removes a food allergy from the user health profile.',
    parameters: {
      type: 'object',
      properties: {
        allergy: { type: 'string', description: 'Allergen to remove.' },
      },
      required: ['allergy'],
    },
  },
  {
    name: 'update_health_profile',
    group: 'health',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Updates diet preference (veg, vegan, non-veg) or health conditions (diabetes, hypertension).',
    parameters: {
      type: 'object',
      properties: {
        diet: { type: 'string', description: 'Diet preference.' },
        condition: { type: 'string', description: 'Optional health condition to add.' },
      },
      required: [],
    },
  },
  {
    name: 'get_health_profile',
    group: 'health',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Reads user allergies, diet mode, and health conditions.',
    parameters: { type: 'object', properties: {}, required: [] },
  },

  // NAVIGATION & FULL APP CONTROL
  {
    name: 'navigate_to',
    group: 'navigation',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Navigates the Kitchen Mate app smoothly to any screen (/kitchen, /recipes, /cart, /meal-planner, /food-rescue, /price-intelligence, /use-first, /insights, /settings, /assistant).',
    parameters: {
      type: 'object',
      properties: {
        page: { type: 'string', description: 'Route path or page name.' },
      },
      required: ['page'],
    },
  },
  {
    name: 'go_back',
    group: 'navigation',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Navigates back in browser history.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'close_modal',
    group: 'navigation',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Closes an open dialog/modal on the screen.',
    parameters: {
      type: 'object',
      properties: { modal_id: { type: 'string', description: 'Optional modal element ID.' } },
      required: [],
    },
  },
  {
    name: 'open_modal',
    group: 'navigation',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Opens a UI modal such as addItemModal or smartScannerModal.',
    parameters: {
      type: 'object',
      properties: { modal_id: { type: 'string', description: 'Modal DOM ID.' } },
      required: ['modal_id'],
    },
  },
  {
    name: 'scroll_to_section',
    group: 'navigation',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Smoothly scrolls to a section on the current page.',
    parameters: {
      type: 'object',
      properties: { section_id: { type: 'string', description: 'Section ID or keyword.' } },
      required: ['section_id'],
    },
  },
  {
    name: 'toggle_theme',
    group: 'settings',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Switches the UI between light and dark theme.',
    parameters: {
      type: 'object',
      properties: { mode: { type: 'string', description: "'light', 'dark', or omit to toggle." } },
      required: [],
    },
  },
  {
    name: 'set_language',
    group: 'settings',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Changes companion language between English/Tanglish (en) and Tamil (ta).',
    parameters: {
      type: 'object',
      properties: { language: { type: 'string', description: "'en', 'ta', 'en-IN', or 'ta-IN'." } },
      required: ['language'],
    },
  },
  {
    name: 'export_data',
    group: 'settings',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Triggers download of the user Kitchen Mate backup JSON.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'clear_chat_history',
    group: 'settings',
    side_effects: 'destructive',
    requires_confirmation: false,
    description: 'Clears saved chat conversation turns for the active session.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'set_quiet_mode',
    group: 'ambient',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Mutes proactive alerts/chimes for N minutes.',
    parameters: {
      type: 'object',
      properties: { minutes: { type: 'number', description: 'Minutes to stay quiet (default 30).' } },
      required: [],
    },
  },
  {
    name: 'cancel_quiet_mode',
    group: 'ambient',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Turns off quiet mode immediately.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'set_jarvis_mode',
    group: 'ambient',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Updates JARVIS autonomy mode (full_control, assist_only, off).',
    parameters: {
      type: 'object',
      properties: { mode: { type: 'string', description: 'full_control, assist_only, or off.' } },
      required: ['mode'],
    },
  },
  {
    name: 'undo_last_action',
    group: 'ambient',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Undoes the most recent reversible inventory or cart action.',
    parameters: { type: 'object', properties: {}, required: [] },
  },

  // SMART CART
  {
    name: 'get_replenishment_cart',
    group: 'cart',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Lists items in Smart Cart along with estimated spend.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'add_to_replenishment_cart',
    group: 'cart',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Adds grocery item(s) to Smart Cart with automatic pantry-duplication awareness.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Grocery item name.' },
        quantity: { type: 'number', description: 'Quantity (default 1).' },
        unit: { type: 'string', description: 'Unit (default pcs).' },
        force: { type: 'boolean', description: 'Set true to bypass duplicate-in-pantry check.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_cart_item_quantity',
    group: 'cart',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Updates the quantity or unit of an existing item in Smart Cart.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Cart item name to update.' },
        quantity: { type: 'number', description: 'New numeric quantity (> 0).' },
        unit: { type: 'string', description: 'Optional unit (kg, g, L, ml, pcs, pack).' },
      },
      required: ['name', 'quantity'],
    },
  },
  {
    name: 'remove_from_cart',
    group: 'cart',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Removes an item from Smart Cart.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Item name to remove from cart.' } },
      required: ['name'],
    },
  },
  {
    name: 'clear_shopping_cart',
    group: 'cart',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Clears all items from Smart Cart (reversible via undo).',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'explain_cart_replacements',
    group: 'cart',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Explains auto-replenishment items added due to expiry or low stock.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'explain_restock_removals',
    group: 'cart',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Explains items auto-cleared from Smart Cart after restocking.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'get_cart_budget_status',
    group: 'cart',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Returns Smart Cart budget limit, estimated spend, and remaining budget.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'undo_cart_change',
    group: 'cart',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Reverts the last Smart Cart addition or removal.',
    parameters: { type: 'object', properties: {}, required: [] },
  },

  // COMPLAINTS
  {
    name: 'add_complaint',
    group: 'complaints',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Logs a kitchen appliance maintenance issue or complaint.',
    parameters: {
      type: 'object',
      properties: {
        complaint_text: { type: 'string', description: 'Description of issue.' },
        appliance: { type: 'string', description: 'Optional appliance name (fridge, mixer, stove).' },
        urgency: { type: 'string', description: 'low, normal, or high.' },
      },
      required: ['complaint_text'],
    },
  },
  {
    name: 'get_complaints',
    group: 'complaints',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Lists open or resolved kitchen appliance complaints.',
    parameters: {
      type: 'object',
      properties: { status: { type: 'string', description: 'open, resolved, or all.' } },
      required: [],
    },
  },
  {
    name: 'resolve_complaint',
    group: 'complaints',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Marks a kitchen appliance complaint resolved.',
    parameters: {
      type: 'object',
      properties: { complaint_id: { type: 'number', description: 'Complaint ID.' } },
      required: ['complaint_id'],
    },
  },

  // PLANNING, PRICES, AUTONOMY & SUPERPOWERS
  {
    name: 'get_today_meal_plan',
    group: 'planning',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Returns today or full week planned breakfast, lunch, and dinner slots.',
    parameters: {
      type: 'object',
      properties: { day: { type: 'string', description: 'Optional weekday name (Monday..Sunday).' } },
      required: [],
    },
  },
  {
    name: 'generate_weekly_meal_plan',
    group: 'planning',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Creates a fresh pantry-rescuing 7-day meal plan customized to diet & allergies.',
    parameters: {
      type: 'object',
      properties: { focus: { type: 'string', description: 'balanced, high_protein, quick, budget, zero_waste.' } },
      required: [],
    },
  },
  {
    name: 'set_meal_plan_slot',
    group: 'planning',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Updates breakfast, lunch, or dinner on a specific day in the meal plan.',
    parameters: {
      type: 'object',
      properties: {
        day: { type: 'string', description: 'Monday..Sunday or today.' },
        meal_type: { type: 'string', description: 'breakfast, lunch, or dinner.' },
        title: { type: 'string', description: 'Dish title.' },
      },
      required: ['meal_type', 'title'],
    },
  },
  {
    name: 'compare_store_prices',
    group: 'planning',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Compares logged purchase prices and price benchmarks for a grocery item.',
    parameters: {
      type: 'object',
      properties: { product_name: { type: 'string', description: 'Product name to compare.' } },
      required: ['product_name'],
    },
  },
  {
    name: 'record_purchase_price',
    group: 'planning',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Logs a grocery purchase price and store for price intelligence tracking.',
    parameters: {
      type: 'object',
      properties: {
        product_name: { type: 'string', description: 'Product name.' },
        price: { type: 'number', description: 'Total price paid.' },
        quantity: { type: 'number', description: 'Quantity bought.' },
        unit: { type: 'string', description: 'Unit.' },
        store_name: { type: 'string', description: 'Store name (DMart, BigBasket, Blinkit, Zepto).' },
      },
      required: ['product_name', 'price'],
    },
  },
  {
    name: 'create_autonomous_plan',
    group: 'planning',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Launches a multi-step autonomous kitchen agent plan (weekly kitchen plan, zero-waste rescue, smart restock audit).',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'High-level goal description.' },
      },
      required: ['goal'],
    },
  },
  {
    name: 'remember_preference',
    group: 'intelligence',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Saves a lasting user preference, favorite dish, budget goal, or cooking habit into persistent AI memory.',
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'food_preference, favorite_recipe, shopping_preference, budget, unit_preference, interaction_preference.' },
        key: { type: 'string', description: 'Short fact label.' },
        value: { type: 'string', description: 'Preference value.' },
      },
      required: ['key', 'value'],
    },
  },
  {
    name: 'recall_memories',
    group: 'intelligence',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Recalls saved personal AI memory facts for the user.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Optional keyword.' } },
      required: [],
    },
  },
  {
    name: 'manage_voice_routine',
    group: 'intelligence',
    side_effects: 'write',
    requires_confirmation: false,
    description: 'Saves, lists, or runs custom multi-step user voice macros/routines.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'list, save, or run.' },
        name: { type: 'string', description: 'Routine name (e.g. Morning Brief).' },
        steps: { type: 'string', description: 'Semicolon-separated commands for save action.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'get_daily_kitchen_briefing',
    group: 'intelligence',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Compiles an executive kitchen briefing covering expiring stock, today meal plan, low-stock restocks, cart spend, and open maintenance issues.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'web_research',
    group: 'intelligence',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Runs live Google Search grounded research for real-time grocery prices, FSSAI/FDA food safety rules, nutrition profiles, or authentic recipes.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Question to search.' },
        mode: { type: 'string', description: 'price, safety, nutrition, recipe, or general.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'list_expiry_reminders',
    group: 'pantry',
    side_effects: 'read',
    requires_confirmation: false,
    description: 'Lists scheduled, upcoming, today, failed, or completed exact-time expiry reminders for the user.',
    parameters: {
      type: 'object',
      properties: {
        product_name: { type: 'string', description: 'Optional product filter.' },
        scope: { type: 'string', description: 'upcoming, today, failed, completed, or all.' },
      },
      required: [],
    },
  },
  {
    name: 'schedule_expiry_reminder',
    group: 'pantry',
    side_effects: 'write',
    requires_confirmation: true,
    description: 'Proposes and creates/updates an exact-time browser popup expiry reminder from natural language (English, Tamil, or Tanglish). Always asks for confirmation before executing unless confirmed=true.',
    parameters: {
      type: 'object',
      properties: {
        request_text: { type: 'string', description: 'Natural language reminder request.' },
        product_name: { type: 'string', description: 'Optional explicit product name.' },
        local_date: { type: 'string', description: 'Optional YYYY-MM-DD.' },
        local_time: { type: 'string', description: 'Optional HH:mm (24h).' },
        preset_type: { type: 'string', description: 'Optional: 7d, 3d, 1d, 0d, or custom.' },
        repeat_frequency: { type: 'string', description: 'Optional: once, daily_until_expiry, or daily.' },
        confirmed: { type: 'boolean', description: 'Set true only after user explicitly confirms the proposed exact date and time.' },
      },
      required: [],
    },
  },
  {
    name: 'cancel_expiry_reminder',
    group: 'pantry',
    side_effects: 'write',
    requires_confirmation: true,
    description: 'Cancels pending exact-time browser popup reminders for a product. Always confirms before cancelling unless confirmed=true.',
    parameters: {
      type: 'object',
      properties: {
        product_name: { type: 'string', description: 'Product name whose reminder should be cancelled.' },
        reminder_id: { type: 'string', description: 'Optional exact reminder ID.' },
        confirmed: { type: 'boolean', description: 'Set true only after user explicitly confirms.' },
      },
      required: [],
    },
  },
];

const ROUTE_MAP: Record<string, string> = {
  dashboard: '/',
  home: '/',
  kitchen: '/kitchen',
  pantry: '/kitchen',
  inventory: '/kitchen',
  stock: '/kitchen',
  recipes: '/recipes',
  recipe: '/recipes',
  'food-rescue': '/food-rescue',
  rescue: '/food-rescue',
  'use-first': '/use-first',
  expiring: '/use-first',
  cart: '/cart',
  shopping: '/cart',
  'shopping list': '/cart',
  'meal-planner': '/meal-planner',
  planner: '/meal-planner',
  meals: '/meal-planner',
  'price-intelligence': '/price-intelligence',
  prices: '/price-intelligence',
  insights: '/insights',
  analytics: '/insights',
  notifications: '/settings',
  alerts: '/settings',
  settings: '/settings',
  assistant: '/assistant',
  maya: '/assistant',
  onboarding: '/onboarding',
};

const SUBSTITUTE_MAP: Record<string, Array<{ name: string; ratio: string; note: string }>> = {
  curd: [
    { name: 'Coconut Milk + Lemon Juice', ratio: '1 cup coconut milk + 1 tsp lemon', note: 'Creamy dairy-free swap' },
    { name: 'Greek Yogurt', ratio: '1:1', note: 'Higher protein tangy swap' },
    { name: 'Buttermilk', ratio: '3/4 cup per 1 cup curd', note: 'Great for marinades & batters' },
    { name: 'Silken Tofu (blended)', ratio: '1 cup', note: 'Vegan creamy curry base' },
  ],
  yogurt: [
    { name: 'Coconut Milk + Lemon Juice', ratio: '1:1', note: 'Dairy-free creamy swap' },
    { name: 'Sour Cream', ratio: '1:1', note: 'Rich baking or dip swap' },
    { name: 'Blended Cashew Cream', ratio: '3/4 cup', note: 'Silky vegan gravy thickener' },
  ],
  milk: [
    { name: 'Oat Milk', ratio: '1:1', note: 'Neutral creamy dairy-free option' },
    { name: 'Coconut Milk (diluted)', ratio: '1/2 cup milk + 1/2 cup water', note: 'Ideal for South Indian curries' },
    { name: 'Almond Milk', ratio: '1:1', note: 'Light everyday swap' },
  ],
  butter: [
    { name: 'Olive Oil', ratio: '3/4 cup per 1 cup butter', note: 'Heart-healthy sauteing' },
    { name: 'Ghee', ratio: '1:1', note: 'Rich nutty aroma' },
    { name: 'Coconut Oil', ratio: '1:1', note: 'Vegan baking & roasting' },
  ],
  ghee: [
    { name: 'Sesame Oil (Gingelly)', ratio: '1:1', note: 'Authentic South Indian tadka' },
    { name: 'Cold-Pressed Coconut Oil', ratio: '1:1', note: 'Dairy-free aromatic swap' },
    { name: 'Olive Oil', ratio: '1:1', note: 'Mild everyday cooking fat' },
  ],
  egg: [
    { name: 'Flaxseed Meal + Water', ratio: '1 tbsp ground flax + 3 tbsp water', note: 'Binding swap for baking' },
    { name: 'Mashed Banana', ratio: '1/4 cup per egg', note: 'Moist pancakes/muffins' },
    { name: 'Unsweetened Applesauce', ratio: '1/4 cup per egg', note: 'Light baked goods' },
  ],
  paneer: [
    { name: 'Firm Tofu', ratio: '1:1', note: 'High-protein plant-based cube swap' },
    { name: 'Halloumi', ratio: '1:1', note: 'Grills without melting' },
  ],
  sugar: [
    { name: 'Jaggery (Vellam)', ratio: '1:1 grated', note: 'Mineral-rich traditional sweetener' },
    { name: 'Honey / Date Syrup', ratio: '3/4 cup per 1 cup sugar', note: 'Natural unrefined sweetness' },
  ],
  cream: [
    { name: 'Cashew Cream (soaked cashews)', ratio: '1:1', note: 'Ultra-rich vegan curry thickener' },
    { name: 'Thick Coconut Milk', ratio: '1:1', note: 'Velvety gravy base' },
  ],
};

interface CookingSessionState {
  recipeId: number;
  recipeName: string;
  steps: string[];
  currentStep: number;
}

interface PendingConfirmationState {
  action: string;
  tool: string;
  args: Record<string, any>;
  description: string;
}

interface UndoEntry {
  description: string;
  undo: () => void;
}

export interface DialogContextState {
  pendingType?: 'recipe_servings' | 'clarify_item' | 'confirm_action';
  recipeName?: string;
  recipeId?: number | null;
  guidedRecipeKey?: string | null;
  lastLanguage?: MayaLanguageMode;
  expiresAt: number;
}

const sessionCookingState = new Map<string, CookingSessionState>();
const sessionPendingConfirmations = new Map<string, PendingConfirmationState>();
const sessionUndoStacks = new Map<string, UndoEntry[]>();
const sessionActivePage = new Map<string, string>();
const sessionLastReferencedItem = new Map<string, string>();
const sessionDialogContexts = new Map<string, DialogContextState>();

export function setDialogContext(sessionId: string, ctx: Omit<DialogContextState, 'expiresAt'>, ttlMs = 180_000) {
  if (!sessionId) return;
  sessionDialogContexts.set(sessionId, { ...ctx, expiresAt: Date.now() + ttlMs });
}

export function getDialogContext(sessionId: string): DialogContextState | null {
  const ctx = sessionDialogContexts.get(sessionId);
  if (!ctx) return null;
  if (ctx.expiresAt < Date.now()) {
    sessionDialogContexts.delete(sessionId);
    return null;
  }
  return ctx;
}

export function clearDialogContext(sessionId: string) {
  sessionDialogContexts.delete(sessionId);
}

export function setSessionActivePage(sessionId: string, page: string) {
  if (sessionId && page) sessionActivePage.set(sessionId, page);
}

export function getSessionActivePage(sessionId: string): string {
  return sessionActivePage.get(sessionId) || '/assistant';
}

export function setSessionPendingConfirmation(sessionId: string, conf: PendingConfirmationState | null) {
  if (!conf) sessionPendingConfirmations.delete(sessionId);
  else sessionPendingConfirmations.set(sessionId, conf);
}

export function getSessionPendingConfirmation(sessionId: string): PendingConfirmationState | null {
  return sessionPendingConfirmations.get(sessionId) || null;
}

export function setLastReferencedItem(sessionId: string, itemName: string) {
  if (sessionId && itemName) sessionLastReferencedItem.set(sessionId, itemName);
}

export function getLastReferencedItem(sessionId: string): string | null {
  return sessionLastReferencedItem.get(sessionId) || null;
}

function pushUndo(sessionId: string, entry: UndoEntry) {
  const stack = sessionUndoStacks.get(sessionId) || [];
  stack.push(entry);
  if (stack.length > 20) stack.shift();
  sessionUndoStacks.set(sessionId, stack);
}

export function getUserVoiceSettings(sessionId: string) {
  const db = sqliteClient.getDb();
  const row = db
    .prepare(
      `SELECT session_id, voice_preset, voice_speed, voice_pitch, voice_provider,
              display_language, spoken_language, auto_detect_language,
              continuous_mode, wake_word_enabled, voice_personality, updated_at
       FROM voice_settings WHERE session_id = ?`
    )
    .get(sessionId) as any;
  if (row) {
    return {
      session_id: row.session_id,
      voice_preset: row.voice_preset || 'maya_young',
      voice_speed: Number(row.voice_speed ?? 0.98) || 0.98,
      voice_pitch: row.voice_pitch || 'mid',
      voice_provider: row.voice_provider || 'auto',
      display_language: normalizeLanguagePref(row.display_language || 'auto'),
      spoken_language: normalizeLanguagePref(row.spoken_language || 'auto'),
      auto_detect_language: row.auto_detect_language !== undefined ? Boolean(Number(row.auto_detect_language)) : true,
      continuous_mode: row.continuous_mode !== undefined ? Boolean(Number(row.continuous_mode)) : true,
      wake_word_enabled: row.wake_word_enabled !== undefined ? Boolean(Number(row.wake_word_enabled)) : true,
      voice_personality: row.voice_personality || 'warm_natural',
      updated_at: row.updated_at || new Date().toISOString(),
    };
  }
  return {
    session_id: sessionId,
    voice_preset: 'maya_young',
    voice_speed: 0.98,
    voice_pitch: 'mid',
    voice_provider: 'auto',
    display_language: 'auto' as MayaLanguagePreference,
    spoken_language: 'auto' as MayaLanguagePreference,
    auto_detect_language: true,
    continuous_mode: true,
    wake_word_enabled: true,
    voice_personality: 'warm_natural',
    updated_at: new Date().toISOString(),
  };
}

export function updateUserVoiceSettings(
  sessionId: string,
  patch: {
    voice_preset?: string;
    voice_speed?: number;
    voice_pitch?: string;
    voice_provider?: string;
    display_language?: string;
    spoken_language?: string;
    auto_detect_language?: boolean;
    continuous_mode?: boolean;
    wake_word_enabled?: boolean;
    voice_personality?: string;
  }
) {
  const db = sqliteClient.getDb();
  const current = getUserVoiceSettings(sessionId);
  const next = {
    voice_preset: String(patch.voice_preset ?? current.voice_preset ?? 'maya_young'),
    voice_speed: Math.max(0.75, Math.min(1.4, Number(patch.voice_speed ?? current.voice_speed ?? 0.98) || 0.98)),
    voice_pitch: String(patch.voice_pitch ?? current.voice_pitch ?? 'mid'),
    voice_provider: String(patch.voice_provider ?? current.voice_provider ?? 'auto'),
    display_language: normalizeLanguagePref(patch.display_language ?? current.display_language ?? 'auto'),
    spoken_language: normalizeLanguagePref(patch.spoken_language ?? current.spoken_language ?? 'auto'),
    auto_detect_language:
      patch.auto_detect_language !== undefined ? Boolean(patch.auto_detect_language) : current.auto_detect_language,
    continuous_mode:
      patch.continuous_mode !== undefined ? Boolean(patch.continuous_mode) : current.continuous_mode,
    wake_word_enabled:
      patch.wake_word_enabled !== undefined ? Boolean(patch.wake_word_enabled) : current.wake_word_enabled,
    voice_personality: String(patch.voice_personality ?? current.voice_personality ?? 'warm_natural'),
    updated_at: new Date().toISOString(),
  };
  db.prepare(
    `INSERT INTO voice_settings (
       session_id, voice_preset, voice_speed, voice_pitch, voice_provider,
       display_language, spoken_language, auto_detect_language,
       continuous_mode, wake_word_enabled, voice_personality, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
       voice_preset = excluded.voice_preset,
       voice_speed = excluded.voice_speed,
       voice_pitch = excluded.voice_pitch,
       voice_provider = excluded.voice_provider,
       display_language = excluded.display_language,
       spoken_language = excluded.spoken_language,
       auto_detect_language = excluded.auto_detect_language,
       continuous_mode = excluded.continuous_mode,
       wake_word_enabled = excluded.wake_word_enabled,
       voice_personality = excluded.voice_personality,
       updated_at = excluded.updated_at`
  ).run(
    sessionId,
    next.voice_preset,
    next.voice_speed,
    next.voice_pitch,
    next.voice_provider,
    next.display_language,
    next.spoken_language,
    next.auto_detect_language ? 1 : 0,
    next.continuous_mode ? 1 : 0,
    next.wake_word_enabled ? 1 : 0,
    next.voice_personality,
    next.updated_at
  );
  return { session_id: sessionId, ...next };
}

export function getJarvisPreferences(sessionId: string) {
  const db = sqliteClient.getDb();
  const row = db
    .prepare(
      'SELECT session_id, jarvis_mode, allowed_tool_groups_json, destructive_confirm_level, quiet_until, updated_at FROM jarvis_preferences WHERE session_id = ?'
    )
    .get(sessionId) as any;
  if (row) {
    let groups: string[] = [];
    try {
      groups = JSON.parse(row.allowed_tool_groups_json || '[]');
    } catch {
      groups = [];
    }
    return {
      session_id: sessionId,
      jarvis_mode: row.jarvis_mode || 'full_control',
      allowed_tool_groups: groups,
      destructive_confirm_level: row.destructive_confirm_level || 'always_ask',
      quiet_until: row.quiet_until || null,
      updated_at: row.updated_at,
    };
  }
  return {
    session_id: sessionId,
    jarvis_mode: 'full_control',
    allowed_tool_groups: Object.keys(MAYA_TOOL_GROUPS),
    destructive_confirm_level: 'always_ask',
    quiet_until: null,
    updated_at: new Date().toISOString(),
  };
}

export function updateJarvisPreferences(
  sessionId: string,
  patch: {
    jarvis_mode?: string;
    allowed_tool_groups?: string[];
    destructive_confirm_level?: string;
    quiet_until?: string | null;
  }
) {
  const db = sqliteClient.getDb();
  const current = getJarvisPreferences(sessionId);
  const next = {
    jarvis_mode: String(patch.jarvis_mode ?? current.jarvis_mode ?? 'full_control'),
    allowed_tool_groups: Array.isArray(patch.allowed_tool_groups)
      ? patch.allowed_tool_groups.map(String)
      : current.allowed_tool_groups,
    destructive_confirm_level: String(patch.destructive_confirm_level ?? current.destructive_confirm_level ?? 'always_ask'),
    quiet_until: patch.quiet_until !== undefined ? patch.quiet_until : current.quiet_until,
    updated_at: new Date().toISOString(),
  };
  db.prepare(
    `INSERT INTO jarvis_preferences (session_id, jarvis_mode, allowed_tool_groups_json, destructive_confirm_level, quiet_until, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
       jarvis_mode = excluded.jarvis_mode,
       allowed_tool_groups_json = excluded.allowed_tool_groups_json,
       destructive_confirm_level = excluded.destructive_confirm_level,
       quiet_until = excluded.quiet_until,
       updated_at = excluded.updated_at`
  ).run(
    sessionId,
    next.jarvis_mode,
    JSON.stringify(next.allowed_tool_groups),
    next.destructive_confirm_level,
    next.quiet_until,
    next.updated_at
  );
  return { session_id: sessionId, ...next };
}

export function getComplaints(sessionId: string, status?: string) {
  const db = sqliteClient.getDb();
  if (status && status !== 'all') {
    return db
      .prepare('SELECT * FROM voice_complaints WHERE session_id = ? AND status = ? ORDER BY id DESC')
      .all(sessionId, status);
  }
  return db.prepare('SELECT * FROM voice_complaints WHERE session_id = ? ORDER BY id DESC').all(sessionId);
}

export function addComplaint(sessionId: string, text: string, appliance?: string | null, urgency = 'normal') {
  const db = sqliteClient.getDb();
  const cleanText = sanitizeUntrustedInput(text, 300);
  if (!cleanText) throw new Error('Complaint description is required.');
  const now = nowTimestamp();
  const res = db
    .prepare(
      'INSERT INTO voice_complaints (session_id, complaint_text, appliance, urgency, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(sessionId, cleanText, appliance ? sanitizeUntrustedInput(appliance, 60) : null, urgency, 'open', now);
  return db.prepare('SELECT * FROM voice_complaints WHERE id = ?').get(res.lastInsertRowid);
}

export function resolveComplaint(sessionId: string, complaintId: number): boolean {
  const db = sqliteClient.getDb();
  const now = nowTimestamp();
  const res = db
    .prepare("UPDATE voice_complaints SET status = 'resolved', resolved_at = ? WHERE id = ? AND session_id = ?")
    .run(now, complaintId, sessionId);
  return Number(res.changes || 0) > 0;
}

export function parseRelativeExpiry(raw?: string | null): string | null {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s.includes('today') || s.includes('inniku') || s.includes('indru')) return todayDateStr(0);
  if (s.includes('tomorrow') || s.includes('naalaiku') || s.includes('nalai')) return todayDateStr(1);
  const rel = s.match(/([+-]?\d+)\s*(?:d|day|days)/);
  if (rel) return todayDateStr(Number(rel[1]));
  const inDays = s.match(/in\s+(\d+)\s*(?:days?|d)/);
  if (inDays) return todayDateStr(Number(inDays[1]));
  if (s.includes('next week') || s.includes('1 week')) return todayDateStr(7);
  return null;
}

export function resolveIngredientRoute(rawPage: string): string {
  const cleaned = String(rawPage || '')
    .trim()
    .toLowerCase()
    .replace(/^\//, '');
  if (ROUTE_MAP[cleaned]) return ROUTE_MAP[cleaned];
  for (const [k, v] of Object.entries(ROUTE_MAP)) {
    if (cleaned.includes(k)) return v;
  }
  return rawPage.startsWith('/') ? rawPage : `/${cleaned || 'kitchen'}`;
}

function findMatchingInventoryItem(sessionId: string, rawName: string) {
  const target = String(rawName || '').trim().toLowerCase();
  if (!target) return null;
  const items = inventoryService.getInventory(sessionId, null, 'active');
  return (
    items.find((i) => i.name.toLowerCase() === target) ||
    items.find((i) => i.name.toLowerCase().includes(target) || target.includes(i.name.toLowerCase())) ||
    null
  );
}

export function getFunctionDeclarations(allowedGroups?: string[]) {
  const groupSet = allowedGroups && allowedGroups.length ? new Set(allowedGroups) : null;
  return MAYA_TOOLS_REGISTRY.filter((t) => !groupSet || groupSet.has(t.group)).map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}

export function getInteractionsFunctionTools(allowedGroups?: string[]) {
  return getFunctionDeclarations(allowedGroups).map((fn) => ({
    type: 'function' as const,
    name: fn.name,
    description: fn.description,
    parameters: fn.parameters,
  }));
}

export interface MayaToolOutcome {
  success: boolean;
  message: string;
  data?: any;
  ui_event?: Record<string, any>;
  ui_actions?: Array<Record<string, any>>;
  requires_confirmation?: boolean;
  confirmation?: {
    title: string;
    message: string;
    action: string;
    primary_btn?: string;
    secondary_btn?: string;
  };
  rich_card?: {
    type: string;
    title: string;
    subtitle?: string;
    items: Array<{ title: string; meta?: string; badge?: string }>;
  };
  sources?: GroundedSource[];
}

export async function executeMayaTool(
  toolName: string,
  args: Record<string, any> = {},
  sessionId: string
): Promise<MayaToolOutcome> {
  store.ensureUserSession(sessionId, (sid) => {
    if (!sid.startsWith('user_')) inventoryService.seedDemoPantryItems(sid);
  });
  const prefs = getJarvisPreferences(sessionId);

  if (prefs.jarvis_mode === 'off') {
    return {
      success: false,
      message: 'Assistant control is currently disabled in settings. Re-enable JARVIS mode anytime.',
    };
  }

  switch (toolName) {
    // ── PANTRY ───────────────────────────────────────────────────────────────
    case 'add_inventory_item': {
      const name = String(args.name || '').trim();
      if (!name) return { success: false, message: 'Please tell me the item name to add.' };
      const qty = Math.max(0.1, Number(args.quantity ?? 1) || 1);
      const unit = String(args.unit || 'pcs').trim() || 'pcs';
      const category = String(args.category || 'General').trim() || 'General';
      const expiryDate = parseRelativeExpiry(args.expiry || args.expiry_date);
      const item = inventoryService.addItem({
        sessionId,
        name,
        quantity: qty,
        unit,
        category,
        expiryDate,
        dateType: 'expiry',
        expiryConfidence: expiryDate ? 'manual' : 'estimated',
        expirySource: 'voice',
      });
      store.persistSessionToDb(sessionId);
      setLastReferencedItem(sessionId, item.name);
      pushUndo(sessionId, {
        description: `Removed recently added ${item.name}`,
        undo: () => {
          inventoryService.deleteItem(sessionId, item.id);
          store.persistSessionToDb(sessionId);
        },
      });
      const expText = item.expiry_date ? ` expiring ${item.expiry_date}` : '';
      return {
        success: true,
        message: `Added ${qty} ${unit} ${item.name}${expText} to your pantry!`,
        data: { item },
        ui_event: { action: 'refresh_inventory', toast: `Added ${item.name} to pantry` },
        rich_card: {
          type: 'pantry_item',
          title: `Added: ${item.name}`,
          subtitle: `${qty} ${unit} • ${item.category}`,
          items: [{ title: item.name, meta: `Expiry: ${item.expiry_date || 'Estimated'}`, badge: item.badge_text }],
        },
      };
    }

    case 'remove_inventory_item': {
      const name = String(args.name || getLastReferencedItem(sessionId) || '').trim();
      const match = findMatchingInventoryItem(sessionId, name);
      if (!match) {
        return { success: false, message: `I couldn't find ${name || 'that item'} in your active pantry.` };
      }
      const confirm = Boolean(args.confirm);
      if (!confirm && prefs.destructive_confirm_level !== 'never') {
        setSessionPendingConfirmation(sessionId, {
          action: 'confirm_delete',
          tool: 'remove_inventory_item',
          args: { name: match.name },
          description: `delete ${match.name}`,
        });
        return {
          success: false,
          requires_confirmation: true,
          message: `Are you sure you want to remove ${match.name} from your pantry? Say yes to confirm.`,
          confirmation: {
            title: `Remove ${match.name}?`,
            message: `This will permanently delete ${match.name} (${match.quantity} ${match.unit}) from your active pantry.`,
            action: 'confirm_delete',
            primary_btn: 'Yes, remove it',
            secondary_btn: 'No, keep it',
          },
        };
      }
      const snapshot = { ...match };
      inventoryService.deleteItem(sessionId, match.id);
      store.persistSessionToDb(sessionId);
      pushUndo(sessionId, {
        description: `Restored ${snapshot.name}`,
        undo: () => {
          inventoryService.addItem({
            sessionId,
            name: snapshot.name,
            quantity: snapshot.quantity,
            unit: snapshot.unit,
            category: snapshot.category,
            expiryDate: snapshot.expiry_date,
          });
          store.persistSessionToDb(sessionId);
        },
      });
      return {
        success: true,
        message: `Removed ${match.name} from your pantry.`,
        data: { deleted: match.name },
        ui_event: { action: 'refresh_inventory', toast: `Removed ${match.name}` },
      };
    }

    case 'update_inventory_item': {
      const name = String(args.name || getLastReferencedItem(sessionId) || '').trim();
      const match = findMatchingInventoryItem(sessionId, name);
      if (!match) return { success: false, message: `Could not find ${name} in your pantry.` };
      const field = String(args.field || 'quantity').trim().toLowerCase();
      const rawVal = String(args.new_value ?? '').trim();
      const patch: Record<string, any> = {};
      const prevQty = Number(match.quantity || 1);

      if (field === 'quantity') {
        let nextQty = prevQty;
        if (/half/i.test(rawVal)) {
          nextQty = Math.max(0.1, Number((prevQty * 0.5).toFixed(2)));
        } else if (/quarter/i.test(rawVal)) {
          nextQty = Math.max(0.1, Number((prevQty * 0.25).toFixed(2)));
        } else if (/^[+-]\d/.test(rawVal)) {
          nextQty = Math.max(0, Number((prevQty + Number(rawVal)).toFixed(2)));
        } else {
          nextQty = Math.max(0, Number(rawVal) || prevQty);
        }
        if (nextQty <= 0) {
          inventoryService.consumeItem(sessionId, match.id);
          store.persistSessionToDb(sessionId);
          return {
            success: true,
            message: `Used up the remaining ${match.name} and marked it consumed!`,
            ui_event: { action: 'refresh_inventory', toast: `Consumed ${match.name}` },
          };
        }
        patch.quantity = nextQty;
      } else if (field === 'expiry_date' || field === 'expiry') {
        patch.expiry_date = parseRelativeExpiry(rawVal) || rawVal;
      } else if (field === 'unit' || field === 'category') {
        patch[field] = rawVal;
      } else {
        patch[field] = rawVal;
      }

      const updated = inventoryService.updateItem(sessionId, match.id, patch);
      store.persistSessionToDb(sessionId);
      setLastReferencedItem(sessionId, match.name);
      return {
        success: true,
        message: `Updated ${match.name} (${field}: ${patch[field === 'expiry' ? 'expiry_date' : field] ?? rawVal}).`,
        data: { item: updated },
        ui_event: { action: 'refresh_inventory', toast: `Updated ${match.name}` },
      };
    }

    case 'list_inventory': {
      const cat = args.filter_category && String(args.filter_category).toLowerCase() !== 'all'
        ? String(args.filter_category)
        : null;
      const items = inventoryService.getInventory(sessionId, cat, 'active');
      if (!items.length) {
        return {
          success: true,
          message: cat ? `No items found in ${cat}.` : 'Your pantry is currently empty.',
          data: { items: [], count: 0 },
        };
      }
      const preview = items.slice(0, 6).map((i) => `${i.name} (${i.quantity} ${i.unit})`).join(', ');
      setLastReferencedItem(sessionId, items[0].name);
      return {
        success: true,
        message: `You have ${items.length} item${items.length === 1 ? '' : 's'} in your pantry: ${preview}${items.length > 6 ? `, plus ${items.length - 6} more` : ''}.`,
        data: { items, count: items.length },
        rich_card: {
          type: 'pantry_list',
          title: `Pantry Stock (${items.length} items)`,
          items: items.slice(0, 6).map((i) => ({
            title: `${i.name} (${i.quantity} ${i.unit})`,
            meta: i.category,
            badge: i.badge_text,
          })),
        },
      };
    }

    case 'search_inventory': {
      const q = String(args.query || '').trim().toLowerCase();
      const items = inventoryService
        .getInventory(sessionId, null, 'active')
        .filter((i) => i.name.toLowerCase().includes(q) || i.category.toLowerCase().includes(q));
      if (!items.length) {
        return { success: true, message: `No ${args.query || 'matching items'} found in your pantry.`, data: { items: [] } };
      }
      setLastReferencedItem(sessionId, items[0].name);
      const summary = items.slice(0, 5).map((i) => `${i.name} (${i.quantity} ${i.unit}, ${i.badge_text})`).join('; ');
      return {
        success: true,
        message: `Found ${items.length} match${items.length === 1 ? '' : 'es'}: ${summary}.`,
        data: { items },
      };
    }

    case 'consume_inventory_item': {
      const name = String(args.name || getLastReferencedItem(sessionId) || '').trim();
      const match = findMatchingInventoryItem(sessionId, name);
      if (!match) return { success: false, message: `Could not find ${name} in your active pantry.` };
      const qty = args.quantity !== undefined ? Number(args.quantity) : undefined;
      const result = inventoryService.consumeItem(sessionId, match.id, qty);
      store.persistSessionToDb(sessionId);
      setLastReferencedItem(sessionId, match.name);
      return {
        success: Boolean(result.success),
        message: result.fully_consumed
          ? `Nice! Marked ${match.name} as consumed and saved from waste.`
          : `Updated ${match.name}: ${result.remaining_quantity} ${match.unit} left.`,
        data: result,
        ui_event: { action: 'refresh_inventory', toast: `Consumed ${match.name}` },
      };
    }

    case 'check_pantry_expiry': {
      const days = Math.max(1, Number(args.days_threshold ?? 3) || 3);
      const items = inventoryService.getInventory(sessionId, null, 'active');
      const urgent = items.filter(
        (i) => i.status === 'expired' || (i.days_left !== null && i.days_left !== undefined && i.days_left <= days)
      );
      if (!urgent.length) {
        return { success: true, message: `Great news! Nothing is expiring within the next ${days} days.`, data: { items: [] } };
      }
      const list = urgent.slice(0, 5).map((i) => `${i.name} (${i.badge_text})`).join(', ');
      return {
        success: true,
        message: `${urgent.length} urgent item${urgent.length === 1 ? '' : 's'} need attention: ${list}.`,
        data: { items: urgent, count: urgent.length },
        rich_card: {
          type: 'expiry_alert',
          title: `Expiring Within ${days} Days`,
          items: urgent.slice(0, 6).map((i) => ({
            title: i.name,
            meta: `${i.quantity} ${i.unit}`,
            badge: i.badge_text,
          })),
        },
      };
    }

    case 'get_kitchen_insights': {
      const ins = insightsService.getInsights(sessionId, String(args.range || 'all'));
      return {
        success: true,
        message: `Kitchen efficiency is ${ins.kpis.efficiency_pct}%. You saved ${ins.kpis.food_saved_count} items and avoided extra waste (wasted cost ₹${ins.kpis.waste_cost}).`,
        data: ins,
      };
    }

    // ── RECIPES & COOKING ────────────────────────────────────────────────────
    case 'find_recipes_by_ingredients':
    case 'recommend_food_rescue': {
      const q = String(args.query || '').trim().toLowerCase();
      let recipes = recipeService.matchRecipesForUser(sessionId);
      if (q && q !== 'expiring') {
        const filtered = recipes.filter((r: any) =>
          `${r.title} ${r.recipe_name} ${JSON.stringify(r.ingredients || [])}`.toLowerCase().includes(q)
        );
        if (filtered.length) recipes = filtered;
      }
      const top = recipes.slice(0, 4);
      if (!top.length) {
        return { success: true, message: 'No matching recipes found yet. Add a few staples to unlock pantry matches!', data: { recipes: [] } };
      }
      const topNames = top.map((r: any) => `${r.recipe_name || r.title} (${r.match_pct ?? 80}% match)`).join(', ');
      return {
        success: true,
        message: `Here are your best matches right now: ${topNames}. Say "Open ${top[0].recipe_name || top[0].title}" to cook step-by-step!`,
        data: { recipes: top },
        rich_card: {
          type: 'recipes',
          title: 'Recommended Pantry Recipes',
          items: top.map((r: any) => ({
            title: r.recipe_name || r.title,
            meta: `${r.cooking_time_minutes || 20} mins`,
            badge: `${r.match_pct ?? 80}% pantry match`,
          })),
        },
      };
    }

    case 'open_recipe': {
      const rawName = String(args.recipe_name || '').trim().toLowerCase();
      const rawId = Number(args.recipe_id);
      const recipes = recipeService.getAllRecipes(sessionId);
      const hasExplicitId = args.recipe_id !== undefined && args.recipe_id !== null && Number.isFinite(rawId) && rawId > 0;
      const match = hasExplicitId
        ? recipes.find((r) => r.id === rawId) || null
        : rawName
        ? recipes.find((r) => {
            const title = (r.recipe_name || r.title).toLowerCase();
            return title === rawName || title.includes(rawName) || rawName.includes(title);
          }) || null
        : recipes[0] || null;
      if (!match) {
        const suggestions = recipes.slice(0, 3).map((r) => r.recipe_name || r.title);
        return {
          success: false,
          message: rawName
            ? `I couldn't find "${args.recipe_name}" in your saved recipes. Available recipes include: ${suggestions.join(', ')}.`
            : 'No saved recipes available to open yet.',
          data: { requested: args.recipe_name || null, suggestions },
        };
      }
      const steps: string[] = Array.isArray(match.steps) && match.steps.length
        ? match.steps
            .map((s) => (typeof s === 'string' ? s.trim() : String(s?.instruction || '').trim()))
            .filter(Boolean)
        : String(match.description || 'Prep ingredients carefully.;Simmer gently with aromatics.;Season to taste and serve hot.')
            .split(/\n|;/)
            .map((s) => s.trim())
            .filter(Boolean);
      sessionCookingState.set(sessionId, {
        recipeId: match.id,
        recipeName: match.recipe_name || match.title,
        steps,
        currentStep: 0,
      });
      return {
        success: true,
        message: `Starting Cooking Mode for ${match.recipe_name || match.title}. Step 1 of ${steps.length}: ${steps[0]}`,
        data: { recipe: match, step: 1, total_steps: steps.length },
        ui_event: {
          action: 'open_cooking_mode',
          dish: match.recipe_name || match.title,
          step: 1,
          total_steps: steps.length,
          instruction: steps[0],
        },
      };
    }

    case 'get_recipe_details': {
      const q = String(args.recipe_name || '').trim().toLowerCase();
      const match = recipeService
        .getAllRecipes(sessionId)
        .find((r) => (r.recipe_name || r.title).toLowerCase().includes(q));
      if (!match) return { success: false, message: `I couldn't find a saved recipe named ${args.recipe_name}.` };
      const ingCount = Array.isArray(match.ingredients) ? match.ingredients.length : 0;
      return {
        success: true,
        message: `${match.recipe_name || match.title} takes about ${match.cooking_time_minutes || 20} minutes using ${ingCount} ingredients.`,
        data: { recipe: match },
      };
    }

    case 'next_recipe_step': {
      const st = sessionCookingState.get(sessionId);
      if (!st) return { success: false, message: 'No active recipe is open right now. Say "Open a recipe" first.' };
      if (st.currentStep + 1 >= st.steps.length) {
        sessionCookingState.delete(sessionId);
        return {
          success: true,
          message: `Awesome job! You finished cooking ${st.recipeName}!`,
          ui_event: { action: 'complete_cooking_mode', dish: st.recipeName },
        };
      }
      st.currentStep += 1;
      const stepNum = st.currentStep + 1;
      const inst = st.steps[st.currentStep];
      return {
        success: true,
        message: `Step ${stepNum} of ${st.steps.length}: ${inst}`,
        ui_event: { action: 'update_cooking_step', step: stepNum, total_steps: st.steps.length, instruction: inst },
      };
    }

    case 'previous_recipe_step': {
      const st = sessionCookingState.get(sessionId);
      if (!st) return { success: false, message: 'No active recipe is open right now.' };
      st.currentStep = Math.max(0, st.currentStep - 1);
      const stepNum = st.currentStep + 1;
      const inst = st.steps[st.currentStep];
      return {
        success: true,
        message: `Back to step ${stepNum} of ${st.steps.length}: ${inst}`,
        ui_event: { action: 'update_cooking_step', step: stepNum, total_steps: st.steps.length, instruction: inst },
      };
    }

    case 'set_recipe_timer': {
      const minutes = Math.max(0.1, Math.min(240, Number(args.minutes ?? 5) || 5));
      const label = String(args.label || 'Cooking Timer').trim();
      return {
        success: true,
        message: `Timer started for ${minutes} minute${minutes === 1 ? '' : 's'} (${label}).`,
        ui_event: { action: 'set_timer', minutes, label },
      };
    }

    case 'cancel_recipe_timer': {
      return {
        success: true,
        message: 'Cooking timer cancelled.',
        ui_event: { action: 'cancel_timer' },
      };
    }

    case 'mark_recipe_complete': {
      const st = sessionCookingState.get(sessionId);
      const dish = st?.recipeName || 'your dish';
      sessionCookingState.delete(sessionId);
      return {
        success: true,
        message: `Marked ${dish} complete! Enjoy your meal.`,
        ui_event: { action: 'complete_cooking_mode', dish },
      };
    }

    case 'filter_recipes_diet_allergies': {
      const diet = String(args.diet_mode || store.getOrCreateHealthProfile(sessionId).diet || 'all').toLowerCase();
      const extraAllergens = String(args.allergens || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const profileAllergens = (store.getOrCreateHealthProfile(sessionId).allergies || []).map((a) => a.toLowerCase());
      const banned = new Set([...profileAllergens, ...extraAllergens]);

      const filtered = recipeService.getAllRecipes(sessionId).filter((r: any) => {
        if (diet === 'vegan' && /milk|curd|yogurt|paneer|cheese|butter|ghee|egg|chicken|fish|mutton/i.test(JSON.stringify(r.ingredients || []))) {
          return false;
        }
        if (diet === 'veg' && /chicken|fish|mutton|egg|prawn/i.test(JSON.stringify(r.ingredients || []))) {
          return false;
        }
        const hay = `${r.title} ${JSON.stringify(r.ingredients || [])}`.toLowerCase();
        for (const a of banned) {
          if (a && hay.includes(a)) return false;
        }
        return true;
      });
      const names = filtered.slice(0, 4).map((r) => r.recipe_name || r.title).join(', ');
      return {
        success: true,
        message: filtered.length
          ? `Found ${filtered.length} safe ${diet} recipes: ${names}.`
          : 'No exact recipes matched all restrictions — try asking me for a custom zero-waste recipe!',
        data: { recipes: filtered.slice(0, 6) },
      };
    }

    case 'calculate_ingredient_quantities': {
      const servings = Math.max(1, Number(args.servings || 2) || 2);
      const q = String(args.recipe_name || '').trim().toLowerCase();
      const match = recipeService
        .getAllRecipes(sessionId)
        .find((r) => (r.recipe_name || r.title).toLowerCase().includes(q));
      if (!match) return { success: false, message: `Recipe ${args.recipe_name} not found.` };
      const baseServings = Number(match.serves || 2) || 2;
      const factor = servings / baseServings;
      const scaled = (match.ingredients || []).map((ing: any) => {
        if (typeof ing === 'string') return `${ing} (x${factor.toFixed(1)})`;
        const rawQty = String(ing.qty ?? ing.quantity ?? '').trim();
        const rawUnit = String(ing.unit || '').trim();
        if (!rawQty) return ing.name;
        const fracMatch = rawQty.match(/^(\d+)\s*\/\s*(\d+)(?:\s*(.*))?$/);
        if (fracMatch) {
          const val = (Number(fracMatch[1]) / Math.max(1, Number(fracMatch[2]))) * factor;
          const rest = (fracMatch[3] || rawUnit).trim();
          const numStr = Number.isInteger(val) ? String(val) : String(Number(val.toFixed(2)));
          return `${ing.name}: ${numStr}${rest ? ` ${rest}` : ''}`.trim();
        }
        const leadMatch = rawQty.match(/^(\d+(?:\.\d+)?)(?:\s*(.*))?$/);
        if (leadMatch) {
          const val = Number(leadMatch[1]) * factor;
          const rest = (leadMatch[2] || rawUnit).trim();
          const numStr = Number.isInteger(val) ? String(val) : String(Number(val.toFixed(2)));
          return `${ing.name}: ${numStr}${rest ? ` ${rest}` : ''}`.trim();
        }
        return `${ing.name}: ${rawQty}${factor !== 1 ? ` (x${Number(factor.toFixed(2))})` : ''}`;
      });
      return {
        success: true,
        message: `Scaled ${match.recipe_name || match.title} for ${servings} servings: ${scaled.slice(0, 5).join(', ')}.`,
        data: { recipe: match.recipe_name || match.title, servings, ingredients: scaled },
      };
    }

    case 'manage_family_recipes': {
      const person = String(args.source_person || '').trim().toLowerCase();
      const all = recipeService
        .getAllRecipes(sessionId)
        .filter((r) => !person || (r.source_person || '').toLowerCase().includes(person));
      const list = all.slice(0, 5).map((r) => `${r.recipe_name || r.title}${r.source_person ? ` (${r.source_person})` : ''}`).join(', ');
      return {
        success: true,
        message: all.length ? `Family recipes: ${list}.` : 'No matching family recipes found.',
        data: { recipes: all },
      };
    }

    case 'suggest_ingredient_substitute': {
      const target = String(args.ingredient || '').trim().toLowerCase();
      const profile = store.getOrCreateHealthProfile(sessionId);
      const allergies = new Set((profile.allergies || []).map((a) => a.toLowerCase()));
      const pantryNames = inventoryService.getInventory(sessionId).map((i) => i.name.toLowerCase());

      let candidates: Array<{ name: string; ratio: string; note: string }> = [];
      for (const [key, list] of Object.entries(SUBSTITUTE_MAP)) {
        if (target.includes(key) || key.includes(target)) {
          candidates = list;
          break;
        }
      }
      if (!candidates.length) {
        candidates = [
          { name: 'Olive Oil / Aromatics', ratio: 'Adjust to taste', note: 'General culinary balance swap' },
        ];
      }

      const safeRanked = candidates
        .filter((c) => {
          const low = c.name.toLowerCase();
          for (const a of allergies) {
            if (a && low.includes(a)) return false;
          }
          return true;
        })
        .map((c) => {
          const inStock = pantryNames.some((p) => c.name.toLowerCase().includes(p) || p.includes(c.name.toLowerCase().split(' ')[0]));
          return { ...c, in_pantry: inStock };
        });

      const best = safeRanked[0] || candidates[0];
      return {
        success: true,
        message: `For ${args.ingredient}, use ${best.name} (${best.ratio}) — ${best.note}.${best && (best as any).in_pantry ? ' Even better, it matches your pantry!' : ''}`,
        data: { ingredient: args.ingredient, substitutes: safeRanked },
        rich_card: {
          type: 'substitutes',
          title: `Smart Substitutes for ${args.ingredient}`,
          items: safeRanked.map((s) => ({
            title: s.name,
            meta: `${s.ratio} — ${s.note}`,
            badge: (s as any).in_pantry ? 'In Pantry' : 'Safe Swap',
          })),
        },
      };
    }

    // ── PRODUCT SAFETY & HEALTH ──────────────────────────────────────────────
    case 'lookup_product_ingredients':
    case 'get_product_verdict': {
      const productName = String(args.product_name || '').trim();
      if (!productName) return { success: false, message: 'Tell me the product name to inspect.' };
      const info = await productLookupService.fetchIngredients(productName);
      const profile = store.getOrCreateHealthProfile(sessionId);
      const healthCheck = productLookupService.checkHealthProfile(info.classification || {}, profile, info.nutrition || {});
      const match = checkUserMatch(info.verdict || {}, profile);
      const verdict = match.user_in_avoid ? 'Avoid' : match.user_in_limit ? 'Limit' : 'Safe';
      return {
        success: true,
        message: `${info.product_name || productName} verdict is ${verdict}. ${(healthCheck as any)?.warnings?.length ? `Note: ${(healthCheck as any).warnings.join('; ')}.` : ''}`,
        data: { product: info, verdict, healthCheck },
      };
    }

    case 'check_allergens': {
      const text = String(args.ingredients_text || '').toLowerCase();
      const allergies = store.getOrCreateHealthProfile(sessionId).allergies || [];
      const hits = allergies.filter((a) => text.includes(a.toLowerCase()));
      return {
        success: true,
        message: hits.length
          ? `Allergy alert! Found ${hits.join(', ')} matching your profile.`
          : `Looks clear of your registered allergies (${allergies.length ? allergies.join(', ') : 'none set'}).`,
        data: { matched_allergens: hits },
      };
    }

    case 'add_allergy': {
      const allergy = String(args.allergy || '').trim().toLowerCase();
      if (!allergy) return { success: false, message: 'Which allergen should I add?' };
      const user = store.ensureUserSession(sessionId);
      const profile = store.getOrCreateHealthProfile(sessionId);
      if (!profile.allergies.includes(allergy)) profile.allergies.push(allergy);
      user.allergies = [...profile.allergies];
      profile.updated_at = nowTimestamp();
      store.persistSessionToDb(sessionId);
      eventManager.broadcastToSession(sessionId, 'settings.updated', user);
      return {
        success: true,
        message: `Added ${allergy} to your allergy guardrails.`,
        data: { allergies: profile.allergies },
      };
    }

    case 'remove_allergy': {
      const allergy = String(args.allergy || '').trim().toLowerCase();
      const user = store.ensureUserSession(sessionId);
      const profile = store.getOrCreateHealthProfile(sessionId);
      profile.allergies = profile.allergies.filter((a) => a.toLowerCase() !== allergy);
      user.allergies = [...profile.allergies];
      profile.updated_at = nowTimestamp();
      store.persistSessionToDb(sessionId);
      eventManager.broadcastToSession(sessionId, 'settings.updated', user);
      return {
        success: true,
        message: `Removed ${allergy} from your allergy list.`,
        data: { allergies: profile.allergies },
      };
    }

    case 'update_health_profile': {
      const user = store.ensureUserSession(sessionId);
      const profile = store.getOrCreateHealthProfile(sessionId);
      if (args.diet) {
        const d = String(args.diet).trim().toLowerCase();
        profile.diet = d;
        user.diet_mode = d === 'non-veg' ? 'all' : d;
      }
      if (args.condition) {
        const c = String(args.condition).trim().toLowerCase();
        if (c && !profile.conditions.includes(c)) profile.conditions.push(c);
      }
      profile.updated_at = nowTimestamp();
      store.persistSessionToDb(sessionId);
      eventManager.broadcastToSession(sessionId, 'settings.updated', user);
      return {
        success: true,
        message: `Updated your health profile (${profile.diet}${profile.conditions.length ? `, ${profile.conditions.join(', ')}` : ''}).`,
        data: profile,
      };
    }

    case 'get_health_profile': {
      const profile = store.getOrCreateHealthProfile(sessionId);
      return {
        success: true,
        message: `Diet: ${profile.diet}. Allergies: ${profile.allergies.length ? profile.allergies.join(', ') : 'none'}. Conditions: ${profile.conditions.length ? profile.conditions.join(', ') : 'none'}.`,
        data: profile,
      };
    }

    // ── NAVIGATION & SETTINGS ────────────────────────────────────────────────
    case 'navigate_to': {
      const url = resolveIngredientRoute(String(args.page || '/kitchen'));
      setSessionActivePage(sessionId, url);
      return {
        success: true,
        message: `Opening ${url}.`,
        data: { url },
        ui_event: { action: 'navigate_to', url, toast: `Opening ${url}` },
      };
    }

    case 'go_back': {
      return { success: true, message: 'Going back.', ui_event: { action: 'go_back' } };
    }

    case 'close_modal': {
      return { success: true, message: 'Closed the modal.', ui_event: { action: 'close_modal', modal_id: args.modal_id } };
    }

    case 'open_modal': {
      return {
        success: true,
        message: `Opening ${args.modal_id}.`,
        ui_event: { action: 'open_modal', modal_id: args.modal_id },
      };
    }

    case 'scroll_to_section': {
      return {
        success: true,
        message: `Scrolling to ${args.section_id}.`,
        ui_event: { action: 'scroll_to_section', section_id: args.section_id },
      };
    }

    case 'toggle_theme': {
      const user = store.ensureUserSession(sessionId);
      const requested = args.mode ? String(args.mode).trim().toLowerCase() : '';
      const nextTheme = requested === 'light' || requested === 'dark'
        ? requested
        : user.theme === 'dark'
          ? 'light'
          : 'dark';
      user.theme = nextTheme;
      store.persistSessionToDb(sessionId);
      eventManager.broadcastToSession(sessionId, 'settings.updated', user);
      return {
        success: true,
        message: `Switched to ${nextTheme} mode.`,
        data: { theme: nextTheme },
        ui_event: { action: 'theme_toggled', mode: nextTheme },
      };
    }

    case 'set_language': {
      const user = store.ensureUserSession(sessionId);
      const pref = normalizeLanguagePref(String(args.language || 'en'));
      const shortLang = pref === 'auto' ? 'en' : pref;
      user.language = shortLang;
      store.persistSessionToDb(sessionId);
      updateUserVoiceSettings(sessionId, {
        display_language: pref,
        spoken_language: pref,
        auto_detect_language: pref === 'auto',
      });
      eventManager.broadcastToSession(sessionId, 'settings.updated', user);
      const speechLocale = shortLang === 'ta' ? 'ta-IN' : 'en-IN';
      const msg =
        pref === 'ta'
          ? 'சரி! இனி தமிழ்ல பேசலாம்.'
          : pref === 'tanglish'
          ? 'Seri! Ini namma Thanglish-la pesalaam.'
          : pref === 'auto'
          ? 'Auto language detection enabled! Speak in Tamil, Thanglish, or English.'
          : 'Sure! Switched language to English.';
      return {
        success: true,
        message: msg,
        data: { language: pref, speech_lang: speechLocale },
        ui_event: { action: 'set_language', language: pref === 'ta' ? 'ta-IN' : pref === 'tanglish' ? 'tanglish' : pref === 'auto' ? 'auto' : 'en-IN' },
      };
    }

    case 'export_data': {
      return {
        success: true,
        message: 'Starting download of your Kitchen Mate JSON backup.',
        ui_event: { action: 'trigger_export' },
      };
    }

    case 'clear_chat_history': {
      const db = sqliteClient.getDb();
      db.prepare('DELETE FROM voice_chat_history WHERE session_id = ?').run(sessionId);
      return { success: true, message: 'Cleared your assistant chat history.' };
    }

    case 'set_quiet_mode': {
      const mins = Math.max(5, Math.min(480, Number(args.minutes ?? 30) || 30));
      const quietUntil = new Date(Date.now() + mins * 60_000).toISOString();
      updateJarvisPreferences(sessionId, { quiet_until: quietUntil });
      return {
        success: true,
        message: `Quiet mode active for ${mins} minutes. I will stay silent until you call me.`,
        data: { quiet_until: quietUntil },
        ui_event: { action: 'show_toast', message: `Quiet mode enabled (${mins}m)`, level: 'info' },
      };
    }

    case 'cancel_quiet_mode': {
      updateJarvisPreferences(sessionId, { quiet_until: null });
      return { success: true, message: 'Quiet mode turned off. I am listening whenever you need me!' };
    }

    case 'set_jarvis_mode': {
      const mode = String(args.mode || 'full_control');
      const updated = updateJarvisPreferences(sessionId, { jarvis_mode: mode });
      return {
        success: true,
        message: `JARVIS mode set to ${mode}.`,
        data: { preferences: updated },
      };
    }

    case 'undo_last_action': {
      const stack = sessionUndoStacks.get(sessionId) || [];
      const top = stack.pop();
      if (top) {
        top.undo();
        return {
          success: true,
          message: `Undone: ${top.description}.`,
          ui_event: { action: 'refresh_inventory', toast: `Undone: ${top.description}` },
        };
      }
      const cartUndo = applyCartUndo(sessionId);
      if (cartUndo?.success) {
        store.persistSessionToDb(sessionId);
        return {
          success: true,
          message: cartUndo.message || 'Reverted your last Smart Cart change.',
          ui_event: { action: 'refresh_shopping', toast: 'Smart Cart change undone' },
        };
      }
      return { success: false, message: 'Nothing recent to undo.' };
    }

    // ── SMART CART ───────────────────────────────────────────────────────────
    case 'get_replenishment_cart': {
      const items = getCartItems(sessionId);
      const budget = replenishmentService.getBudgetSummary(sessionId);
      if (!items.length) {
        return { success: true, message: 'Your Smart Cart is currently empty.', data: { items: [], budget } };
      }
      const names = items.slice(0, 6).map((c: any) => `${c.name} (${c.quantity} ${c.unit})`).join(', ');
      return {
        success: true,
        message: `Your Smart Cart has ${items.length} item${items.length === 1 ? '' : 's'}: ${names}. Estimated total ₹${budget?.total_cost ?? 0}.`,
        data: { items, budget },
        rich_card: {
          type: 'cart',
          title: `Smart Cart (${items.length} items)`,
          subtitle: `Estimated total: ₹${budget?.total_cost ?? 0}`,
          items: items.slice(0, 6).map((c: any) => ({
            title: `${c.name} (${c.quantity} ${c.unit})`,
            meta: c.origin,
            badge: `₹${c.estimated_price || 0}`,
          })),
        },
      };
    }

    case 'add_to_replenishment_cart': {
      const name = String(args.name || '').trim();
      if (!name) return { success: false, message: 'Tell me what to add to your shopping list.' };
      const force = Boolean(args.force);
      const qty = Math.max(0.1, Number(args.quantity ?? 1) || 1);
      const unit = String(args.unit || 'pcs').trim() || 'pcs';

      if (!force) {
        const awareness = replenishmentService.checkPantryAwareness(sessionId, name);
        if (awareness?.has_usable_stock && (awareness.matching_items?.length || 0) > 0) {
          const ex = awareness.matching_items[0];
          setSessionPendingConfirmation(sessionId, {
            action: 'confirm_cart_duplicate',
            tool: 'add_to_replenishment_cart',
            args: { name, quantity: qty, unit, force: true },
            description: `add ${name} to cart anyway`,
          });
          return {
            success: true,
            requires_confirmation: true,
            message: `Heads up! You already have ${ex.name} (${ex.quantity} ${ex.unit}) in your pantry. Say yes if you still want it in your Smart Cart.`,
            ui_event: { action: 'pantry_awareness_warning', item_name: name, existing: ex },
            confirmation: {
              title: `${ex.name} already in pantry`,
              message: `You currently have ${ex.quantity} ${ex.unit}. Still add to Smart Cart?`,
              action: 'confirm_cart_duplicate',
              primary_btn: 'Yes, add anyway',
              secondary_btn: 'Skip',
            },
          };
        }
      }

      const item = addCartItem({
        sessionId,
        name,
        quantity: qty,
        unit,
        origin: 'voice',
        reason: 'Added by Maya voice assistant',
      });
      store.persistSessionToDb(sessionId);
      eventManager.broadcastToSession(sessionId, 'cart.item_added', { item });
      return {
        success: true,
        message: `Added ${qty} ${unit} ${item.name} to your Smart Cart.`,
        data: { item },
        ui_event: { action: 'refresh_shopping', toast: `Added ${item.name} to cart 🛒` },
      };
    }

    case 'update_cart_item_quantity': {
      const target = String(args.name || getLastReferencedItem(sessionId) || '').trim().toLowerCase();
      const qty = Number(args.quantity);
      if (!target || !Number.isFinite(qty) || qty <= 0) {
        return { success: false, message: 'Please specify the item name and a valid quantity.' };
      }
      const items = getCartItems(sessionId);
      const match = items.find((c: any) => c.name.toLowerCase() === target || c.name.toLowerCase().includes(target) || target.includes(c.name.toLowerCase()));
      if (!match) {
        return { success: false, message: `I couldn't find ${args.name || target} in your Smart Cart.` };
      }
      const patch: Record<string, any> = { quantity: Number(qty.toFixed(2)) };
      if (args.unit) patch.unit = String(args.unit).trim();
      const updated = updateCartItem(sessionId, match.id, patch);
      if (!updated) {
        return { success: false, message: `Could not update ${match.name} in your Smart Cart.` };
      }
      store.persistSessionToDb(sessionId);
      setLastReferencedItem(sessionId, updated.name);
      eventManager.broadcastToSession(sessionId, 'cart.updated', { item: updated });
      return {
        success: true,
        message: `Updated ${updated.name} quantity to ${updated.quantity} ${updated.unit} in your Smart Cart.`,
        data: { item: updated },
        ui_event: { action: 'refresh_shopping', toast: `Updated ${updated.name} to ${updated.quantity} ${updated.unit}` },
      };
    }

    case 'remove_from_cart': {
      const target = String(args.name || '').trim().toLowerCase();
      const items = getCartItems(sessionId);
      const match = items.find((c: any) => c.name.toLowerCase().includes(target) || target.includes(c.name.toLowerCase()));
      if (!match) return { success: false, message: `Couldn't find ${args.name} in your Smart Cart.` };
      removeCartItem(sessionId, match.id, true, `Removed ${match.name} via Maya`);
      store.persistSessionToDb(sessionId);
      eventManager.broadcastToSession(sessionId, 'cart.item_removed', { id: match.id });
      return {
        success: true,
        message: `Removed ${match.name} from your Smart Cart.`,
        ui_event: { action: 'refresh_shopping', toast: `Removed ${match.name} from cart` },
      };
    }

    case 'clear_shopping_cart': {
      clearCart(sessionId, true);
      store.persistSessionToDb(sessionId);
      return {
        success: true,
        message: 'Cleared your Smart Cart (you can say "Undo" anytime to restore it).',
        ui_event: { action: 'refresh_shopping', toast: 'Smart Cart cleared' },
      };
    }

    case 'explain_cart_replacements': {
      const items = getCartItems(sessionId).filter((c: any) => c.origin === 'expiry_replacement' || c.origin === 'low_stock');
      return {
        success: true,
        message: items.length
          ? `${items.length} Smart Cart items were auto-suggested: ${items.map((c: any) => `${c.name} (${c.reason || c.origin})`).join('; ')}.`
          : 'All items in your cart were added directly by you or meal sync.',
        data: { items },
      };
    }

    case 'explain_restock_removals': {
      return {
        success: true,
        message: 'When you restock an item into your pantry, Kitchen Mate automatically removes the matching Smart Cart entry so you never double-buy.',
      };
    }

    case 'get_cart_budget_status': {
      const budget = replenishmentService.getBudgetSummary(sessionId);
      return {
        success: true,
        message: `Cart estimated spend is ₹${budget.total_cost} against your ₹${budget.budget_limit} limit.`,
        data: budget,
      };
    }

    case 'undo_cart_change': {
      const res = applyCartUndo(sessionId);
      store.persistSessionToDb(sessionId);
      return {
        success: Boolean(res?.success),
        message: res?.message || 'Reverted Smart Cart change.',
        ui_event: { action: 'refresh_shopping', toast: res?.message || 'Smart Cart updated' },
      };
    }

    // ── COMPLAINTS ───────────────────────────────────────────────────────────
    case 'add_complaint': {
      const text = String(args.complaint_text || args.text || '').trim();
      if (!text) return { success: false, message: 'Describe the kitchen appliance issue first.' };
      const rec = addComplaint(sessionId, text, args.appliance || null, String(args.urgency || 'normal'));
      return {
        success: true,
        message: `Logged kitchen issue: "${text}". I'll keep track of it for you.`,
        data: { complaint: rec },
      };
    }

    case 'get_complaints': {
      const list = getComplaints(sessionId, args.status ? String(args.status) : undefined);
      if (!list.length) return { success: true, message: 'No kitchen appliance issues logged right now.', data: { complaints: [] } };
      return {
        success: true,
        message: `You have ${list.length} logged issue${list.length === 1 ? '' : 's'}: ${list.slice(0, 3).map((c: any) => c.complaint_text).join('; ')}.`,
        data: { complaints: list },
      };
    }

    case 'resolve_complaint': {
      const id = Number(args.complaint_id);
      const ok = Number.isFinite(id) ? resolveComplaint(sessionId, id) : false;
      return {
        success: ok,
        message: ok ? `Marked issue #${id} resolved.` : `Could not find complaint #${id}.`,
      };
    }

    // ── MEAL PLANNER, PRICES & AUTONOMY ──────────────────────────────────────
    case 'get_today_meal_plan': {
      const plan = mealPlanService.getMealPlan(sessionId);
      const dayIdx = (new Date().getDay() + 6) % 7;
      const targetDay = args.day
        ? plan.days.find((d) => d.day.toLowerCase().startsWith(String(args.day).toLowerCase().slice(0, 3))) || plan.days[dayIdx]
        : plan.days[dayIdx] || plan.days[0];
      return {
        success: true,
        message: `${targetDay.day}'s plan: Breakfast — ${targetDay.breakfast.title}, Lunch — ${targetDay.lunch.title}, Dinner — ${targetDay.dinner.title}.`,
        data: { day: targetDay, plan },
        rich_card: {
          type: 'meal_plan',
          title: `${targetDay.day}'s Meal Plan`,
          items: [
            { title: `Breakfast: ${targetDay.breakfast.title}`, meta: `${targetDay.breakfast.prep_minutes}m`, badge: `${targetDay.breakfast.calories} kcal` },
            { title: `Lunch: ${targetDay.lunch.title}`, meta: `${targetDay.lunch.prep_minutes}m`, badge: `${targetDay.lunch.calories} kcal` },
            { title: `Dinner: ${targetDay.dinner.title}`, meta: `${targetDay.dinner.prep_minutes}m`, badge: `${targetDay.dinner.calories} kcal` },
          ],
        },
      };
    }

    case 'generate_weekly_meal_plan': {
      const plan = await mealPlanService.generateWeeklyPlan(sessionId, { focus: String(args.focus || 'balanced') });
      return {
        success: true,
        message: `Generated a fresh 7-day ${plan.focus} meal plan rescuing ${plan.pantry_items_rescued.length} pantry ingredients!`,
        data: { plan },
        ui_event: { action: 'navigate_to', url: '/meal-planner', toast: 'New weekly meal plan ready!' },
      };
    }

    case 'set_meal_plan_slot': {
      const plan = mealPlanService.getMealPlan(sessionId);
      const todayIdx = (new Date().getDay() + 6) % 7;
      let dayIdx = todayIdx;
      if (args.day && String(args.day).toLowerCase() !== 'today') {
        const found = plan.days.findIndex((d) => d.day.toLowerCase().startsWith(String(args.day).toLowerCase().slice(0, 3)));
        if (found >= 0) dayIdx = found;
      }
      const mealType = (['breakfast', 'lunch', 'dinner'].includes(String(args.meal_type || '').toLowerCase())
        ? String(args.meal_type).toLowerCase()
        : 'dinner') as 'breakfast' | 'lunch' | 'dinner';
      const updated = mealPlanService.updateMealSlot(sessionId, dayIdx, mealType, { title: String(args.title || 'Custom Dish') });
      return {
        success: true,
        message: `Updated ${updated.days[dayIdx].day} ${mealType} to ${args.title}.`,
        data: { day: updated.days[dayIdx] },
      };
    }

    case 'compare_store_prices': {
      const product = String(args.product_name || '').trim();
      const history = priceService.getProductPriceHistory(sessionId, product);
      const [benchPrice, benchSource] = priceService.getBenchmarkForProduct(sessionId, product);
      const purchases = Array.isArray((history as any)?.purchases) ? (history as any).purchases : [];
      const storeSummary = purchases.length
        ? purchases.slice(0, 3).map((p: any) => `${p.store_name || 'Local Store'} (₹${p.purchase_price}/${p.unit})`).join(', ')
        : `Estimated benchmark ₹${benchPrice ?? 45} (${benchSource}) across Blinkit, BigBasket & DMart`;
      return {
        success: true,
        message: `Price check for ${product}: ${storeSummary}.`,
        data: { history, benchmark: { typical_price: benchPrice, source: benchSource } },
      };
    }

    case 'record_purchase_price': {
      const rec = priceService.recordPurchase({
        sessionId,
        productName: String(args.product_name || 'Grocery'),
        quantity: Number(args.quantity ?? 1) || 1,
        unit: String(args.unit || 'pcs'),
        purchasePrice: Number(args.price || 0),
        storeName: args.store_name ? String(args.store_name) : null,
      });
      store.persistSessionToDb(sessionId);
      return {
        success: Boolean(rec),
        message: rec ? `Logged ₹${rec.purchase_price} for ${rec.product_name}${rec.store_name ? ` at ${rec.store_name}` : ''}.` : 'Provide a valid non-zero price.',
        data: { purchase: rec },
      };
    }

    case 'create_autonomous_plan': {
      const goal = String(args.goal || 'Plan my whole week kitchen and prevent food waste');
      const plan = await autonomousPlanner.startPlan({ sessionId, goal, userRole: 'owner' });
      return {
        success: true,
        message: plan.result_summary || `Autonomous agent started plan: ${plan.goal}.`,
        data: { plan },
        rich_card: {
          type: 'autonomous_plan',
          title: `Autonomous Plan (${plan.state})`,
          subtitle: plan.goal,
          items: (plan.steps || []).slice(0, 5).map((s) => ({
            title: s.title,
            meta: s.commandId,
            badge: s.status,
          })),
        },
      };
    }

    // ── INTELLIGENCE, MEMORY, ROUTINES & WEB GROUNDING ───────────────────────
    case 'remember_preference': {
      const cat = String(args.category || 'food_preference') as any;
      const rec = memoryService.upsertMemory({
        sessionId,
        category: cat,
        key: String(args.key || 'preference'),
        value: String(args.value || ''),
        source: 'voice',
      });
      return {
        success: true,
        message: `Got it! I'll remember "${rec.mem_key}: ${rec.mem_value}" for future cooking and shopping.`,
        data: { memory: rec },
      };
    }

    case 'recall_memories': {
      const mems = args.query
        ? memoryService.retrieveRelevantMemories(sessionId, String(args.query), 6)
        : memoryService.listMemories(sessionId).slice(0, 6);
      if (!mems.length) {
        return { success: true, message: 'I have not saved any personal cooking preferences yet. Tell me what you like anytime!' };
      }
      const summary = mems.map((m) => `${m.mem_key}: ${m.mem_value}`).join('; ');
      return {
        success: true,
        message: `Here is what I remember about your kitchen preferences: ${summary}.`,
        data: { memories: mems },
      };
    }

    case 'manage_voice_routine': {
      const db = sqliteClient.getDb();
      const action = String(args.action || 'list').toLowerCase();
      const name = sanitizeUntrustedInput(String(args.name || 'Morning Kitchen Routine'), 80);

      if (action === 'save') {
        const rawSteps = String(args.steps || 'check pantry expiry; check today meal plan; list cart')
          .split(/;|,|\bthen\b/i)
          .map((s) => s.trim())
          .filter(Boolean);
        db.prepare(
          `INSERT INTO voice_routines (session_id, name, trigger_phrase, steps_json, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(session_id, name) DO UPDATE SET
             trigger_phrase = excluded.trigger_phrase,
             steps_json = excluded.steps_json`
        ).run(sessionId, name, name.toLowerCase(), JSON.stringify(rawSteps), nowTimestamp());
        return {
          success: true,
          message: `Saved routine "${name}" with ${rawSteps.length} steps. Say "Run ${name}" anytime!`,
          data: { name, steps: rawSteps },
        };
      }

      if (action === 'run') {
        const row = db
          .prepare('SELECT * FROM voice_routines WHERE session_id = ? AND lower(name) LIKE ? LIMIT 1')
          .get(sessionId, `%${name.toLowerCase()}%`) as any;
        if (!row) {
          // Default built-in Morning Kitchen Routine if none saved yet
          const brief = await executeMayaTool('get_daily_kitchen_briefing', {}, sessionId);
          return brief;
        }
        db.prepare('UPDATE voice_routines SET last_run_at = ? WHERE id = ?').run(nowTimestamp(), row.id);
        return {
          success: true,
          message: `Running saved routine "${row.name}".`,
          data: { routine: row, steps: JSON.parse(row.steps_json || '[]') },
        };
      }

      const routines = db.prepare('SELECT id, name, steps_json, last_run_at FROM voice_routines WHERE session_id = ?').all(sessionId) as any[];
      return {
        success: true,
        message: routines.length
          ? `Your saved routines: ${routines.map((r) => r.name).join(', ')}.`
          : 'You can save custom routines like "Save morning routine: check expiry, today meals, and cart"!',
        data: { routines },
      };
    }

    case 'get_daily_kitchen_briefing': {
      const items = inventoryService.getInventory(sessionId, null, 'active');
      const urgent = items.filter((i) => i.status === 'expired' || (i.days_left !== null && i.days_left <= 3));
      const plan = mealPlanService.getMealPlan(sessionId);
      const dayIdx = (new Date().getDay() + 6) % 7;
      const todayPlan = plan.days[dayIdx] || plan.days[0];
      const cart = getCartItems(sessionId);
      const budget = replenishmentService.getBudgetSummary(sessionId);
      const complaints = getComplaints(sessionId, 'open') as any[];

      const parts: string[] = [];
      parts.push(`Pantry has ${items.length} active item${items.length === 1 ? '' : 's'}`);
      if (urgent.length) {
        parts.push(`${urgent.length} urgent (${urgent.slice(0, 3).map((u) => u.name).join(', ')})`);
      } else {
        parts.push('zero urgent expiries');
      }
      if (todayPlan) {
        parts.push(`Today's meals feature ${todayPlan.lunch.title} & ${todayPlan.dinner.title}`);
      }
      parts.push(`Smart Cart has ${cart.length} items (~₹${budget.total_cost})`);
      if (complaints.length) parts.push(`${complaints.length} open appliance note`);

      return {
        success: true,
        message: `Daily Kitchen Briefing: ${parts.join('. ')}.`,
        data: { pantry_count: items.length, urgent_count: urgent.length, today_plan: todayPlan, cart_count: cart.length },
        rich_card: {
          type: 'briefing',
          title: 'Daily Kitchen Briefing',
          items: [
            { title: `Pantry: ${items.length} items`, meta: urgent.length ? `${urgent.length} expiring soon` : 'All fresh', badge: urgent.length ? 'Action' : 'OK' },
            { title: `Lunch: ${todayPlan?.lunch?.title || 'Unplanned'}`, meta: `Dinner: ${todayPlan?.dinner?.title || 'Unplanned'}`, badge: todayPlan?.day || 'Today' },
            { title: `Smart Cart: ${cart.length} items`, meta: `Budget limit ₹${budget.budget_limit}`, badge: `₹${budget.total_cost}` },
          ],
        },
      };
    }

    case 'web_research': {
      const q = String(args.query || '').trim();
      const mode = (['price', 'safety', 'nutrition', 'recipe', 'general'].includes(String(args.mode || 'general'))
        ? String(args.mode)
        : 'general') as any;
      try {
        const res = await searchGroundingService.searchKitchenWeb(q, mode);
        return {
          success: true,
          message: res.answer,
          data: res,
          sources: res.sources,
          rich_card: res.sources.length
            ? {
                type: 'web_research',
                title: 'Live Web Grounding Sources',
                items: res.sources.slice(0, 5).map((s) => ({ title: s.title, meta: s.uri, badge: 'Source' })),
              }
            : undefined,
        };
      } catch (err: any) {
        return {
          success: false,
          message: err?.message?.includes('not configured')
            ? 'Live Google Search grounding activates once GEMINI_API_KEY is configured in environment secrets. All offline pantry, cart, and recipe tools are active right now!'
            : `Web search unavailable right now: ${err?.message || 'error'}`,
        };
      }
    }

    case 'list_expiry_reminders': {
      const productQuery = String(args.product_name || '').trim().toLowerCase();
      const rawScope = String(args.scope || 'upcoming');
      const scope = (['upcoming', 'today', 'failed', 'completed', 'all'].includes(rawScope)
        ? rawScope
        : 'upcoming') as 'upcoming' | 'today' | 'failed' | 'completed' | 'all';
      const all = expiryReminderService.listReminders(sessionId, { scope });
      const filtered = productQuery
        ? all.filter((r) => r.product_name.toLowerCase().includes(productQuery))
        : all;
      if (!filtered.length) {
        return {
          success: true,
          message: productQuery
            ? `No ${scope} reminders found for ${args.product_name}.`
            : `You have no ${scope} expiry reminders right now.`,
          data: { reminders: [] },
        };
      }
      const summary = filtered
        .slice(0, 4)
        .map((r) => `${r.product_name} on ${r.local_date} at ${r.local_time} (${r.timezone})`)
        .join('; ');
      return {
        success: true,
        message: `Found ${filtered.length} reminder(s): ${summary}.`,
        data: { reminders: filtered },
        rich_card: {
          type: 'expiry_reminders',
          title: `Expiry Reminders (${filtered.length})`,
          items: filtered.slice(0, 5).map((r) => ({
            title: r.product_name,
            meta: `${r.local_date} at ${r.local_time} · ${r.repeat_frequency}`,
            badge: r.status.toUpperCase(),
          })),
        },
      };
    }

    case 'schedule_expiry_reminder': {
      const prefs = expiryReminderService.getPreferences(sessionId);
      const activeItems = inventoryService.getInventory(sessionId, null, 'active');
      const rawText = String(args.request_text || '').trim();
      const parsed = rawText
        ? parseReminderNaturalLanguage(rawText, {
            timeZone: prefs.timezone,
            defaultTime: prefs.default_time,
            inventoryNames: activeItems.map((i) => i.name),
          })
        : null;

      const productQuery = String(args.product_name || parsed?.productQuery || '').trim();
      if (!productQuery) {
        return {
          success: false,
          message: parsed?.reason || 'Which product should I set a reminder for?',
          data: { needs_clarification: true },
        };
      }

      const matches = activeItems.filter((it) => {
        const low = it.name.toLowerCase();
        const q = productQuery.toLowerCase();
        return low === q || low.includes(q) || q.includes(low);
      });
      if (matches.length === 0) {
        return {
          success: false,
          message: `I could not find "${productQuery}" in your active My Kitchen inventory.`,
        };
      }
      const exactMatch = matches.find((it) => it.name.toLowerCase() === productQuery.toLowerCase());
      const product = exactMatch || (matches.length === 1 ? matches[0] : null);
      if (!product) {
        return {
          success: false,
          message: `Multiple items match "${productQuery}": ${matches.map((m) => m.name).join(', ')}. Which one should I use?`,
          data: { needs_clarification: true, candidates: matches.map((m) => ({ id: m.id, name: m.name })) },
        };
      }

      const presetType = (args.preset_type || parsed?.presetType || 'custom') as any;
      const localTime = String(args.local_time || parsed?.localTime || prefs.default_time).trim();
      const repeatFrequency = (args.repeat_frequency || parsed?.repeatFrequency || 'once') as any;
      let localDate = String(args.local_date || parsed?.localDate || '').trim();

      if (presetType !== 'custom' && !product.expiry_date) {
        return {
          success: false,
          message: `${product.name} does not have an expiry date yet. Please add an expiry date or give me an exact reminder date.`,
        };
      }
      if (!localDate && presetType === 'custom') {
        if (parsed?.action === 'update') {
          const existing = expiryReminderService.getNextScheduledForProduct(sessionId, product.id);
          if (existing) {
            localDate = existing.local_date;
          }
        }
        if (!localDate) {
          return {
            success: false,
            message: parsed?.reason || `Please tell me the exact date or expiry preset for ${product.name}.`,
            data: { needs_clarification: true },
          };
        }
      }

      const isUpdate = parsed?.action === 'update';
      const existingNext = isUpdate
        ? expiryReminderService.getNextScheduledForProduct(sessionId, product.id)
        : null;

      const proposedSummary =
        presetType !== 'custom'
          ? `${presetType} before expiry (${product.expiry_date}) at ${localTime} (${prefs.timezone})`
          : `${localDate} at ${localTime} (${prefs.timezone})`;

      // Always require explicit confirmation before creating/updating reminder
      if (args.confirmed !== true) {
        return {
          success: true,
          requires_confirmation: true,
          message: existingNext
            ? `Should I change your ${product.name} reminder to ${proposedSummary} (${repeatFrequency})?`
            : `Should I schedule a browser popup reminder for ${product.name} on ${proposedSummary} (${repeatFrequency})?`,
          data: {
            proposed: {
              action: existingNext ? 'update' : 'create',
              reminder_id: existingNext?.id || null,
              product_id: product.id,
              product_name: product.name,
              expiry_date: product.expiry_date || null,
              preset_type: presetType,
              local_date: localDate || null,
              local_time: localTime,
              timezone: prefs.timezone,
              repeat_frequency: repeatFrequency,
            },
          },
        };
      }

      try {
        const saved = existingNext
          ? expiryReminderService.updateReminder(sessionId, existingNext.id, {
              preset_type: presetType,
              local_date: presetType === 'custom' ? localDate : undefined,
              local_time: localTime,
              timezone: prefs.timezone,
              repeat_frequency: repeatFrequency,
              enabled: true,
            })!
          : expiryReminderService.createReminder(sessionId, {
              product_id: product.id,
              product_name: product.name,
              expiry_date: product.expiry_date || null,
              preset_type: presetType,
              local_date: presetType === 'custom' ? localDate : undefined,
              local_time: localTime,
              timezone: prefs.timezone,
              repeat_frequency: repeatFrequency,
              enabled: true,
            });
        return {
          success: true,
          message: `Reminder scheduled for ${saved.product_name} on ${saved.local_date} at ${saved.local_time} (${saved.timezone}). Browser popups fire while Kitchen Mate is open.`,
          data: { reminder: saved },
          ui_event: { action: 'reminder_scheduled', toast: `Reminder set: ${saved.product_name}` },
        };
      } catch (err: any) {
        return {
          success: false,
          message: `Could not schedule reminder: ${err?.message || 'invalid schedule'}`,
        };
      }
    }

    case 'cancel_expiry_reminder': {
      const reminderId = args.reminder_id ? String(args.reminder_id).trim() : '';
      const productQuery = String(args.product_name || '').trim().toLowerCase();
      if (!reminderId && !productQuery) {
        return {
          success: false,
          message: 'Which product reminder should I cancel?',
          data: { needs_clarification: true },
        };
      }

      if (args.confirmed !== true) {
        return {
          success: true,
          requires_confirmation: true,
          message: reminderId
            ? `Should I cancel reminder ${reminderId}?`
            : `Should I cancel all pending expiry reminders for ${args.product_name}?`,
          data: { proposed: { action: 'cancel', reminder_id: reminderId || null, product_name: args.product_name || null } },
        };
      }

      if (reminderId) {
        const updated = expiryReminderService.updateReminder(sessionId, reminderId, { enabled: false });
        return updated
          ? { success: true, message: `Cancelled reminder for ${updated.product_name}.`, data: { reminder: updated } }
          : { success: false, message: 'Reminder not found.' };
      }

      const activeItems = inventoryService.getInventory(sessionId, null, 'active');
      const product = activeItems.find((i) => i.name.toLowerCase().includes(productQuery));
      if (!product) {
        return { success: false, message: `Could not find "${args.product_name}" in your kitchen.` };
      }
      const affected = expiryReminderService.toggleProductReminders(sessionId, product.id, false);
      return {
        success: true,
        message: affected > 0
          ? `Cancelled ${affected} reminder(s) for ${product.name}.`
          : `No active reminders were scheduled for ${product.name}.`,
        data: { product_id: product.id, affected },
      };
    }

    default:
      return {
        success: false,
        message: `Unknown assistant tool '${toolName}'.`,
      };
  }
}
