import { createSeedRecipes, LOCAL_PRODUCTS, RecipeRecord } from './catalog.js';
import { sqliteClient } from './db/sqliteClient.js';

export interface UserAutonomyPermissions {
  allowAutoReadAnalysis: boolean;
  allowProactiveAlerts: boolean;
  allowAutoCartSuggestions: boolean;
  allowMemoryLearning: boolean;
  quietHoursEnabled: boolean;
}

export interface UserProfile {
  session_id: string;
  email?: string;
  email_verified?: boolean;
  display_name?: string;
  buddy_name?: string;
  buddy_gender?: string;
  theme: string;
  language: string;
  allergies: string[];
  diet_mode: string;
  skill_level: string;
  daily_calorie_target?: number;
  daily_protein_target?: number;
  expiry_warning_days?: number;
  low_stock_threshold?: number;
  ai_permissions?: UserAutonomyPermissions;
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
  brand?: string | null;
  variant?: string | null;
  package_size?: string | null;
  manufacturer?: string | null;
  mfg_date?: string | null;
  batch_no?: string | null;
  category: string;
  quantity: number;
  initial_quantity: number;
  unit: string;
  expiry_date: string | null;
  date_type: string;
  expiry_confidence: string;
  expiry_source: string;
  scan_mode?: 'single_image' | 'bulk_image' | null;
  scan_confidence?: number | null;
  scan_id?: string | null;
  status: 'active' | 'consumed' | 'discarded';
  cost: number;
  purchase_date: string | null;
  store_name: string | null;
  storage_location?: string | null;
  idempotency_key?: string | null;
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
  private sessionIdempotencyKeys = new Map<string, Record<string, number>>();
  lastPersistenceError: string | null = null;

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

  getIdempotentInventoryItem(sessionId: string, key: string): InventoryItem | null {
    const clean = String(key || '').trim();
    if (!clean) return null;
    const map = this.sessionIdempotencyKeys.get(sessionId);
    const id = map?.[clean];
    if (!id) return null;
    return this.inventory.find((i) => i.session_id === sessionId && i.id === id) || null;
  }

  recordInventoryIdempotencyKey(sessionId: string, key: string, itemId: number): void {
    const clean = String(key || '').trim().slice(0, 128);
    if (!clean || !Number.isFinite(itemId)) return;
    let map = this.sessionIdempotencyKeys.get(sessionId);
    if (!map) {
      map = {};
      this.sessionIdempotencyKeys.set(sessionId, map);
    }
    map[clean] = itemId;
    const keys = Object.keys(map);
    if (keys.length > 100) {
      for (const oldKey of keys.slice(0, keys.length - 100)) {
        delete map[oldKey];
      }
    }
  }

  ensureUserSession(sessionId: string, onNewUser?: (sid: string) => void): UserProfile {
    let user = this.users.get(sessionId);
    let isNew = false;
    if (!user) {
      if (this.loadSessionFromDb(sessionId)) {
        user = this.users.get(sessionId);
      }
    }
    if (!user) {
      isNew = true;
      user = {
        session_id: sessionId,
        buddy_name: 'Maya',
        buddy_gender: 'girl',
        theme: 'dark',
        language: 'en',
        allergies: [],
        diet_mode: 'all',
        skill_level: 'beginner',
        daily_calorie_target: 2000,
        daily_protein_target: 65,
        expiry_warning_days: 3,
        low_stock_threshold: 1,
        created_at: nowTimestamp(),
      };
      this.users.set(sessionId, user);
    }
    if (user.expiry_warning_days === undefined) user.expiry_warning_days = 3;
    if (user.low_stock_threshold === undefined) user.low_stock_threshold = 1;
    if (!user.buddy_name) user.buddy_name = 'Maya';
    if (!user.buddy_gender) user.buddy_gender = 'girl';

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
      this.persistSessionToDb(sessionId);
    }

    return user;
  }

  exportSessionSnapshot(sessionId: string) {
    return {
      user: this.users.get(sessionId) ? { ...this.users.get(sessionId)! } : null,
      healthProfile: this.healthProfiles.get(sessionId)
        ? { ...this.healthProfiles.get(sessionId)!, allergies: [...this.healthProfiles.get(sessionId)!.allergies], conditions: [...this.healthProfiles.get(sessionId)!.conditions] }
        : null,
      cartSettings: this.cartSettings.get(sessionId) ? { ...this.cartSettings.get(sessionId)! } : null,
      mealPlan: this.mealPlans.get(sessionId) || null,
      inventory: this.inventory.filter((i) => i.session_id === sessionId).map((i) => ({ ...i })),
      shoppingList: this.shoppingList.filter((i) => i.session_id === sessionId).map((i) => ({ ...i })),
      cartUndoHistory: this.cartUndoHistory.filter((i) => i.session_id === sessionId).map((i) => ({ ...i })),
      productPurchases: this.productPurchases.filter((i) => i.session_id === sessionId).map((i) => ({ ...i })),
      foodWaste: this.foodWaste.filter((i) => i.session_id === sessionId).map((i) => ({ ...i })),
      reminders: this.reminders.filter((i) => i.session_id === sessionId).map((i) => ({ ...i })),
      productScans: this.productScans.filter((i) => i.session_id === sessionId).map((i) => ({ ...i })),
      wrongDataReports: this.wrongDataReports.filter((i) => i.session_id === sessionId).map((i) => ({ ...i })),
      idempotencyKeys: this.sessionIdempotencyKeys.get(sessionId)
        ? { ...this.sessionIdempotencyKeys.get(sessionId)! }
        : {},
    };
  }

  restoreSessionSnapshot(sessionId: string, snap: any) {
    this.clearMemoryOnly(sessionId);
    if (snap.user) {
      this.users.set(sessionId, { ...snap.user, session_id: sessionId });
    }
    if (snap.healthProfile) {
      this.healthProfiles.set(sessionId, { ...snap.healthProfile, session_id: sessionId });
    }
    if (snap.cartSettings) {
      this.cartSettings.set(sessionId, { ...snap.cartSettings });
    }
    if (snap.mealPlan) {
      this.mealPlans.set(sessionId, { ...snap.mealPlan, session_id: sessionId });
    }
    for (const it of snap.inventory || []) {
      this.bumpSeqAtLeast('inventory', Number(it.id));
      this.inventory.push({ ...it, session_id: sessionId });
    }
    for (const c of snap.shoppingList || []) {
      this.bumpSeqAtLeast('cart', Number(c.id));
      this.shoppingList.push({ ...c, session_id: sessionId });
    }
    for (const u of snap.cartUndoHistory || []) {
      this.bumpSeqAtLeast('undo', Number(u.id));
      this.cartUndoHistory.push({ ...u, session_id: sessionId });
    }
    for (const p of snap.productPurchases || []) {
      this.bumpSeqAtLeast('purchase', Number(p.id));
      this.productPurchases.push({ ...p, session_id: sessionId });
    }
    for (const w of snap.foodWaste || []) {
      this.bumpSeqAtLeast('waste', Number(w.id));
      this.foodWaste.push({ ...w, session_id: sessionId });
    }
    for (const r of snap.reminders || []) {
      this.reminders.push({ ...r, session_id: sessionId });
    }
    for (const s of snap.productScans || []) {
      this.bumpSeqAtLeast('scan', Number(s.id));
      this.productScans.push({ ...s, session_id: sessionId });
    }
    for (const wr of snap.wrongDataReports || []) {
      this.bumpSeqAtLeast('report', Number(wr.id));
      this.wrongDataReports.push({ ...wr, session_id: sessionId });
    }
    if (snap.idempotencyKeys && typeof snap.idempotencyKeys === 'object') {
      const cleanMap: Record<string, number> = {};
      for (const [k, v] of Object.entries(snap.idempotencyKeys)) {
        const num = Number(v);
        if (k && Number.isInteger(num) && num > 0) cleanMap[k] = num;
      }
      this.sessionIdempotencyKeys.set(sessionId, cleanMap);
    }
  }

  clearMemoryOnly(sessionId: string): void {
    this.users.delete(sessionId);
    this.inventory = this.inventory.filter((i) => i.session_id !== sessionId);
    this.shoppingList = this.shoppingList.filter((i) => i.session_id !== sessionId);
    this.cartUndoHistory = this.cartUndoHistory.filter((i) => i.session_id !== sessionId);
    this.productPurchases = this.productPurchases.filter((i) => i.session_id !== sessionId);
    this.foodWaste = this.foodWaste.filter((i) => i.session_id !== sessionId);
    this.reminders = this.reminders.filter((i) => i.session_id !== sessionId);
    this.productScans = this.productScans.filter((i) => i.session_id !== sessionId);
    this.wrongDataReports = this.wrongDataReports.filter((i) => i.session_id !== sessionId);
    this.sessionIdempotencyKeys.delete(sessionId);
    this.healthProfiles.delete(sessionId);
    this.mealPlans.delete(sessionId);
    this.cartSettings.delete(sessionId);
  }

  persistSessionToDb(sessionId: string): boolean {
    if (!sessionId || !this.users.has(sessionId)) return false;
    try {
      const db = sqliteClient.getDb();
      const snap = this.exportSessionSnapshot(sessionId);
      const now = new Date().toISOString();
      sqliteClient.withTransaction(db, () => {
        db.prepare(
          `INSERT INTO km_session_state (session_id, state_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(session_id)
           DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`
        ).run(sessionId, JSON.stringify(snap), now);
      });
      this.lastPersistenceError = null;
      return true;
    } catch (err: any) {
      const message = String(err?.message || err || 'unknown persistence error');
      this.lastPersistenceError = message;
      const sessionKind = sessionId.startsWith('user_') ? 'firebase' : sessionId.startsWith('guest_') ? 'guest' : 'custom';
      console.error('[Store] persistSessionToDb failed:', { session_kind: sessionKind, error: message });
      return false;
    }
  }

  loadSessionFromDb(sessionId: string): boolean {
    if (!sessionId) return false;
    try {
      const db = sqliteClient.getDb();
      const row = db
        .prepare('SELECT state_json FROM km_session_state WHERE session_id = ?')
        .get(sessionId) as { state_json: string } | undefined;
      if (!row || !row.state_json) return false;
      const snap = JSON.parse(row.state_json);
      if (!snap || typeof snap !== 'object' || !snap.user) return false;
      this.restoreSessionSnapshot(sessionId, snap);
      return true;
    } catch (err: any) {
      const sessionKind = sessionId.startsWith('user_') ? 'firebase' : sessionId.startsWith('guest_') ? 'guest' : 'custom';
      console.error('[Store] loadSessionFromDb failed:', { session_kind: sessionKind, error: String(err?.message || err) });
      return false;
    }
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
      user.buddy_name = 'Maya';
      user.buddy_gender = 'girl';
      user.theme = 'light';
      user.language = 'en';
      user.allergies = [];
      user.diet_mode = 'all';
      user.skill_level = 'beginner';
      user.daily_calorie_target = 2000;
      user.daily_protein_target = 65;
      user.expiry_warning_days = 3;
      user.low_stock_threshold = 1;
      this.persistSessionToDb(sessionId);
    } else {
      try {
        sqliteClient.getDb().prepare('DELETE FROM km_session_state WHERE session_id = ?').run(sessionId);
      } catch {
        // Ignore when DB uninitialized
      }
    }
  }
}

export const store = new InMemoryStore();
