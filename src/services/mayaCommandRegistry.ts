import { eventManager } from '../eventManager.js';
import { nowTimestamp, store, todayDateStr } from '../store.js';
import { insightsService } from './insightsService.js';
import { inventoryService } from './inventoryService.js';
import { mealPlanService } from './mealPlanService.js';
import { priceService } from './priceService.js';
import { checkUserMatch, productLookupService } from './productLookupService.js';
import { recipeService } from './recipeService.js';
import {
  addCartItem,
  applyCartUndo,
  clearCart,
  getCartItems,
  removeCartItem,
  replenishmentService,
  updateCartItem,
} from './replenishmentService.js';
import { smartScannerService } from './smartScannerService.js';
import { searchGroundingService, GroundedSearchMode } from './searchGroundingService.js';
import { memoryService } from '../ai/memory/memoryService.js';
import { aiAuditLogger } from '../ai/orchestrator/auditLogger.js';
import { proactiveEngine } from '../ai/proactive/proactiveEngine.js';
import { workflowEngine, WorkflowType } from '../ai/workflows/workflowEngine.js';
import { findMatchingPantryItems, resolveCategorySynonym } from '../utils/foodMatcher.js';

export type MayaPermissionTier = 'read' | 'write' | 'sensitive' | 'ui_control';
export type MayaUserRole = 'member' | 'admin';

export interface MayaTurnArtifacts {
  actionsExecuted: string[];
  selectedActionIds: string[];
  richCard: Record<string, any> | null;
  navigateTo: string | null;
  uiActions: Array<{ type: string; payload?: Record<string, any> }>;
  timer: { label: string; seconds: number } | null;
  refreshUi: boolean;
  requiresConfirmation: boolean;
  pendingPrompt: string | null;
  suggestions: string[];
}

export interface MayaCommandContext {
  sessionId: string;
  userRole: MayaUserRole;
  lang: string;
  pageContext: string;
  artifacts: MayaTurnArtifacts;
  confirmedSensitive?: boolean;
  idempotencyKey?: string;
  setLastEntities: (entities: string[]) => void;
  setLastListItems: (kind: 'pantry' | 'cart' | 'recipe' | 'rescue', items: any[], offset?: number) => void;
  setLastRecipe: (recipe: any) => void;
  setPendingAction: (actionType: string, params: Record<string, any>, prompt: string, lang: string) => void;
}

export type ToolFailureClass =
  | 'validation'
  | 'permission'
  | 'timeout'
  | 'duplicate'
  | 'transient'
  | 'verification_failed'
  | 'execution_error';

export interface MayaCommandDescriptor {
  id: string;
  description: string;
  permission: MayaPermissionTier;
  requiredRole: MayaUserRole;
  requiresConfirmation?: boolean;
  requiredParams?: string[];
  timeoutMs?: number;
  idempotent?: boolean;
  validate?: (args: Record<string, any>) => string | null;
  execute: (args: Record<string, any>, ctx: MayaCommandContext) => Promise<any>;
}

const ALLOWED_ROUTES = new Set([
  '/kitchen',
  '/use-first',
  '/food-rescue',
  '/meal-planner',
  '/cart',
  '/price-intelligence',
  '/insights',
  '/settings',
  '/notifications',
  '/notifications/settings',
]);

function titleCase(str: string): string {
  return String(str || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function findBestMatch<T extends { name?: string; id?: number; brand?: string | null; category?: string | null }>(
  list: T[],
  query: string,
  id?: number | string
): T | undefined {
  if (id !== undefined && id !== null && Number(id) > 0) {
    const byId = list.find((i) => i.id === Number(id));
    if (byId) return byId;
  }
  const q = String(query || '').toLowerCase().trim();
  if (!q) return undefined;
  return (
    list.find((i) => (i.name || '').toLowerCase().trim() === q) ||
    list.find((i) => (i.name || '').toLowerCase().trim().startsWith(q)) ||
    list.find((i) => (i.name || '').toLowerCase().includes(q)) ||
    findMatchingPantryItems(list, q)[0]
  );
}

function hasUnsafePattern(val: string): boolean {
  const s = String(val || '');
  return /<script|javascript:|;\s*drop\s+table|\bunion\s+select\b/i.test(s);
}

function authorizeCommand(
  cmd: MayaCommandDescriptor,
  ctx: MayaCommandContext
): string | null {
  if (!ctx.sessionId || typeof ctx.sessionId !== 'string' || ctx.sessionId.trim().length === 0) {
    return 'Unauthorized session: valid session required.';
  }
  if (cmd.requiredRole === 'admin' && ctx.userRole !== 'admin') {
    return `Permission denied: action '${cmd.id}' requires admin privileges.`;
  }
  if (cmd.id.startsWith('confirm_') && !ctx.confirmedSensitive) {
    return `Permission denied: explicit user confirmation is required before executing '${cmd.id}'.`;
  }
  return null;
}

export const MAYA_COMMAND_REGISTRY: Record<string, MayaCommandDescriptor> = {
  get_pantry_inventory: {
    id: 'get_pantry_inventory',
    description: 'Search, filter, sort, or list active/consumed/discarded pantry items.',
    permission: 'read',
    requiredRole: 'member',
    validate: (args) => {
      if (args.search && (String(args.search).length > 120 || hasUnsafePattern(String(args.search)))) {
        return 'Invalid product search filter.';
      }
      return null;
    },
    execute: async (args, ctx) => {
      const statusParam = args.status === 'consumed' || args.status === 'discarded' ? args.status : 'active';
      const resolvedCat = args.category ? resolveCategorySynonym(String(args.category)) || String(args.category) : null;
      let items = inventoryService.getInventory(ctx.sessionId, resolvedCat, statusParam);

      if (args.search) {
        const searchStr = String(args.search).trim();
        const matched = findMatchingPantryItems(items, searchStr);
        if (matched.length > 0) {
          items = matched;
        } else {
          const catFromSearch = resolveCategorySynonym(searchStr);
          if (catFromSearch) {
            items = items.filter((i) => (i.category || '').toLowerCase() === catFromSearch.toLowerCase());
          } else {
            items = [];
          }
        }
      }

      if (args.sort === 'name') {
        items.sort((a, b) => a.name.localeCompare(b.name));
      } else if (args.sort === 'price' || args.sort === 'cost') {
        items.sort((a, b) => Number(b.cost || 0) - Number(a.cost || 0));
      } else if (args.sort === 'expiry') {
        items.sort((a, b) => (a.days_left ?? 9999) - (b.days_left ?? 9999));
      }

      const offset = Math.max(0, Number(args.offset || 0) || 0);
      const pageItems = items.slice(offset, offset + 5);

      ctx.setLastEntities(pageItems.map((i) => i.name));
      ctx.setLastListItems('pantry', items, offset + pageItems.length);

      ctx.artifacts.actionsExecuted.push(
        args.search
          ? `Searched Pantry for "${args.search}" (${items.length})`
          : args.category
          ? `Filtered ${args.category} (${items.length})`
          : `Checked Pantry (${items.length} items)`
      );

      if (args.apply_ui_filter && (ctx.pageContext === '/kitchen' || ctx.pageContext === '/')) {
        ctx.artifacts.uiActions.push({
          type: 'filter_kitchen',
          payload: {
            category: args.category || null,
            search: args.search || null,
            sort: args.sort || null,
            urgency: args.urgency || null,
          },
        });
      }

      if (pageItems.length > 0) {
        ctx.artifacts.richCard = {
          type: 'pantry',
          title: args.search
            ? `Search: "${args.search}" (${items.length})`
            : args.category
            ? `${args.category} Pantry (${items.length})`
            : `Active Pantry (${items.length})`,
          items: pageItems.map((i) => ({
            id: i.id,
            name: i.name,
            qty: `${i.quantity} ${i.unit}`,
            badge: i.badge_text,
            urgency: i.urgency,
            cost: i.cost,
          })),
        };
      }

      return {
        count: items.length,
        has_more: offset + pageItems.length < items.length,
        items: items.slice(offset, offset + 20).map((i) => ({
          id: i.id,
          name: i.name,
          category: i.category,
          quantity: i.quantity,
          unit: i.unit,
          expiry_date: i.expiry_date,
          days_left: i.days_left,
          status: i.status,
          cost: i.cost,
          current_value: i.current_value,
          store_name: i.store_name,
        })),
        catalog_matches:
          items.length === 0 && args.search && args.include_catalog !== false
            ? productLookupService.searchProducts(String(args.search), 4)
            : [],
      };
    },
  },

  batch_delete_expired_pantry: {
    id: 'batch_delete_expired_pantry',
    description:
      'Safely remove all expired products from the user pantry. Always previews count and requires explicit user confirmation before executing.',
    permission: 'sensitive',
    requiredRole: 'member',
    requiresConfirmation: true,
    execute: async (_args, ctx) => {
      const expired = inventoryService
        .getInventory(ctx.sessionId, null, 'active')
        .filter((i) => i.status === 'expired');
      if (expired.length === 0) {
        return { count: 0, message: 'No expired products found to delete.' };
      }

      const ids = expired.map((e) => e.id);
      const names = expired.map((e) => e.name);
      if (ctx.confirmedSensitive) {
        let deleted = 0;
        for (const id of ids) {
          if (inventoryService.deleteItem(ctx.sessionId, id)) deleted += 1;
        }
        ctx.artifacts.actionsExecuted.push(`Deleted ${deleted} Expired Product(s)`);
        ctx.artifacts.refreshUi = true;
        return { deleted_count: deleted, names };
      }

      const prompt =
        ctx.lang === 'ta'
          ? `காலாவதியான ${expired.length} பொருட்கள் (${names.slice(0, 5).join(', ')}) கண்டறியப்பட்டன. அனைத்தையும் நீக்கலாமா?`
          : `I found ${expired.length} expired product${expired.length > 1 ? 's' : ''} (${names.slice(0, 5).join(', ')}). Do you want me to delete all ${expired.length}?`;
      ctx.artifacts.requiresConfirmation = true;
      ctx.artifacts.pendingPrompt = prompt;
      ctx.setPendingAction('BATCH_DELETE_EXPIRED_CONFIRM', { ids, names }, prompt, ctx.lang);
      return { confirmation_required: true, count: expired.length, names, prompt };
    },
  },

  add_pantry_item: {
    id: 'add_pantry_item',
    description: 'Add a validated grocery item to the user kitchen pantry.',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['name'],
    validate: (args) => {
      const nm = String(args.name || '').trim();
      if (!nm || nm.length > 150 || hasUnsafePattern(nm)) {
        return 'Valid product name (1-150 chars) is required.';
      }
      if (args.quantity !== undefined) {
        const q = Number(args.quantity);
        if (Number.isNaN(q) || q <= 0 || q > 100000) {
          return 'Quantity must be greater than zero and within 100,000.';
        }
      }
      if (args.cost !== undefined) {
        const c = Number(args.cost);
        if (Number.isNaN(c) || c < 0 || c > 1000000) {
          return 'Price/cost must be between 0 and 1,000,000 INR.';
        }
      }
      return null;
    },
    execute: async (args, ctx) => {
      const itemName = titleCase(String(args.name));
      const qty = Number(args.quantity || 1) > 0 ? Number(args.quantity || 1) : 1;
      const unit = String(args.unit || 'pcs').slice(0, 20);
      const category = String(args.category || 'Pantry').slice(0, 40);
      const expDate =
        args.expiry_days_from_today !== undefined && args.expiry_days_from_today !== null
          ? todayDateStr(Math.round(Number(args.expiry_days_from_today)))
          : args.expiry_date || null;
      const costVal = Math.max(0, Number(args.cost || 0) || 0);

      const added = inventoryService.addItem({
        sessionId: ctx.sessionId,
        name: itemName,
        category,
        quantity: qty,
        unit,
        expiryDate: expDate,
        cost: costVal,
        storeName: args.store_name ? String(args.store_name).slice(0, 60) : null,
        expirySource: 'maya_voice',
      });

      ctx.artifacts.actionsExecuted.push(`Added ${qty} ${unit} ${itemName} to Pantry`);
      ctx.artifacts.refreshUi = true;
      ctx.setLastEntities([itemName]);
      ctx.setLastListItems('pantry', [added], 1);

      return {
        added: {
          id: added.id,
          name: added.name,
          quantity: added.quantity,
          unit: added.unit,
          category: added.category,
          cost: added.cost,
          expiry_date: added.expiry_date,
        },
      };
    },
  },

  update_pantry_item: {
    id: 'update_pantry_item',
    description: 'Update quantity, price/cost, category, or expiry date of an existing pantry item.',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['name'],
    validate: (args) => {
      if (!args.name || hasUnsafePattern(String(args.name))) {
        return 'Valid product name is required to update.';
      }
      if (args.quantity !== undefined) {
        const q = Number(args.quantity);
        if (Number.isNaN(q) || q <= 0 || q > 100000) return 'Quantity must be positive.';
      }
      if (args.cost !== undefined) {
        const c = Number(args.cost);
        if (Number.isNaN(c) || c < 0 || c > 1000000) return 'Price cannot be negative.';
      }
      return null;
    },
    execute: async (args, ctx) => {
      const items = inventoryService.getInventory(ctx.sessionId);
      const match = findBestMatch(items, String(args.name || ''), args.id);
      if (!match) return { error: `Item '${args.name}' not found in your active pantry.` };

      const patch: Record<string, any> = {};
      if (args.quantity !== undefined) patch.quantity = Number(args.quantity);
      if (args.unit !== undefined) {
        const u = String(args.unit).trim().slice(0, 20);
        patch.unit = u.toLowerCase() === 'l' ? 'L' : u;
      }
      if (args.cost !== undefined) patch.cost = Number(args.cost);
      if (args.category !== undefined) patch.category = String(args.category).slice(0, 40);
      if (args.expiry_days_from_today !== undefined) {
        patch.expiry_date = todayDateStr(Math.round(Number(args.expiry_days_from_today)));
      }
      if (Object.keys(patch).length === 0) {
        return { error: 'No updated fields were provided.' };
      }

      const updated = inventoryService.updateItem(ctx.sessionId, match.id, patch);
      if (!updated) return { error: `Failed to update ${match.name}.` };

      ctx.artifacts.actionsExecuted.push(`Updated ${match.name}`);
      ctx.artifacts.refreshUi = true;
      ctx.setLastEntities([match.name]);
      ctx.setLastListItems('pantry', [updated], 1);
      return { updated };
    },
  },

  consume_pantry_item: {
    id: 'consume_pantry_item',
    description: 'Mark a pantry item (or specific quantity) as consumed/cooked (counts toward Food Saved).',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['name'],
    validate: (args) => {
      if (args.quantity !== undefined && args.quantity !== null) {
        const q = Number(args.quantity);
        if (Number.isNaN(q) || q <= 0 || q > 100000) return 'Consumed quantity must be greater than zero.';
      }
      return null;
    },
    execute: async (args, ctx) => {
      const items = inventoryService.getInventory(ctx.sessionId);
      const match = findBestMatch(items, String(args.name || ''));
      if (!match) return { error: `Could not find '${args.name}' in your active pantry.` };
      if (match.status === 'expired') {
        return { error: `Safety alert: ${match.name} is expired (${match.expiry_date}). Please discard it safely instead of consuming it.` };
      }
      const consumeQty = args.quantity !== undefined && args.quantity !== null ? Number(args.quantity) : undefined;
      const res = inventoryService.consumeItem(ctx.sessionId, match.id, consumeQty);
      if (!res.success) return { error: res.error || `Could not mark ${match.name} as consumed.` };
      ctx.artifacts.actionsExecuted.push(
        res.fully_consumed
          ? `Saved Food: ${match.name}`
          : `Consumed ${res.consumed_quantity} ${match.unit} ${match.name} (${res.remaining_quantity} left)`
      );
      ctx.artifacts.refreshUi = true;
      return {
        consumed: true,
        item_name: match.name,
        fully_consumed: res.fully_consumed,
        consumed_quantity: res.consumed_quantity,
        remaining_quantity: res.remaining_quantity,
        unit: match.unit,
      };
    },
  },

  discard_pantry_item: {
    id: 'discard_pantry_item',
    description: 'Mark a spoiled or expired pantry item as discarded and log it in food waste.',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['name'],
    execute: async (args, ctx) => {
      const items = inventoryService.getInventory(ctx.sessionId);
      const match = findBestMatch(items, String(args.name || ''));
      if (!match) return { error: `Could not find '${args.name}' in your active pantry.` };
      const ok = inventoryService.markItemDiscarded(
        ctx.sessionId,
        match.id,
        String(args.reason || 'expired'),
        match.cost || 0
      );
      if (!ok) return { error: `Could not discard ${match.name}.` };
      ctx.artifacts.actionsExecuted.push(`Logged Waste: ${match.name}`);
      ctx.artifacts.refreshUi = true;
      return {
        discarded: true,
        item_name: match.name,
        discarded_quantity: match.quantity,
        unit: match.unit,
        waste_cost: Number(match.cost || 0),
      };
    },
  },

  request_delete_pantry_item: {
    id: 'request_delete_pantry_item',
    description: 'Request explicit confirmation before permanently deleting a pantry product.',
    permission: 'sensitive',
    requiredRole: 'member',
    requiresConfirmation: true,
    requiredParams: ['name'],
    execute: async (args, ctx) => {
      const items = inventoryService.getInventory(ctx.sessionId);
      const match = findBestMatch(items, String(args.name || ''), args.id);
      if (!match) return { error: `Could not find '${args.name}' in your active pantry.` };
      const prompt =
        ctx.lang === 'ta'
          ? `உங்கள் சமையலறையிலிருந்து ${match.name}-ஐ நிரந்தரமாக நீக்கவா?`
          : `Are you sure you want to permanently delete ${match.name} from your pantry?`;
      ctx.setPendingAction('INVENTORY_DELETE', { id: match.id, name: match.name }, prompt, ctx.lang);
      ctx.artifacts.requiresConfirmation = true;
      ctx.artifacts.pendingPrompt = prompt;
      return { requires_confirmation: true, prompt };
    },
  },

  get_expiring_and_use_first: {
    id: 'get_expiring_and_use_first',
    description: 'Query products expiring today, tomorrow, this week, expired items, alerts, or reminder history.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      const scope = String(args.scope || 'all').toLowerCase();
      const uf = inventoryService.getUseFirstItems(ctx.sessionId);
      const allActive = inventoryService.getInventory(ctx.sessionId, null, 'active');
      const todayItems = allActive.filter((i) => i.days_left === 0);
      const tomorrowItems = allActive.filter((i) => i.days_left === 1);
      const weekItems = allActive.filter(
        (i) => i.days_left !== null && i.days_left !== undefined && i.days_left >= 0 && i.days_left <= 7
      );
      const alerts = inventoryService.getActiveExpiryAlerts(ctx.sessionId);
      const reminders = store.reminders.filter((r) => r.session_id === ctx.sessionId);

      let chosen: any[] = [];
      let title = 'Use First Alerts';
      if (scope === 'today') {
        chosen = todayItems;
        title = `Expiring Today (${todayItems.length})`;
      } else if (scope === 'tomorrow') {
        chosen = tomorrowItems;
        title = `Expiring Tomorrow (${tomorrowItems.length})`;
      } else if (scope === 'week') {
        chosen = weekItems;
        title = `Expiring This Week (${weekItems.length})`;
      } else if (scope === 'expired') {
        chosen = uf.expired;
        title = `Expired Items (${uf.expired.length})`;
      } else if (scope === 'alerts' || scope === 'history') {
        chosen = [...uf.urgent, ...uf.expired];
        title = `Expiry Alerts (${alerts.length})`;
      } else if (scope === 'use_first') {
        chosen = uf.urgent.length > 0 ? uf.urgent : uf.upcoming.slice(0, 5);
        title = uf.urgent.length > 0 ? `Use First Priority (${uf.urgent.length})` : `Next Best Pantry Items (${chosen.length})`;
      } else {
        chosen = [...uf.urgent, ...uf.expired];
        title = `Use First Alerts (${chosen.length})`;
      }

      ctx.setLastEntities(chosen.slice(0, 5).map((i) => i.name));
      ctx.setLastListItems('pantry', chosen, Math.min(5, chosen.length));
      ctx.artifacts.actionsExecuted.push(`Scanned Expiry (${chosen.length} matched)`);

      if (chosen.length > 0) {
        ctx.artifacts.richCard = {
          type: 'pantry',
          title,
          items: chosen.slice(0, 5).map((i: any) => ({
            id: i.id,
            name: i.name,
            qty: `${i.quantity} ${i.unit}`,
            badge: i.badge_text,
            urgency: i.urgency,
          })),
        };
        ctx.artifacts.suggestions = [
          `Rescue recipe for ${chosen[0].name}`,
          'Open Use First page',
        ];
      }

      return {
        scope,
        expiry_warning_days: uf.expiry_warning_days,
        today: todayItems.map((i) => ({ name: i.name, days_left: i.days_left, expiry_date: i.expiry_date })),
        tomorrow: tomorrowItems.map((i) => ({ name: i.name, days_left: i.days_left, expiry_date: i.expiry_date })),
        this_week: weekItems.map((i) => ({ name: i.name, days_left: i.days_left, expiry_date: i.expiry_date })),
        urgent: uf.urgent.map((i: any) => ({
          name: i.name,
          quantity: i.quantity,
          unit: i.unit,
          days_left: i.days_left,
          expiry_date: i.expiry_date,
          status: i.status,
          recommended_usage: i.recommended_usage,
          suggested_recipes: i.suggested_recipes,
        })),
        expired: uf.expired.map((i: any) => ({ name: i.name, days_left: i.days_left, expiry_date: i.expiry_date })),
        alerts_count: alerts.length,
        reminders_count: reminders.length,
        chosen_count: chosen.length,
        chosen_names: chosen.slice(0, 12).map((i) => i.name),
        chosen_details: chosen.slice(0, 6).map((i) => ({
          name: i.name,
          quantity: i.quantity,
          unit: i.unit,
          badge: i.badge_text,
          recommended_usage: i.recommended_usage,
        })),
      };
    },
  },

  get_rescue_surplus: {
    id: 'get_rescue_surplus',
    description: 'Identify surplus, non-expired pantry items suitable for Food Rescue or sharing/donation.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (_args, ctx) => {
      const surplus = recipeService.getSurplusFoodForRescue(ctx.sessionId);
      const suitable = surplus.suitable_items;
      ctx.setLastEntities(suitable.slice(0, 5).map((i) => i.name));
      ctx.setLastListItems('rescue', suitable, Math.min(5, suitable.length));
      ctx.artifacts.actionsExecuted.push(`Checked Food Rescue Surplus (${suitable.length} safe items)`);

      if (suitable.length > 0) {
        ctx.artifacts.richCard = {
          type: 'pantry',
          title: `Food Suitable for Rescue (${suitable.length})`,
          items: suitable.slice(0, 5).map((i: any) => ({
            id: i.id,
            name: i.name,
            qty: `${i.quantity} ${i.unit}`,
            badge: i.rescue_channel,
            urgency: i.days_left === 0 ? 'danger' : 'warning',
          })),
        };
        ctx.artifacts.suggestions = [`Mark ${suitable[0].name} as rescued`, 'Open Food Rescue'];
      }
      return surplus;
    },
  },

  mark_food_rescued: {
    id: 'mark_food_rescued',
    description: 'Mark a safe, non-expired pantry product (or quantity) as rescued/donated and update inventory.',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['name'],
    validate: (args) => {
      if (args.quantity !== undefined && args.quantity !== null) {
        const q = Number(args.quantity);
        if (Number.isNaN(q) || q <= 0 || q > 100000) return 'Rescue quantity must be greater than zero.';
      }
      return null;
    },
    execute: async (args, ctx) => {
      const items = inventoryService.getInventory(ctx.sessionId);
      const match = findBestMatch(items, String(args.name || ''), args.id);
      if (!match) return { error: `Could not find '${args.name}' in your active pantry.` };

      const rescueQty = args.quantity !== undefined && args.quantity !== null ? Number(args.quantity) : undefined;
      const rTypeRaw = String(args.rescue_type || 'donated').toLowerCase();
      const rescueType =
        rTypeRaw === 'shared' || rTypeRaw === 'cooked' || rTypeRaw === 'preserved' ? rTypeRaw : 'donated';
      const result = inventoryService.rescueItem(ctx.sessionId, match.id, rescueQty, rescueType);
      if (!result.success) return { error: result.error };

      ctx.artifacts.actionsExecuted.push(`Rescued ${result.rescued_quantity} ${match.unit} ${match.name} (${rescueType})`);
      ctx.artifacts.refreshUi = true;
      ctx.setLastEntities([match.name]);
      return {
        rescued: true,
        item_name: match.name,
        rescued_quantity: result.rescued_quantity,
        remaining_quantity: result.remaining_quantity,
        rescue_type: rescueType,
        unit: match.unit,
      };
    },
  },

  get_recipes_or_rescue: {
    id: 'get_recipes_or_rescue',
    description: 'Search rescue recipes or generate custom zero-waste rescue recipes from safe available pantry ingredients.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      let focusId: number | null = null;
      if (args.focus_ingredient) {
        const q = String(args.focus_ingredient).toLowerCase();
        const match = inventoryService.getInventory(ctx.sessionId).find((i) => i.name.toLowerCase().includes(q));
        if (match) focusId = match.id;
      }

      if (args.generate_custom || focusId !== null) {
        const rescue = await recipeService.generatePantryRescueRecipe(ctx.sessionId, focusId);
        ctx.setLastRecipe(rescue);
        ctx.setLastListItems('rescue', [rescue], 1);
        ctx.artifacts.actionsExecuted.push(`Generated Rescue Recipe: ${rescue.title}`);
        ctx.artifacts.richCard = {
          type: 'recipe',
          title: rescue.title,
          cook_time: rescue.cooking_time_minutes,
          difficulty: rescue.difficulty,
          description: rescue.description,
          ingredients: (rescue.ingredients || []).slice(0, 5).map((ing: any) => ing.name || String(ing)),
          missing_items: [],
        };
        ctx.artifacts.suggestions = ['Open Food Rescue', 'Set a cooking timer'];
        return { generated_recipe: rescue };
      }

      let matched = recipeService.matchRecipesForUser(ctx.sessionId).filter((r) => (r.matched_count || 0) > 0);
      if (args.query) {
        const q = String(args.query).toLowerCase().trim();
        const filtered = matched.filter(
          (r) =>
            (r.title || '').toLowerCase().includes(q) ||
            (r.description || '').toLowerCase().includes(q) ||
            (r.available_items || []).some((a: string) => a.toLowerCase().includes(q))
        );
        if (filtered.length > 0) matched = filtered;
      }

      if (matched.length > 0) {
        const top = matched[0];
        ctx.setLastRecipe(top);
        ctx.setLastListItems('recipe', matched, Math.min(3, matched.length));
        ctx.artifacts.actionsExecuted.push(`Matched ${matched.length} Recipes from Pantry`);
        ctx.artifacts.richCard = {
          type: 'recipe',
          title: top.title || top.name,
          cook_time: top.cooking_time_minutes || top.cook_time || 20,
          difficulty: top.difficulty || 'Easy',
          match_pct: top.match_percentage,
          description: top.description,
          ingredients: (top.available_items || []).slice(0, 5),
          missing_items: (top.missing_items || []).slice(0, 4),
        };
        if (top.missing_items?.length > 0) {
          ctx.artifacts.suggestions = ['Add missing ingredients to cart', 'Generate custom rescue recipe'];
        }
        return {
          count: matched.length,
          top_recipes: matched.slice(0, 3).map((r) => ({
            title: r.title,
            cook_time: r.cooking_time_minutes,
            match_percentage: r.match_percentage,
            is_fully_cookable: r.is_fully_cookable,
            uses_expiring_items: r.uses_expiring_items,
            available_items: r.available_items,
            missing_items: r.missing_items,
          })),
        };
      }

      const activeSafe = inventoryService.getInventory(ctx.sessionId).filter((i) => i.status !== 'expired');
      if (activeSafe.length === 0) {
        return { count: 0, top_recipes: [], error: 'No safe non-expired pantry ingredients found to cook with.' };
      }

      const rescue = await recipeService.generatePantryRescueRecipe(ctx.sessionId);
      ctx.setLastRecipe(rescue);
      ctx.artifacts.actionsExecuted.push(`Generated Recipe: ${rescue.title}`);
      return { generated_recipe: rescue };
    },
  },

  get_meal_plan: {
    id: 'get_meal_plan',
    description: 'View or generate the 7-day weekly meal plan.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      const plan = args.generate
        ? await mealPlanService.generateWeeklyPlan(ctx.sessionId, { focus: args.focus || 'balanced' })
        : mealPlanService.getMealPlan(ctx.sessionId);
      ctx.artifacts.actionsExecuted.push(args.generate ? 'Generated Weekly Meal Plan' : 'Checked Meal Plan');
      const todayIdx = (new Date().getDay() + 6) % 7;
      const todayPlan = plan.days[todayIdx] || plan.days[0];
      return {
        focus: plan.focus,
        today: todayPlan,
        pantry_items_rescued: plan.pantry_items_rescued,
      };
    },
  },

  get_food_waste_analytics: {
    id: 'get_food_waste_analytics',
    description: 'Retrieve food waste records, financial waste loss, category breakdown, and efficiency analytics.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (_args, ctx) => {
      const insights = insightsService.getInsights(ctx.sessionId, 'all');
      const wasteRows = store.foodWaste
        .filter((w) => w.session_id === ctx.sessionId)
        .sort((a, b) => b.id - a.id);

      ctx.artifacts.actionsExecuted.push('Analyzed Food Waste Records');
      ctx.artifacts.richCard = {
        type: 'insights',
        title: 'Food Waste & Efficiency Analytics',
        pantry_value: insights.kpis.total_pantry_value,
        freshness_score: insights.kpis.freshness_score,
        monthly_spending: insights.cart_budget?.summary?.total_cost || 0,
        food_saved_count: insights.kpis.food_saved_count,
        waste_cost: insights.kpis.waste_cost,
      };

      return {
        waste_count: insights.kpis.waste_count,
        waste_cost: insights.kpis.waste_cost,
        food_saved_count: insights.kpis.food_saved_count,
        food_saved_cost: insights.kpis.food_saved_cost,
        efficiency_pct: insights.kpis.efficiency_pct,
        by_category: insights.waste_intelligence.by_category,
        recent_waste: wasteRows.slice(0, 6),
      };
    },
  },

  get_smart_cart: {
    id: 'get_smart_cart',
    description: 'Get shopping list / Smart Cart items, completed count, and budget summary.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (_args, ctx) => {
      const items = getCartItems(ctx.sessionId);
      const budget = replenishmentService.getBudgetSummary(ctx.sessionId);
      ctx.setLastListItems('cart', items, Math.min(5, items.length));
      ctx.artifacts.actionsExecuted.push(`Checked Smart Cart (${items.length} items)`);
      ctx.artifacts.richCard = {
        type: 'cart',
        title: `Smart Cart • ₹${Number(budget.total_cost || 0).toFixed(0)}`,
        status: budget.status_message,
        is_over_budget: budget.is_over_budget,
        items: items.slice(0, 6).map((i) => ({
          id: i.id,
          name: i.name,
          qty: `${i.quantity} ${i.unit}`,
          price: i.estimated_price > 0 ? `₹${i.item_total}` : 'Est.',
          status: i.is_checked ? 'Completed' : 'Pending',
        })),
      };
      return { items_count: items.length, items: items.slice(0, 15), budget };
    },
  },

  get_shopping_recommendations: {
    id: 'get_shopping_recommendations',
    description: 'Suggest products to buy based on low-stock inventory, expiring replacements, and current shopping cart.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (_args, ctx) => {
      const lowStock = replenishmentService.getLowStockSuggestions(ctx.sessionId);
      const expiring = inventoryService.getUseFirstItems(ctx.sessionId).urgent;
      const cartItems = getCartItems(ctx.sessionId).filter((c) => c.is_checked === 0);
      const budget = replenishmentService.getBudgetSummary(ctx.sessionId);

      const combinedMap = new Map<string, any>();
      for (const ls of lowStock) {
        combinedMap.set(ls.name.toLowerCase(), {
          name: ls.name,
          qty: `${ls.recommended_quantity} ${ls.unit}`,
          reason: ls.reason,
          already_in_cart: ls.already_in_cart,
        });
      }
      for (const ex of expiring) {
        const key = ex.name.toLowerCase();
        if (!combinedMap.has(key)) {
          combinedMap.set(key, {
            name: ex.name,
            qty: `${ex.quantity} ${ex.unit}`,
            reason: `Expiring (${ex.badge_text})`,
            already_in_cart: Boolean(ex.in_cart),
          });
        }
      }

      const recommended = [...combinedMap.values()];
      ctx.artifacts.actionsExecuted.push(`Analyzed Buy Recommendations (${recommended.length})`);
      if (recommended.length > 0) {
        ctx.artifacts.richCard = {
          type: 'cart',
          title: `Suggested Products to Buy (${recommended.length})`,
          status: budget.status_message,
          items: recommended.slice(0, 6).map((r) => ({
            name: r.name,
            qty: r.qty,
            price: r.already_in_cart ? 'In Cart' : 'Recommended',
            status: r.reason,
          })),
        };
      }
      return {
        recommended_count: recommended.length,
        recommendations: recommended,
        pending_cart_count: cartItems.length,
        budget,
      };
    },
  },

  add_to_cart: {
    id: 'add_to_cart',
    description: 'Add one or more items to the Smart Replenishment Cart.',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['items'],
    validate: (args) => {
      if (!Array.isArray(args.items) || args.items.length === 0) {
        return 'At least one item is required to add to shopping list.';
      }
      for (const it of args.items) {
        const nm = String(it?.name || '').trim();
        if (!nm || nm.length > 150 || hasUnsafePattern(nm)) {
          return 'Invalid shopping list item name.';
        }
        if (/^(?:ingredients?|items?|products?|something|stuff|things?)$/i.test(nm)) {
          return 'Please specify the exact ingredient or product name to add to your shopping list.';
        }
      }
      return null;
    },
    execute: async (args, ctx) => {
      const added: any[] = [];
      const warnings: string[] = [];
      for (const it of args.items) {
        const nm = titleCase(String(it.name));
        const awareness = replenishmentService.checkPantryAwareness(ctx.sessionId, nm);
        if (awareness.has_usable_stock && awareness.warning_message) {
          warnings.push(awareness.warning_message);
        }
        const row = addCartItem({
          sessionId: ctx.sessionId,
          name: nm,
          quantity: Math.max(0.1, Number(it.quantity || 1) || 1),
          unit: String(it.unit || 'pcs').slice(0, 20),
        });
        added.push(row);
      }
      if (added.length > 0) {
        ctx.artifacts.actionsExecuted.push(`Added ${added.map((a) => a.name).join(', ')} to Cart`);
        ctx.artifacts.refreshUi = true;
      }
      const budget = replenishmentService.getBudgetSummary(ctx.sessionId);
      return { added_count: added.length, added, pantry_warnings: warnings, budget };
    },
  },

  mark_cart_item_completed: {
    id: 'mark_cart_item_completed',
    description: 'Mark a shopping list item as completed (checked) or pending.',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['name'],
    execute: async (args, ctx) => {
      const items = getCartItems(ctx.sessionId);
      const match = findBestMatch(items, String(args.name || ''));
      if (!match) return { error: `'${args.name}' was not found in your shopping list.` };
      const checkedVal = args.completed === false ? 0 : 1;
      const updated = updateCartItem(ctx.sessionId, match.id, { is_checked: checkedVal });
      if (!updated) return { error: `Failed to update ${match.name}.` };
      ctx.artifacts.actionsExecuted.push(
        `${checkedVal ? 'Completed' : 'Reopened'} ${match.name} in Cart`
      );
      ctx.artifacts.refreshUi = true;
      return { updated };
    },
  },

  clear_completed_cart_items: {
    id: 'clear_completed_cart_items',
    description: 'Request confirmation to remove all completed/checked items from the shopping list.',
    permission: 'sensitive',
    requiredRole: 'member',
    requiresConfirmation: true,
    execute: async (_args, ctx) => {
      const completed = getCartItems(ctx.sessionId).filter((i) => i.is_checked === 1);
      if (completed.length === 0) {
        return { empty: true, message: 'There are no completed items in your shopping list.' };
      }
      const prompt =
        ctx.lang === 'ta'
          ? `முடிக்கப்பட்ட ${completed.length} பொருட்களை கார்ட்டிலிருந்து நீக்கவா?`
          : `Clear ${completed.length} completed item${completed.length > 1 ? 's' : ''} from your shopping list?`;
      ctx.setPendingAction('CART_CLEAR_COMPLETED', { count: completed.length }, prompt, ctx.lang);
      ctx.artifacts.requiresConfirmation = true;
      ctx.artifacts.pendingPrompt = prompt;
      return { requires_confirmation: true, prompt, completed_count: completed.length };
    },
  },

  remove_from_cart: {
    id: 'remove_from_cart',
    description: 'Remove a specific item from the shopping cart.',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['name'],
    execute: async (args, ctx) => {
      const items = getCartItems(ctx.sessionId);
      const match = findBestMatch(items, String(args.name || ''));
      if (!match) return { error: `'${args.name}' is not in your shopping list.` };
      removeCartItem(ctx.sessionId, match.id, true);
      ctx.artifacts.actionsExecuted.push(`Removed ${match.name} from Cart`);
      ctx.artifacts.refreshUi = true;
      return { removed: true, item_name: match.name };
    },
  },

  request_clear_cart: {
    id: 'request_clear_cart',
    description: 'Request explicit confirmation before emptying the entire shopping cart.',
    permission: 'sensitive',
    requiredRole: 'member',
    requiresConfirmation: true,
    execute: async (_args, ctx) => {
      const prompt =
        ctx.lang === 'ta'
          ? 'உங்கள் முழு ஷாப்பிங் கார்ட்டையும் காலி செய்யவா?'
          : 'Are you sure you want to clear your entire shopping list?';
      ctx.setPendingAction('CART_CLEAR', {}, prompt, ctx.lang);
      ctx.artifacts.requiresConfirmation = true;
      ctx.artifacts.pendingPrompt = prompt;
      return { requires_confirmation: true, prompt };
    },
  },

  set_cart_budget: {
    id: 'set_cart_budget',
    description: 'Set or update monthly grocery budget limit in INR.',
    permission: 'write',
    requiredRole: 'member',
    validate: (args) => {
      const n = Number(args.budget_limit);
      if (Number.isNaN(n) || n < 0 || n > 1000000) {
        return 'Budget limit must be between 0 and 1,000,000 INR.';
      }
      return null;
    },
    execute: async (args, ctx) => {
      const limit = Math.max(0, Number(args.budget_limit || 0));
      const updated = store.updateCartSettings(ctx.sessionId, { budget_limit: limit });
      const budget = replenishmentService.getBudgetSummary(ctx.sessionId);
      ctx.artifacts.actionsExecuted.push(`Set Budget to ₹${limit}`);
      ctx.artifacts.refreshUi = true;
      return { settings: updated, budget };
    },
  },

  check_product_health: {
    id: 'check_product_health',
    description: 'Run 18-group food safety, nutrition, and allergy check on a packaged product.',
    permission: 'read',
    requiredRole: 'member',
    requiredParams: ['product_name'],
    execute: async (args, ctx) => {
      const productName = String(args.product_name || '').trim();
      if (!productName) return { error: 'Product name is required.' };
      const info = await productLookupService.fetchIngredients(productName);
      const profile = store.getOrCreateHealthProfile(ctx.sessionId);
      const healthCheck = productLookupService.checkHealthProfile(
        info.classification || {},
        profile,
        info.nutrition || {}
      );
      const userMatch = checkUserMatch(info.verdict || {}, profile);
      ctx.artifacts.actionsExecuted.push(`Health Check: ${info.product_name}`);
      ctx.artifacts.richCard = {
        type: 'health',
        product_name: info.product_name,
        nutrition: info.nutrition,
        banner: userMatch.banner,
        user_in_avoid: userMatch.user_in_avoid,
        user_in_limit: userMatch.user_in_limit,
        avoid_count: (info.verdict?.avoid_for || []).length,
        limit_count: (info.verdict?.limit_for || []).length,
        safe_count: (info.verdict?.safe_for || []).length,
        allergy_alerts: healthCheck.allergy_alerts,
        condition_alerts: healthCheck.condition_alerts,
      };
      ctx.artifacts.suggestions = [`Add ${info.product_name} to pantry`, `Add ${info.product_name} to cart`];
      return {
        product_name: info.product_name,
        nutrition: info.nutrition,
        user_match: userMatch,
        health_check: healthCheck,
        avoid_groups: (info.verdict?.avoid_for || []).slice(0, 5).map((g: any) => `${g.group}: ${g.reason}`),
        limit_groups: (info.verdict?.limit_for || []).slice(0, 4).map((g: any) => `${g.group}: ${g.reason}`),
      };
    },
  },

  get_price_and_insights: {
    id: 'get_price_and_insights',
    description: 'Get pantry value, grocery spending, inflation alerts, insights, or a product purchase price history.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      const insights = insightsService.getInsights(ctx.sessionId);
      const priceSummary = priceService.getPriceIntelligenceSummary(ctx.sessionId);
      let productHistory = null;
      if (args.product_name) {
        productHistory = priceService.getProductPriceHistory(ctx.sessionId, String(args.product_name));
      }
      ctx.artifacts.actionsExecuted.push('Analyzed Kitchen Insights & Prices');
      ctx.artifacts.richCard = {
        type: 'insights',
        title: 'Kitchen Intelligence',
        pantry_value: insights.kpis.total_pantry_value,
        freshness_score: insights.kpis.freshness_score,
        monthly_spending: priceSummary.spending.current_month_spending,
        food_saved_count: insights.kpis.food_saved_count,
        waste_cost: insights.kpis.waste_cost,
      };
      return {
        kpis: insights.kpis,
        spending: priceSummary.spending,
        rising_products: priceSummary.rising_products.slice(0, 3),
        product_history: productHistory,
      };
    },
  },

  navigate_or_set_timer: {
    id: 'navigate_or_set_timer',
    description: 'Navigate to an existing Kitchen Mate route, go back, scroll, or start a live cooking timer.',
    permission: 'ui_control',
    requiredRole: 'member',
    validate: (args) => {
      if (args.page) {
        const cleanPage = String(args.page).trim().split('#')[0];
        if (!ALLOWED_ROUTES.has(cleanPage)) {
          return `Navigation target '${args.page}' is not an authorized Kitchen Mate route.`;
        }
      }
      if (args.timer_minutes !== undefined) {
        const mins = Number(args.timer_minutes);
        if (Number.isNaN(mins) || mins <= 0 || mins > 240) {
          return 'Timer duration must be between 1 second and 240 minutes.';
        }
      }
      return null;
    },
    execute: async (args, ctx) => {
      const out: Record<string, any> = {};
      if (args.page) {
        const p = String(args.page).trim();
        const label = String(args.label || p).trim();
        ctx.artifacts.navigateTo = p;
        ctx.artifacts.uiActions.push({ type: 'NAVIGATE_PAGE', payload: { path: p, route: p, label } });
        ctx.artifacts.actionsExecuted.push(`Opening ${label}`);
        out.action = 'NAVIGATE_PAGE';
        out.navigating_to = p;
      }
      if (args.ui_action && ['go_back', 'scroll_down', 'scroll_up'].includes(String(args.ui_action))) {
        const act = String(args.ui_action);
        ctx.artifacts.uiActions.push({ type: act });
        ctx.artifacts.actionsExecuted.push(
          act === 'go_back' ? 'Navigating Back' : act === 'scroll_down' ? 'Scrolling Down' : 'Scrolling Up'
        );
        out.ui_action = act;
      }
      if (args.timer_minutes && Number(args.timer_minutes) > 0) {
        const secs = Math.max(5, Math.round(Number(args.timer_minutes) * 60));
        const label = String(args.timer_label || 'Kitchen Timer').trim().slice(0, 60);
        ctx.artifacts.timer = { label, seconds: secs };
        ctx.artifacts.actionsExecuted.push(`Timer: ${label} (${args.timer_minutes}m)`);
        out.timer_started = { label, seconds: secs };
      }
      return out;
    },
  },

  app_control: {
    id: 'app_control',
    description: 'Control Kitchen Mate theme (dark/light/sunset), notifications, help, language, UI filters/sorting, and Maya speech/window controls.',
    permission: 'ui_control',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      const action = String(args.action || '').trim();
      const out: Record<string, any> = { action };

      if (action === 'set_theme') {
        const theme = ['dark', 'light', 'sunset'].includes(String(args.theme)) ? String(args.theme) : 'dark';
        const user = store.ensureUserSession(ctx.sessionId);
        user.theme = theme;
        ctx.artifacts.uiActions.push({ type: 'set_theme', payload: { theme } });
        ctx.artifacts.actionsExecuted.push(`Switched to ${theme} mode`);
        out.theme = theme;
      } else if (action === 'set_preference') {
        const user = store.ensureUserSession(ctx.sessionId);
        if (args.diet_mode && ['all', 'vegetarian', 'vegan', 'eggetarian'].includes(String(args.diet_mode))) {
          user.diet_mode = String(args.diet_mode);
          const hp = store.getOrCreateHealthProfile(ctx.sessionId);
          hp.diet = user.diet_mode === 'all' ? 'non-veg' : user.diet_mode;
          ctx.artifacts.actionsExecuted.push(`Updated diet mode to ${user.diet_mode}`);
        }
        if (args.language && ['en', 'ta'].includes(String(args.language))) {
          user.language = String(args.language);
          ctx.artifacts.uiActions.push({ type: 'set_language', payload: { language: user.language } });
          ctx.artifacts.actionsExecuted.push(`Changed language to ${user.language === 'ta' ? 'Tamil' : 'English'}`);
        }
        ctx.artifacts.refreshUi = true;
      } else if (action === 'show_notifications') {
        const alerts = inventoryService.getActiveExpiryAlerts(ctx.sessionId);
        ctx.artifacts.uiActions.push({ type: 'show_notifications', payload: { alerts } });
        ctx.artifacts.actionsExecuted.push(`Checked Notifications (${alerts.length} alerts)`);
        if (alerts.length > 0) {
          ctx.artifacts.richCard = {
            type: 'pantry',
            title: `Kitchen Alerts (${alerts.length})`,
            items: alerts.slice(0, 5).map((a: any) => ({
              name: a.item_name,
              qty: '',
              badge: a.status === 'expired' ? 'Expired' : a.status === 'today' ? 'Expires Today!' : `${a.days_left}d left`,
              urgency: a.type === 'danger' ? 'danger' : 'warning',
            })),
          };
        }
        out.alerts = alerts;
      } else if (action === 'open_help') {
        ctx.artifacts.actionsExecuted.push('Opened Maya Help Guide');
        ctx.artifacts.richCard = {
          type: 'help',
          title: 'Maya AI 3.0 Voice Commands',
          items: [
            { name: 'Navigation', qty: '', badge: 'Go to cart, recipes, insights, settings, back, scroll down' },
            { name: 'Pantry', qty: '', badge: 'Add 2L milk, search rice, update qty, filter dairy, delete item' },
            { name: 'Expiry', qty: '', badge: 'Expiring today, tomorrow, this week, expired alerts' },
            { name: 'Cart & Waste', qty: '', badge: 'Add to cart, mark completed, clear completed, waste stats' },
            { name: 'App Control', qty: '', badge: 'Dark mode, light mode, stop speaking, repeat, close Maya' },
          ],
        };
      } else if (
        ['close_maya', 'stop_speaking', 'stop_listening', 'stop_maya', 'repeat_last'].includes(action)
      ) {
        ctx.artifacts.uiActions.push({ type: action });
        ctx.artifacts.actionsExecuted.push(`Maya Control: ${action.replace('_', ' ')}`);
      }
      return out;
    },
  },

  update_health_profile: {
    id: 'update_health_profile',
    description: 'Read or update user allergies, diet mode, and daily calorie/protein targets in profile & settings.',
    permission: 'write',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      const user = store.ensureUserSession(ctx.sessionId);
      const profile = store.getOrCreateHealthProfile(ctx.sessionId);
      const act = String(args.action || 'get').toLowerCase();

      if (act === 'add_allergy' && args.allergy) {
        const alg = titleCase(String(args.allergy).trim());
        if (alg && !profile.allergies.some((a) => a.toLowerCase() === alg.toLowerCase())) {
          profile.allergies.push(alg);
          user.allergies = [...profile.allergies];
          profile.updated_at = nowTimestamp();
        }
        ctx.artifacts.actionsExecuted.push(`Added Allergy: ${alg}`);
        ctx.artifacts.refreshUi = true;
        eventManager.broadcastToSession(ctx.sessionId, 'settings.updated', user);
      } else if (act === 'set_diet' && args.diet) {
        const d = String(args.diet).toLowerCase().trim();
        user.diet_mode = d === 'non-veg' ? 'all' : d;
        profile.diet = d === 'all' ? 'non-veg' : d;
        profile.updated_at = nowTimestamp();
        ctx.artifacts.actionsExecuted.push(`Updated Diet: ${profile.diet}`);
        ctx.artifacts.refreshUi = true;
        eventManager.broadcastToSession(ctx.sessionId, 'settings.updated', user);
      } else if (act === 'set_targets') {
        if (args.calories) {
          const c = Math.max(1000, Math.min(5000, Math.round(Number(args.calories))));
          user.daily_calorie_target = c;
          ctx.artifacts.actionsExecuted.push(`Set Calories Target: ${c}`);
        }
        if (args.protein) {
          const p = Math.max(20, Math.min(300, Math.round(Number(args.protein))));
          user.daily_protein_target = p;
          ctx.artifacts.actionsExecuted.push(`Set Protein Target: ${p}g`);
        }
        ctx.artifacts.refreshUi = true;
        eventManager.broadcastToSession(ctx.sessionId, 'settings.updated', user);
      } else {
        ctx.artifacts.actionsExecuted.push('Checked Health Profile');
      }

      return {
        diet: profile.diet || user.diet_mode,
        allergies: profile.allergies,
        conditions: profile.conditions,
        daily_calorie_target: user.daily_calorie_target || 2000,
        daily_protein_target: user.daily_protein_target || 65,
      };
    },
  },

  cart_checkout_or_undo: {
    id: 'cart_checkout_or_undo',
    description: 'Move purchased shopping cart items into kitchen pantry or undo last cart removal.',
    permission: 'write',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      if (args.action === 'undo') {
        const res = applyCartUndo(ctx.sessionId);
        if (res.success) {
          ctx.artifacts.actionsExecuted.push('Undid Last Cart Action');
          ctx.artifacts.refreshUi = true;
        }
        return res;
      }

      const allCart = getCartItems(ctx.sessionId);
      const checked = allCart.filter((c) => c.is_checked === 1);
      const toMove = checked.length > 0 ? checked : allCart;
      if (toMove.length === 0) {
        return { error: 'Your shopping cart has no items to move to pantry.' };
      }
      const moved: string[] = [];
      for (const item of toMove) {
        inventoryService.addItem({
          sessionId: ctx.sessionId,
          name: item.name,
          category: item.category || 'Pantry',
          quantity: item.quantity || 1,
          unit: item.unit || 'pcs',
          cost: item.estimated_price ? Number(item.estimated_price) * Number(item.quantity || 1) : 0,
          expirySource: 'cart_checkout',
        });
        removeCartItem(ctx.sessionId, item.id, false);
        moved.push(item.name);
      }
      ctx.artifacts.actionsExecuted.push(`Restocked ${moved.length} Cart Items to Pantry`);
      ctx.artifacts.refreshUi = true;
      return { moved_count: moved.length, moved };
    },
  },

  get_scanned_products_summary: {
    id: 'get_scanned_products_summary',
    description:
      'Query scanned inventory insights for the authenticated user: products scanned today, products added today, scanned products expiring soon, products missing expiry dates, and possible duplicate items.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      const focus = String(args.focus || 'overview').toLowerCase().trim();
      const insights = smartScannerService.getScannedInventoryInsights(ctx.sessionId);

      if (focus === 'scanned_today') {
        ctx.artifacts.actionsExecuted.push(`Checked Scanned Products Today (${insights.scanned_today_count})`);
        ctx.setLastEntities(insights.scanned_today.slice(0, 6).map((i: any) => i.name));
        ctx.artifacts.richCard = {
          type: 'inventory',
          title: `Products Scanned Today (${insights.scanned_today_count})`,
          items: insights.scanned_today.slice(0, 8).map((i: any) => ({
            id: i.id,
            name: i.brand ? `${i.name} (${i.brand})` : i.name,
            quantity: i.quantity,
            unit: i.unit,
            category: i.category,
            expiry_date: i.expiry_date,
            status: i.status,
            badge_text: i.badge_text,
          })),
        };
      } else if (focus === 'added_today') {
        ctx.artifacts.actionsExecuted.push(`Checked Products Added Today (${insights.added_today_count})`);
        ctx.setLastEntities(insights.added_today.slice(0, 6).map((i: any) => i.name));
        ctx.artifacts.richCard = {
          type: 'inventory',
          title: `Products Added Today (${insights.added_today_count})`,
          items: insights.added_today.slice(0, 8).map((i: any) => ({
            id: i.id,
            name: i.brand ? `${i.name} (${i.brand})` : i.name,
            quantity: i.quantity,
            unit: i.unit,
            category: i.category,
            expiry_date: i.expiry_date,
            status: i.status,
            badge_text: i.badge_text,
          })),
        };
      } else if (focus === 'scanned_expiring_soon') {
        ctx.artifacts.actionsExecuted.push(`Checked Expiring Scanned Products (${insights.scanned_expiring_soon_count})`);
        ctx.setLastEntities(insights.scanned_expiring_soon.slice(0, 6).map((i: any) => i.name));
        ctx.artifacts.richCard = {
          type: 'inventory',
          title: `Scanned Products Expiring Soon (${insights.scanned_expiring_soon_count})`,
          items: insights.scanned_expiring_soon.slice(0, 8).map((i: any) => ({
            id: i.id,
            name: i.brand ? `${i.name} (${i.brand})` : i.name,
            quantity: i.quantity,
            unit: i.unit,
            category: i.category,
            expiry_date: i.expiry_date,
            status: i.status,
            badge_text: i.badge_text,
          })),
        };
      } else if (focus === 'needs_expiry') {
        ctx.artifacts.actionsExecuted.push(`Found ${insights.needs_expiry_count} Items Needing Expiry Dates`);
        ctx.setLastEntities(insights.needs_expiry_items.slice(0, 6).map((i: any) => i.name));
        ctx.artifacts.richCard = {
          type: 'inventory',
          title: `Products Needing Expiry Dates (${insights.needs_expiry_count})`,
          items: insights.needs_expiry_items.slice(0, 8).map((i: any) => ({
            id: i.id,
            name: i.brand ? `${i.name} (${i.brand})` : i.name,
            quantity: i.quantity,
            unit: i.unit,
            category: i.category,
            expiry_date: null,
            status: 'unknown',
            badge_text: 'Needs Expiry Date',
          })),
        };
      } else if (focus === 'duplicates') {
        ctx.artifacts.actionsExecuted.push(`Checked Duplicate Products (${insights.possible_duplicates_count} groups)`);
        ctx.setLastEntities(insights.possible_duplicates.slice(0, 6).map((d: any) => d.product_name));
        ctx.artifacts.richCard = {
          type: 'inventory',
          title: `Possible Duplicate Products (${insights.possible_duplicates_count} groups)`,
          items: insights.possible_duplicates.slice(0, 8).map((d: any) => ({
            name: d.brand ? `${d.product_name} (${d.brand})` : d.product_name,
            quantity: d.total_quantity,
            unit: d.unit,
            badge_text: `${d.count} duplicate entries`,
            status: 'soon',
          })),
        };
      } else {
        ctx.artifacts.actionsExecuted.push('Checked Smart Scanner Inventory Summary');
      }

      return { focus, ...insights };
    },
  },

  web_search_kitchen: {
    id: 'web_search_kitchen',
    description:
      'Perform live Google Search-grounded research for current grocery prices in India, food safety / shelf-life guidelines, nutrition facts, or culinary tips.',
    permission: 'read',
    requiredRole: 'member',
    requiredParams: ['query'],
    validate: (args) => {
      const q = String(args.query || '').trim();
      if (!q || q.length > 240 || hasUnsafePattern(q)) {
        return 'Please provide a valid search query (1-240 characters).';
      }
      return null;
    },
    execute: async (args, ctx) => {
      const query = String(args.query).trim();
      const rawMode = String(args.mode || 'general').toLowerCase();
      const mode: GroundedSearchMode = ['price', 'safety', 'nutrition', 'recipe', 'general'].includes(rawMode)
        ? (rawMode as GroundedSearchMode)
        : 'general';
      const result = await searchGroundingService.searchKitchenWeb(query, mode, 'India');
      ctx.artifacts.actionsExecuted.push(`Web Search (${mode}): ${query.slice(0, 36)}`);
      ctx.artifacts.richCard = {
        type: 'web_intel',
        title: `Live Web Intel • ${mode.toUpperCase()}`,
        query: result.query,
        answer: result.answer,
        sources: result.sources.slice(0, 5),
        grounded: result.grounded,
      };
      return {
        query: result.query,
        mode: result.mode,
        answer: result.answer,
        sources: result.sources.slice(0, 5),
        grounded: result.grounded,
      };
    },
  },

  manage_kitchen_memory: {
    id: 'manage_kitchen_memory',
    description:
      'Remember, list, or forget persistent user kitchen preferences (dietary preferences, favorite brands, spice levels, shopping habits, household size).',
    permission: 'write',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      const act = String(args.action || 'list').toLowerCase().trim();
      if (act === 'remember' || act === 'save') {
        const key = String(args.key || '').trim();
        const value = String(args.value || '').trim();
        if (!key || !value) {
          return { error: 'Both preference key and value are required to save memory.' };
        }
        const category = String(args.category || 'food_preference') as any;
        const saved = memoryService.upsertMemory({
          sessionId: ctx.sessionId,
          category,
          key,
          value,
          source: 'maya_agent',
        });
        ctx.artifacts.actionsExecuted.push(`Remembered: ${saved.mem_key}`);
        return { saved };
      }

      if (act === 'clear') {
        if (!ctx.confirmedSensitive) {
          const prompt = 'Are you sure you want to clear your saved personal kitchen memory?';
          ctx.artifacts.requiresConfirmation = true;
          ctx.artifacts.pendingPrompt = prompt;
          return {
            requires_confirmation: true,
            error: 'Clearing all personal memory requires explicit user confirmation.',
          };
        }
        const cleared = memoryService.clearMemories(ctx.sessionId, args.category ? String(args.category) : undefined);
        ctx.artifacts.actionsExecuted.push(`Cleared ${cleared} Memory Item(s)`);
        return { cleared };
      }

      const memories = memoryService.listMemories(ctx.sessionId, args.category ? String(args.category) : undefined);
      ctx.artifacts.actionsExecuted.push(`Checked Personal Memory (${memories.length})`);
      ctx.artifacts.richCard = {
        type: 'pantry',
        title: `Maya Personal Memory (${memories.length})`,
        items: memories.slice(0, 8).map((m) => ({
          id: m.id,
          name: m.mem_key,
          qty: m.category.replace(/_/g, ' '),
          badge: m.mem_value,
          urgency: 'normal',
        })),
      };
      return { count: memories.length, memories: memories.slice(0, 15) };
    },
  },

  run_kitchen_workflow: {
    id: 'run_kitchen_workflow',
    description:
      'Launch a multi-step Kitchen Mate AI workflow: fridge_expiry_rescue, weekly_shopping_prep, smart_pantry_audit, or grocery_budget_analysis.',
    permission: 'write',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      const rawType = String(args.workflow_type || 'fridge_expiry_rescue').toLowerCase().trim();
      const allowed: WorkflowType[] = [
        'fridge_expiry_rescue',
        'weekly_shopping_prep',
        'grocery_budget_analysis',
        'smart_pantry_audit',
      ];
      const wfType: WorkflowType = allowed.includes(rawType as WorkflowType)
        ? (rawType as WorkflowType)
        : 'fridge_expiry_rescue';
      const wf = await workflowEngine.startWorkflow(ctx.sessionId, wfType);
      ctx.artifacts.actionsExecuted.push(`Workflow: ${wfType.replace(/_/g, ' ')}`);
      ctx.artifacts.richCard = {
        type: 'workflow',
        workflow: wf,
      };
      if (wf.state === 'WAITING_FOR_CONFIRMATION') {
        ctx.artifacts.suggestions = ['Open Workflows tab', 'Check Smart Cart'];
      }
      return { workflow: wf };
    },
  },

  batch_add_pantry_items: {
    id: 'batch_add_pantry_items',
    description: 'Add multiple grocery items to the user pantry in a single validated batch operation.',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['items'],
    validate: (args) => {
      if (!Array.isArray(args.items) || args.items.length === 0 || args.items.length > 20) {
        return 'Provide between 1 and 20 valid items to batch add.';
      }
      for (const it of args.items) {
        const nm = String(it?.name || '').trim();
        if (!nm || nm.length > 150 || hasUnsafePattern(nm)) {
          return 'Every item must have a valid product name.';
        }
      }
      return null;
    },
    execute: async (args, ctx) => {
      const added: any[] = [];
      for (const it of args.items) {
        const nm = titleCase(String(it.name));
        const qty = Math.max(0.1, Number(it.quantity || 1) || 1);
        const unit = String(it.unit || 'pcs').slice(0, 20);
        const category = String(it.category || 'Pantry').slice(0, 40);
        const expDate =
          it.expiry_days_from_today !== undefined && it.expiry_days_from_today !== null
            ? todayDateStr(Math.round(Number(it.expiry_days_from_today)))
            : it.expiry_date || null;
        const costVal = Math.max(0, Number(it.cost || 0) || 0);
        const row = inventoryService.addItem({
          sessionId: ctx.sessionId,
          name: nm,
          category,
          quantity: qty,
          unit,
          expiryDate: expDate,
          cost: costVal,
          expirySource: 'maya_voice',
        });
        added.push(row);
      }
      ctx.artifacts.actionsExecuted.push(`Batch Added ${added.length} Pantry Item(s)`);
      ctx.artifacts.refreshUi = true;
      ctx.setLastEntities(added.map((a) => a.name));
      ctx.artifacts.richCard = {
        type: 'pantry',
        title: `Added ${added.length} Items to Pantry`,
        items: added.slice(0, 8).map((i) => ({
          id: i.id,
          name: i.name,
          qty: `${i.quantity} ${i.unit}`,
          badge: i.badge_text,
          urgency: i.urgency,
        })),
      };
      return { added_count: added.length, added };
    },
  },

  confirm_delete_pantry_item: {
    id: 'confirm_delete_pantry_item',
    description: 'Delete a specific pantry item strictly after explicit user confirmation.',
    permission: 'sensitive',
    requiredRole: 'member',
    requiresConfirmation: true,
    requiredParams: ['id'],
    execute: async (args, ctx) => {
      if (!ctx.confirmedSensitive) {
        return { error: 'Explicit user confirmation is required before deleting a pantry item.' };
      }
      const itemId = Number(args.id);
      const deleted = itemId > 0 ? inventoryService.deleteItem(ctx.sessionId, itemId) : false;
      if (!deleted) {
        return { error: `${args.name || 'Product'} could not be deleted because it was not found in your active pantry.` };
      }
      ctx.artifacts.actionsExecuted.push(`Removed ${args.name || 'Product'} from Pantry`);
      ctx.artifacts.refreshUi = true;
      return { deleted: true, id: itemId, name: String(args.name || 'Product') };
    },
  },

  confirm_clear_completed_cart: {
    id: 'confirm_clear_completed_cart',
    description: 'Clear completed items from the shopping list after explicit user confirmation.',
    permission: 'sensitive',
    requiredRole: 'member',
    requiresConfirmation: true,
    execute: async (_args, ctx) => {
      if (!ctx.confirmedSensitive) {
        return { error: 'Explicit user confirmation is required before clearing completed cart items.' };
      }
      const completed = store.shoppingList.filter((c) => c.session_id === ctx.sessionId && c.is_checked === 1);
      store.shoppingList = store.shoppingList.filter(
        (c) => !(c.session_id === ctx.sessionId && c.is_checked === 1)
      );
      store.persistSessionToDb(ctx.sessionId);
      ctx.artifacts.actionsExecuted.push(`Cleared ${completed.length} Completed Cart Items`);
      ctx.artifacts.refreshUi = true;
      return { cleared_count: completed.length };
    },
  },

  confirm_clear_cart: {
    id: 'confirm_clear_cart',
    description: 'Empty the entire shopping cart after explicit user confirmation.',
    permission: 'sensitive',
    requiredRole: 'member',
    requiresConfirmation: true,
    execute: async (_args, ctx) => {
      if (!ctx.confirmedSensitive) {
        return { error: 'Explicit user confirmation is required before emptying the shopping cart.' };
      }
      clearCart(ctx.sessionId, true);
      ctx.artifacts.actionsExecuted.push('Cleared Smart Cart');
      ctx.artifacts.refreshUi = true;
      return { cleared: true };
    },
  },

  confirm_reset_kitchen_data: {
    id: 'confirm_reset_kitchen_data',
    description: 'Reset all session kitchen inventory and cart data after strong explicit user confirmation.',
    permission: 'sensitive',
    requiredRole: 'member',
    requiresConfirmation: true,
    execute: async (_args, ctx) => {
      if (!ctx.confirmedSensitive) {
        return { error: 'Strong explicit user confirmation is required before resetting all kitchen data.' };
      }
      store.resetSession(ctx.sessionId);
      ctx.artifacts.actionsExecuted.push('Reset Kitchen Data');
      ctx.artifacts.refreshUi = true;
      return { reset: true };
    },
  },

  create_autonomous_plan: {
    id: 'create_autonomous_plan',
    description:
      'Create and execute a dependency-aware multi-step autonomous kitchen plan for a high-level user goal (weekly kitchen management, zero-waste rescue, restock optimization, budget + meals).',
    permission: 'write',
    requiredRole: 'member',
    requiredParams: ['goal'],
    validate: (args) => {
      const g = String(args.goal || '').trim();
      if (!g || g.length > 240 || hasUnsafePattern(g)) {
        return 'Provide a valid kitchen goal (1-240 characters).';
      }
      return null;
    },
    execute: async (args, ctx) => {
      const { autonomousPlanner } = await import('../ai/planner/autonomousPlanner.js');
      const plan = await autonomousPlanner.startPlan({
        sessionId: ctx.sessionId,
        goal: String(args.goal),
        userRole: ctx.userRole,
      });
      ctx.artifacts.actionsExecuted.push(`Autonomous Plan: ${plan.goal_type}`);
      if (plan.state === 'WAITING_FOR_CONFIRMATION') {
        ctx.artifacts.requiresConfirmation = true;
        ctx.artifacts.pendingPrompt = plan.pending_confirmation_prompt || null;
      }
      return { plan };
    },
  },

  get_daily_kitchen_briefing: {
    id: 'get_daily_kitchen_briefing',
    description:
      'Generate a complete spoken daily kitchen briefing covering expiring items, waste risk, top recipe idea, today meal plan, and Smart Cart budget.',
    permission: 'read',
    requiredRole: 'member',
    execute: async (_args, ctx) => {
      const report = proactiveEngine.analyzeKitchen(ctx.sessionId);
      const cart = replenishmentService.getBudgetSummary(ctx.sessionId);
      const pendingCount = getCartItems(ctx.sessionId).filter((c) => c.is_checked === 0).length;
      const mealPlan = mealPlanService.getMealPlan(ctx.sessionId);
      const todayIdx = (new Date().getDay() + 6) % 7;
      const todayPlan = mealPlan?.days?.[todayIdx] || mealPlan?.days?.[0] || null;
      const urgentNames = report.expiring_urgent.slice(0, 4).map((i) => `${i.name} (${i.badge})`);

      ctx.artifacts.actionsExecuted.push('Compiled Daily Kitchen Briefing');
      if (report.expiring_urgent.length > 0) {
        ctx.setLastEntities(report.expiring_urgent.slice(0, 5).map((i) => i.name));
      }
      ctx.artifacts.richCard = {
        type: 'insights',
        title: 'Daily Kitchen Briefing',
        kpis: [
          { label: 'Active Items', value: String(report.active_items_count) },
          { label: 'Expiring Soon', value: String(report.expiring_urgent.length) },
          { label: 'Waste Risk', value: `${report.waste_risk_score}%` },
          { label: 'Cart Pending', value: String(pendingCount) },
        ],
      };

      return {
        active_items: report.active_items_count,
        urgent_count: report.expiring_urgent.length,
        expired_count: report.expired_items.length,
        urgent_names: urgentNames,
        waste_risk_score: report.waste_risk_score,
        waste_risk_level: report.waste_risk_level,
        top_recipe: report.top_recipe_match,
        today_meals: todayPlan
          ? {
              breakfast: todayPlan.breakfast?.title,
              lunch: todayPlan.lunch?.title,
              dinner: todayPlan.dinner?.title,
            }
          : null,
        cart_pending_count: pendingCount,
        cart_total_cost: Math.round(cart.total_cost || 0),
        budget_limit: cart.budget_limit || 0,
      };
    },
  },

  auto_replenish_cart: {
    id: 'auto_replenish_cart',
    description:
      'Automatically add recommended low-stock or expiring replacement staples into the Smart Cart without duplicating items already in cart.',
    permission: 'write',
    requiredRole: 'member',
    execute: async (args, ctx) => {
      const limit = Math.max(1, Math.min(10, Number(args.limit || 6) || 6));
      const lowStock = replenishmentService.getLowStockSuggestions(ctx.sessionId);
      const expiring = inventoryService.getUseFirstItems(ctx.sessionId).urgent;
      const existingNames = new Set(getCartItems(ctx.sessionId).map((c) => c.name.toLowerCase().trim()));

      const toAdd: Array<{ name: string; quantity: number; unit: string; category: string; reason: string }> = [];
      for (const ls of lowStock) {
        if (toAdd.length >= limit) break;
        const key = ls.name.toLowerCase().trim();
        if (!ls.already_in_cart && !existingNames.has(key)) {
          existingNames.add(key);
          toAdd.push({
            name: ls.name,
            quantity: Number(ls.recommended_quantity || 1) || 1,
            unit: ls.unit || 'pcs',
            category: ls.category || 'Pantry',
            reason: ls.reason || 'Low stock replenishment',
          });
        }
      }
      for (const ex of expiring) {
        if (toAdd.length >= limit) break;
        const key = ex.name.toLowerCase().trim();
        if (!ex.in_cart && !existingNames.has(key)) {
          existingNames.add(key);
          toAdd.push({
            name: ex.name,
            quantity: Number(ex.quantity || 1) || 1,
            unit: ex.unit || 'pcs',
            category: ex.category || 'Pantry',
            reason: `Replacement (${ex.badge_text})`,
          });
        }
      }

      const added: any[] = [];
      for (const item of toAdd) {
        const res = addCartItem({
          sessionId: ctx.sessionId,
          name: item.name,
          quantity: item.quantity,
          unit: item.unit,
          category: item.category,
          reason: item.reason,
          origin: 'auto',
        });
        if (res && res.id) added.push(res);
      }

      if (added.length > 0) {
        ctx.artifacts.actionsExecuted.push(`Auto-Replenished ${added.length} Cart Item(s)`);
        ctx.artifacts.refreshUi = true;
        ctx.setLastEntities(added.map((a) => a.name));
        ctx.artifacts.richCard = {
          type: 'cart',
          title: `Auto-Replenished (${added.length})`,
          items: added.map((a) => ({
            id: a.id,
            name: a.name,
            qty: `${a.quantity} ${a.unit}`,
            price: a.estimated_price ? `₹${a.estimated_price}` : 'Est.',
            status: a.reason,
          })),
        };
      }
      return { added_count: added.length, added };
    },
  },

  control_voice_or_timer: {
    id: 'control_voice_or_timer',
    description:
      'Control active Maya cooking timers (status, pause, resume, cancel, extend) or adjust Maya voice playback and hands-free mode.',
    permission: 'ui_control',
    requiredRole: 'member',
    requiredParams: ['action'],
    validate: (args) => {
      const allowed = new Set([
        'timer_status',
        'timer_pause',
        'timer_resume',
        'timer_cancel',
        'timer_extend',
        'speed_up',
        'slow_down',
        'reset_speed',
        'hands_free_on',
        'hands_free_off',
      ]);
      if (!allowed.has(String(args.action || '').trim())) {
        return `Unsupported voice/timer control action '${args.action}'.`;
      }
      return null;
    },
    execute: async (args, ctx) => {
      const action = String(args.action).trim();
      const minutes = args.minutes !== undefined ? Math.max(0.5, Math.min(120, Number(args.minutes) || 1)) : 2;
      ctx.artifacts.uiActions.push({
        type: action.startsWith('timer_') ? 'timer_control' : 'voice_setting',
        payload: { action, minutes },
      });
      ctx.artifacts.actionsExecuted.push(`Voice Control: ${action.replace(/_/g, ' ')}`);
      return { action, minutes };
    },
  },
};

function classifyToolError(errMsg: string): ToolFailureClass {
  const lower = String(errMsg || '').toLowerCase();
  if (lower.includes('timed out')) return 'timeout';
  if (lower.includes('permission') || lower.includes('unauthorized') || lower.includes('confirmation is required')) {
    return 'permission';
  }
  if (lower.includes('missing required') || lower.includes('invalid') || lower.includes('valid')) {
    return 'validation';
  }
  if (lower.includes('duplicate') || lower.includes('already processed')) return 'duplicate';
  if (lower.includes('econnreset') || lower.includes('etimedout') || lower.includes('temporarily') || lower.includes('503')) {
    return 'transient';
  }
  return 'execution_error';
}

function capturePreState(commandId: string, sessionId: string) {
  if (
    [
      'add_pantry_item',
      'batch_add_pantry_items',
      'update_pantry_item',
      'consume_pantry_item',
      'confirm_delete_pantry_item',
      'batch_delete_expired_pantry',
    ].includes(commandId)
  ) {
    const items = inventoryService.getInventory(sessionId, null, 'active');
    return { kind: 'pantry', count: items.length, ids: new Set(items.map((i) => i.id)) };
  }
  if (
    [
      'add_to_cart',
      'remove_from_cart',
      'confirm_clear_cart',
      'confirm_clear_completed_cart',
      'cart_checkout_or_undo',
    ].includes(commandId)
  ) {
    const cart = getCartItems(sessionId);
    return {
      kind: 'cart',
      count: cart.length,
      checkedCount: cart.filter((c) => c.is_checked === 1).length,
    };
  }
  return null;
}

function verifyPostState(
  commandId: string,
  sessionId: string,
  preState: ReturnType<typeof capturePreState>,
  result: any
): { verified: boolean; detail?: string } {
  if (!preState || !result || result.error) return { verified: !result?.error };
  if (preState.kind === 'pantry') {
    const after = inventoryService.getInventory(sessionId, null, 'active');
    if (commandId === 'add_pantry_item' && result.added?.id) {
      const found = after.some((i) => i.id === result.added.id);
      return { verified: found, detail: found ? 'Verified added pantry item in active inventory.' : 'Added item missing on read-back.' };
    }
    if (commandId === 'batch_add_pantry_items') {
      const ok = after.length >= preState.count;
      return { verified: ok, detail: `Verified pantry count ${preState.count} -> ${after.length}.` };
    }
    if (commandId === 'confirm_delete_pantry_item' && result.id) {
      const stillPresent = after.some((i) => i.id === Number(result.id));
      return { verified: !stillPresent, detail: !stillPresent ? 'Verified item removed from active pantry.' : 'Deleted item still present.' };
    }
    return { verified: true, detail: `Verified pantry state (${after.length} active items).` };
  }
  if (preState.kind === 'cart') {
    const afterCart = getCartItems(sessionId);
    if (commandId === 'confirm_clear_cart') {
      const ok = afterCart.length === 0;
      return { verified: ok, detail: ok ? 'Verified Smart Cart is empty.' : 'Cart not empty after clear.' };
    }
    if (commandId === 'confirm_clear_completed_cart') {
      const remainingChecked = afterCart.filter((c) => c.is_checked === 1).length;
      return { verified: remainingChecked === 0, detail: `Verified ${remainingChecked} completed cart items remaining.` };
    }
    return { verified: true, detail: `Verified Smart Cart state (${afterCart.length} items).` };
  }
  return { verified: true };
}

function withCommandTimeout<T>(promise: Promise<T>, timeoutMs: number, cmdId: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Command '${cmdId}' timed out after ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function runRegisteredCommand(
  commandId: string,
  args: Record<string, any>,
  ctx: MayaCommandContext
): Promise<any> {
  const t0 = Date.now();
  const cmd = MAYA_COMMAND_REGISTRY[commandId];
  if (!cmd) {
    const errMsg = `Unknown command '${commandId}'. Only registered Kitchen Mate commands are allowed.`;
    try {
      aiAuditLogger.logToolExecution({
        sessionId: ctx.sessionId || 'unknown',
        toolName: commandId,
        args: { failure_class: 'validation' },
        status: 'BLOCKED',
        provider: 'deterministic',
        aiMode: 'offline_deterministic',
        durationMs: 0,
        errorMessage: errMsg,
      });
    } catch {}
    return { error: errMsg, failure_class: 'validation' as ToolFailureClass };
  }

  const authError = authorizeCommand(cmd, ctx);
  if (authError) {
    try {
      aiAuditLogger.logToolExecution({
        sessionId: ctx.sessionId || 'unknown',
        toolName: cmd.id,
        args: { failure_class: 'permission' },
        status: 'BLOCKED',
        provider: 'deterministic',
        aiMode: 'offline_deterministic',
        durationMs: 0,
        errorMessage: authError,
      });
    } catch {}
    return { error: authError, failure_class: 'permission' as ToolFailureClass };
  }

  if (cmd.requiredParams) {
    for (const reqKey of cmd.requiredParams) {
      if (args[reqKey] === undefined || args[reqKey] === null || String(args[reqKey]).trim() === '') {
        return {
          error: `Missing required parameter '${reqKey}' for ${cmd.id}.`,
          failure_class: 'validation' as ToolFailureClass,
        };
      }
    }
  }

  if (cmd.validate) {
    const validationErr = cmd.validate(args);
    if (validationErr) {
      return { error: validationErr, failure_class: 'validation' as ToolFailureClass };
    }
  }

  // Explicit idempotency / duplicate-execution protection when caller provides an idempotencyKey
  if (ctx.idempotencyKey) {
    const isDuplicate = aiAuditLogger.checkAndMarkIdempotent(
      ctx.sessionId,
      `cmd:${cmd.id}:${ctx.idempotencyKey}`,
      600_000
    );
    if (isDuplicate) {
      return {
        error: `Duplicate execution prevented for '${cmd.id}' (idempotency key already processed).`,
        duplicate_prevented: true,
        failure_class: 'duplicate' as ToolFailureClass,
      };
    }
  }

  const preState = capturePreState(cmd.id, ctx.sessionId);
  const timeoutMs = cmd.timeoutMs ?? (cmd.id === 'web_search_kitchen' ? 18_000 : 10_000);
  const isSafeRetryable = cmd.permission === 'read' && cmd.idempotent !== false;
  const maxAttempts = isSafeRetryable ? 2 : 1;

  let lastErr: unknown = null;
  let attempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attempts = attempt;
    try {
      if (attempt === 1) ctx.artifacts.selectedActionIds.push(cmd.id);
      const result = await withCommandTimeout(cmd.execute(args, ctx), timeoutMs, cmd.id);
      const durationMs = Date.now() - t0;
      const verification = verifyPostState(cmd.id, ctx.sessionId, preState, result);

      const status =
        result && typeof result === 'object' && result.error
          ? 'ERROR'
          : verification.verified
          ? 'VERIFIED'
          : 'UNVERIFIED';

      try {
        aiAuditLogger.logToolExecution({
          sessionId: ctx.sessionId,
          toolName: cmd.id,
          args: {
            permission: cmd.permission,
            verified: verification.verified,
            attempts,
          },
          status,
          provider: 'deterministic',
          aiMode: 'offline_deterministic',
          durationMs,
          errorMessage: result?.error ? String(result.error) : undefined,
        });
      } catch {}

      if (result && typeof result === 'object' && !Array.isArray(result)) {
        result._verified = verification.verified;
        if (verification.detail) result._verification_detail = verification.detail;
      }
      return result;
    } catch (err) {
      lastErr = err;
      const errMsg = (err as Error)?.message || `Execution failed for ${cmd.id}`;
      const fClass = classifyToolError(errMsg);
      if (!isSafeRetryable || (fClass !== 'transient' && fClass !== 'timeout')) {
        break;
      }
    }
  }

  const finalErrMsg = (lastErr as Error)?.message || `Execution failed for ${cmd.id}`;
  const failureClass = classifyToolError(finalErrMsg);
  try {
    aiAuditLogger.logToolExecution({
      sessionId: ctx.sessionId,
      toolName: cmd.id,
      args: { permission: cmd.permission, failure_class: failureClass, attempts },
      status: 'FAILED',
      provider: 'deterministic',
      aiMode: 'offline_deterministic',
      durationMs: Date.now() - t0,
      errorMessage: finalErrMsg,
    });
  } catch {}
  return {
    error: finalErrMsg,
    failure_class: failureClass,
    attempts,
  };
}

export function listCommandMetadata() {
  return Object.values(MAYA_COMMAND_REGISTRY).map((c) => ({
    id: c.id,
    description: c.description,
    permission: c.permission,
    required_role: c.requiredRole,
    requires_confirmation: Boolean(c.requiresConfirmation),
    required_params: c.requiredParams || [],
    timeout_ms: c.timeoutMs ?? (c.id === 'web_search_kitchen' ? 18_000 : 10_000),
    idempotent: c.idempotent ?? (c.permission === 'read' || c.permission === 'ui_control'),
  }));
}
