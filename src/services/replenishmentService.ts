import { estimateProductPrice } from '../catalog.js';
import { eventManager } from '../eventManager.js';
import { notificationEventService } from '../notifications/NotificationEventService.js';
import { notificationPreferenceService } from '../notifications/NotificationPreferenceService.js';
import { CartItem, nowTimestamp, store } from '../store.js';

function getSessionLocalDateKey(sessionId: string): string {
  try {
    const prefs = notificationPreferenceService.ensurePreferences(sessionId);
    return notificationPreferenceService.getLocalClockParts(new Date(), prefs.preferred_timezone).dateKey;
  } catch {
    return notificationPreferenceService.getLocalClockParts(
      new Date(),
      (process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata').trim() || 'Asia/Kolkata'
    ).dateKey;
  }
}
import { round2 } from '../utils/common.js';
import { priceService } from './priceService.js';

const NOISE_WORDS = new Set([
  'fresh', 'organic', 'pack', 'packet', 'packets', 'box', 'boxes',
  'bottle', 'bottles', 'pouch', 'pouches', 'pure', 'premium', 'toned',
  'full', 'cream', 'pasteurised', 'pasteurized', 'shudh', 'chakki',
  'kg', 'g', 'gm', 'gms', 'l', 'ltr', 'ml', 'pcs', 'piece', 'pieces',
]);

function titleCase(str: string): string {
  return str
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function parseYMD(str?: string | null): Date | null {
  if (!str) return null;
  const s = String(str).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function daysUntil(dateStr?: string | null): number | null {
  const exp = parseYMD(dateStr);
  if (!exp) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((exp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

function formatShortDate(d: Date): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(d.getDate()).padStart(2, '0')} ${months[d.getMonth()]}`;
}

export function normalizeFoodName(name: string): string {
  if (!name) return '';
  const s = name
    .toLowerCase()
    .trim()
    .replace(/[^\w\s]/g, ' ');
  const tokens = s
    .split(/\s+/)
    .filter((w) => w && !NOISE_WORDS.has(w) && !/^\d+$/.test(w));
  return tokens.length ? tokens.join(' ') : s.trim();
}

export function calculateNameSimilarity(name1: string, name2: string): number {
  const n1 = normalizeFoodName(name1);
  const n2 = normalizeFoodName(name2);
  if (!n1 || !n2) return 0.0;
  if (n1 === n2) return 1.0;
  if (n1.includes(n2) || n2.includes(n1)) return 0.9;

  const t1 = new Set(n1.split(' '));
  const t2 = new Set(n2.split(' '));
  if (t1.size === 0 || t2.size === 0) return 0.0;

  let intersection = 0;
  for (const w of t1) {
    if (t2.has(w)) intersection++;
  }
  const union = new Set([...t1, ...t2]).size;
  const jaccard = union > 0 ? intersection / union : 0.0;
  return intersection > 0 ? Math.max(jaccard, 0.75) : jaccard;
}

export function enrichCartItem(r: CartItem) {
  const price = Number(r.estimated_price || 0);
  const qty = Number(r.quantity || 1);
  return {
    ...r,
    item_total: price > 0 ? round2(price * qty) : 0.0,
    is_auto: r.origin === 'auto_expiry',
    is_confirmed: Boolean(r.is_confirmed),
  };
}

export function getCartItems(sessionId: string) {
  return store.shoppingList
    .filter((r) => r.session_id === sessionId)
    .sort((a, b) => {
      if (a.is_checked !== b.is_checked) return a.is_checked - b.is_checked;
      const aAuto = a.origin === 'auto_expiry' ? 0 : 1;
      const bAuto = b.origin === 'auto_expiry' ? 0 : 1;
      if (aAuto !== bAuto) return aAuto - bAuto;
      return b.id - a.id;
    })
    .map(enrichCartItem);
}

export function saveCartUndo(sessionId: string, actionType: string, itemData: any, description = ''): number {
  const id = store.nextId('undo');
  store.cartUndoHistory.push({
    id,
    session_id: sessionId,
    action_type: actionType,
    item_data: itemData,
    description,
    created_at: nowTimestamp(),
    undone: false,
  });
  return id;
}

export function getLastCartUndo(sessionId: string) {
  const list = store.cartUndoHistory
    .filter((u) => u.session_id === sessionId && !u.undone)
    .sort((a, b) => b.id - a.id);
  return list[0] || null;
}

export function addCartItem(params: {
  sessionId: string;
  name: string;
  quantity?: number;
  unit?: string;
  origin?: string;
  reason?: string | null;
  sourceInventoryId?: number | null;
  barcode?: string | null;
  brand?: string | null;
  estimatedPrice?: number | null;
  priceType?: string | null;
  isConfirmed?: number;
  category?: string;
  allowDuplicate?: boolean;
}) {
  const cleanName = titleCase(String(params.name || ''));
  const qty = params.quantity && Number(params.quantity) > 0 ? Number(params.quantity) : 1.0;
  const cleanUnit = String(params.unit || 'pcs').trim() || 'pcs';
  const origin = params.origin || 'manual';

  // Prevent duplicate unchecked shopping-list entries for the same product
  if (!params.allowDuplicate) {
    const normNew = normalizeFoodName(cleanName);
    const existing = store.shoppingList.find(
      (r) =>
        r.session_id === params.sessionId &&
        r.is_checked === 0 &&
        (normalizeFoodName(r.name) === normNew || calculateNameSimilarity(r.name, cleanName) >= 0.92)
    );
    if (existing) {
      if (existing.unit.toLowerCase() === cleanUnit.toLowerCase()) {
        existing.quantity = round2(Number(existing.quantity || 1) + qty);
      }
      if (params.estimatedPrice && Number(params.estimatedPrice) > 0) {
        existing.estimated_price = Number(params.estimatedPrice);
        existing.price_type = params.priceType || existing.price_type;
      }
      if (params.reason && !existing.reason) {
        existing.reason = params.reason;
      }
      existing.updated_at = nowTimestamp();
      return { ...enrichCartItem(existing), merged_duplicate: true };
    }
  }

  let finalPrice: number;
  let finalPType: string;

  if (params.estimatedPrice == null || Number(params.estimatedPrice) <= 0) {
    const [benchP, pType] = priceService.getBenchmarkForProduct(
      params.sessionId,
      cleanName,
      qty,
      cleanUnit
    );
    finalPrice = benchP;
    finalPType = pType;
  } else {
    finalPrice = Number(params.estimatedPrice);
    finalPType = params.priceType || 'verified';
  }

  const now = nowTimestamp();
  const row: CartItem = {
    id: store.nextId('cart'),
    session_id: params.sessionId,
    name: cleanName,
    quantity: qty,
    unit: cleanUnit,
    is_checked: 0,
    origin,
    reason: params.reason ?? null,
    source_inventory_id: params.sourceInventoryId ?? null,
    barcode: params.barcode ?? null,
    brand: params.brand ?? null,
    estimated_price: finalPrice,
    price_type: finalPType,
    is_confirmed: params.isConfirmed ?? 1,
    category: params.category || 'General',
    created_at: now,
    updated_at: now,
  };
  store.shoppingList.push(row);
  return enrichCartItem(row);
}

export function updateCartItem(sessionId: string, itemId: number, patch: Record<string, any>) {
  const row = store.shoppingList.find((r) => r.session_id === sessionId && r.id === itemId);
  if (!row) return null;

  const allowed = [
    'name',
    'quantity',
    'unit',
    'is_checked',
    'estimated_price',
    'price_type',
    'is_confirmed',
    'reason',
  ] as const;

  let changed = false;
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      (row as any)[key] = patch[key];
      changed = true;
    }
  }
  if (!changed) return null;

  row.updated_at = nowTimestamp();
  return enrichCartItem(row);
}

export function toggleCartItem(sessionId: string, itemId: number): boolean {
  const row = store.shoppingList.find((r) => r.session_id === sessionId && r.id === itemId);
  if (!row) return false;
  row.is_checked = row.is_checked ? 0 : 1;
  row.updated_at = nowTimestamp();
  return true;
}

export function removeCartItem(
  sessionId: string,
  itemId: number,
  saveUndo = true,
  description?: string
): boolean {
  const idx = store.shoppingList.findIndex((r) => r.session_id === sessionId && r.id === itemId);
  if (idx === -1) return false;

  const item = store.shoppingList[idx];
  if (saveUndo) {
    const desc = description || `Removed ${item.name} from cart`;
    const actionType = item.origin === 'auto_expiry' ? 'auto_removed_restock' : 'manual_removed';
    saveCartUndo(sessionId, actionType, { ...item }, desc);
  }
  store.shoppingList.splice(idx, 1);
  return true;
}

export function clearCart(sessionId: string, saveUndo = true): boolean {
  const rows = store.shoppingList.filter((r) => r.session_id === sessionId);
  if (rows.length > 0 && saveUndo) {
    saveCartUndo(
      sessionId,
      'cleared',
      rows.map((r) => ({ ...r })),
      `Cleared ${rows.length} cart items`
    );
  }
  store.shoppingList = store.shoppingList.filter((r) => r.session_id !== sessionId);
  return true;
}

export function applyCartUndo(sessionId: string) {
  const lastUndo = getLastCartUndo(sessionId);
  if (!lastUndo) {
    return { success: false, message: 'No actions to undo.' };
  }

  let restoredCount = 0;
  const now = nowTimestamp();
  const restoreOne = (it: any) => {
    store.shoppingList.push({
      id: store.nextId('cart'),
      session_id: sessionId,
      name: it.name,
      quantity: Number(it.quantity || 1.0),
      unit: it.unit || 'pcs',
      is_checked: Number(it.is_checked || 0),
      origin: it.origin || 'manual',
      reason: it.reason ?? null,
      source_inventory_id: it.source_inventory_id ?? null,
      barcode: it.barcode ?? null,
      brand: it.brand ?? null,
      estimated_price: Number(it.estimated_price || 0.0),
      price_type: it.price_type || 'unknown',
      is_confirmed: it.is_confirmed ?? 1,
      category: it.category || 'General',
      created_at: now,
      updated_at: now,
    });
    restoredCount += 1;
  };

  if (lastUndo.action_type === 'cleared' && Array.isArray(lastUndo.item_data)) {
    for (const it of lastUndo.item_data) restoreOne(it);
  } else if (lastUndo.item_data && typeof lastUndo.item_data === 'object') {
    restoreOne(lastUndo.item_data);
  }

  lastUndo.undone = true;
  return {
    success: true,
    action_type: lastUndo.action_type,
    restored_count: restoredCount,
    message: `Successfully undone: ${lastUndo.description || 'Restored cart items'}.`,
  };
}

class ReplenishmentService {
  getLowStockSuggestions(sessionId: string) {
    const user = store.users.get(sessionId);
    const lowStockThreshold = Number(user?.low_stock_threshold ?? 1) || 1;
    const activeItems = store.inventory.filter(
      (i) => i.session_id === sessionId && i.status === 'active'
    );
    const existingUnchecked = store.shoppingList.filter(
      (c) => c.session_id === sessionId && c.is_checked === 0
    );

    const suggestions: any[] = [];
    for (const item of activeItems) {
      const qty = Number(item.quantity || 0);
      const initQty = Number(item.initial_quantity || qty || 1);
      const unitLower = String(item.unit || 'pcs').toLowerCase();
      const isBulkUnit = ['kg', 'l', 'ltr', 'litre', 'litres'].includes(unitLower);
      const effectiveMin = isBulkUnit ? Math.min(lowStockThreshold, 0.5) : lowStockThreshold;
      const isLow = qty <= effectiveMin || (initQty >= 2 && qty / initQty <= 0.25);
      if (!isLow) continue;

      const itemNorm = normalizeFoodName(item.name);
      const inCart = existingUnchecked.some(
        (c) =>
          c.source_inventory_id === item.id ||
          normalizeFoodName(c.name) === itemNorm ||
          calculateNameSimilarity(c.name, item.name) >= 0.9
      );

      let estPrice = 0;
      let pType = 'unknown';
      const [bp, pt] = priceService.getBenchmarkForProduct(sessionId, item.name, 1, item.unit);
      if (bp > 0) {
        estPrice = bp;
        pType = pt;
      } else if (item.cost > 0) {
        estPrice = round2(item.cost / Math.max(initQty, 1));
        pType = 'verified_history';
      } else {
        const [ep, ept] = estimateProductPrice(item.name, 1, item.unit);
        estPrice = ep;
        pType = ept;
      }

      suggestions.push({
        inventory_id: item.id,
        name: item.name,
        category: item.category || 'General',
        current_quantity: qty,
        recommended_quantity: Math.max(1, initQty),
        unit: item.unit || 'pcs',
        estimated_price: estPrice,
        price_type: pType,
        already_in_cart: inCart,
        reason: `Low stock (${qty} ${item.unit} left)`,
      });
    }
    return suggestions;
  }

  checkAndAddExpiryReplacements(sessionId: string) {
    const settings = store.getCartSettings(sessionId);
    if (!settings.auto_replenish_enabled) return [];

    const thresholdDays = settings.threshold_days;
    const activeItems = store.inventory.filter(
      (i) => i.session_id === sessionId && i.status === 'active'
    );
    const existingCart = store.shoppingList.filter((c) => c.session_id === sessionId);
    const added: any[] = [];

    for (const item of activeItems) {
      const expDate = parseYMD(item.expiry_date);
      if (!expDate) continue;
      const daysLeft = daysUntil(item.expiry_date);
      if (daysLeft === null || daysLeft > thresholdDays) continue;

      const itemNorm = normalizeFoodName(item.name);
      const alreadyInCart = existingCart.some(
        (c) =>
          c.is_checked === 0 &&
          (c.source_inventory_id === item.id ||
            (c.origin === 'auto_expiry' && normalizeFoodName(c.name) === itemNorm))
      );
      if (alreadyInCart) continue;

      let reason: string;
      if (daysLeft < 0) {
        reason = `${item.name} expired ${Math.abs(daysLeft)}d ago — safe replacement suggested (do not consume expired stock)`;
      } else if (daysLeft === 0) {
        reason = `${item.name} expires today (${formatShortDate(expDate)}) — replacement suggested`;
      } else if (daysLeft === 1) {
        reason = `${item.name} expires tomorrow (${formatShortDate(expDate)}) — replacement suggested`;
      } else {
        reason = `${item.name} expires in ${daysLeft} days (${formatShortDate(expDate)}) — replacement suggested`;
      }

      let estPrice: number;
      let pType: string;
      if (item.cost > 0) {
        estPrice = item.cost;
        pType = 'verified_history';
      } else {
        const [bp, pt] = priceService.getBenchmarkForProduct(
          sessionId,
          item.name,
          item.quantity,
          item.unit
        );
        estPrice = bp;
        pType = pt;
        if (estPrice === 0) {
          const [ep, ept] = estimateProductPrice(item.name, item.quantity, item.unit);
          estPrice = ep;
          pType = ept;
        }
      }

      const newCartRow = addCartItem({
        sessionId,
        name: item.name,
        quantity: item.quantity,
        unit: item.unit,
        origin: 'auto_expiry',
        reason,
        sourceInventoryId: item.id,
        estimatedPrice: estPrice,
        priceType: pType,
        isConfirmed: 1,
        category: item.category || 'General',
      });

      existingCart.push(newCartRow as any);
      added.push(newCartRow);

      eventManager.broadcastToSession(sessionId, 'cart.item_added', {
        item: newCartRow,
        reason,
        toast: `Added replacement for ${item.name} (${reason})`,
      });
      if (item.expiry_source !== 'starter') {
        void notificationEventService.emitEvent({
          sessionId,
          category: 'shopping',
          eventType: 'shopping.auto_replenished',
          priority: 'normal',
          title: `Smart Cart: ${item.name} added`,
          message: `Added replacement for ${item.name} (${reason}).`,
          actionLabel: 'View Cart',
          actionUrl: '/cart',
          dedupeKey: `cart_auto:${item.id}:${getSessionLocalDateKey(sessionId)}`,
          dedupeWindowMinutes: 24 * 60,
          sourceEntityType: 'cart',
          sourceEntityId: newCartRow.id,
        });
      }
    }

    // Also auto-suggest low-stock essentials that are not yet in active cart
    for (const ls of this.getLowStockSuggestions(sessionId)) {
      if (ls.already_in_cart) continue;
      const addedRow = addCartItem({
        sessionId,
        name: ls.name,
        quantity: ls.recommended_quantity,
        unit: ls.unit,
        origin: 'auto_low_stock',
        reason: `${ls.reason} — suggested restock`,
        sourceInventoryId: ls.inventory_id,
        estimatedPrice: ls.estimated_price,
        priceType: ls.price_type,
        isConfirmed: 1,
        category: ls.category,
      });
      if (!(addedRow as any).merged_duplicate) {
        added.push(addedRow);
      }
    }

    return added;
  }

  syncCartOnRestock(sessionId: string, newInventoryItem: Record<string, any>) {
    if (!newInventoryItem || !sessionId) {
      return { matched: false, message: 'No inventory item provided' };
    }

    const newName = String(newInventoryItem.name || '').trim();
    const restockQty = Number(newInventoryItem.quantity || 1.0);
    const newUnit = newInventoryItem.unit || 'pcs';

    const autoReplacements = getCartItems(sessionId).filter(
      (it) => (it.origin === 'auto_expiry' || it.origin === 'auto_low_stock') && it.is_checked === 0
    );
    if (autoReplacements.length === 0) {
      return { matched: false, message: 'No auto-replacements in cart' };
    }

    let bestMatch: any = null;
    let bestScore = 0.0;
    const ambiguous: any[] = [];

    for (const item of autoReplacements) {
      const score = calculateNameSimilarity(newName, item.name);
      if (score >= 0.75) {
        if (score > bestScore) {
          bestScore = score;
          bestMatch = item;
        }
      } else if (score >= 0.45) {
        ambiguous.push(item);
      }
    }

    if (!bestMatch && ambiguous.length > 0) {
      const target = ambiguous[0];
      updateCartItem(sessionId, target.id, {
        is_confirmed: 0,
        reason: `Restocked ${newName}? Confirm removal`,
      });
      const msg = `You added ${newName} to your pantry. Did you restock ${target.name}? Please confirm to remove it from your cart.`;
      eventManager.broadcastToSession(sessionId, 'cart.ambiguity_detected', {
        cart_item: target,
        new_item: newInventoryItem,
        message: msg,
      });
      void notificationEventService.emitEvent({
        sessionId,
        category: 'shopping',
        eventType: 'shopping.restock_ambiguity',
        priority: 'normal',
        title: `Confirm restock for ${target.name}`,
        message: msg,
        actionLabel: 'Review Cart',
        actionUrl: '/cart',
        dedupeKey: `cart_ambig:${target.id}:${getSessionLocalDateKey(sessionId)}`,
        dedupeWindowMinutes: 12 * 60,
        sourceEntityType: 'cart',
        sourceEntityId: target.id,
      });
      return { matched: true, ambiguous: true, target_cart_item: target, message: msg };
    }

    if (!bestMatch) {
      return { matched: false, message: 'No matching auto-replacement in cart' };
    }

    const cartQty = Number(bestMatch.quantity || 1.0);
    const cartUnit = bestMatch.unit || 'pcs';

    if (restockQty >= cartQty) {
      removeCartItem(
        sessionId,
        bestMatch.id,
        true,
        `Auto-removed replacement for ${bestMatch.name} after restocking ${newName} (+${restockQty} ${newUnit})`
      );
      const msg = `${newName} added to your pantry. Its replacement suggestion has been removed from your shopping cart.`;
      eventManager.broadcastToSession(sessionId, 'cart.sync_restocked', {
        action: 'removed',
        removed_item_id: bestMatch.id,
        item_name: bestMatch.name,
        can_undo: true,
        message: msg,
      });
      return { matched: true, action: 'removed', removed_item: bestMatch, can_undo: true, message: msg };
    } else {
      const remainingQty = round2(cartQty - restockQty);
      const updatedReason = `Partially restocked (+${restockQty} ${newUnit}). Remaining replacement needed: ${remainingQty} ${cartUnit}.`;
      saveCartUndo(
        sessionId,
        'auto_quantity_reduced',
        { ...bestMatch },
        `Reduced ${bestMatch.name} in cart from ${cartQty} to ${remainingQty}`
      );
      const updatedRow = updateCartItem(sessionId, bestMatch.id, {
        quantity: remainingQty,
        reason: updatedReason,
      });
      const msg = `Partially restocked ${newName} (+${restockQty} ${newUnit}). Replacement in cart reduced to ${remainingQty} ${cartUnit}.`;
      eventManager.broadcastToSession(sessionId, 'cart.sync_restocked', {
        action: 'quantity_reduced',
        item: updatedRow,
        can_undo: true,
        message: msg,
      });
      return {
        matched: true,
        action: 'quantity_reduced',
        remaining_quantity: remainingQty,
        item: updatedRow,
        can_undo: true,
        message: msg,
      };
    }
  }

  checkPantryAwareness(sessionId: string, itemName: string) {
    if (!itemName || !sessionId) return { has_usable_stock: false };

    const activeItems = store.inventory.filter(
      (i) => i.session_id === sessionId && i.status === 'active'
    );
    const matchingUsable: any[] = [];

    for (const it of activeItems) {
      if (calculateNameSimilarity(itemName, it.name) >= 0.75) {
        const dLeft = daysUntil(it.expiry_date);
        const isExpired = dLeft !== null && dLeft < 0;
        if (!isExpired) {
          matchingUsable.push({ ...it, days_left: dLeft });
        }
      }
    }

    if (matchingUsable.length > 0) {
      const totalQty = matchingUsable.reduce((s, it) => s + Number(it.quantity || 1.0), 0);
      const first = matchingUsable[0];
      const unit = first.unit || 'pcs';
      const expText = first.days_left !== null ? ` (expires in ${first.days_left}d)` : '';
      return {
        has_usable_stock: true,
        matching_items: matchingUsable,
        total_quantity: totalQty,
        unit,
        warning_message: `You already have ${totalQty} ${unit} of ${first.name} in your kitchen${expText}. Would you like to use your existing stock before buying more?`,
        suggested_actions: ['Keep in Cart', 'Remove Item', 'View Pantry'],
      };
    }

    return { has_usable_stock: false };
  }

  getBudgetSummary(sessionId: string) {
    const settings = store.getCartSettings(sessionId);
    const cartItems = getCartItems(sessionId);
    const budgetLimit = Number(settings.budget_limit || 0);
    const currency = settings.budget_currency || '₹';

    let totalCost = 0.0;
    let verifiedCost = 0.0;
    let estimatedCost = 0.0;
    let unpricedCount = 0;

    const autoItemsCount = cartItems.filter((it) => it.origin === 'auto_expiry').length;
    const manualItemsCount = cartItems.length - autoItemsCount;

    for (const it of cartItems) {
      const price = Number(it.estimated_price || 0);
      const qty = Number(it.quantity || 1);
      if (price > 0) {
        const itemTotal = price * qty;
        totalCost += itemTotal;
        if (it.price_type === 'verified' || it.price_type === 'verified_history') {
          verifiedCost += itemTotal;
        } else {
          estimatedCost += itemTotal;
        }
      } else {
        unpricedCount += 1;
      }
    }

    totalCost = round2(totalCost);
    verifiedCost = round2(verifiedCost);
    estimatedCost = round2(estimatedCost);

    let isOverBudget = false;
    let overBudgetAmount = 0.0;
    let budgetUsedPct = 0.0;

    if (budgetLimit > 0) {
      budgetUsedPct = Math.round((totalCost / budgetLimit) * 1000) / 10;
      if (totalCost > budgetLimit) {
        isOverBudget = true;
        overBudgetAmount = round2(totalCost - budgetLimit);
      }
    }

    let statusText: string;
    let statusMessage: string;
    if (isOverBudget) {
      statusText = 'over_budget';
      statusMessage = `Cart total (${currency}${totalCost.toFixed(2)}) exceeds your budget limit of ${currency}${budgetLimit.toFixed(2)} by ${currency}${overBudgetAmount.toFixed(2)}.`;
    } else if (budgetLimit > 0 && budgetUsedPct >= 85) {
      statusText = 'near_budget';
      statusMessage = `Approaching budget limit (${currency}${totalCost.toFixed(2)} of ${currency}${budgetLimit.toFixed(2)} used).`;
    } else if (budgetLimit > 0) {
      statusText = 'within_budget';
      const remaining = round2(budgetLimit - totalCost);
      statusMessage = `${currency}${remaining.toFixed(2)} remaining within your ${currency}${budgetLimit.toFixed(2)} budget.`;
    } else {
      statusText = 'no_budget_set';
      statusMessage = `Estimated total: ${currency}${totalCost.toFixed(2)}. Set a monthly budget to track grocery spending.`;
    }

    return {
      total_cost: totalCost,
      verified_cost: verifiedCost,
      estimated_cost: estimatedCost,
      unpriced_items_count: unpricedCount,
      total_items_count: cartItems.length,
      auto_items_count: autoItemsCount,
      manual_items_count: manualItemsCount,
      budget_limit: budgetLimit,
      budget_currency: currency,
      budget_used_percentage: budgetUsedPct,
      is_over_budget: isOverBudget,
      over_budget_amount: overBudgetAmount,
      status_text: statusText,
      status_message: statusMessage,
    };
  }
}

export const replenishmentService = new ReplenishmentService();
