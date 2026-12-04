import { createSeedRecipes, LOCAL_PRODUCTS, RecipeRecord } from './catalog.js';

export interface UserProfile {
  session_id: string;
  theme: string;
  language: string;
  allergies: string[];
  diet_mode: string;
  skill_level: string;
  daily_calorie_target?: number;
  daily_protein_target?: number;
  created_at: string;
}

export interface MealSlot {
  title: string;
  prep_minutes: number;
  calories: number;
  protein_g: number;
  uses_pantry: string[];
  missing_ingredients: string[];
  notes?: string;
  cooked?: boolean;
}

export interface MealPlanDay {
  day: string;
  breakfast: MealSlot;
  lunch: MealSlot;
  dinner: MealSlot;
}

export interface WeeklyMealPlan {
  session_id: string;
  focus: string;
  diet: string;
  generated_at: string;
  engine: string;
  pantry_items_rescued: string[];
  days: MealPlanDay[];
}

export interface HealthProfile {
  session_id: string;
  allergies: string[];
  conditions: string[];
  diet: string;
  updated_at: string;
}

export interface InventoryItem {
  id: number;
  session_id: string;
  name: string;
  category: string;
  quantity: number;
  initial_quantity: number;
  unit: string;
  expiry_date: string | null;
  date_type: string;
  expiry_confidence: string;
  expiry_source: string;
  status: 'active' | 'consumed' | 'discarded';
  cost: number;
  purchase_date: string | null;
  store_name: string | null;
  added_at: string;
  consumed_at: string | null;
  discarded_at: string | null;
}

export interface CartItem {
  id: number;
  session_id: string;
  name: string;
  quantity: number;
  unit: string;
  is_checked: number;
  origin: string;
  reason: string | null;
  source_inventory_id: number | null;
  barcode: string | null;
  brand: string | null;
  estimated_price: number;
  price_type: string;
  is_confirmed: number;
  category: string;
  created_at: string;
  updated_at: string;
}

export interface CartSettings {
  auto_replenish_enabled: boolean;
  threshold_days: number;
  budget_limit: number;
  budget_currency: string;
}

export interface CartUndoRecord {
  id: number;
  session_id: string;
  action_type: string;
  item_data: any;
  description: string;
  created_at: string;
  undone: boolean;
}

export interface PurchaseRecord {
  id: number;
  session_id: string;
  inventory_id: number | null;
  product_name: string;
  category: string;
  quantity: number;
  unit: string;
  purchase_price: number;
  unit_price: number;
  purchase_date: string;
  store_name: string | null;
  currency: string;
  created_at: string;
}

export interface FoodWasteRecord {
  id: number;
  session_id: string;
  item_id: number | null;
  item_name: string;
  category: string;
  quantity: number;
  unit: string;
  reason: string;
  cost: number;
  wasted_at: string;
}

export interface ReminderRecord {
  session_id: string;
  item_id: number;
  reminder_type: string;
  scheduled_date: string;
  is_sent: number;
  created_at: string;
  updated_at: string;
}

export interface ProductScanRecord {
  id: number;
  session_id: string;
  barcode: string | null;
  product_name: string;
  brand: string | null;
  ingredients_text: string | null;
  health_score: number | null;
  verdict: string;
  analysis: any;
  scanned_at: string;
}

export interface WrongDataReport {
  id: number;
  session_id: string;
  barcode: string;
  product_name: string;
  correction: string;
  reported_at: string;
}

export function nowTimestamp(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export function todayDateStr(offsetDays = 0): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

class InMemoryStore {
  users = new Map<string, UserProfile>();
  healthProfiles = new Map<string, HealthProfile>();
  mealPlans = new Map<string, WeeklyMealPlan>();
  inventory: InventoryItem[] = [];
  recipes: RecipeRecord[] = createSeedRecipes();
  shoppingList: CartItem[] = [];
  cartSettings = new Map<string, CartSettings>();
  cartUndoHistory: CartUndoRecord[] = [];
  productPurchases: PurchaseRecord[] = [];
  foodWaste: FoodWasteRecord[] = [];
  reminders: ReminderRecord[] = [];
  productScans: ProductScanRecord[] = [];
  wrongDataReports: WrongDataReport[] = [];
  productCache = new Map<string, any>();
  localProducts = LOCAL_PRODUCTS;

  private seq = {
    inventory: 1,
    recipes: 10,
    cart: 1,
    undo: 1,
    purchase: 1,
    waste: 1,
    scan: 1,
    report: 1,
  };

  nextId(key: keyof typeof this.seq): number {
    return this.seq[key]++;
  }

  bumpSeqAtLeast(key: keyof typeof this.seq, usedId: number): void {
    if (Number.isFinite(usedId) && usedId >= this.seq[key]) {
      this.seq[key] = Math.floor(usedId) + 1;
    }
  }

  ensureUserSession(sessionId: string, onNewUser?: (sid: string) => void): UserProfile {
    let user = this.users.get(sessionId);
    let isNew = false;
    if (!user) {
      isNew = true;
      user = {
        session_id: sessionId,
        theme: 'dark',
        language: 'en',
        allergies: [],
        diet_mode: 'all',
        skill_level: 'beginner',
        daily_calorie_target: 2000,
        daily_protein_target: 65,
        created_at: nowTimestamp(),
      };
      this.users.set(sessionId, user);
    }

    if (!this.cartSettings.has(sessionId)) {
      this.cartSettings.set(sessionId, {
        auto_replenish_enabled: true,
        threshold_days: 1,
        budget_limit: 0.0,
        budget_currency: '₹',
      });
    }

    if (isNew && onNewUser) {
      onNewUser(sessionId);
    }

    return user;
  }

  getOrCreateHealthProfile(sessionId: string): HealthProfile {
    let profile = this.healthProfiles.get(sessionId);
    if (!profile) {
      const user = this.ensureUserSession(sessionId);
      const diet = user.diet_mode === 'all' ? 'non-veg' : user.diet_mode || 'non-veg';
      profile = {
        session_id: sessionId,
        allergies: [...(user.allergies || [])],
        conditions: [],
        diet,
        updated_at: nowTimestamp(),
      };
      this.healthProfiles.set(sessionId, profile);
    }
    return profile;
  }

  getCartSettings(sessionId: string): CartSettings {
    if (!this.cartSettings.has(sessionId)) {
      this.cartSettings.set(sessionId, {
        auto_replenish_enabled: true,
        threshold_days: 1,
        budget_limit: 0.0,
        budget_currency: '₹',
      });
    }
    return { ...this.cartSettings.get(sessionId)! };
  }

  updateCartSettings(sessionId: string, patch: Partial<CartSettings>): CartSettings {
    const cur = this.getCartSettings(sessionId);
    const updated: CartSettings = {
      auto_replenish_enabled:
        patch.auto_replenish_enabled !== undefined
          ? Boolean(patch.auto_replenish_enabled)
          : cur.auto_replenish_enabled,
      threshold_days:
        patch.threshold_days !== undefined && !Number.isNaN(Number(patch.threshold_days))
          ? Number(patch.threshold_days)
          : cur.threshold_days,
      budget_limit:
        patch.budget_limit !== undefined && !Number.isNaN(Number(patch.budget_limit))
          ? Number(patch.budget_limit)
          : cur.budget_limit,
      budget_currency: patch.budget_currency ? String(patch.budget_currency).trim() : cur.budget_currency,
    };
    this.cartSettings.set(sessionId, updated);
    return { ...updated };
  }

  resetSession(sessionId: string): void {
    this.inventory = this.inventory.filter((i) => i.session_id !== sessionId);
    this.shoppingList = this.shoppingList.filter((i) => i.session_id !== sessionId);
    this.cartUndoHistory = this.cartUndoHistory.filter((i) => i.session_id !== sessionId);
    this.productPurchases = this.productPurchases.filter((i) => i.session_id !== sessionId);
    this.foodWaste = this.foodWaste.filter((i) => i.session_id !== sessionId);
    this.reminders = this.reminders.filter((i) => i.session_id !== sessionId);
    this.productScans = this.productScans.filter((i) => i.session_id !== sessionId);
    this.wrongDataReports = this.wrongDataReports.filter((i) => i.session_id !== sessionId);
    this.healthProfiles.delete(sessionId);
    this.mealPlans.delete(sessionId);

    this.cartSettings.set(sessionId, {
      auto_replenish_enabled: true,
      threshold_days: 1,
      budget_limit: 0.0,
      budget_currency: '₹',
    });

    const user = this.users.get(sessionId);
    if (user) {
      user.theme = 'light';
      user.language = 'en';
      user.allergies = [];
      user.diet_mode = 'all';
      user.skill_level = 'beginner';
      user.daily_calorie_target = 2000;
      user.daily_protein_target = 65;
    }
  }
}

export const store = new InMemoryStore();
