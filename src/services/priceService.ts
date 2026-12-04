import { estimateProductPrice } from '../catalog.js';
import { nowTimestamp, PurchaseRecord, store, todayDateStr } from '../store.js';

const UNIT_NORMALIZATION: Record<string, [string, number]> = {
  kg: ['kg', 1.0],
  kgs: ['kg', 1.0],
  kilogram: ['kg', 1.0],
  kilograms: ['kg', 1.0],
  g: ['kg', 0.001],
  gm: ['kg', 0.001],
  gms: ['kg', 0.001],
  gram: ['kg', 0.001],
  grams: ['kg', 0.001],
  l: ['L', 1.0],
  ltr: ['L', 1.0],
  liter: ['L', 1.0],
  liters: ['L', 1.0],
  litre: ['L', 1.0],
  litres: ['L', 1.0],
  ml: ['L', 0.001],
  milliliter: ['L', 0.001],
  milliliters: ['L', 0.001],
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function formatMonthLabel(ym: string): string {
  const parts = ym.split('-');
  if (parts.length !== 2) return ym;
  const year = Number(parts[0]);
  const monthIdx = Number(parts[1]) - 1;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (monthIdx < 0 || monthIdx > 11 || Number.isNaN(year)) return ym;
  return `${months[monthIdx]} ${year}`;
}

export class PriceService {
  static DEFAULT_CURRENCY = 'INR';
  static CURRENCY_SYMBOL = '₹';

  normalizeUnitAndPrice(quantity: number, unit: string, totalPrice: number): [number, string, number] {
    const uClean = String(unit || 'pcs').trim().toLowerCase();
    const normInfo = UNIT_NORMALIZATION[uClean];
    if (normInfo) {
      const [baseUnit, factor] = normInfo;
      const normQty = quantity * factor;
      if (normQty > 0) {
        return [normQty, baseUnit, round2(totalPrice / normQty)];
      }
    }
    const qty = Math.max(Number(quantity) || 1.0, 0.001);
    return [qty, uClean, round2(totalPrice / qty)];
  }

  normalizeStoreName(storeName?: string | null): string | null {
    if (!storeName) return null;
    const s = String(storeName).trim().replace(/\s+/g, ' ');
    if (!s || ['none', 'null', 'undefined', 'unknown', 'not specified'].includes(s.toLowerCase())) {
      return null;
    }
    return s
      .split(' ')
      .map((w) => {
        const wl = w.toLowerCase();
        if (wl === 'dmart' || wl === 'd-mart') return 'DMart';
        if (wl === 'bigbasket') return 'BigBasket';
        if (wl === 'zepto') return 'Zepto';
        if (wl === 'blinkit') return 'Blinkit';
        return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      })
      .join(' ');
  }

  recordPurchase(params: {
    sessionId: string;
    productName: string;
    quantity: number;
    unit: string;
    purchasePrice: number;
    purchaseDate?: string | null;
    storeName?: string | null;
    category?: string;
    inventoryId?: number | null;
    currency?: string;
  }): PurchaseRecord | null {
    const cleanName = String(params.productName || '').trim();
    if (!cleanName || !params.sessionId) return null;

    const qty = Math.max(Number(params.quantity) || 1.0, 0.001);
    const price = Number(params.purchasePrice);
    if (Number.isNaN(price) || price < 0) {
      throw new Error('Purchase price cannot be negative');
    }
    if (price === 0) return null;

    let pDate = String(params.purchaseDate || '').trim();
    if (!pDate || !/^\d{4}-\d{2}-\d{2}$/.test(pDate)) {
      pDate = todayDateStr(0);
    }

    const cleanStore = this.normalizeStoreName(params.storeName);
    const unit = String(params.unit || 'pcs').trim() || 'pcs';
    const category = String(params.category || 'General').trim() || 'General';
    const unitPrice = round2(price / qty);

    if (params.inventoryId) {
      const existing = store.productPurchases.find(
        (p) => p.session_id === params.sessionId && p.inventory_id === params.inventoryId
      );
      if (existing) {
        existing.product_name = cleanName;
        existing.category = category;
        existing.quantity = qty;
        existing.unit = unit;
        existing.purchase_price = round2(price);
        existing.unit_price = unitPrice;
        existing.purchase_date = pDate;
        existing.store_name = cleanStore;
        existing.currency = params.currency || PriceService.DEFAULT_CURRENCY;
        return { ...existing };
      }
    }

    const record: PurchaseRecord = {
      id: store.nextId('purchase'),
      session_id: params.sessionId,
      inventory_id: params.inventoryId ?? null,
      product_name: cleanName,
      category,
      quantity: qty,
      unit,
      purchase_price: round2(price),
      unit_price: unitPrice,
      purchase_date: pDate,
      store_name: cleanStore,
      currency: params.currency || PriceService.DEFAULT_CURRENCY,
      created_at: nowTimestamp(),
    };
    store.productPurchases.push(record);
    return { ...record };
  }

  getProductPurchases(sessionId: string, productName?: string, limit = 100): PurchaseRecord[] {
    let list = store.productPurchases.filter((p) => p.session_id === sessionId);
    if (productName) {
      const target = productName.trim().toLowerCase();
      list = list.filter((p) => p.product_name.trim().toLowerCase() === target);
    }
    list.sort((a, b) => {
      if (a.purchase_date !== b.purchase_date) {
        return b.purchase_date.localeCompare(a.purchase_date);
      }
      return b.id - a.id;
    });
    return list.slice(0, limit).map((p) => ({ ...p }));
  }

  deletePurchaseRecord(sessionId: string, purchaseId: number): boolean {
    const idx = store.productPurchases.findIndex(
      (p) => p.session_id === sessionId && p.id === purchaseId
    );
    if (idx === -1) return false;
    store.productPurchases.splice(idx, 1);
    return true;
  }

  calculatePantryValue(sessionId: string) {
    const activeRows = store.inventory.filter(
      (i) => i.session_id === sessionId && i.status === 'active'
    );

    let totalPantryValue = 0.0;
    let pricedItemsCount = 0;
    let unpricedItemsCount = 0;
    const unpricedItems: any[] = [];
    const categoryValues: Record<string, number> = {};
    const categoryCounts: Record<string, number> = {};
    const valuedItems: any[] = [];

    for (const item of activeRows) {
      const cat = item.category || 'General';
      const qty = Number(item.quantity || 0);
      const cost = Number(item.cost || 0);
      const initQty = item.initial_quantity > 0 ? item.initial_quantity : qty > 0 ? qty : 1.0;

      if (cost > 0 && qty > 0) {
        const ratio = Math.min(qty / initQty, 1.0);
        const currentVal = round2(cost * ratio);
        totalPantryValue += currentVal;
        pricedItemsCount += 1;
        categoryValues[cat] = round2((categoryValues[cat] || 0) + currentVal);

        valuedItems.push({
          id: item.id,
          name: item.name,
          category: cat,
          remaining_quantity: qty,
          initial_quantity: initQty,
          unit: item.unit || 'pcs',
          original_cost: cost,
          current_value: currentVal,
          unit_price: round2(cost / initQty),
          is_partially_consumed: qty < initQty,
        });
      } else {
        unpricedItemsCount += 1;
        unpricedItems.push({
          id: item.id,
          name: item.name,
          category: cat,
          quantity: qty,
          unit: item.unit || 'pcs',
        });
      }

      categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
    }

    valuedItems.sort((a, b) => b.current_value - a.current_value);

    return {
      currency: PriceService.DEFAULT_CURRENCY,
      currency_symbol: PriceService.CURRENCY_SYMBOL,
      total_pantry_value: round2(totalPantryValue),
      total_items_count: activeRows.length,
      priced_items_count: pricedItemsCount,
      unpriced_items_count: unpricedItemsCount,
      unpriced_items: unpricedItems.slice(0, 20),
      category_values: categoryValues,
      category_counts: categoryCounts,
      top_valued_items: valuedItems.slice(0, 10),
    };
  }

  getProductPriceHistory(sessionId: string, productName: string) {
    let purchases: any[] = this.getProductPurchases(sessionId, productName, 100);

    if (purchases.length === 0) {
      const target = productName.trim().toLowerCase();
      const invRow = store.inventory
        .filter((i) => i.session_id === sessionId && i.name.trim().toLowerCase() === target && i.cost > 0)
        .sort((a, b) => b.id - a.id)[0];

      if (invRow) {
        const qty = Number(invRow.quantity || 1.0);
        const cost = Number(invRow.cost || 0.0);
        purchases = [
          {
            id: invRow.id,
            product_name: invRow.name,
            category: invRow.category,
            quantity: qty,
            unit: invRow.unit,
            purchase_price: cost,
            unit_price: qty > 0 ? round2(cost / qty) : cost,
            purchase_date: invRow.purchase_date || todayDateStr(0),
            store_name: invRow.store_name,
          },
        ];
      }
    }

    if (purchases.length === 0) {
      return {
        product_name: productName,
        has_history: false,
        records_count: 0,
        history: [],
        latest_price: 0.0,
        latest_unit_price: 0.0,
        previous_price: 0.0,
        previous_unit_price: 0.0,
        price_diff: 0.0,
        percentage_change: 0.0,
        average_unit_price: 0.0,
        min_unit_price: 0.0,
        max_unit_price: 0.0,
        trend: 'no_data',
      };
    }

    const chrono = [...purchases].sort((a, b) => {
      const cmp = String(a.purchase_date || '').localeCompare(String(b.purchase_date || ''));
      return cmp !== 0 ? cmp : (a.id || 0) - (b.id || 0);
    });

    const latest = chrono[chrono.length - 1];
    const [, latestBaseU, latestNormUnitP] = this.normalizeUnitAndPrice(
      Number(latest.quantity || 1.0),
      latest.unit || 'pcs',
      Number(latest.purchase_price || 0.0)
    );
    const latestP = Number(latest.purchase_price || 0.0);

    const normalizedUnitPrices = chrono.map((p) => {
      const [, , up] = this.normalizeUnitAndPrice(
        Number(p.quantity || 1.0),
        p.unit || 'pcs',
        Number(p.purchase_price || 0.0)
      );
      return up;
    });

    const avgUnitP = round2(
      normalizedUnitPrices.reduce((s, v) => s + v, 0) / normalizedUnitPrices.length
    );
    const minUnitP = round2(Math.min(...normalizedUnitPrices));
    const maxUnitP = round2(Math.max(...normalizedUnitPrices));

    let prevP = latestP;
    let prevNormUnitP = latestNormUnitP;
    let diff = 0.0;
    let pctChange = 0.0;
    let trend = 'single_purchase';

    if (chrono.length > 1) {
      const prev = chrono[chrono.length - 2];
      const [, prevBaseU, pNorm] = this.normalizeUnitAndPrice(
        Number(prev.quantity || 1.0),
        prev.unit || 'pcs',
        Number(prev.purchase_price || 0.0)
      );
      prevP = Number(prev.purchase_price || 0.0);
      prevNormUnitP = pNorm;

      if (latestBaseU === prevBaseU) {
        diff = round2(latestNormUnitP - prevNormUnitP);
        pctChange =
          prevNormUnitP > 0 ? round1(((latestNormUnitP - prevNormUnitP) / prevNormUnitP) * 100) : 0.0;
        if (diff > 0.05) trend = 'increased';
        else if (diff < -0.05) trend = 'decreased';
        else trend = 'stable';
      } else {
        trend = 'unit_mismatch';
      }
    }

    const formattedHistory = [...chrono].reverse().map((p) => {
      const [, pBaseU, pNormUP] = this.normalizeUnitAndPrice(
        Number(p.quantity || 1.0),
        p.unit || 'pcs',
        Number(p.purchase_price || 0.0)
      );
      return {
        id: p.id,
        date: p.purchase_date || 'Unknown',
        quantity: Number(p.quantity || 1.0),
        unit: p.unit || 'pcs',
        base_unit: pBaseU,
        purchase_price: round2(Number(p.purchase_price || 0.0)),
        unit_price: round2(pNormUP),
        store_name: p.store_name || 'Not specified',
        category: p.category || 'General',
      };
    });

    return {
      product_name: productName,
      has_history: true,
      records_count: chrono.length,
      history: formattedHistory,
      latest_price: round2(latestP),
      latest_unit_price: round2(latestNormUnitP),
      latest_unit: latest.unit || 'pcs',
      base_unit: latestBaseU,
      previous_price: round2(prevP),
      previous_unit_price: round2(prevNormUnitP),
      price_diff: diff,
      percentage_change: pctChange,
      average_unit_price: avgUnitP,
      min_unit_price: minUnitP,
      max_unit_price: maxUnitP,
      trend,
      currency_symbol: PriceService.CURRENCY_SYMBOL,
    };
  }

  getSpendingAnalytics(sessionId: string) {
    const purchases = store.productPurchases
      .filter((p) => p.session_id === sessionId)
      .sort((a, b) => a.purchase_date.localeCompare(b.purchase_date));

    const inventoryItems = store.inventory.filter(
      (i) => i.session_id === sessionId && i.cost > 0
    );

    const purchaseInvIds = new Set(
      purchases.filter((p) => p.inventory_id != null).map((p) => p.inventory_id!)
    );

    const allRecords: Array<{
      product_name: string;
      category: string;
      purchase_price: number;
      purchase_date: string;
      store_name: string;
    }> = purchases.map((p) => ({
      product_name: p.product_name,
      category: p.category,
      purchase_price: p.purchase_price,
      purchase_date: p.purchase_date,
      store_name: p.store_name || 'General Store',
    }));

    for (const inv of inventoryItems) {
      if (!purchaseInvIds.has(inv.id)) {
        const pDate = inv.purchase_date || (inv.added_at ? inv.added_at.slice(0, 10) : todayDateStr(0));
        allRecords.push({
          product_name: inv.name,
          category: inv.category || 'General',
          purchase_price: Number(inv.cost || 0),
          purchase_date: pDate,
          store_name: inv.store_name || 'Standard Grocery',
        });
      }
    }

    const monthlyMap: Record<string, number> = {};
    const monthlyCounts: Record<string, number> = {};
    const categoryMap: Record<string, number> = {};
    const storeMap: Record<string, number> = {};
    const productSpendMap: Record<string, number> = {};
    let totalSpent = 0.0;

    for (const rec of allRecords) {
      const price = Number(rec.purchase_price || 0);
      const monthKey =
        rec.purchase_date && rec.purchase_date.length >= 7
          ? rec.purchase_date.slice(0, 7)
          : todayDateStr(0).slice(0, 7);

      monthlyMap[monthKey] = round2((monthlyMap[monthKey] || 0) + price);
      monthlyCounts[monthKey] = (monthlyCounts[monthKey] || 0) + 1;
      categoryMap[rec.category] = round2((categoryMap[rec.category] || 0) + price);
      storeMap[rec.store_name] = round2((storeMap[rec.store_name] || 0) + price);
      productSpendMap[rec.product_name] = round2((productSpendMap[rec.product_name] || 0) + price);
      totalSpent += price;
    }

    const sortedMonths = Object.keys(monthlyMap).sort().slice(-12);
    const monthlySeries = sortedMonths.map((m) => ({
      month: m,
      label: formatMonthLabel(m),
      total_spent: monthlyMap[m],
      purchases_count: monthlyCounts[m] || 0,
    }));

    const nowMonthKey = todayDateStr(0).slice(0, 7);
    const currentMonthSpent = monthlyMap[nowMonthKey] || 0.0;

    const topProducts = Object.entries(productSpendMap)
      .map(([name, total_spent]) => ({ name, total_spent }))
      .sort((a, b) => b.total_spent - a.total_spent)
      .slice(0, 8);

    return {
      total_grocery_spending: round2(totalSpent),
      current_month_spending: round2(currentMonthSpent),
      monthly_series: monthlySeries,
      category_spending: categoryMap,
      store_spending: storeMap,
      top_products: topProducts,
      currency_symbol: PriceService.CURRENCY_SYMBOL,
    };
  }

  getPriceIntelligenceSummary(sessionId: string) {
    const pantryVal = this.calculatePantryValue(sessionId);
    const spending = this.getSpendingAnalytics(sessionId);

    const distinctProducts = Array.from(
      new Set(
        store.productPurchases
          .filter((p) => p.session_id === sessionId)
          .map((p) => p.product_name)
      )
    );

    const risingProducts: any[] = [];
    const droppingProducts: any[] = [];

    for (const pName of distinctProducts) {
      const hist = this.getProductPriceHistory(sessionId, pName);
      if (!hist.has_history) continue;
      if (hist.trend === 'increased') {
        risingProducts.push({
          product_name: hist.product_name,
          latest_price: hist.latest_price,
          previous_price: hist.previous_price,
          latest_unit_price: hist.latest_unit_price,
          previous_unit_price: hist.previous_unit_price,
          unit: hist.latest_unit,
          price_diff: hist.price_diff,
          percentage_change: hist.percentage_change,
        });
      } else if (hist.trend === 'decreased') {
        droppingProducts.push({
          product_name: hist.product_name,
          latest_price: hist.latest_price,
          previous_price: hist.previous_price,
          latest_unit_price: hist.latest_unit_price,
          previous_unit_price: hist.previous_unit_price,
          unit: hist.latest_unit,
          price_diff: hist.price_diff,
          percentage_change: hist.percentage_change,
        });
      }
    }

    risingProducts.sort((a, b) => b.percentage_change - a.percentage_change);
    droppingProducts.sort((a, b) => Math.abs(b.percentage_change) - Math.abs(a.percentage_change));

    return {
      pantry_value: pantryVal,
      spending,
      rising_products: risingProducts,
      dropping_products: droppingProducts,
      tracked_products_count: distinctProducts.length,
      unpriced_items_count: pantryVal.unpriced_items_count,
      currency_symbol: PriceService.CURRENCY_SYMBOL,
    };
  }

  getBenchmarkForProduct(
    sessionId: string,
    productName: string,
    quantity = 1.0,
    unit = 'pcs'
  ): [number, string, Record<string, any> | null] {
    const cleanName = String(productName || '').trim();
    const hist = this.getProductPriceHistory(sessionId, cleanName);

    if (hist.has_history && hist.latest_unit_price > 0) {
      const unitP = hist.latest_unit_price;
      const scaledP = round2(unitP * Math.max(Number(quantity) || 1.0, 0.001));
      return [
        scaledP,
        'verified_history',
        {
          source: 'personal_purchase_history',
          latest_unit_price: unitP,
          latest_unit: hist.latest_unit || unit,
          trend: hist.trend,
          percentage_change: hist.percentage_change || 0.0,
          last_purchased_date: hist.history?.[0]?.date ?? null,
        },
      ];
    }

    const [estP, pType] = estimateProductPrice(cleanName, quantity, unit);
    return [estP, pType, null];
  }

  /**
   * Separates recorded actual grocery spend from forecasted monthly baseline estimates.
   */
  getBudgetForecastAndAnomalies(sessionId: string) {
    const spending = this.getSpendingAnalytics(sessionId);
    const settings = store.getCartSettings(sessionId);
    const actualThisMonth = round2(Number(spending.current_month_spending || 0));
    const trendTotals = (spending.monthly_series || []).map((m) => Number(m.total_spent || 0));
    const avgBaseline =
      trendTotals.length > 0
        ? round2(trendTotals.reduce((a: number, b: number) => a + b, 0) / trendTotals.length)
        : actualThisMonth;

    const anomalyPct =
      avgBaseline > 0 ? round1(((actualThisMonth - avgBaseline) / avgBaseline) * 100) : 0;

    return {
      actual_this_month: actualThisMonth,
      forecasted_monthly_estimate: avgBaseline,
      is_forecast_estimate: true,
      budget_limit: Number(settings.budget_limit || 0),
      is_over_budget: Number(settings.budget_limit || 0) > 0 && actualThisMonth > Number(settings.budget_limit),
      anomaly_percentage: anomalyPct,
      unusual_spending_detected: avgBaseline > 0 && anomalyPct > 35,
      category_breakdown: spending.category_spending || {},
      currency_symbol: PriceService.CURRENCY_SYMBOL,
      explanation: `Actual spend (₹${actualThisMonth}) sums verified purchase records this month. Forecast baseline (₹${avgBaseline}) averages ${trendTotals.length || 1} month(s) of recorded spend.`,
    };
  }
}

export const priceService = new PriceService();
