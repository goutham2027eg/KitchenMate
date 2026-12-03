import { store, todayDateStr } from '../store.js';
import { inventoryService } from './inventoryService.js';
import { priceService } from './priceService.js';
import { replenishmentService } from './replenishmentService.js';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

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
}

export const insightsService = new InsightsService();
