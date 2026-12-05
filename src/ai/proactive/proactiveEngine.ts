import { store, UserAutonomyPermissions } from '../../store.js';
import { insightsService } from '../../services/insightsService.js';
import { inventoryService } from '../../services/inventoryService.js';
import { recipeService } from '../../services/recipeService.js';
import { replenishmentService } from '../../services/replenishmentService.js';
import { smartScannerService } from '../../services/smartScannerService.js';

export interface ProactiveAlert {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  category: 'expiry' | 'waste_risk' | 'missing_info' | 'anomaly' | 'shopping' | 'recipe';
  title: string;
  detail: string;
  suggested_command: string;
}

export interface ProactiveKitchenReport {
  generated_at: string;
  permissions: UserAutonomyPermissions;
  waste_risk_score: number;
  waste_risk_level: 'low' | 'moderate' | 'high';
  active_items_count: number;
  expiring_urgent: Array<{ id: number; name: string; quantity: number; unit: string; days_left: number | null; badge: string }>;
  expired_items: Array<{ id: number; name: string; quantity: number; unit: string; badge: string }>;
  missing_info: {
    missing_expiry_count: number;
    missing_price_count: number;
    missing_expiry_items: string[];
    missing_price_items: string[];
  };
  anomalies: Array<{ type: string; item_name: string; detail: string }>;
  use_first_recommendations: string[];
  top_recipe_match: { title: string; match_percentage: number; uses_expiring: boolean } | null;
  shopping_suggestions: Array<{ name: string; reason: string }>;
  proactive_alerts: ProactiveAlert[];
}

export const DEFAULT_AUTONOMY_PERMISSIONS: UserAutonomyPermissions = {
  allowAutoReadAnalysis: true,
  allowProactiveAlerts: true,
  allowAutoCartSuggestions: true,
  allowMemoryLearning: true,
  quietHoursEnabled: false,
};

class ProactiveEngine {
  getPermissions(sessionId: string): UserAutonomyPermissions {
    const user = store.ensureUserSession(sessionId);
    const saved: Partial<UserAutonomyPermissions> = user.ai_permissions || {};
    return {
      allowAutoReadAnalysis:
        saved.allowAutoReadAnalysis !== undefined
          ? Boolean(saved.allowAutoReadAnalysis)
          : DEFAULT_AUTONOMY_PERMISSIONS.allowAutoReadAnalysis,
      allowProactiveAlerts:
        saved.allowProactiveAlerts !== undefined
          ? Boolean(saved.allowProactiveAlerts)
          : DEFAULT_AUTONOMY_PERMISSIONS.allowProactiveAlerts,
      allowAutoCartSuggestions:
        saved.allowAutoCartSuggestions !== undefined
          ? Boolean(saved.allowAutoCartSuggestions)
          : DEFAULT_AUTONOMY_PERMISSIONS.allowAutoCartSuggestions,
      allowMemoryLearning:
        saved.allowMemoryLearning !== undefined
          ? Boolean(saved.allowMemoryLearning)
          : DEFAULT_AUTONOMY_PERMISSIONS.allowMemoryLearning,
      quietHoursEnabled:
        saved.quietHoursEnabled !== undefined
          ? Boolean(saved.quietHoursEnabled)
          : DEFAULT_AUTONOMY_PERMISSIONS.quietHoursEnabled,
    };
  }

  updatePermissions(
    sessionId: string,
    patch: Partial<UserAutonomyPermissions>
  ): UserAutonomyPermissions {
    const user = store.ensureUserSession(sessionId);
    const cur = this.getPermissions(sessionId);
    const next: UserAutonomyPermissions = {
      allowAutoReadAnalysis:
        patch.allowAutoReadAnalysis !== undefined ? Boolean(patch.allowAutoReadAnalysis) : cur.allowAutoReadAnalysis,
      allowProactiveAlerts:
        patch.allowProactiveAlerts !== undefined ? Boolean(patch.allowProactiveAlerts) : cur.allowProactiveAlerts,
      allowAutoCartSuggestions:
        patch.allowAutoCartSuggestions !== undefined
          ? Boolean(patch.allowAutoCartSuggestions)
          : cur.allowAutoCartSuggestions,
      allowMemoryLearning:
        patch.allowMemoryLearning !== undefined ? Boolean(patch.allowMemoryLearning) : cur.allowMemoryLearning,
      quietHoursEnabled:
        patch.quietHoursEnabled !== undefined ? Boolean(patch.quietHoursEnabled) : cur.quietHoursEnabled,
    };
    user.ai_permissions = next;
    store.persistSessionToDb(sessionId);
    return { ...next };
  }

  analyzeKitchen(sessionId: string): ProactiveKitchenReport {
    const permissions = this.getPermissions(sessionId);
    const activeItems = inventoryService.getInventory(sessionId, null, 'active');
    const useFirst = inventoryService.getUseFirstItems(sessionId);
    const insights = insightsService.getInsights(sessionId, 'all');
    const scannerInsights = smartScannerService.getScannedInventoryInsights(sessionId);
    const matchedRecipes = recipeService.matchRecipesForUser(sessionId);
    const shoppingRecs = permissions.allowAutoCartSuggestions
      ? replenishmentService.getLowStockSuggestions(sessionId)
      : [];

    const urgent = (useFirst.urgent || []).map((i: any) => ({
      id: Number(i.id),
      name: String(i.name),
      quantity: Number(i.quantity),
      unit: String(i.unit || 'pcs'),
      days_left: i.days_left ?? null,
      badge: String(i.badge_text || 'Expiring soon'),
    }));

    const expired = (useFirst.expired || []).map((i: any) => ({
      id: Number(i.id),
      name: String(i.name),
      quantity: Number(i.quantity),
      unit: String(i.unit || 'pcs'),
      badge: String(i.badge_text || 'Expired'),
    }));

    // Missing information detection using real active inventory records
    const missingExpiry = activeItems.filter((i) => !i.expiry_date);
    const missingPrice = activeItems.filter((i) => !Number.isFinite(Number(i.cost)) || Number(i.cost) <= 0);

    // Inventory anomaly detection (real duplicates & zero/invalid quantity entries)
    const anomalies: Array<{ type: string; item_name: string; detail: string }> = [];
    const nameGroups = new Map<string, number>();
    for (const item of activeItems) {
      const key = item.name.trim().toLowerCase();
      nameGroups.set(key, (nameGroups.get(key) || 0) + 1);
      if (Number(item.quantity) <= 0) {
        anomalies.push({
          type: 'non_positive_quantity',
          item_name: item.name,
          detail: `${item.name} has quantity ${item.quantity} ${item.unit} while marked active.`,
        });
      }
    }
    for (const [key, count] of nameGroups.entries()) {
      if (count > 1) {
        const sample = activeItems.find((i) => i.name.trim().toLowerCase() === key);
        anomalies.push({
          type: 'duplicate_pantry_entry',
          item_name: sample ? sample.name : key,
          detail: `${count} separate active entries exist for ${sample ? sample.name : key}.`,
        });
      }
    }
    if (scannerInsights.possible_duplicates_count > 0 && anomalies.every((a) => a.type !== 'duplicate_pantry_entry')) {
      anomalies.push({
        type: 'possible_scan_duplicate',
        item_name: 'Scanned Pantry Items',
        detail: `${scannerInsights.possible_duplicates_count} possible duplicate scanned item(s) detected.`,
      });
    }

    // Real food waste risk score (0-100) derived strictly from actual inventory & waste data
    const totalActive = activeItems.length;
    let riskScore = 0;
    if (totalActive > 0) {
      const expiredRatio = expired.length / totalActive;
      const urgentRatio = urgent.length / totalActive;
      const wasteCost = Number(insights.kpis?.waste_cost || 0);
      const pantryValue = Math.max(1, Number(insights.kpis?.total_pantry_value || 0));
      const wasteValueRatio = Math.min(1, wasteCost / pantryValue);
      riskScore = Math.min(
        100,
        Math.round(expiredRatio * 55 + urgentRatio * 35 + wasteValueRatio * 25 + Math.min(10, missingExpiry.length * 2))
      );
    }
    const wasteRiskLevel: 'low' | 'moderate' | 'high' =
      riskScore >= 55 ? 'high' : riskScore >= 25 ? 'moderate' : 'low';

    const topRecipe = matchedRecipes[0]
      ? {
          title: matchedRecipes[0].title,
          match_percentage: Number(matchedRecipes[0].match_percentage || 0),
          uses_expiring: Boolean(matchedRecipes[0].uses_expiring_items),
        }
      : null;

    const useFirstRecs = urgent.slice(0, 5).map((u) => `${u.name} (${u.badge})`);
    const shoppingSuggestions = shoppingRecs.slice(0, 6).map((r: any) => ({
      name: String(r.name),
      reason: String(r.reason || 'Low stock or replenishment suggested'),
    }));

    // Alerts strictly obey user permissions & quiet hours
    const alerts: ProactiveAlert[] = [];
    if (permissions.allowProactiveAlerts && !permissions.quietHoursEnabled) {
      if (expired.length > 0) {
        alerts.push({
          id: 'alert_expired',
          severity: 'critical',
          category: 'expiry',
          title: `${expired.length} expired item${expired.length > 1 ? 's' : ''} in pantry`,
          detail: `${expired.slice(0, 3).map((e) => e.name).join(', ')} passed expiry. Review or discard safely.`,
          suggested_command: 'Show expired items',
        });
      }
      if (urgent.length > 0) {
        alerts.push({
          id: 'alert_use_first',
          severity: 'warning',
          category: 'expiry',
          title: `Use First: ${urgent.length} item${urgent.length > 1 ? 's' : ''} expiring soon`,
          detail: `${urgent.slice(0, 3).map((u) => `${u.name} (${u.badge})`).join(', ')}.`,
          suggested_command: `Rescue recipe for ${urgent[0].name}`,
        });
      }
      if (wasteRiskLevel === 'high') {
        alerts.push({
          id: 'alert_waste_risk',
          severity: 'warning',
          category: 'waste_risk',
          title: `Elevated food waste risk (${riskScore}/100)`,
          detail: 'Run a zero-waste rescue plan to prioritize expiring ingredients and reduce waste.',
          suggested_command: 'Help me reduce food waste this week',
        });
      }
      if (missingExpiry.length > 0) {
        alerts.push({
          id: 'alert_missing_expiry',
          severity: 'info',
          category: 'missing_info',
          title: `${missingExpiry.length} item${missingExpiry.length > 1 ? 's' : ''} missing expiry date`,
          detail: `Add expiry dates for ${missingExpiry.slice(0, 3).map((i) => i.name).join(', ')} to improve accuracy.`,
          suggested_command: 'Show my products',
        });
      }
      if (anomalies.length > 0) {
        alerts.push({
          id: 'alert_anomaly',
          severity: 'info',
          category: 'anomaly',
          title: `${anomalies.length} inventory anomal${anomalies.length > 1 ? 'ies' : 'y'} detected`,
          detail: anomalies[0].detail,
          suggested_command: '/audit',
        });
      }
      if (shoppingSuggestions.length > 0) {
        alerts.push({
          id: 'alert_shopping',
          severity: 'info',
          category: 'shopping',
          title: `${shoppingSuggestions.length} smart restock suggestion${shoppingSuggestions.length > 1 ? 's' : ''}`,
          detail: `Consider adding ${shoppingSuggestions.slice(0, 3).map((s) => s.name).join(', ')} to Smart Cart.`,
          suggested_command: 'Manage my kitchen for this week',
        });
      }
    }

    return {
      generated_at: new Date().toISOString(),
      permissions,
      waste_risk_score: riskScore,
      waste_risk_level: wasteRiskLevel,
      active_items_count: totalActive,
      expiring_urgent: urgent.slice(0, 8),
      expired_items: expired.slice(0, 8),
      missing_info: {
        missing_expiry_count: missingExpiry.length,
        missing_price_count: missingPrice.length,
        missing_expiry_items: missingExpiry.slice(0, 6).map((i) => i.name),
        missing_price_items: missingPrice.slice(0, 6).map((i) => i.name),
      },
      anomalies: anomalies.slice(0, 8),
      use_first_recommendations: useFirstRecs,
      top_recipe_match: topRecipe,
      shopping_suggestions: shoppingSuggestions,
      proactive_alerts: alerts,
    };
  }
}

export const proactiveEngine = new ProactiveEngine();
