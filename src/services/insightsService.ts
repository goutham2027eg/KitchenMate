import { store, todayDateStr } from '../store.js';
import { round2 } from '../utils/common.js';
import { inventoryService } from './inventoryService.js';
import { priceService } from './priceService.js';
import { replenishmentService } from './replenishmentService.js';

class InsightsService {
  getInsights(sessionId: string, dateRange = 'all', categoryFilter?: string | null) {
    store.ensureUserSession(sessionId);

    let cutoffDate: string | null = null;
    if (dateRange === '7d') {
      cutoffDate = todayDateStr(-7);
    } else if (dateRange === '30d') {
      cutoffDate = todayDateStr(-30);
    }

    const catFilterLower =
      categoryFilter && categoryFilter.toLowerCase() !== 'all'
        ? categoryFilter.toLowerCase()
        : null;

    // 1. Active Pantry & Expiry Distribution
    let activeItems = inventoryService.getInventory(sessionId, null, 'active');
    if (catFilterLower) {
      activeItems = activeItems.filter((it) => (it.category || '').toLowerCase() === catFilterLower);
    }

    const totalActiveStock = activeItems.length;
    const stockByCategory: Record<string, number> = {};
    const stockValueByCategory: Record<string, number> = {};

    const urgencyCounts: Record<string, number> = {
      safe: 0,
      soon: 0,
      today: 0,
      expired: 0,
      unknown: 0,
    };

    let totalPantryCost = 0.0;
    for (const it of activeItems) {
      const cat = it.category || 'General';
      stockByCategory[cat] = (stockByCategory[cat] || 0) + 1;

      const cost = Number(it.current_value !== undefined && it.current_value !== null ? it.current_value : it.cost || 0);
      stockValueByCategory[cat] = round2((stockValueByCategory[cat] || 0) + cost);
      totalPantryCost += cost;

      const st = it.status || 'unknown';
      if (st in urgencyCounts) urgencyCounts[st] += 1;
      else urgencyCounts.unknown += 1;
    }

    const pantryValMeta = priceService.calculatePantryValue(sessionId);
    const pricedItemsCount = pantryValMeta.priced_items_count;
    const unpricedItemsCount = pantryValMeta.unpriced_items_count;

    let freshnessPct = 100;
    if (totalActiveStock > 0) {
      const atRisk = urgencyCounts.soon + urgencyCounts.today + urgencyCounts.expired;
      freshnessPct = Math.max(0, Math.min(100, Math.round(((totalActiveStock - atRisk) / totalActiveStock) * 100)));
    }

    // 2. Food Saved vs Food Waste Intelligence
    const consumedItems = store.inventory.filter((i) => {
      if (i.session_id !== sessionId || i.status !== 'consumed') return false;
      if (cutoffDate && (!i.consumed_at || i.consumed_at.slice(0, 10) < cutoffDate)) return false;
      if (catFilterLower && (i.category || '').toLowerCase() !== catFilterLower) return false;
      return true;
    });
    const foodSavedCount = consumedItems.length;
    const foodSavedCost = round2(consumedItems.reduce((s, i) => s + Number(i.cost || 0), 0));

    const wasteItems = store.foodWaste.filter((w) => {
      if (w.session_id !== sessionId) return false;
      if (cutoffDate && (!w.wasted_at || w.wasted_at.slice(0, 10) < cutoffDate)) return false;
      if (catFilterLower && (w.category || '').toLowerCase() !== catFilterLower) return false;
      return true;
    });
    const wasteCount = wasteItems.length;
    const wasteCost = round2(wasteItems.reduce((s, w) => s + Number(w.cost || 0), 0));

    // Waste by Category breakdown
    const wasteByCatMap: Record<string, { category: string; count: number; total_loss: number }> = {};
    for (const w of store.foodWaste) {
      if (w.session_id !== sessionId) continue;
      if (cutoffDate && (!w.wasted_at || w.wasted_at.slice(0, 10) < cutoffDate)) continue;
      const cat = w.category || 'General';
      if (!wasteByCatMap[cat]) {
        wasteByCatMap[cat] = { category: cat, count: 0, total_loss: 0 };
      }
      wasteByCatMap[cat].count += 1;
      wasteByCatMap[cat].total_loss = round2(wasteByCatMap[cat].total_loss + Number(w.cost || 0));
    }
    const wasteByCategory = Object.values(wasteByCatMap).sort((a, b) => b.total_loss - a.total_loss);

    // 3. Smart Replenishment Cart & Budget Analytics
    const budgetSummary = replenishmentService.getBudgetSummary(sessionId);

    const cartCatMap: Record<
      string,
      { category: string; count: number; total_cost: number; verified_cost: number; estimated_cost: number }
    > = {};
    for (const c of store.shoppingList) {
      if (c.session_id !== sessionId) continue;
      const cat = c.category || 'General';
      if (!cartCatMap[cat]) {
        cartCatMap[cat] = { category: cat, count: 0, total_cost: 0, verified_cost: 0, estimated_cost: 0 };
      }
      const lineTotal = Number(c.estimated_price || 0) * Number(c.quantity || 1);
      cartCatMap[cat].count += 1;
      cartCatMap[cat].total_cost = round2(cartCatMap[cat].total_cost + lineTotal);
      if (c.price_type === 'verified' || c.price_type === 'verified_history') {
        cartCatMap[cat].verified_cost = round2(cartCatMap[cat].verified_cost + lineTotal);
      } else {
        cartCatMap[cat].estimated_cost = round2(cartCatMap[cat].estimated_cost + lineTotal);
      }
    }
    const cartCategorySpending = Object.values(cartCatMap).sort((a, b) => b.total_cost - a.total_cost);

    // 4. Family Recipes & AI Vault Analytics
    const totalRecipes = store.recipes.length;
    const recipesByPerson: Record<string, number> = {};
    const recipesByDifficulty: Record<string, number> = { Easy: 0, Medium: 0, Hard: 0 };
    const cookTimeBrackets: Record<string, number> = {
      'Under 15 mins': 0,
      '15 - 30 mins': 0,
      '30+ mins': 0,
    };

    for (const r of store.recipes) {
      const p = r.source_person || 'Amma';
      recipesByPerson[p] = (recipesByPerson[p] || 0) + 1;

      const rawDiff = r.difficulty || 'Easy';
      const diff = rawDiff.charAt(0).toUpperCase() + rawDiff.slice(1).toLowerCase();
      if (diff in recipesByDifficulty) recipesByDifficulty[diff] += 1;
      else recipesByDifficulty.Easy += 1;

      const ct = Number(r.cooking_time_minutes || r.cook_time || 20);
      if (ct <= 15) cookTimeBrackets['Under 15 mins'] += 1;
      else if (ct <= 30) cookTimeBrackets['15 - 30 mins'] += 1;
      else cookTimeBrackets['30+ mins'] += 1;
    }

    // 5. Unified Activity Stream & Calendar Heatmap Data
    const dayCounts: Record<string, number> = {};
    const recentEvents: Array<{
      title: string;
      description: string;
      type: string;
      time: string;
      raw_time: string;
    }> = [];

    const recentAdded = store.inventory
      .filter((i) => i.session_id === sessionId)
      .sort((a, b) => b.id - a.id)
      .slice(0, 15);
    for (const row of recentAdded) {
      const dtStr = String(row.added_at || '');
      if (dtStr) {
        const dKey = dtStr.slice(0, 10);
        dayCounts[dKey] = (dayCounts[dKey] || 0) + 1;
        recentEvents.push({
          title: `Added ${row.name} (${row.quantity} ${row.unit})`,
          description: `Category: ${row.category}`,
          type: 'insight',
          time: dtStr.slice(0, 16).replace('T', ' '),
          raw_time: dtStr,
        });
      }
    }

    const recentWaste = store.foodWaste
      .filter((w) => w.session_id === sessionId)
      .sort((a, b) => b.id - a.id)
      .slice(0, 10);
    for (const row of recentWaste) {
      const dtStr = String(row.wasted_at || '');
      if (dtStr) {
        const dKey = dtStr.slice(0, 10);
        dayCounts[dKey] = (dayCounts[dKey] || 0) + 1;
        recentEvents.push({
          title: `Recorded Waste: ${row.item_name}`,
          description: `Cost: ₹${row.cost} • Reason: ${row.reason}`,
          type: 'urgent',
          time: dtStr.slice(0, 16).replace('T', ' '),
          raw_time: dtStr,
        });
      }
    }

    const recentConsumed = store.inventory
      .filter((i) => i.session_id === sessionId && i.status === 'consumed' && i.consumed_at)
      .sort((a, b) => String(b.consumed_at || '').localeCompare(String(a.consumed_at || '')))
      .slice(0, 10);
    for (const row of recentConsumed) {
      const dtStr = String(row.consumed_at || '');
      if (dtStr) {
        const dKey = dtStr.slice(0, 10);
        dayCounts[dKey] = (dayCounts[dKey] || 0) + 1;
        recentEvents.push({
          title: `Food Saved: ${row.name}`,
          description: 'Marked consumed before expiry',
          type: 'positive',
          time: dtStr.slice(0, 16).replace('T', ' '),
          raw_time: dtStr,
        });
      }
    }

    recentEvents.sort((a, b) => b.raw_time.localeCompare(a.raw_time));
    const topEvents = recentEvents.slice(0, 12);

    const savedPlusWasted = foodSavedCount + wasteCount;
    const efficiencyPct =
      savedPlusWasted > 0 ? Math.round((foodSavedCount / savedPlusWasted) * 1000) / 10 : 100.0;
    const wasteIntel = this.getWasteIntelligence(sessionId, 6, categoryFilter);

    return {
      success: true,
      filters: {
        date_range: dateRange,
        category: categoryFilter || 'all',
      },
      summary: {
        waste_cost: wasteCost,
        savings: foodSavedCost,
      },
      kpis: {
        total_active_stock: totalActiveStock,
        total_active_items: totalActiveStock,
        total_pantry_cost: round2(totalPantryCost),
        total_pantry_value: round2(totalPantryCost),
        priced_items_count: pricedItemsCount,
        unpriced_items_count: unpricedItemsCount,
        freshness_pct: freshnessPct,
        freshness_score: freshnessPct,
        urgent_count: urgencyCounts.soon + urgencyCounts.today + urgencyCounts.expired,
        food_saved_count: foodSavedCount,
        food_saved_cost: foodSavedCost,
        waste_count: wasteCount,
        waste_cost: wasteCost,
        efficiency_pct: efficiencyPct,
        total_recipes: totalRecipes,
      },
      pantry_distribution: {
        categories: Object.keys(stockByCategory),
        counts: Object.values(stockByCategory),
        values: Object.values(stockValueByCategory),
      },
      freshness_distribution: urgencyCounts,
      urgency_spectrum: urgencyCounts,
      waste_breakdown: wasteByCategory,
      waste_intelligence: {
        by_category: wasteByCategory,
        total_waste_cost: wasteCost,
        total_waste_count: wasteCount,
        monthly_trend: wasteIntel.monthly_trend,
        top_wasted_products: wasteIntel.top_wasted_products,
        waste_reasons: wasteIntel.waste_reasons,
        totals: wasteIntel.totals,
      },
      cart_spending: cartCategorySpending,
      cart_budget: {
        summary: budgetSummary,
        category_spending: cartCategorySpending,
      },
      recipe_stats: recipesByPerson,
      recipe_vault: {
        by_person: recipesByPerson,
        by_difficulty: recipesByDifficulty,
        by_time: cookTimeBrackets,
      },
      activity_heatmap: dayCounts,
      timeline: topEvents,
      recent_timeline: topEvents,
      drilldown_items: activeItems,
    };
  }

  /**
   * Dedicated Food Waste Intelligence breakdown for Dashboard & Insights:
   * - Monthly wasted vs saved counts and monetary amounts
   * - Total & net money saved
   * - Top wasted products, categories & reasons
   * - Active at-risk items representing preventable waste
   */
  getWasteIntelligence(sessionId: string, monthsCount = 6, categoryFilter?: string | null) {
    store.ensureUserSession(sessionId);

    const safeMonths = Math.max(3, Math.min(12, Number(monthsCount) || 6));
    const catFilterLower =
      categoryFilter && categoryFilter.toLowerCase() !== 'all'
        ? categoryFilter.toLowerCase()
        : null;

    const now = new Date();
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthlyMap: Record<
      string,
      {
        month_key: string;
        label: string;
        full_label: string;
        wasted_count: number;
        wasted_cost: number;
        saved_count: number;
        saved_cost: number;
        net_savings: number;
      }
    > = {};

    const orderedKeys: string[] = [];
    for (let offset = safeMonths - 1; offset >= 0; offset -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      orderedKeys.push(key);
      monthlyMap[key] = {
        month_key: key,
        label: monthNames[d.getMonth()],
        full_label: `${monthNames[d.getMonth()]} ${d.getFullYear()}`,
        wasted_count: 0,
        wasted_cost: 0,
        saved_count: 0,
        saved_cost: 0,
        net_savings: 0,
      };
    }

    const sessionWaste = store.foodWaste.filter((w) => {
      if (w.session_id !== sessionId) return false;
      if (catFilterLower && (w.category || '').toLowerCase() !== catFilterLower) return false;
      return true;
    });

    const sessionConsumed = store.inventory.filter((i) => {
      if (i.session_id !== sessionId || i.status !== 'consumed') return false;
      if (catFilterLower && (i.category || '').toLowerCase() !== catFilterLower) return false;
      return true;
    });

    let totalWastedCost = 0;
    let totalSavedCost = 0;

    for (const w of sessionWaste) {
      const cost = Number(w.cost || 0);
      totalWastedCost += cost;
      const mKey = String(w.wasted_at || '').slice(0, 7);
      if (monthlyMap[mKey]) {
        monthlyMap[mKey].wasted_count += 1;
        monthlyMap[mKey].wasted_cost = round2(monthlyMap[mKey].wasted_cost + cost);
      }
    }

    for (const c of sessionConsumed) {
      const cost = Number(c.cost || 0);
      totalSavedCost += cost;
      const mKey = String(c.consumed_at || c.added_at || '').slice(0, 7);
      if (monthlyMap[mKey]) {
        monthlyMap[mKey].saved_count += 1;
        monthlyMap[mKey].saved_cost = round2(monthlyMap[mKey].saved_cost + cost);
      }
    }

    const monthlyTrend = orderedKeys.map((k) => {
      const row = monthlyMap[k];
      row.net_savings = round2(row.saved_cost - row.wasted_cost);
      return row;
    });

    const currentMonthKey = orderedKeys[orderedKeys.length - 1];
    const prevMonthKey = orderedKeys.length >= 2 ? orderedKeys[orderedKeys.length - 2] : null;
    const currentMonth = monthlyMap[currentMonthKey];
    const prevMonth = prevMonthKey ? monthlyMap[prevMonthKey] : null;

    let wasteDeltaPct: number | null = null;
    if (prevMonth && prevMonth.wasted_cost > 0) {
      wasteDeltaPct = Math.round(((currentMonth.wasted_cost - prevMonth.wasted_cost) / prevMonth.wasted_cost) * 100);
    } else if (prevMonth && prevMonth.wasted_count > 0) {
      wasteDeltaPct = Math.round(((currentMonth.wasted_count - prevMonth.wasted_count) / prevMonth.wasted_count) * 100);
    }

    // Group wasted products to identify repeat offenders
    const productMap: Record<
      string,
      {
        name: string;
        category: string;
        count: number;
        total_quantity: number;
        unit: string;
        total_loss: number;
        reasons: Record<string, number>;
        last_wasted_at: string;
      }
    > = {};

    const reasonMap: Record<string, { reason: string; count: number; total_loss: number }> = {};
    const categoryMap: Record<string, { category: string; count: number; total_loss: number }> = {};

    for (const w of sessionWaste) {
      const rawName = String(w.item_name || 'Unknown Item').trim() || 'Unknown Item';
      const key = rawName.toLowerCase();
      const cat = w.category || 'General';
      const reason = String(w.reason || 'Expired').trim() || 'Expired';
      const cost = Number(w.cost || 0);
      const qty = Number(w.quantity || 1);
      const ts = String(w.wasted_at || '');

      if (!productMap[key]) {
        productMap[key] = {
          name: rawName,
          category: cat,
          count: 0,
          total_quantity: 0,
          unit: w.unit || 'pcs',
          total_loss: 0,
          reasons: {},
          last_wasted_at: ts,
        };
      }
      productMap[key].count += 1;
      productMap[key].total_quantity = round2(productMap[key].total_quantity + qty);
      productMap[key].total_loss = round2(productMap[key].total_loss + cost);
      productMap[key].reasons[reason] = (productMap[key].reasons[reason] || 0) + 1;
      if (ts > productMap[key].last_wasted_at) {
        productMap[key].last_wasted_at = ts;
      }

      if (!reasonMap[reason]) {
        reasonMap[reason] = { reason, count: 0, total_loss: 0 };
      }
      reasonMap[reason].count += 1;
      reasonMap[reason].total_loss = round2(reasonMap[reason].total_loss + cost);

      if (!categoryMap[cat]) {
        categoryMap[cat] = { category: cat, count: 0, total_loss: 0 };
      }
      categoryMap[cat].count += 1;
      categoryMap[cat].total_loss = round2(categoryMap[cat].total_loss + cost);
    }

    const totalWastedCount = sessionWaste.length;
    const totalSavedCount = sessionConsumed.length;
    const totalWastedCostRounded = round2(totalWastedCost);
    const totalSavedCostRounded = round2(totalSavedCost);
    const denomLoss = totalWastedCostRounded > 0 ? totalWastedCostRounded : Math.max(1, totalWastedCount);

    const topWastedProducts = Object.values(productMap)
      .map((p) => {
        const primaryReason =
          Object.entries(p.reasons).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Expired';
        const basis = totalWastedCostRounded > 0 ? p.total_loss : p.count;
        return {
          name: p.name,
          category: p.category,
          count: p.count,
          total_quantity: p.total_quantity,
          unit: p.unit,
          total_loss: p.total_loss,
          primary_reason: primaryReason,
          last_wasted_at: p.last_wasted_at,
          share_pct: Math.round((basis / denomLoss) * 100),
        };
      })
      .sort((a, b) => (b.total_loss !== a.total_loss ? b.total_loss - a.total_loss : b.count - a.count))
      .slice(0, 8);

    const wasteReasons = Object.values(reasonMap)
      .map((r) => ({
        ...r,
        pct: totalWastedCount > 0 ? Math.round((r.count / totalWastedCount) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    const byCategory = Object.values(categoryMap).sort((a, b) =>
      b.total_loss !== a.total_loss ? b.total_loss - a.total_loss : b.count - a.count
    );

    // Preventable waste right now: active items expiring in <= 3 days or already expired
    let activeItems = inventoryService.getInventory(sessionId, null, 'active');
    if (catFilterLower) {
      activeItems = activeItems.filter((it) => (it.category || '').toLowerCase() === catFilterLower);
    }
    const atRiskAll = activeItems.filter((it) => {
      if (!it.expiry_date) return false;
      if (it.status === 'expired' || it.status === 'today' || it.status === 'soon') return true;
      return it.days_left !== null && it.days_left !== undefined && Number(it.days_left) <= 3;
    });

    const atRiskItems = [...atRiskAll]
      .sort((a, b) => Number(a.days_left ?? 99) - Number(b.days_left ?? 99))
      .slice(0, 5)
      .map((it) => ({
        id: it.id,
        name: it.name,
        category: it.category || 'General',
        days_left: it.days_left ?? 0,
        status: it.status,
        cost: round2(Number(it.current_value !== undefined && it.current_value !== null ? it.current_value : it.cost || 0)),
      }));

    const valueAtRisk = round2(
      atRiskAll.reduce(
        (sum, it) =>
          sum + Number(it.current_value !== undefined && it.current_value !== null ? it.current_value : it.cost || 0),
        0
      )
    );

    const totalOutcomes = totalSavedCount + totalWastedCount;
    const efficiencyPct = totalOutcomes > 0 ? Math.round((totalSavedCount / totalOutcomes) * 1000) / 10 : 100.0;

    // Actionable intelligence tip based on real session data
    let insightTip = 'Zero food waste recorded yet. Mark groceries as Used before expiry to track your savings.';
    if (topWastedProducts.length > 0) {
      const top = topWastedProducts[0];
      const lossTxt = top.total_loss > 0 ? `₹${top.total_loss.toFixed(0)} lost` : '';
      if (top.count >= 2) {
        insightTip = `${top.name} is your most wasted item (${top.count} times${lossTxt ? `, ${lossTxt}` : ''}). Try buying smaller packs or moving it to the front shelf.`;
      } else if (valueAtRisk > 0) {
        insightTip = `${top.name} was wasted recently${lossTxt ? ` (${lossTxt})` : ''}, and ₹${valueAtRisk.toFixed(0)} of pantry stock expires within 3 days — cook those first.`;
      } else {
        insightTip = `Most wasted product so far: ${top.name}${lossTxt ? ` (${lossTxt})` : ''} · ${top.primary_reason}. Plan meals around ${top.category} items earlier.`;
      }
    } else if (valueAtRisk > 0) {
      insightTip = `Great waste record! Use your expiring items soon to protect ₹${valueAtRisk.toFixed(0)} in grocery value.`;
    }

    return {
      success: true,
      months: safeMonths,
      current_month: {
        ...currentMonth,
        waste_delta_pct: wasteDeltaPct,
      },
      totals: {
        food_saved_count: totalSavedCount,
        food_saved_cost: totalSavedCostRounded,
        food_wasted_count: totalWastedCount,
        food_wasted_cost: totalWastedCostRounded,
        net_savings: round2(totalSavedCostRounded - totalWastedCostRounded),
        efficiency_pct: efficiencyPct,
        value_at_risk: valueAtRisk,
        at_risk_count: atRiskAll.length,
      },
      monthly_trend: monthlyTrend,
      top_wasted_products: topWastedProducts,
      waste_reasons: wasteReasons,
      by_category: byCategory,
      at_risk_items: atRiskItems,
      insight_tip: insightTip,
    };
  }
}

export const insightsService = new InsightsService();
