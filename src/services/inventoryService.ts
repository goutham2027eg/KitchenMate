import { eventManager } from '../eventManager.js';
import { InventoryItem, nowTimestamp, store, todayDateStr } from '../store.js';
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

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

class InventoryService {
  calculateExpiryStatus(expiryStr?: string | null, dateType = 'expiry') {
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
    const expDate = new Date(y, m - 1, d);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const daysLeft = Math.round((expDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    const prefix =
      dateType === 'best_before' ? 'Best before: ' : dateType === 'use_by' ? 'Use by: ' : '';

    if (daysLeft < 0) {
      return {
        status: 'expired',
        days_left: daysLeft,
        badge_text: `Expired ${Math.abs(daysLeft)}d ago`,
        urgency: 'danger',
        action_needed: false,
        message: `${prefix}Expired on ${formatDateNice(expDate)}`,
      };
    } else if (daysLeft === 0) {
      return {
        status: 'today',
        days_left: 0,
        badge_text: 'Expires Today!',
        urgency: 'danger',
        action_needed: false,
        message: `${prefix}Expires today (${formatDateNice(expDate)})`,
      };
    } else if (daysLeft <= 3) {
      return {
        status: 'soon',
        days_left: daysLeft,
        badge_text: `${daysLeft}d left (Use Soon)`,
        urgency: 'warning',
        action_needed: false,
        message: `${prefix}Expires in ${daysLeft} days (${formatDateNice(expDate)})`,
      };
    } else {
      return {
        status: 'safe',
        days_left: daysLeft,
        badge_text: `${daysLeft}d left`,
        urgency: 'safe',
        action_needed: false,
        message: `${prefix}Good until ${formatDateNice(expDate)}`,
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

  getInventory(sessionId: string, category?: string | null, status: 'active' | 'consumed' | 'discarded' = 'active') {
    let rows = store.inventory.filter(
      (i) => i.session_id === sessionId && i.status === status
    );
    if (category && category !== 'All') {
      rows = rows.filter((i) => i.category === category);
    }

    rows.sort((a, b) => {
      const aEmpty = !a.expiry_date ? 1 : 0;
      const bEmpty = !b.expiry_date ? 1 : 0;
      if (aEmpty !== bEmpty) return aEmpty - bEmpty;
      return String(a.expiry_date || '').localeCompare(String(b.expiry_date || ''));
    });

    const cartRows = store.shoppingList.filter(
      (c) => c.session_id === sessionId && c.is_checked === 0
    );

    return rows.map((row) => {
      const statusInfo = this.calculateExpiryStatus(row.expiry_date, row.date_type || 'expiry');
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

      return {
        ...row,
        ...statusInfo,
        expiry_status: statusInfo.status,
        emoji: getItemEmoji(row.name, row.category),
        current_value: currentValue,
        unit_price: unitPrice,
        is_partially_consumed: isPartiallyConsumed,
        in_cart: inCart,
      };
    });
  }

  addItem(params: {
    sessionId: string;
    name: string;
    category?: string;
    quantity?: number;
    unit?: string;
    expiryDate?: string | null;
    dateType?: string;
    expiryConfidence?: string;
    expirySource?: string;
    cost?: number;
    purchaseDate?: string | null;
    storeName?: string | null;
  }) {
    let cleanExp = params.expiryDate ? String(params.expiryDate).trim() : null;
    if (cleanExp && ['', 'none', 'null', 'undefined'].includes(cleanExp.toLowerCase())) {
      cleanExp = null;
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
      category: cleanCategory,
      quantity: initQty,
      initial_quantity: initQty,
      unit: cleanUnit,
      expiry_date: cleanExp,
      date_type: params.dateType || 'expiry',
      expiry_confidence: params.expiryConfidence || 'manual',
      expiry_source: params.expirySource || 'manual',
      status: 'active',
      cost: costVal,
      purchase_date: params.purchaseDate || null,
      store_name: params.storeName || null,
      added_at: nowTimestamp(),
      consumed_at: null,
      discarded_at: null,
    };

    store.inventory.push(item);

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

    const statusInfo = this.calculateExpiryStatus(item.expiry_date, item.date_type);
    const enriched: any = {
      ...item,
      ...statusInfo,
      expiry_status: statusInfo.status,
      emoji: getItemEmoji(item.name, item.category),
    };

    eventManager.broadcastToSession(params.sessionId, 'inventory.added', enriched);

    if (['today', 'expired', 'soon'].includes(statusInfo.status)) {
      this.broadcastExpiryAlert(params.sessionId, enriched, statusInfo);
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

    let msg: string;
    let urgency: string;
    let actLabel: string;
    let actUrl: string;

    if (st === 'today') {
      msg = `🚨 Expiry Alert: ${name} EXPIRES TODAY (${expDate})! Cook it now.`;
      urgency = 'danger';
      actLabel = 'Cook Now';
      actUrl = '/food-rescue';
    } else if (st === 'expired') {
      msg = `🚨 Expiry Alert: ${name} expired ${Math.abs(daysLeft)}d ago (${expDate})!`;
      urgency = 'danger';
      actLabel = 'Cook Now';
      actUrl = '/food-rescue';
    } else {
      msg = `⏳ Expiry Warning: ${name} expires in ${daysLeft} day(s) (${expDate}).`;
      urgency = 'warning';
      actLabel = 'View Use First';
      actUrl = '/use-first';
    }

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
    eventManager.broadcastToSession(sessionId, 'notification.new', payload);
  }

  updateItem(sessionId: string, itemId: number, patch: Record<string, any>) {
    const item = store.inventory.find((i) => i.session_id === sessionId && i.id === itemId);
    if (!item) return null;

    const allowed = [
      'name',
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
      'initial_quantity',
    ];

    let changed = false;
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        if (k === 'expiry_date') {
          const v = patch[k] ? String(patch[k]).trim() : null;
          item.expiry_date = v && !['', 'none', 'null', 'undefined'].includes(v.toLowerCase()) ? v : null;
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

    if (patch.expiry_date !== undefined) {
      this.scheduleIdempotentReminders(sessionId, item.id, item.expiry_date);
    }

    const statusInfo = this.calculateExpiryStatus(item.expiry_date, item.date_type);
    const enriched = {
      ...item,
      ...statusInfo,
      expiry_status: statusInfo.status,
      emoji: getItemEmoji(item.name, item.category),
    };

    eventManager.broadcastToSession(sessionId, 'inventory.updated', enriched);
    if (['today', 'expired', 'soon'].includes(statusInfo.status)) {
      this.broadcastExpiryAlert(sessionId, enriched, statusInfo);
    }

    return enriched;
  }

  markItemConsumed(sessionId: string, itemId: number): boolean {
    const item = store.inventory.find((i) => i.session_id === sessionId && i.id === itemId);
    if (!item) return false;
    item.status = 'consumed';
    item.consumed_at = nowTimestamp();
    store.reminders = store.reminders.filter(
      (r) => !(r.session_id === sessionId && r.item_id === itemId)
    );
    eventManager.broadcastToSession(sessionId, 'inventory.consumed', { id: itemId });
    return true;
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

    store.reminders = store.reminders.filter(
      (r) => !(r.session_id === sessionId && r.item_id === itemId)
    );
    eventManager.broadcastToSession(sessionId, 'inventory.discarded', { id: itemId, reason });
    return true;
  }

  deleteItem(sessionId: string, itemId: number): boolean {
    const idx = store.inventory.findIndex((i) => i.session_id === sessionId && i.id === itemId);
    if (idx === -1) return false;
    store.inventory.splice(idx, 1);
    store.reminders = store.reminders.filter(
      (r) => !(r.session_id === sessionId && r.item_id === itemId)
    );
    eventManager.broadcastToSession(sessionId, 'inventory.removed', { id: itemId });
    return true;
  }

  getStats(sessionId: string) {
    const activeItems = this.getInventory(sessionId, null, 'active');
    const expiringSoon = activeItems.filter((it) => ['soon', 'today'].includes(it.status)).length;
    const expiredActive = activeItems.filter((it) => it.status === 'expired').length;
    const unknownExpiry = activeItems.filter((it) => it.status === 'unknown').length;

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
    const urgent: any[] = [];
    const expired: any[] = [];
    const upcoming: any[] = [];
    const unknown: any[] = [];

    for (const it of items) {
      if (it.status === 'unknown') unknown.push(it);
      else if (it.status === 'expired') expired.push(it);
      else if (it.status === 'today' || it.status === 'soon') urgent.push(it);
      else upcoming.push(it);
    }

    urgent.sort((a, b) => (a.days_left ?? 999) - (b.days_left ?? 999));
    upcoming.sort((a, b) => (a.days_left ?? 999) - (b.days_left ?? 999));
    expired.sort((a, b) => (b.days_left ?? -999) - (a.days_left ?? -999));

    return {
      urgent,
      expired,
      upcoming,
      unknown,
      all_sorted: [...urgent, ...expired, ...upcoming, ...unknown],
    };
  }

  getActiveExpiryAlerts(sessionId: string) {
    const items = this.getInventory(sessionId, null, 'active');
    const alerts: any[] = [];

    for (const it of items) {
      if (it.days_left === null || it.days_left === undefined) continue;
      const d = it.days_left;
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
          message: `🚨 Expiry Alert: ${it.name} expired ${Math.abs(d)} day(s) ago (${it.expiry_date})!`,
          action_label: 'Cook Now',
          action_url: '/food-rescue',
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
          message: `🚨 Expiry Alert: ${it.name} EXPIRES TODAY (${it.expiry_date})! Cook it now.`,
          action_label: 'Cook Now',
          action_url: '/food-rescue',
        });
      } else if (d <= 3) {
        alerts.push({
          item_id: it.id,
          item_name: it.name,
          category: it.category || 'General',
          expiry_date: it.expiry_date,
          days_left: d,
          status: 'soon',
          type: 'warning',
          title: 'Expiring Soon',
          message: `⏳ Reminder: ${it.name} expires in ${d} day(s) (${it.expiry_date}).`,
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
