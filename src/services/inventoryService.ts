import { eventManager } from '../eventManager.js';
import { notificationEventService } from '../notifications/NotificationEventService.js';
import { notificationHistoryService } from '../notifications/NotificationHistoryService.js';
import { notificationPreferenceService } from '../notifications/NotificationPreferenceService.js';
import { InventoryItem, nowTimestamp, store, todayDateStr } from '../store.js';
import { round2 } from '../utils/common.js';
import { priceService } from './priceService.js';
import { normalizeFoodName, replenishmentService } from './replenishmentService.js';

const CATEGORY_EMOJIS: Record<string, string> = {
  Produce: '🥦',
  Vegetables: '🥕',
  Fruits: '🍎',
  Dairy: '🥛',
  Bakery: '🍞',
  Pantry: '🍚',
  Spices: '🌶️',
  Snacks: '🍿',
  Beverages: '☕',
  Frozen: '🧊',
  'Meat & Eggs': '🥚',
  General: '📦',
};

export function getItemEmoji(name: string, category: string): string {
  const n = (name || '').toLowerCase();
  if (n.includes('milk')) return '🥛';
  if (n.includes('egg')) return '🥚';
  if (n.includes('bread') || n.includes('toast')) return '🍞';
  if (n.includes('tomato')) return '🍅';
  if (n.includes('onion')) return '🧅';
  if (n.includes('potato')) return '🥔';
  if (n.includes('rice')) return '🍚';
  if (n.includes('dal') || n.includes('lentil')) return '🍲';
  if (n.includes('tea') || n.includes('chai')) return '☕';
  if (n.includes('curd') || n.includes('yogurt')) return '🥣';
  if (n.includes('maggi') || n.includes('noodle')) return '🍜';
  if (n.includes('cheese') || n.includes('paneer')) return '🧀';
  if (n.includes('apple')) return '🍎';
  if (n.includes('banana')) return '🍌';
  if (n.includes('butter') || n.includes('ghee')) return '🧈';
  if (n.includes('garlic')) return '🧄';
  if (n.includes('chilli') || n.includes('pepper')) return '🌶️';
  if (n.includes('lemon') || n.includes('lime')) return '🍋';
  if (n.includes('chicken')) return '🍗';
  if (n.includes('fish')) return '🐟';
  return CATEGORY_EMOJIS[category] || '📦';
}

function formatDateNice(d: Date): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(d.getDate()).padStart(2, '0')} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

export function getItemImageUrl(name: string, category: string): string {
  const n = (name || '').toLowerCase();
  const c = (category || '').toLowerCase();
  if (n.includes('biryani')) return '/static/img/biryani.jpg';
  if (n.includes('dosa')) return '/static/img/masala_dosa.jpg';
  if (n.includes('paneer')) return '/static/img/paneer_curry.jpg';
  if (n.includes('upma')) return '/static/img/recipe_vegetable_upma.jpg';
  if (c.includes('dairy') || n.includes('milk') || n.includes('curd') || n.includes('cheese')) {
    return '/static/img/food_dairy.jpg';
  }
  if (c.includes('fruit') || n.includes('apple') || n.includes('banana') || n.includes('mango')) {
    return '/static/img/food_fruits.jpg';
  }
  if (c.includes('produce') || c.includes('veg') || n.includes('tomato') || n.includes('onion') || n.includes('potato')) {
    return '/static/img/canva_fresh_produce.webp';
  }
  if (c.includes('pantry') || c.includes('grain') || c.includes('spice') || n.includes('rice') || n.includes('dal')) {
    return '/static/img/food_grains.jpg';
  }
  return '/static/img/canva_pantry_showcase.webp';
}

export interface InventoryQueryOptions {
  search?: string | null;
  sort?: 'expiry' | 'name' | 'price' | 'quantity' | 'category' | string | null;
  lowStockOnly?: boolean;
  expiryStatus?: string | null;
}

class InventoryService {
  private emittedAlertSignatures = new Map<string, string>();

  getExpiryWarningDays(sessionId?: string): number {
    if (!sessionId) return 3;
    const user = store.users.get(sessionId);
    const val = Number(user?.expiry_warning_days);
    if (!Number.isNaN(val) && val >= 1 && val <= 30) return Math.round(val);
    return 3;
  }

  getLowStockThreshold(sessionId?: string): number {
    if (!sessionId) return 1;
    const user = store.users.get(sessionId);
    const val = Number(user?.low_stock_threshold);
    if (!Number.isNaN(val) && val >= 0.1 && val <= 50) return round2(val);
    return 1;
  }

  private evaluateLowStock(row: InventoryItem, threshold: number): { is_low_stock: boolean; low_stock_reason: string | null } {
    if (row.status !== 'active') return { is_low_stock: false, low_stock_reason: null };
    const qty = Number(row.quantity || 0);
    const initQty = Number(row.initial_quantity || qty || 1);
    const unitLower = String(row.unit || 'pcs').toLowerCase();
    const isBulkUnit = ['kg', 'l', 'ltr', 'litre', 'litres'].includes(unitLower);
    const effectiveMin = isBulkUnit ? Math.min(threshold, 0.5) : threshold;

    if (qty <= effectiveMin) {
      return {
        is_low_stock: true,
        low_stock_reason: `Remaining quantity (${qty} ${row.unit}) is at or below ${effectiveMin} ${row.unit}`,
      };
    }
    if (initQty >= 2 && qty / initQty <= 0.25) {
      return {
        is_low_stock: true,
        low_stock_reason: `Only ${Math.round((qty / initQty) * 100)}% remaining (${qty}/${initQty} ${row.unit})`,
      };
    }
    return { is_low_stock: false, low_stock_reason: null };
  }

  private getUserTimezone(sessionId?: string): string {
    if (!sessionId) return (process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata').trim() || 'Asia/Kolkata';
    try {
      const prefs = notificationPreferenceService.ensurePreferences(sessionId);
      return prefs.preferred_timezone || 'Asia/Kolkata';
    } catch {
      return (process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata').trim() || 'Asia/Kolkata';
    }
  }

  private getTodayKeyForTz(timeZone?: string): string {
    try {
      const tz = timeZone || (process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata').trim() || 'Asia/Kolkata';
      return notificationPreferenceService.getLocalClockParts(new Date(), tz).dateKey;
    } catch {
      return todayDateStr(0);
    }
  }

  private computeDaysDiff(expiryKey: string, todayKey: string): number {
    const [ey, em, ed] = expiryKey.split('-').map(Number);
    const [ty, tm, td] = todayKey.split('-').map(Number);
    return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
  }

  calculateExpiryStatus(expiryStr?: string | null, dateType = 'expiry', warningDays = 3, timeZone?: string) {
    if (
      !expiryStr ||
      ['none', 'null', '', 'unknown', 'undefined'].includes(String(expiryStr).trim().toLowerCase())
    ) {
      return {
        status: 'unknown',
        days_left: null as number | null,
        badge_text: 'Expiry Unknown',
        urgency: 'neutral',
        action_needed: true,
        message: 'Scan or enter physical package expiry',
      };
    }

    const clean = String(expiryStr).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      return {
        status: 'unknown',
        days_left: null as number | null,
        badge_text: 'Invalid Date',
        urgency: 'neutral',
        action_needed: true,
        message: 'Please re-verify date format (YYYY-MM-DD)',
      };
    }

    const [y, m, d] = clean.split('-').map(Number);
    const expDate = new Date(Date.UTC(y, m - 1, d));
    if (
      expDate.getUTCFullYear() !== y ||
      expDate.getUTCMonth() !== m - 1 ||
      expDate.getUTCDate() !== d
    ) {
      return {
        status: 'unknown',
        days_left: null as number | null,
        badge_text: 'Invalid Date',
        urgency: 'neutral',
        action_needed: true,
        message: 'Please re-verify calendar date (YYYY-MM-DD)',
      };
    }
    const todayKey = this.getTodayKeyForTz(timeZone);
    const daysLeft = this.computeDaysDiff(clean, todayKey);
    const localExpDisplay = new Date(y, m - 1, d);
    const prefix =
      dateType === 'best_before' ? 'Best before: ' : dateType === 'use_by' ? 'Use by: ' : '';

    if (daysLeft < 0) {
      return {
        status: 'expired',
        days_left: daysLeft,
        badge_text: `Expired ${Math.abs(daysLeft)}d ago`,
        urgency: 'danger',
        action_needed: false,
        message: `${prefix}Expired on ${formatDateNice(localExpDisplay)}`,
      };
    } else if (daysLeft === 0) {
      return {
        status: 'today',
        days_left: 0,
        badge_text: 'Expires Today!',
        urgency: 'danger',
        action_needed: false,
        message: `${prefix}Expires today (${formatDateNice(localExpDisplay)})`,
      };
    } else if (daysLeft <= Math.max(1, warningDays)) {
      return {
        status: 'soon',
        days_left: daysLeft,
        badge_text: `${daysLeft}d left (Use Soon)`,
        urgency: 'warning',
        action_needed: false,
        message: `${prefix}Expires in ${daysLeft} days (${formatDateNice(localExpDisplay)})`,
      };
    } else {
      return {
        status: 'safe',
        days_left: daysLeft,
        badge_text: `${daysLeft}d left`,
        urgency: 'safe',
        action_needed: false,
        message: `${prefix}Good until ${formatDateNice(localExpDisplay)}`,
      };
    }
  }

  scheduleIdempotentReminders(sessionId: string, itemId: number, expiryStr?: string | null) {
    store.reminders = store.reminders.filter(
      (r) => !(r.session_id === sessionId && r.item_id === itemId)
    );
    if (!expiryStr || !/^\d{4}-\d{2}-\d{2}$/.test(String(expiryStr).trim())) return;

    const [y, m, d] = String(expiryStr).trim().split('-').map(Number);
    const expDate = new Date(y, m - 1, d);
    const now = nowTimestamp();

    for (const [rType, offset] of [
      ['7d', 7],
      ['3d', 3],
      ['1d', 1],
      ['0d', 0],
    ] as const) {
      const sched = new Date(expDate);
      sched.setDate(sched.getDate() - offset);
      const schedStr = `${sched.getFullYear()}-${String(sched.getMonth() + 1).padStart(2, '0')}-${String(sched.getDate()).padStart(2, '0')}`;
      store.reminders.push({
        session_id: sessionId,
        item_id: itemId,
        reminder_type: rType,
        scheduled_date: schedStr,
        is_sent: 0,
        created_at: now,
        updated_at: now,
      });
    }
  }

  getInventory(
    sessionId: string,
    category?: string | null,
    status: 'active' | 'consumed' | 'discarded' = 'active',
    options?: InventoryQueryOptions
  ) {
    let rows = store.inventory.filter(
      (i) => i.session_id === sessionId && i.status === status
    );
    if (category && category !== 'All') {
      rows = rows.filter((i) => i.category === category);
    }

    const warningDays = this.getExpiryWarningDays(sessionId);
    const lowStockThreshold = this.getLowStockThreshold(sessionId);
    const userTz = this.getUserTimezone(sessionId);

    const cartRows = store.shoppingList.filter(
      (c) => c.session_id === sessionId && c.is_checked === 0
    );

    let enriched = rows.map((row) => {
      const statusInfo = this.calculateExpiryStatus(row.expiry_date, row.date_type || 'expiry', warningDays, userTz);
      const qty = Number(row.quantity || 0);
      const cost = Number(row.cost || 0);
      const initQty = row.initial_quantity > 0 ? row.initial_quantity : qty > 0 ? qty : 1.0;

      let currentValue = 0.0;
      let unitPrice = 0.0;
      let isPartiallyConsumed = false;
      if (cost > 0 && qty > 0) {
        const ratio = Math.min(qty / initQty, 1.0);
        currentValue = round2(cost * ratio);
        unitPrice = round2(cost / initQty);
        isPartiallyConsumed = qty < initQty;
      }

      const itemNorm = normalizeFoodName(row.name);
      const inCart = cartRows.some(
        (c) => c.source_inventory_id === row.id || normalizeFoodName(c.name) === itemNorm
      );
      const lowStock = this.evaluateLowStock(row, lowStockThreshold);

      return {
        ...row,
        ...statusInfo,
        expiry_status: statusInfo.status,
        emoji: getItemEmoji(row.name, row.category),
        image_url: getItemImageUrl(row.name, row.category),
        purchase_price: cost,
        total_value: currentValue,
        current_value: currentValue,
        unit_price: unitPrice,
        is_partially_consumed: isPartiallyConsumed,
        in_cart: inCart,
        is_low_stock: lowStock.is_low_stock,
        low_stock_reason: lowStock.low_stock_reason,
        low_stock_threshold: lowStockThreshold,
      };
    });

    if (options?.search) {
      const q = String(options.search).toLowerCase().trim();
      if (q) {
        enriched = enriched.filter(
          (i) =>
            i.name.toLowerCase().includes(q) ||
            (i.brand || '').toLowerCase().includes(q) ||
            (i.variant || '').toLowerCase().includes(q) ||
            (i.category || '').toLowerCase().includes(q) ||
            (i.store_name || '').toLowerCase().includes(q)
        );
      }
    }
    if (options?.lowStockOnly) {
      enriched = enriched.filter((i) => i.is_low_stock);
    }
    if (options?.expiryStatus) {
      const targetSt = String(options.expiryStatus).toLowerCase();
      enriched = enriched.filter((i) => i.status === targetSt);
    }

    const sortBy = options?.sort ? String(options.sort).toLowerCase() : 'expiry';
    if (sortBy === 'name') {
      enriched.sort((a, b) => a.name.localeCompare(b.name));
    } else if (sortBy === 'price' || sortBy === 'cost' || sortBy === 'value') {
      enriched.sort((a, b) => Number(b.current_value || b.cost || 0) - Number(a.current_value || a.cost || 0));
    } else if (sortBy === 'quantity' || sortBy === 'qty') {
      enriched.sort((a, b) => Number(a.quantity || 0) - Number(b.quantity || 0));
    } else if (sortBy === 'category') {
      enriched.sort((a, b) => String(a.category || '').localeCompare(String(b.category || '')));
    } else {
      enriched.sort((a, b) => {
        const aEmpty = !a.expiry_date ? 1 : 0;
        const bEmpty = !b.expiry_date ? 1 : 0;
        if (aEmpty !== bEmpty) return aEmpty - bEmpty;
        return String(a.expiry_date || '').localeCompare(String(b.expiry_date || ''));
      });
    }

    return enriched;
  }

  addItem(params: {
    sessionId: string;
    name: string;
    brand?: string | null;
    variant?: string | null;
    packageSize?: string | null;
    manufacturer?: string | null;
    mfgDate?: string | null;
    batchNo?: string | null;
    category?: string;
    quantity?: number;
    unit?: string;
    expiryDate?: string | null;
    dateType?: string;
    expiryConfidence?: string;
    expirySource?: string;
    scanMode?: 'single_image' | 'bulk_image' | null;
    scanConfidence?: number | null;
    scanId?: string | null;
    cost?: number;
    purchaseDate?: string | null;
    storeName?: string | null;
    storageLocation?: string | null;
    idempotencyKey?: string | null;
    silent?: boolean;
  }) {
    const cleanIdem = params.idempotencyKey ? String(params.idempotencyKey).trim().slice(0, 128) : '';
    if (cleanIdem) {
      const existing = store.getIdempotentInventoryItem(params.sessionId, cleanIdem);
      if (existing) {
        const userTz = this.getUserTimezone(params.sessionId);
        const warningDays = this.getExpiryWarningDays(params.sessionId);
        const lowStock = this.evaluateLowStock(existing, this.getLowStockThreshold(params.sessionId));
        const statusInfo = this.calculateExpiryStatus(existing.expiry_date, existing.date_type, warningDays, userTz);
        return {
          ...existing,
          ...statusInfo,
          expiry_status: statusInfo.status,
          emoji: getItemEmoji(existing.name, existing.category),
          image_url: getItemImageUrl(existing.name, existing.category),
          purchase_price: existing.cost,
          total_value: existing.cost,
          current_value: existing.cost,
          is_low_stock: lowStock.is_low_stock,
          low_stock_reason: lowStock.low_stock_reason,
          duplicate_replayed: true,
        };
      }
    }

    let cleanExp = params.expiryDate ? String(params.expiryDate).trim() : null;
    if (cleanExp && ['', 'none', 'null', 'undefined'].includes(cleanExp.toLowerCase())) {
      cleanExp = null;
    }
    let cleanMfg = params.mfgDate ? String(params.mfgDate).trim() : null;
    if (cleanMfg && ['', 'none', 'null', 'undefined'].includes(cleanMfg.toLowerCase())) {
      cleanMfg = null;
    }

    const initQty = params.quantity && Number(params.quantity) > 0 ? Number(params.quantity) : 1.0;
    const costVal = params.cost && Number(params.cost) > 0 ? Number(params.cost) : 0.0;
    const cleanName = String(params.name).trim();
    const cleanCategory = String(params.category || 'General').trim() || 'General';
    const cleanUnit = String(params.unit || 'pcs').trim() || 'pcs';

    const item: InventoryItem = {
      id: store.nextId('inventory'),
      session_id: params.sessionId,
      name: cleanName,
      brand: params.brand ? String(params.brand).trim().slice(0, 100) : null,
      variant: params.variant ? String(params.variant).trim().slice(0, 100) : null,
      package_size: params.packageSize ? String(params.packageSize).trim().slice(0, 60) : null,
      manufacturer: params.manufacturer ? String(params.manufacturer).trim().slice(0, 120) : null,
      mfg_date: cleanMfg,
      batch_no: params.batchNo ? String(params.batchNo).trim().slice(0, 60) : null,
      category: cleanCategory,
      quantity: initQty,
      initial_quantity: initQty,
      unit: cleanUnit,
      expiry_date: cleanExp,
      date_type: params.dateType || 'expiry',
      expiry_confidence: params.expiryConfidence || 'manual',
      expiry_source: params.expirySource || 'manual',
      scan_mode: params.scanMode ?? null,
      scan_confidence:
        params.scanConfidence !== undefined && params.scanConfidence !== null && !Number.isNaN(Number(params.scanConfidence))
          ? Math.max(0, Math.min(1, Number(params.scanConfidence)))
          : null,
      scan_id: params.scanId ? String(params.scanId).trim().slice(0, 80) : null,
      status: 'active',
      cost: costVal,
      purchase_date: params.purchaseDate || null,
      store_name: params.storeName || null,
      storage_location: params.storageLocation ? String(params.storageLocation).trim().slice(0, 60) : null,
      idempotency_key: cleanIdem || null,
      added_at: nowTimestamp(),
      consumed_at: null,
      discarded_at: null,
    };

    store.inventory.push(item);
    if (cleanIdem) {
      store.recordInventoryIdempotencyKey(params.sessionId, cleanIdem, item.id);
    }

    if (costVal > 0) {
      try {
        priceService.recordPurchase({
          sessionId: params.sessionId,
          productName: cleanName,
          quantity: initQty,
          unit: cleanUnit,
          purchasePrice: costVal,
          purchaseDate: params.purchaseDate,
          storeName: params.storeName,
          category: cleanCategory,
          inventoryId: item.id,
        });
      } catch {
        // Ignore non-fatal price record errors
      }
    }

    if (cleanExp) {
      this.scheduleIdempotentReminders(params.sessionId, item.id, cleanExp);
    }

    const userTz = this.getUserTimezone(params.sessionId);
    const todayKey = this.getTodayKeyForTz(userTz);
    const warningDays = this.getExpiryWarningDays(params.sessionId);
    const lowStock = this.evaluateLowStock(item, this.getLowStockThreshold(params.sessionId));
    const statusInfo = this.calculateExpiryStatus(item.expiry_date, item.date_type, warningDays, userTz);
    const enriched: any = {
      ...item,
      ...statusInfo,
      expiry_status: statusInfo.status,
      emoji: getItemEmoji(item.name, item.category),
      image_url: getItemImageUrl(item.name, item.category),
      purchase_price: item.cost,
      total_value: item.cost,
      current_value: item.cost,
      is_low_stock: lowStock.is_low_stock,
      low_stock_reason: lowStock.low_stock_reason,
    };

    eventManager.broadcastToSession(params.sessionId, 'inventory.added', enriched);

    if (!params.silent) {
      if (['today', 'expired', 'soon'].includes(statusInfo.status)) {
        this.broadcastExpiryAlert(params.sessionId, enriched, statusInfo);
      }

      if (lowStock.is_low_stock) {
        void notificationEventService.emitEvent({
          sessionId: params.sessionId,
          category: 'low_stock',
          eventType: 'inventory.low_stock',
          priority: 'normal',
          title: `Low stock: ${item.name}`,
          message: `${item.name} is low (${item.quantity} ${item.unit}). Consider adding it to Smart Cart.`,
          actionLabel: 'Open Smart Cart',
          actionUrl: '/cart',
          dedupeKey: `low_stock:${item.id}:${todayKey}`,
          dedupeWindowMinutes: 24 * 60,
          sourceEntityType: 'inventory',
          sourceEntityId: item.id,
          metadata: {
            item_id: item.id,
            item_name: item.name,
            quantity: item.quantity,
            unit: item.unit,
          },
        });
      }

      if (item.expiry_source !== 'smart_cart_checkout' && item.expiry_source !== 'receipt_confirmed') {
        void notificationEventService.emitEvent({
          sessionId: params.sessionId,
          category: 'inventory',
          eventType: 'inventory.item_added',
          priority: 'low',
          title: `Added ${item.name} to pantry`,
          message: `${item.quantity} ${item.unit} of ${item.name} (${item.category}) added to your kitchen inventory.`,
          actionLabel: 'View Pantry',
          actionUrl: '/kitchen',
          dedupeKey: `inv_added:${item.id}`,
          dedupeWindowMinutes: 30 * 24 * 60,
          sourceEntityType: 'inventory',
          sourceEntityId: item.id,
          metadata: {
            item_id: item.id,
            item_name: item.name,
            category: item.category,
            quantity: item.quantity,
            unit: item.unit,
          },
        });
      }
    }

    try {
      const syncResult = replenishmentService.syncCartOnRestock(params.sessionId, enriched);
      if (syncResult.matched) {
        enriched.restock_sync = syncResult;
      }
    } catch {
      // Ignore sync errors
    }

    return enriched;
  }

  private broadcastExpiryAlert(sessionId: string, item: any, statusInfo: any) {
    const st = statusInfo.status;
    const name = item.name || 'Item';
    const expDate = item.expiry_date;
    const daysLeft = statusInfo.days_left ?? 0;

    const prefs = notificationPreferenceService.ensurePreferences(sessionId);
    const todayKey = notificationPreferenceService.getLocalClockParts(
      new Date(),
      prefs.preferred_timezone
    ).dateKey;

    // Prevent duplicate expiry notifications for identical active item + status + date (bounded map)
    const sigKey = `${sessionId}:${item.id}`;
    const sigVal = `${expDate || ''}:${st}:${todayKey}`;
    if (this.emittedAlertSignatures.get(sigKey) === sigVal) {
      return;
    }
    if (this.emittedAlertSignatures.size >= 5000) {
      const oldestKey = this.emittedAlertSignatures.keys().next().value;
      if (oldestKey) this.emittedAlertSignatures.delete(oldestKey);
    }
    this.emittedAlertSignatures.set(sigKey, sigVal);
    for (const rem of store.reminders) {
      if (rem.session_id === sessionId && rem.item_id === item.id) {
        if ((st === 'today' || st === 'expired') && rem.reminder_type === '0d') rem.is_sent = 1;
        if (st === 'soon' && rem.reminder_type === '3d') rem.is_sent = 1;
      }
    }

    let msg: string;
    let titleText: string;
    let urgency: string;
    let actLabel: string;
    let actUrl: string;
    let milestone: string;

    if (st === 'expired' || daysLeft < 0) {
      if (prefs.post_expiry_policy === 'off') {
        return;
      }
      milestone = 'expired';
      titleText = `${name} has expired`;
      msg = `Expiry Alert: ${name} expired ${Math.abs(daysLeft)} day(s) ago (${expDate}). Inspect and discard safely.`;
      urgency = 'danger';
      actLabel = 'Open Food Rescue';
      actUrl = `/food-rescue?item=${encodeURIComponent(String(item.id))}`;
    } else if (st === 'today' || daysLeft === 0) {
      milestone = '0d';
      titleText = `${name} expires today`;
      msg = `${name} expires today (${expDate}). Cook or freeze it now!`;
      urgency = 'danger';
      actLabel = 'Cook Now';
      actUrl = `/food-rescue?item=${encodeURIComponent(String(item.id))}`;
    } else if (daysLeft === 1) {
      milestone = '1d';
      titleText = `${name} expires tomorrow`;
      msg = `${name} expires in 1 day (${expDate}). Prioritize in today's meal.`;
      urgency = 'warning';
      actLabel = 'View Use First';
      actUrl = `/use-first?item=${encodeURIComponent(String(item.id))}`;
    } else if (daysLeft === 2) {
      milestone = '2d';
      titleText = `${name} expires in 2 days`;
      msg = `Your ${name} is approaching its expiry date (${expDate}). Please check your inventory and plan to consume it soon.`;
      urgency = 'warning';
      actLabel = 'View Use First';
      actUrl = `/use-first?item=${encodeURIComponent(String(item.id))}`;
    } else {
      milestone = `${daysLeft}d`;
      titleText = `${name} expiring in ${daysLeft} days`;
      msg = `Expiry Warning: ${name} expires in ${daysLeft} day(s) (${expDate}).`;
      urgency = 'warning';
      actLabel = 'View Use First';
      actUrl = `/use-first?item=${encodeURIComponent(String(item.id))}`;
    }

    const dedupeKey =
      milestone === 'expired' && prefs.post_expiry_policy === 'daily'
        ? `expiry:${item.id}:${expDate || 'na'}:expired:${todayKey}`
        : `expiry:${item.id}:${expDate || 'na'}:${milestone}`;

    const payload = {
      title: 'Pantry Expiry Alert',
      message: msg,
      type: urgency,
      item_id: item.id,
      item_name: name,
      expiry_date: expDate,
      days_left: daysLeft,
      status: st,
      action_label: actLabel,
      action_url: actUrl,
    };
    eventManager.broadcastToSession(sessionId, 'expiry.alert', payload);
    void notificationEventService.emitEvent({
      sessionId,
      category: 'expiry',
      eventType: `expiry.${milestone}`,
      priority: milestone === '0d' || milestone === 'expired' ? 'critical' : 'high',
      title: titleText,
      message: msg,
      actionLabel: actLabel,
      actionUrl: actUrl,
      dedupeKey,
      dedupeWindowMinutes: milestone === 'expired' ? 365 * 24 * 60 : 30 * 24 * 60,
      groupKey: `expiry:${todayKey}`,
      sourceEntityType: 'inventory',
      sourceEntityId: item.id,
      metadata: {
        item_id: item.id,
        item_name: name,
        expiry_date: expDate,
        days_left: daysLeft,
        milestone,
        status: st,
        post_expiry_policy: prefs.post_expiry_policy,
      },
    });
  }

  updateItem(sessionId: string, itemId: number, patch: Record<string, any>) {
    const item = store.inventory.find((i) => i.session_id === sessionId && i.id === itemId);
    if (!item) return null;

    const allowed = [
      'name',
      'brand',
      'variant',
      'package_size',
      'manufacturer',
      'mfg_date',
      'batch_no',
      'category',
      'quantity',
      'unit',
      'expiry_date',
      'date_type',
      'expiry_confidence',
      'expiry_source',
      'cost',
      'purchase_date',
      'store_name',
      'storage_location',
      'initial_quantity',
    ];

    const prevExpiryDate = item.expiry_date;
    let changed = false;
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        if (k === 'expiry_date') {
          const v = patch[k] ? String(patch[k]).trim() : null;
          item.expiry_date = v && !['', 'none', 'null', 'undefined'].includes(v.toLowerCase()) ? v : null;
        } else if (k === 'storage_location') {
          const v = patch[k] ? String(patch[k]).trim().slice(0, 60) : null;
          item.storage_location = v || null;
        } else {
          (item as any)[k] = patch[k];
        }
        changed = true;
      }
    }
    if (!changed) return null;

    if (
      (patch.cost !== undefined || patch.store_name !== undefined || patch.purchase_date !== undefined) &&
      Number(item.cost || 0) > 0
    ) {
      try {
        priceService.recordPurchase({
          sessionId,
          productName: item.name,
          quantity: item.quantity,
          unit: item.unit,
          purchasePrice: item.cost,
          purchaseDate: item.purchase_date,
          storeName: item.store_name,
          category: item.category,
          inventoryId: item.id,
        });
      } catch {
        // Ignore
      }
    }

    if (patch.expiry_date !== undefined || patch.date_type !== undefined || patch.purchase_date !== undefined) {
      this.emittedAlertSignatures.delete(`${sessionId}:${item.id}`);
      if (patch.expiry_date !== undefined) {
        if (prevExpiryDate !== item.expiry_date) {
          notificationEventService.cancelEntityNotifications(sessionId, 'inventory', item.id);
          try {
            notificationHistoryService.supersedeEntityExpiryNotifications(
              sessionId,
              item.id,
              'expiry_date_changed'
            );
          } catch {
            // Non-fatal supersede annotation
          }
        }
        this.scheduleIdempotentReminders(sessionId, item.id, item.expiry_date);
      }
    }

    const userTz = this.getUserTimezone(sessionId);
    const warningDays = this.getExpiryWarningDays(sessionId);
    const lowStock = this.evaluateLowStock(item, this.getLowStockThreshold(sessionId));
    const statusInfo = this.calculateExpiryStatus(item.expiry_date, item.date_type, warningDays, userTz);
    const qty = Number(item.quantity || 0);
    const initQty = item.initial_quantity > 0 ? item.initial_quantity : qty > 0 ? qty : 1;
    const currentValue = item.cost > 0 && qty > 0 ? round2(item.cost * Math.min(qty / initQty, 1)) : 0;
    const enriched = {
      ...item,
      ...statusInfo,
      expiry_status: statusInfo.status,
      emoji: getItemEmoji(item.name, item.category),
      image_url: getItemImageUrl(item.name, item.category),
      purchase_price: item.cost,
      total_value: currentValue,
      current_value: currentValue,
      is_low_stock: lowStock.is_low_stock,
      low_stock_reason: lowStock.low_stock_reason,
    };

    eventManager.broadcastToSession(sessionId, 'inventory.updated', enriched);
    if (['today', 'expired', 'soon'].includes(statusInfo.status)) {
      this.broadcastExpiryAlert(sessionId, enriched, statusInfo);
    }

    return enriched;
  }

  consumeItem(sessionId: string, itemId: number, consumeQty?: number): {
    success: boolean;
    error?: string;
    fully_consumed: boolean;
    consumed_quantity: number;
    remaining_quantity: number;
    item?: any;
  } {
    const item = store.inventory.find((i) => i.session_id === sessionId && i.id === itemId && i.status === 'active');
    if (!item) {
      return { success: false, error: 'Active item not found', fully_consumed: false, consumed_quantity: 0, remaining_quantity: 0 };
    }

    const curQty = Number(item.quantity || 0);
    if (consumeQty !== undefined && consumeQty !== null) {
      const amt = Number(consumeQty);
      if (Number.isNaN(amt) || amt <= 0) {
        return { success: false, error: 'Consume quantity must be greater than zero', fully_consumed: false, consumed_quantity: 0, remaining_quantity: curQty };
      }
      const actualConsumed = round2(Math.min(curQty, amt));
      const remaining = round2(Math.max(0, curQty - actualConsumed));
      if (remaining > 0) {
        item.quantity = remaining;
        eventManager.broadcastToSession(sessionId, 'inventory.updated', { id: itemId, quantity: remaining });
        return {
          success: true,
          fully_consumed: false,
          consumed_quantity: actualConsumed,
          remaining_quantity: remaining,
          item: { ...item },
        };
      }
    }

    item.quantity = 0;
    item.status = 'consumed';
    item.consumed_at = nowTimestamp();
    this.emittedAlertSignatures.delete(`${sessionId}:${itemId}`);
    store.reminders = store.reminders.filter(
      (r) => !(r.session_id === sessionId && r.item_id === itemId)
    );
    notificationEventService.cancelEntityNotifications(sessionId, 'inventory', itemId);
    try {
      notificationHistoryService.supersedeEntityExpiryNotifications(sessionId, itemId, 'item_consumed');
    } catch {
      // Non-fatal supersede annotation
    }
    eventManager.broadcastToSession(sessionId, 'inventory.consumed', { id: itemId, name: item.name });
    return {
      success: true,
      fully_consumed: true,
      consumed_quantity: curQty,
      remaining_quantity: 0,
      item: { ...item },
    };
  }

  rescueItem(
    sessionId: string,
    itemId: number,
    rescueQty?: number,
    rescueType: 'donated' | 'shared' | 'cooked' | 'preserved' = 'donated'
  ): {
    success: boolean;
    error?: string;
    rescued_quantity?: number;
    remaining_quantity?: number;
    fully_rescued?: boolean;
    rescue_type?: string;
    item?: any;
  } {
    const item = store.inventory.find((i) => i.session_id === sessionId && i.id === itemId && i.status === 'active');
    if (!item) return { success: false, error: 'Active product not found for rescue.' };

    const warningDays = this.getExpiryWarningDays(sessionId);
    const expInfo = this.calculateExpiryStatus(item.expiry_date, item.date_type || 'expiry', warningDays, this.getUserTimezone(sessionId));
    if (expInfo.status === 'expired') {
      return {
        success: false,
        error: `Safety Block: ${item.name} expired (${item.expiry_date}) and cannot be classified or rescued as safe food for consumption or donation.`,
      };
    }

    const res = this.consumeItem(sessionId, itemId, rescueQty);
    if (!res.success) return { success: false, error: res.error };

    eventManager.broadcastToSession(sessionId, 'food_rescue.completed', {
      item_id: itemId,
      item_name: item.name,
      rescue_type: rescueType,
      rescued_quantity: res.consumed_quantity,
      remaining_quantity: res.remaining_quantity,
    });
    return {
      success: true,
      rescued_quantity: res.consumed_quantity,
      remaining_quantity: res.remaining_quantity,
      fully_rescued: res.fully_consumed,
      rescue_type: rescueType,
      item: res.item,
    };
  }

  markItemConsumed(sessionId: string, itemId: number, consumeQty?: number): boolean {
    return this.consumeItem(sessionId, itemId, consumeQty).success;
  }

  markItemDiscarded(sessionId: string, itemId: number, reason = 'expired', cost = 0.0): boolean {
    const item = store.inventory.find((i) => i.session_id === sessionId && i.id === itemId);
    if (!item) return false;
    const now = nowTimestamp();
    item.status = 'discarded';
    item.discarded_at = now;

    store.foodWaste.push({
      id: store.nextId('waste'),
      session_id: sessionId,
      item_id: itemId,
      item_name: item.name,
      category: item.category,
      quantity: item.quantity,
      unit: item.unit,
      reason,
      cost: Number(cost || item.cost || 0),
      wasted_at: now,
    });

    this.emittedAlertSignatures.delete(`${sessionId}:${itemId}`);
    store.reminders = store.reminders.filter(
      (r) => !(r.session_id === sessionId && r.item_id === itemId)
    );
    notificationEventService.cancelEntityNotifications(sessionId, 'inventory', itemId);
    try {
      notificationHistoryService.supersedeEntityExpiryNotifications(sessionId, itemId, 'item_discarded');
    } catch {
      // Non-fatal supersede annotation
    }
    eventManager.broadcastToSession(sessionId, 'inventory.discarded', { id: itemId, reason });
    return true;
  }

  deleteItem(sessionId: string, itemId: number): boolean {
    const idx = store.inventory.findIndex((i) => i.session_id === sessionId && i.id === itemId);
    if (idx === -1) return false;
    store.inventory.splice(idx, 1);
    this.emittedAlertSignatures.delete(`${sessionId}:${itemId}`);
    store.reminders = store.reminders.filter(
      (r) => !(r.session_id === sessionId && r.item_id === itemId)
    );
    notificationEventService.cancelEntityNotifications(sessionId, 'inventory', itemId);
    try {
      notificationHistoryService.markProductDeleted(sessionId, itemId);
    } catch {
      // Non-fatal metadata update
    }
    eventManager.broadcastToSession(sessionId, 'inventory.removed', { id: itemId });
    return true;
  }

  getStats(sessionId: string) {
    const activeItems = this.getInventory(sessionId, null, 'active');
    const expiringSoon = activeItems.filter((it) => ['soon', 'today'].includes(it.status)).length;
    const expiredActive = activeItems.filter((it) => it.status === 'expired').length;
    const unknownExpiry = activeItems.filter((it) => it.status === 'unknown').length;
    const lowStockItems = activeItems.filter((it) => it.is_low_stock);

    const consumedCount = store.inventory.filter(
      (i) => i.session_id === sessionId && i.status === 'consumed'
    ).length;

    const wasteRows = store.foodWaste.filter((w) => w.session_id === sessionId);
    const wastedCount = wasteRows.length;
    const wastedCost = round2(wasteRows.reduce((s, w) => s + Number(w.cost || 0), 0));

    const pantryVal = priceService.calculatePantryValue(sessionId);

    return {
      total_items: activeItems.length,
      expiring_soon: expiringSoon,
      expired_items: expiredActive,
      unknown_expiry: unknownExpiry,
      low_stock_count: lowStockItems.length,
      low_stock_items: lowStockItems.map((i) => ({
        id: i.id,
        name: i.name,
        quantity: i.quantity,
        unit: i.unit,
        category: i.category,
        low_stock_reason: i.low_stock_reason,
      })),
      consumed_count: consumedCount,
      wasted_count: wastedCount,
      wasted_cost: wastedCost,
      food_saved: consumedCount,
      total_pantry_value: round2(pantryVal.total_pantry_value),
      priced_items_count: pantryVal.priced_items_count,
      unpriced_items_count: pantryVal.unpriced_items_count,
    };
  }

  getUseFirstItems(sessionId: string) {
    const items = this.getInventory(sessionId, null, 'active');
    const warningDays = this.getExpiryWarningDays(sessionId);
    const sessionRecipes = store.recipes.filter(
      (r) => r.family_id === null || r.family_id === sessionId
    );

    const findSuggestedRecipes = (itemName: string) => {
      const needle = normalizeFoodName(itemName);
      if (!needle) return [];
      return sessionRecipes
        .filter((r) =>
          (r.ingredients || []).some((ing: any) => {
            const iName = normalizeFoodName(typeof ing === 'object' ? ing.name : String(ing));
            return iName && (iName.includes(needle) || needle.includes(iName));
          })
        )
        .slice(0, 3)
        .map((r) => ({ id: r.id, title: r.title || r.recipe_name, cook_time: r.cooking_time_minutes || 20 }));
    };

    const suggestUsageTip = (it: any): string => {
      if (it.status === 'expired') {
        return 'Expired — do not consume or donate. Review and discard safely to record food waste.';
      }
      const cat = String(it.category || '').toLowerCase();
      if (cat.includes('dairy')) return `Use ${it.quantity} ${it.unit} in tea, kheer, curd, or smoothies before ${it.expiry_date || 'expiry'}.`;
      if (cat.includes('produce') || cat.includes('veg')) return `Saute, roast, or stir-fry ${it.quantity} ${it.unit} in your next meal.`;
      if (cat.includes('bakery')) return `Toast or make sandwiches/croutons with remaining ${it.quantity} ${it.unit}.`;
      if (cat.includes('fruit')) return `Blend into smoothies, fruit bowl, or jam today.`;
      return `Prioritize in today's cooking (${it.quantity} ${it.unit} remaining).`;
    };

    const urgent: any[] = [];
    const expired: any[] = [];
    const upcoming: any[] = [];
    const unknown: any[] = [];

    for (const raw of items) {
      const d = raw.days_left;
      const qtyFactor = Math.min(Number(raw.quantity || 1), 10);
      const suggestedRecipes = raw.status === 'expired' ? [] : findSuggestedRecipes(raw.name);
      const priorityScore =
        raw.status === 'expired'
          ? -1
          : raw.status === 'today'
          ? 100 + qtyFactor
          : raw.status === 'soon'
          ? Math.max(10, 90 - (Number(d ?? 3) * 15) + qtyFactor)
          : d !== null && d !== undefined
          ? Math.max(1, 30 - Math.min(d, 29))
          : 0;

      const it = {
        ...raw,
        priority_score: round2(priorityScore),
        is_safe_to_use: raw.status !== 'expired',
        recommended_usage: suggestUsageTip(raw),
        suggested_recipes: suggestedRecipes,
      };

      if (it.status === 'unknown') unknown.push(it);
      else if (it.status === 'expired') expired.push(it);
      else if (it.status === 'today' || it.status === 'soon') urgent.push(it);
      else upcoming.push(it);
    }

    urgent.sort((a, b) => {
      const dayDiff = (a.days_left ?? 999) - (b.days_left ?? 999);
      if (dayDiff !== 0) return dayDiff;
      return (b.priority_score ?? 0) - (a.priority_score ?? 0);
    });
    upcoming.sort((a, b) => (a.days_left ?? 999) - (b.days_left ?? 999));
    expired.sort((a, b) => (b.days_left ?? -999) - (a.days_left ?? -999));

    return {
      urgent,
      expired,
      upcoming,
      unknown,
      expiry_warning_days: warningDays,
      all_sorted: [...urgent, ...expired, ...upcoming, ...unknown],
    };
  }

  getActiveExpiryAlerts(sessionId: string) {
    const items = this.getInventory(sessionId, null, 'active');
    const warningDays = this.getExpiryWarningDays(sessionId);
    const seen = new Set<string>();
    const alerts: any[] = [];

    for (const it of items) {
      if (it.days_left === null || it.days_left === undefined) continue;
      const d = it.days_left;
      const dedupeKey = `${it.id}:${it.expiry_date || ''}:${it.status}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      if (d < 0) {
        alerts.push({
          item_id: it.id,
          item_name: it.name,
          category: it.category || 'General',
          expiry_date: it.expiry_date,
          days_left: d,
          status: 'expired',
          type: 'danger',
          title: 'Expired Item Alert',
          message: `Expiry Alert: ${it.name} expired ${Math.abs(d)} day(s) ago (${it.expiry_date}) — do not consume or donate.`,
          action_label: 'Review & Discard',
          action_url: '/use-first',
        });
      } else if (d === 0) {
        alerts.push({
          item_id: it.id,
          item_name: it.name,
          category: it.category || 'General',
          expiry_date: it.expiry_date,
          days_left: 0,
          status: 'today',
          type: 'danger',
          title: 'Expires Today!',
          message: `Expiry Alert: ${it.name} EXPIRES TODAY (${it.expiry_date})! Cook it now.`,
          action_label: 'Cook Now',
          action_url: '/food-rescue',
        });
      } else if (d <= warningDays) {
        alerts.push({
          item_id: it.id,
          item_name: it.name,
          category: it.category || 'General',
          expiry_date: it.expiry_date,
          days_left: d,
          status: 'soon',
          type: 'warning',
          title: 'Expiring Soon',
          message: `Reminder: ${it.name} expires in ${d} day(s) (${it.expiry_date}).`,
          action_label: 'View Use First',
          action_url: '/use-first',
        });
      }
    }

    alerts.sort((a, b) => {
      const ka = a.days_left >= 0 ? a.days_left : -100 + a.days_left;
      const kb = b.days_left >= 0 ? b.days_left : -100 + b.days_left;
      return ka - kb;
    });
    return alerts;
  }

  seedDemoPantryItems(sessionId: string) {
    const starterItems = [
      {
        name: 'Fresh Dairy Milk',
        category: 'Dairy',
        quantity: 1.0,
        unit: 'L',
        expiryDate: todayDateStr(0),
        dateType: 'use_by',
        cost: 64.0,
        storeName: 'Local Dairy',
      },
      {
        name: 'Whole Wheat Bread',
        category: 'Bakery',
        quantity: 1.0,
        unit: 'pack',
        expiryDate: todayDateStr(1),
        dateType: 'best_before',
        cost: 50.0,
        storeName: 'DMart',
      },
      {
        name: 'Country Tomatoes',
        category: 'Produce',
        quantity: 1.0,
        unit: 'kg',
        expiryDate: todayDateStr(2),
        dateType: 'expiry',
        cost: 40.0,
        storeName: 'Local Market',
      },
      {
        name: 'Basmati Rice',
        category: 'Pantry',
        quantity: 5.0,
        unit: 'kg',
        expiryDate: todayDateStr(60),
        dateType: 'best_before',
        cost: 550.0,
        storeName: 'BigBasket',
      },
      {
        name: 'Toor Dal',
        category: 'Pantry',
        quantity: 1.0,
        unit: 'kg',
        expiryDate: todayDateStr(90),
        dateType: 'best_before',
        cost: 145.0,
        storeName: 'DMart',
      },
    ];

    for (const it of starterItems) {
      this.addItem({
        sessionId,
        name: it.name,
        category: it.category,
        quantity: it.quantity,
        unit: it.unit,
        expiryDate: it.expiryDate,
        dateType: it.dateType,
        expiryConfidence: 'verified',
        expirySource: 'starter',
        cost: it.cost,
        purchaseDate: todayDateStr(-1),
        storeName: it.storeName,
        silent: true,
      });
    }
  }

  /**
   * Estimate stock depletion trends strictly from actual consumption records.
   * Never misrepresents an estimated depletion window as a verified expiry date.
   */
  getDepletionPredictions(sessionId: string) {
    const active = this.getInventory(sessionId, null, 'active');
    const consumed = store.inventory.filter(
      (i) => i.session_id === sessionId && i.status === 'consumed'
    );

    const consumedCountByCat: Record<string, number> = {};
    for (const c of consumed) {
      const cat = (c.category || 'General').toLowerCase();
      consumedCountByCat[cat] = (consumedCountByCat[cat] || 0) + 1;
    }

    const predictions = active.map((it) => {
      const catKey = (it.category || 'General').toLowerCase();
      const catVelocity = consumedCountByCat[catKey] || 0;
      const estimatedDaysRemaining =
        it.quantity <= 0.5
          ? 2
          : catVelocity > 0
          ? Math.max(2, Math.round((it.quantity / Math.min(catVelocity, 4)) * 7))
          : null;

      return {
        item_id: it.id,
        name: it.name,
        category: it.category,
        quantity: it.quantity,
        unit: it.unit,
        verified_expiry_date: it.expiry_date,
        expiry_source: it.expiry_source,
        estimated_depletion_days: estimatedDaysRemaining,
        is_estimated: true,
        prediction_basis:
          catVelocity > 0
            ? `Estimated from ${catVelocity} historical consumption record(s) in ${it.category}`
            : it.quantity <= 0.5
            ? 'Low remaining stock threshold (<= 0.5 unit)'
            : 'Insufficient consumption history for depletion estimate',
      };
    });

    return {
      total_active: active.length,
      historical_consumed_count: consumed.length,
      predictions,
    };
  }
}

export const inventoryService = new InventoryService();
