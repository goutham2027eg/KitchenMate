import 'dotenv/config';
import crypto from 'crypto';
import path from 'path';
import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import nunjucks from 'nunjucks';

import { eventManager } from './src/eventManager.js';
import { nowTimestamp, store } from './src/store.js';
import { inventoryService } from './src/services/inventoryService.js';
import { priceService } from './src/services/priceService.js';
import { recipeService } from './src/services/recipeService.js';
import {
  addCartItem,
  applyCartUndo,
  clearCart,
  getCartItems,
  getLastCartUndo,
  removeCartItem,
  replenishmentService,
  toggleCartItem,
  updateCartItem,
} from './src/services/replenishmentService.js';
import { insightsService } from './src/services/insightsService.js';
import {
  checkUserMatch,
  productLookupService,
  visionService,
} from './src/services/productLookupService.js';
import { mayaContextService, mayaService } from './src/services/mayaService.js';
import { mealPlanService } from './src/services/mealPlanService.js';
import { sqliteClient } from './src/db/sqliteClient.js';
import { signSessionId, verifySignedSessionCookie } from './src/security/sessionAuth.js';
import { createRateLimiter, validateBrowserCsrf } from './src/security/csrfAndRateLimit.js';
import { aiProviderManager } from './src/ai/providers/providerManager.js';
import { memoryService } from './src/ai/memory/memoryService.js';
import { aiAuditLogger } from './src/ai/orchestrator/auditLogger.js';
import { workflowEngine, WorkflowType } from './src/ai/workflows/workflowEngine.js';
import {
  GroundedSearchMode,
  searchGroundingService,
} from './src/services/searchGroundingService.js';

// Ensure versioned SQLite AI tables/migrations are initialized cleanly
sqliteClient.getDb();

const app = express();
app.set('trust proxy', 1);

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));
app.use(cookieParser());

// Configure Nunjucks to render existing Jinja2-style templates cleanly
const templatesDir = path.join(process.cwd(), 'templates');
const njkEnv = nunjucks.configure(templatesDir, {
  autoescape: true,
  express: app,
  noCache: process.env.NODE_ENV !== 'production',
});

njkEnv.addFilter('tojson', (val: any) => JSON.stringify(val ?? null));
njkEnv.addFilter('format', (fmt: string, val: any) => {
  const num = Number(val ?? 0);
  if (typeof fmt === 'string') {
    const m = fmt.match(/%\.(\d+)f/);
    if (m) return Number.isNaN(num) ? (0).toFixed(Number(m[1])) : num.toFixed(Number(m[1]));
  }
  return String(val ?? '');
});
njkEnv.addFilter('min', (arr: any) => {
  if (Array.isArray(arr) && arr.length > 0) return Math.min(...arr.map((v) => Number(v || 0)));
  return Number(arr ?? 0);
});

app.set('view engine', 'html');

// Static assets & favicon
const staticDir = path.join(process.cwd(), 'static');
app.use('/static', express.static(staticDir));
app.get('/favicon.ico', (_req, res) => {
  res.type('image/svg+xml');
  res.sendFile(path.join(staticDir, 'img', 'favicon.svg'));
});

// Session & CSRF tracking (signed cookies + cross-origin mutation protection)
const sessionCsrfTokens = new Map<string, string>();
const aiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120, prefix: 'ai' });
const scanRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60, prefix: 'scan' });

function getOrCreateCsrf(sessionId: string): string {
  let token = sessionCsrfTokens.get(sessionId);
  if (!token) {
    token = crypto.randomBytes(16).toString('hex');
    sessionCsrfTokens.set(sessionId, token);
  }
  return token;
}

function isValidDateFormat(dStr?: string | null): boolean {
  if (!dStr || ['none', 'null', '', 'undefined'].includes(String(dStr).trim().toLowerCase())) {
    return true;
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(String(dStr).trim());
}

declare global {
  namespace Express {
    interface Request {
      kmSessionId: string;
      kmCsrfToken: string;
    }
  }
}

// Session middleware (HMAC signed cookies + automatic demo pantry seeding on first visit)
app.use((req: Request, res: Response, next: NextFunction) => {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const cookieSid = req.cookies?.km_session_id;
  const verified = verifySignedSessionCookie(cookieSid);
  const sessionId = verified.sessionId;

  if (!cookieSid || verified.needsSetCookie) {
    res.cookie('km_session_id', signSessionId(sessionId), {
      httpOnly: true,
      sameSite: isHttps ? 'none' : 'lax',
      secure: isHttps,
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
  }

  const user = store.ensureUserSession(sessionId, (sid) => {
    inventoryService.seedDemoPantryItems(sid);
  });

  const csrfToken = getOrCreateCsrf(sessionId);
  req.kmSessionId = sessionId;
  req.kmCsrfToken = csrfToken;

  const cartCount = store.shoppingList.filter(
    (c) => c.session_id === sessionId && c.is_checked === 0
  ).length;

  res.locals.csrf_token = csrfToken;
  res.locals.cart_count = cartCount;
  res.locals.user = user;

  next();
});

app.use('/api', validateBrowserCsrf);
app.use('/api/maya', aiRateLimiter);
app.use('/api/ai', aiRateLimiter);
app.use('/api/scan', scanRateLimiter);

// ───────────────────────────────────────────────────────────────────────────
// HEALTH CHECK & FRONTEND PAGE ROUTES
// ───────────────────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    app: 'Kitchen Mate v2',
    version: '2.0.0',
    tagline: 'Smart Food Safety + Expiry Pantry Manager',
  });
});

app.get(['/', '/kitchen'], (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('kitchen.html', { active_page: 'kitchen', user });
});

app.get('/use-first', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('use_first.html', { active_page: 'use_first', user });
});

app.get('/food-rescue', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('food_rescue.html', { active_page: 'food_rescue', user });
});

app.get('/meal-planner', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('meal_planner.html', { active_page: 'meal_planner', user });
});

app.get('/cart', (req, res) => {
  const sessionId = req.kmSessionId;
  const user = store.ensureUserSession(sessionId);
  try {
    replenishmentService.checkAndAddExpiryReplacements(sessionId);
  } catch {
    // Non-fatal
  }
  const cartItems = getCartItems(sessionId);
  const autoItems = cartItems.filter((it) => it.origin === 'auto_expiry');
  const manualItems = cartItems.filter((it) => it.origin !== 'auto_expiry');
  const budget = replenishmentService.getBudgetSummary(sessionId);
  const cartSettings = store.getCartSettings(sessionId);

  res.render('cart.html', {
    active_page: 'cart',
    user,
    cart_items: cartItems,
    auto_items: autoItems,
    manual_items: manualItems,
    budget,
    cart_settings: cartSettings,
  });
});

app.get('/price-intelligence', (req, res) => {
  const sessionId = req.kmSessionId;
  const user = store.ensureUserSession(sessionId);
  const summary = priceService.getPriceIntelligenceSummary(sessionId);
  res.render('price_intelligence.html', {
    active_page: 'price_intelligence',
    user,
    summary,
  });
});

app.get('/insights', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('insights.html', { active_page: 'insights', user });
});

app.get('/settings', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('settings.html', { active_page: 'settings', user });
});

// ───────────────────────────────────────────────────────────────────────────
// 1. KITCHEN / INVENTORY API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/inventory', (req, res) => {
  const sessionId = req.kmSessionId;
  const category = req.query.category ? String(req.query.category) : null;
  const statusParam = String(req.query.status || 'active');
  const status: 'active' | 'consumed' | 'discarded' =
    statusParam === 'consumed' || statusParam === 'discarded' ? statusParam : 'active';

  try {
    replenishmentService.checkAndAddExpiryReplacements(sessionId);
  } catch {
    // Non-fatal
  }

  const items = inventoryService.getInventory(sessionId, category, status);
  res.json(items);
});

app.post('/api/inventory', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};
  const name = String(data.name || '').trim();
  if (!name || name.length > 150) {
    res.status(400).json({ error: 'Product name is required (max 150 characters)' });
    return;
  }

  const quantity = Number(data.quantity !== undefined && data.quantity !== null ? data.quantity : 1.0);
  if (Number.isNaN(quantity) || quantity <= 0 || quantity > 100000) {
    res.status(400).json({ error: 'Quantity must be greater than zero and within reasonable limits' });
    return;
  }

  const cost = Number(data.cost !== undefined && data.cost !== null ? data.cost : 0.0);
  if (Number.isNaN(cost) || cost < 0 || cost > 1000000) {
    res.status(400).json({ error: 'Cost cannot be negative or exceed reasonable limits' });
    return;
  }

  if (data.expiry_date && !isValidDateFormat(data.expiry_date)) {
    res.status(400).json({ error: 'Expiry date must be in YYYY-MM-DD format' });
    return;
  }
  if (data.purchase_date && !isValidDateFormat(data.purchase_date)) {
    res.status(400).json({ error: 'Purchase date must be in YYYY-MM-DD format' });
    return;
  }

  const newItem = inventoryService.addItem({
    sessionId,
    name,
    category: String(data.category || 'General').trim().slice(0, 50),
    quantity,
    unit: String(data.unit || 'pcs').trim().slice(0, 20),
    expiryDate: data.expiry_date ?? null,
    dateType: String(data.date_type || 'expiry').trim(),
    expiryConfidence: String(data.expiry_confidence || 'manual').trim(),
    expirySource: String(data.expiry_source || 'manual').trim(),
    cost,
    purchaseDate: data.purchase_date ?? null,
    storeName: data.store_name ? String(data.store_name).trim().slice(0, 100) : null,
  });

  res.status(201).json(newItem);
});

app.put('/api/inventory/:itemId', (req, res) => {
  const sessionId = req.kmSessionId;
  const itemId = Number(req.params.itemId);
  const data = { ...(req.body || {}) };

  if (data.name !== undefined) {
    const n = String(data.name).trim();
    if (!n || n.length > 150) {
      res.status(400).json({ error: 'Product name cannot be empty (max 150 chars)' });
      return;
    }
    data.name = n;
  }
  if (data.quantity !== undefined && data.quantity !== null) {
    const q = Number(data.quantity);
    if (Number.isNaN(q) || q <= 0 || q > 100000) {
      res.status(400).json({ error: 'Quantity must be greater than zero' });
      return;
    }
    data.quantity = q;
  }
  if (data.cost !== undefined && data.cost !== null) {
    const c = Number(data.cost);
    if (Number.isNaN(c) || c < 0 || c > 1000000) {
      res.status(400).json({ error: 'Cost cannot be negative' });
      return;
    }
    data.cost = c;
  }
  if (data.expiry_date && !isValidDateFormat(data.expiry_date)) {
    res.status(400).json({ error: 'Expiry date must be in YYYY-MM-DD format' });
    return;
  }
  if (data.purchase_date && !isValidDateFormat(data.purchase_date)) {
    res.status(400).json({ error: 'Purchase date must be in YYYY-MM-DD format' });
    return;
  }

  const updated = inventoryService.updateItem(sessionId, itemId, data);
  if (!updated) {
    res.status(404).json({ error: 'Item not found or update failed' });
    return;
  }
  res.json(updated);
});

app.delete('/api/inventory/:itemId', (req, res) => {
  const itemId = Number(req.params.itemId);
  const ok = inventoryService.deleteItem(req.kmSessionId, itemId);
  if (!ok) {
    res.status(404).json({ error: 'Item not found' });
    return;
  }
  res.json({ success: true, id: itemId });
});

app.post('/api/inventory/:itemId/consume', (req, res) => {
  const itemId = Number(req.params.itemId);
  const ok = inventoryService.markItemConsumed(req.kmSessionId, itemId);
  if (!ok) {
    res.status(404).json({ error: 'Item not found' });
    return;
  }
  res.json({ success: true, message: 'Marked as consumed! Food saved.' });
});

app.post('/api/inventory/:itemId/discard', (req, res) => {
  const itemId = Number(req.params.itemId);
  const data = req.body || {};
  const reason = String(data.reason || 'expired').trim();
  const cost = Math.max(0, Number(data.cost || 0) || 0);
  const ok = inventoryService.markItemDiscarded(req.kmSessionId, itemId, reason, cost);
  if (!ok) {
    res.status(404).json({ error: 'Item not found' });
    return;
  }
  res.json({ success: true, message: 'Item marked as discarded and recorded in waste tracker.' });
});

app.get('/api/stats', (req, res) => {
  res.json(inventoryService.getStats(req.kmSessionId));
});

app.get('/api/stats/waste', (req, res) => {
  const sessionId = req.kmSessionId;
  const rows = store.foodWaste.filter((w) => w.session_id === sessionId);
  const byCat: Record<string, { category: string; wasted_count: number; total_loss: number }> = {};
  for (const w of rows) {
    const cat = w.category || 'General';
    if (!byCat[cat]) byCat[cat] = { category: cat, wasted_count: 0, total_loss: 0 };
    byCat[cat].wasted_count += 1;
    byCat[cat].total_loss = Math.round((byCat[cat].total_loss + Number(w.cost || 0)) * 100) / 100;
  }
  const categorySummary = Object.values(byCat).sort((a, b) => b.wasted_count - a.wasted_count);
  const recentWaste = [...rows].sort((a, b) => b.id - a.id).slice(0, 20);
  res.json({ category_summary: categorySummary, recent_waste: recentWaste });
});

app.get('/api/use-first', (req, res) => {
  res.json(inventoryService.getUseFirstItems(req.kmSessionId));
});

app.get('/api/kitchen/sidebar-data', (req, res) => {
  const sessionId = req.kmSessionId;
  const activeItems = inventoryService.getInventory(sessionId, null, 'active');
  const stats = inventoryService.getStats(sessionId);
  const matchedRecipes = recipeService.matchRecipesForUser(sessionId);
  const recipesPossible = matchedRecipes.filter(
    (r) => r.can_cook_now || (r.match_percentage || 0) >= 50
  ).length;

  const totalActive = activeItems.length;
  const expiring = (stats.expiring_soon || 0) + (stats.expired_items || 0);
  const freshnessScore =
    totalActive === 0 ? 100 : Math.max(10, Math.floor(((totalActive - expiring) / totalActive) * 100));

  const categoryCounts: Record<string, number> = {};
  for (const it of activeItems) {
    const cat = it.category || 'General';
    categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
  }

  const suggestions: Array<{ icon: string; title: string; desc: string }> = [];
  const namesLower = activeItems.map((it) => it.name.toLowerCase());
  if (namesLower.some((n) => n.includes('milk')) && namesLower.some((n) => n.includes('rice'))) {
    suggestions.push({
      icon: '🥣',
      title: 'Creamy Kheer / Payasam',
      desc: 'You have Milk + Rice in pantry. Perfect for a cozy dessert!',
    });
  }
  if (namesLower.some((n) => n.includes('onion')) && namesLower.some((n) => n.includes('tomato'))) {
    suggestions.push({
      icon: '🍲',
      title: 'Homestyle Thakkali Kulambu',
      desc: 'You have Onion + Tomato. Cook a quick 15-min aromatic curry.',
    });
  }
  if (namesLower.some((n) => n.includes('bread')) && namesLower.some((n) => n.includes('egg'))) {
    suggestions.push({
      icon: '🍳',
      title: 'Spiced Egg Toast',
      desc: 'You have Eggs + Bread. Great for high-protein breakfast.',
    });
  }
  if (namesLower.some((n) => n.includes('potato'))) {
    suggestions.push({
      icon: '🥔',
      title: 'Crispy Aloo Roast',
      desc: 'Toss potatoes with mustard seeds and chilli for quick comfort food.',
    });
  }
  if (suggestions.length < 3) {
    if ((stats.expiring_soon || 0) > 0) {
      suggestions.push({
        icon: '⏳',
        title: 'Zero Waste Alert',
        desc: `You have ${stats.expiring_soon} item(s) expiring soon. Check Use First page!`,
      });
    }
    suggestions.push({
      icon: '✨',
      title: 'Smart Pantry Tip',
      desc: 'Store fresh leafy greens wrapped in dry kitchen paper to double shelf life.',
    });
  }

  const recentActivity: Array<{
    act_type: string;
    item_name: string;
    note: string;
    act_time: string;
    icon: string;
  }> = [];

  for (const it of store.inventory) {
    if (it.session_id !== sessionId) continue;
    recentActivity.push({
      act_type: 'added',
      item_name: it.name,
      note: it.category,
      act_time: it.added_at,
      icon: '➕',
    });
    if (it.status === 'consumed' && it.consumed_at) {
      recentActivity.push({
        act_type: 'consumed',
        item_name: it.name,
        note: 'Food Saved',
        act_time: it.consumed_at,
        icon: '✅',
      });
    }
  }
  for (const w of store.foodWaste) {
    if (w.session_id !== sessionId) continue;
    recentActivity.push({
      act_type: 'discarded',
      item_name: w.item_name,
      note: w.reason,
      act_time: w.wasted_at,
      icon: '⚠️',
    });
  }
  recentActivity.sort((a, b) => b.act_time.localeCompare(a.act_time));

  res.json({
    summary: {
      expiring_count: stats.expiring_soon || 0,
      total_items: totalActive,
      recipes_possible: recipesPossible,
      freshness_score: freshnessScore,
    },
    suggestions: suggestions.slice(0, 3),
    recent_activity: recentActivity.slice(0, 5),
    category_counts: categoryCounts,
  });
});

app.get('/api/categories/counts', (req, res) => {
  const activeItems = inventoryService.getInventory(req.kmSessionId, null, 'active');
  const counts: Record<string, number> = {};
  for (const it of activeItems) {
    const cat = it.category || 'General';
    counts[cat] = (counts[cat] || 0) + 1;
  }
  res.json(counts);
});

// ───────────────────────────────────────────────────────────────────────────
// 2. RECIPES / FOOD RESCUE API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/food-rescue', (req, res) => {
  res.json(recipeService.matchRecipesForUser(req.kmSessionId));
});

app.post('/api/food-rescue/generate', async (req, res) => {
  try {
    const itemId = req.body?.item_id;
    const recipe = await recipeService.generatePantryRescueRecipe(req.kmSessionId, itemId);
    res.status(201).json({ status: 'ok', recipe });
  } catch (err: any) {
    const msg = err?.message || 'Failed to generate food rescue recipe';
    res.status(msg.includes('No pantry items') ? 400 : 500).json({ error: msg });
  }
});

app.post('/api/recipes/:recipeId/add-missing-to-cart', (req, res) => {
  const sessionId = req.kmSessionId;
  const recipeId = Number(req.params.recipeId);
  const matched = recipeService.matchRecipesForUser(sessionId);
  const recipe = matched.find((r) => Number(r.id) === recipeId);
  if (!recipe) {
    res.status(404).json({ error: 'Recipe not found' });
    return;
  }
  const existingCart = new Set(getCartItems(sessionId).map((c) => c.name.toLowerCase()));
  const missing = Array.isArray(recipe.missing_items) ? recipe.missing_items : [];
  const added: any[] = [];
  for (const raw of missing) {
    const clean = String(raw || '').trim();
    if (!clean || existingCart.has(clean.toLowerCase())) continue;
    const item = addCartItem({
      sessionId,
      name: clean,
      quantity: 1,
      unit: 'pack',
      origin: 'recipe',
      reason: `Missing ingredient for ${recipe.title}`,
    });
    added.push(item);
    existingCart.add(clean.toLowerCase());
  }
  if (added.length > 0) {
    eventManager.broadcastToSession(sessionId, 'cart.updated', {
      action: 'recipe_missing_added',
      count: added.length,
      budget: replenishmentService.getBudgetSummary(sessionId),
    });
  }
  res.json({
    success: true,
    added_count: added.length,
    items: added,
    message:
      added.length > 0
        ? `Added ${added.length} missing ingredient(s) for ${recipe.title} to Smart Cart.`
        : 'All missing ingredients are already in your Smart Cart!',
  });
});

app.post('/api/recipes/:recipeId/mark-cooked', (req, res) => {
  const sessionId = req.kmSessionId;
  const recipeId = Number(req.params.recipeId);
  const matched = recipeService.matchRecipesForUser(sessionId);
  const recipe = matched.find((r) => Number(r.id) === recipeId);
  if (!recipe) {
    res.status(404).json({ error: 'Recipe not found' });
    return;
  }
  const activeItems = inventoryService.getInventory(sessionId, null, 'active');
  const matchedNames = (recipe.available_items || []).map((n: string) => String(n).toLowerCase());
  const consumedNames: string[] = [];

  for (const item of activeItems) {
    const iName = item.name.toLowerCase();
    const isUsed = matchedNames.some((m: string) => iName.includes(m) || m.includes(iName));
    if (isUsed) {
      if (item.quantity > 1) {
        inventoryService.updateItem(sessionId, item.id, { quantity: Math.max(0.5, Number((item.quantity - 1).toFixed(2))) });
      } else {
        inventoryService.markItemConsumed(sessionId, item.id);
      }
      consumedNames.push(item.name);
    }
  }

  res.json({
    success: true,
    consumed_count: consumedNames.length,
    consumed_names: consumedNames,
    message:
      consumedNames.length > 0
        ? `Cooked ${recipe.title}! Updated ${consumedNames.length} pantry item(s).`
        : `Marked ${recipe.title} as cooked!`,
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 2B. SMART 7-DAY MEAL PLANNER API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/meal-planner', (req, res) => {
  res.json(mealPlanService.getMealPlan(req.kmSessionId));
});

app.post('/api/meal-planner/generate', async (req, res) => {
  try {
    const focus = String(req.body?.focus || 'balanced').trim();
    const maxPrepMinutes = Number(req.body?.max_prep_minutes || 35) || 35;
    const plan = await mealPlanService.generateWeeklyPlan(req.kmSessionId, {
      focus,
      maxPrepMinutes,
    });
    res.status(201).json({ success: true, plan });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to generate meal plan' });
  }
});

app.patch('/api/meal-planner/slot', (req, res) => {
  const data = req.body || {};
  const dayIndex = Number(data.day_index);
  const mealType = String(data.meal_type || '') as 'breakfast' | 'lunch' | 'dinner';
  if (Number.isNaN(dayIndex) || !['breakfast', 'lunch', 'dinner'].includes(mealType)) {
    res.status(400).json({ error: 'Valid day_index (0-6) and meal_type (breakfast|lunch|dinner) required' });
    return;
  }
  const updated = mealPlanService.updateMealSlot(req.kmSessionId, dayIndex, mealType, {
    title: data.title,
    prep_minutes: data.prep_minutes,
    calories: data.calories,
    protein_g: data.protein_g,
    notes: data.notes,
    cooked: data.cooked,
  });
  if (!updated) {
    res.status(404).json({ error: 'Meal slot not found' });
    return;
  }
  res.json({ success: true, plan: updated });
});

app.post('/api/meal-planner/sync-cart', (req, res) => {
  const sessionId = req.kmSessionId;
  const result = mealPlanService.syncMissingToCart(sessionId);
  if (result.added_count > 0) {
    eventManager.broadcastToSession(sessionId, 'cart.updated', {
      action: 'meal_plan_synced',
      count: result.added_count,
      budget: replenishmentService.getBudgetSummary(sessionId),
    });
  }
  res.json({
    success: true,
    ...result,
    message:
      result.added_count > 0
        ? `Synced ${result.added_count} missing meal-plan ingredient(s) to Smart Cart!`
        : 'All meal-plan ingredients are already in your pantry or Smart Cart.',
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 3. SMART REPLENISHMENT CART API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/cart', (req, res) => {
  const sessionId = req.kmSessionId;
  const items = getCartItems(sessionId);
  const budget = replenishmentService.getBudgetSummary(sessionId);
  const settings = store.getCartSettings(sessionId);
  const lastUndo = getLastCartUndo(sessionId);

  res.json({
    items,
    budget,
    settings,
    can_undo: Boolean(lastUndo),
    last_undo_description: lastUndo ? lastUndo.description : null,
  });
});

app.post('/api/cart', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};
  const name = String(data.name || '').trim();
  if (!name || name.length > 150) {
    res.status(400).json({ error: 'Item name is required (max 150 characters)' });
    return;
  }

  const quantity = Number(data.quantity !== undefined && data.quantity !== null ? data.quantity : 1.0);
  if (Number.isNaN(quantity) || quantity <= 0 || quantity > 100000) {
    res.status(400).json({ error: 'Quantity must be greater than zero and within reasonable limits' });
    return;
  }

  const unit = String(data.unit || 'pcs').trim().slice(0, 20);
  let price: number | null = null;
  if (data.price !== undefined && data.price !== null && data.price !== '') {
    const pVal = Number(data.price);
    if (Number.isNaN(pVal) || pVal < 0 || pVal > 1000000) {
      res.status(400).json({ error: 'Price cannot be negative or exceed reasonable limits' });
      return;
    }
    price = pVal;
  }

  const priceType = price && price > 0 ? 'verified' : 'unknown';
  const force = Boolean(data.force);

  if (!force) {
    const awareness = replenishmentService.checkPantryAwareness(sessionId, name);
    if (awareness.has_usable_stock) {
      res.status(200).json({
        pantry_warning: true,
        message: awareness.warning_message,
        awareness,
        pending_item: { name, quantity, unit, price },
      });
      return;
    }
  }

  const newItem = addCartItem({
    sessionId,
    name,
    quantity,
    unit,
    origin: 'manual',
    estimatedPrice: price,
    priceType,
  });
  const budget = replenishmentService.getBudgetSummary(sessionId);

  eventManager.broadcastToSession(sessionId, 'cart.updated', {
    action: 'item_added',
    item: newItem,
    budget,
  });

  res.status(201).json({
    success: true,
    item: newItem,
    budget,
    message: `Added ${quantity} ${unit} of ${name} to your cart.`,
  });
});

app.put('/api/cart/settings', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};
  const updatedSettings = store.updateCartSettings(sessionId, {
    auto_replenish_enabled: data.auto_replenish_enabled,
    threshold_days: data.threshold_days !== undefined ? Number(data.threshold_days) : undefined,
    budget_limit: data.budget_limit !== undefined ? Number(data.budget_limit) : undefined,
    budget_currency: data.budget_currency,
  });
  const budget = replenishmentService.getBudgetSummary(sessionId);
  res.json({ success: true, settings: updatedSettings, budget, message: 'Cart settings saved.' });
});

app.get('/api/cart/settings', (req, res) => {
  res.json(store.getCartSettings(req.kmSessionId));
});

app.post('/api/cart/clear', (req, res) => {
  const sessionId = req.kmSessionId;
  clearCart(sessionId, true);
  const budget = replenishmentService.getBudgetSummary(sessionId);
  eventManager.broadcastToSession(sessionId, 'cart.updated', { action: 'cart_cleared', budget });
  res.json({ success: true, can_undo: true, message: 'Cart cleared.' });
});

app.post('/api/cart/undo', (req, res) => {
  const sessionId = req.kmSessionId;
  const result = applyCartUndo(sessionId);
  if (!result.success) {
    res.status(400).json(result);
    return;
  }
  const items = getCartItems(sessionId);
  const budget = replenishmentService.getBudgetSummary(sessionId);
  eventManager.broadcastToSession(sessionId, 'cart.updated', { action: 'undo_applied', budget });
  res.json({ success: true, message: result.message, items, budget });
});

app.post('/api/cart/check-pantry', (req, res) => {
  const name = String(req.body?.name || '').trim();
  res.json(replenishmentService.checkPantryAwareness(req.kmSessionId, name));
});

app.post('/api/cart/run-auto-replenish', (req, res) => {
  const added = replenishmentService.checkAndAddExpiryReplacements(req.kmSessionId);
  res.json({
    success: true,
    added,
    count: added.length,
    message: `Evaluated pantry items. ${added.length} replacement(s) suggested.`,
  });
});

app.get('/api/cart/count', (req, res) => {
  const count = store.shoppingList.filter(
    (c) => c.session_id === req.kmSessionId && c.is_checked === 0
  ).length;
  res.json({ count });
});

app.post('/api/cart/quick-add', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};
  const name = String(data.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Item name is required' });
    return;
  }
  const qty = Number(data.quantity !== undefined && data.quantity !== null ? data.quantity : 1.0);
  if (Number.isNaN(qty) || qty <= 0 || qty > 100000) {
    res.status(400).json({ error: 'Quantity must be greater than zero' });
    return;
  }
  const reason = String(data.reason || `Replenishment for ${name}`).trim();
  const newItem = addCartItem({
    sessionId,
    name,
    quantity: qty,
    unit: String(data.unit || 'pcs').trim(),
    origin: 'auto_expiry',
    reason,
    sourceInventoryId: data.inventory_id ?? null,
    category: String(data.category || 'General').trim(),
  });
  eventManager.broadcastToSession(sessionId, 'cart.item_added', {
    item: newItem,
    reason,
    toast: `Added ${name} to Smart Cart`,
  });
  res.json({ success: true, item: newItem });
});

app.post('/api/cart/checkout-to-pantry', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};
  const requestedIds: number[] | null = Array.isArray(data.item_ids)
    ? data.item_ids.map(Number).filter((n: number) => !Number.isNaN(n))
    : null;
  const defaultExpiryDays = Math.max(1, Math.min(180, Number(data.default_expiry_days || 7) || 7));
  const storeName = data.store_name ? String(data.store_name).trim().slice(0, 100) : 'Grocery Run';

  const allCart = getCartItems(sessionId);
  let targetItems = requestedIds && requestedIds.length > 0
    ? allCart.filter((c) => requestedIds.includes(c.id))
    : allCart.filter((c) => c.is_checked === 1);

  if (targetItems.length === 0 && (!requestedIds || requestedIds.length === 0)) {
    targetItems = allCart;
  }

  if (targetItems.length === 0) {
    res.status(400).json({ error: 'No cart items available to restock into your pantry.' });
    return;
  }

  const today = new Date();
  const expDate = new Date(today.getTime() + defaultExpiryDays * 86400000);
  const defaultExpStr = expDate.toISOString().slice(0, 10);
  const purchaseStr = today.toISOString().slice(0, 10);

  const moved: any[] = [];
  for (const item of targetItems) {
    const newInv = inventoryService.addItem({
      sessionId,
      name: item.name,
      category: item.category || 'General',
      quantity: Math.max(Number(item.quantity || 1), 0.1),
      unit: item.unit || 'pcs',
      expiryDate: defaultExpStr,
      dateType: 'best_before',
      expiryConfidence: 'estimated',
      expirySource: 'smart_cart_checkout',
      cost: Math.max(Number(item.estimated_price || 0), 0),
      purchaseDate: purchaseStr,
      storeName,
    });
    removeCartItem(sessionId, item.id, false);
    moved.push(newInv);
  }

  const budget = replenishmentService.getBudgetSummary(sessionId);
  eventManager.broadcastToSession(sessionId, 'cart.updated', { action: 'checkout_to_pantry', moved_count: moved.length, budget });
  eventManager.broadcastToSession(sessionId, 'inventory.updated', { action: 'cart_restocked', count: moved.length });

  res.status(201).json({
    success: true,
    moved_count: moved.length,
    items: moved,
    budget,
    message: `Restocked ${moved.length} grocery item(s) directly into My Kitchen!`,
  });
});

app.put('/api/cart/:itemId', (req, res) => {
  const sessionId = req.kmSessionId;
  const itemId = Number(req.params.itemId);
  const data = { ...(req.body || {}) };

  if (data.name !== undefined) {
    const n = String(data.name).trim();
    if (!n || n.length > 150) {
      res.status(400).json({ error: 'Item name cannot be empty' });
      return;
    }
    data.name = n;
  }
  if (data.quantity !== undefined && data.quantity !== null) {
    const q = Number(data.quantity);
    if (Number.isNaN(q) || q <= 0 || q > 100000) {
      res.status(400).json({ error: 'Quantity must be greater than zero' });
      return;
    }
    data.quantity = q;
  }
  if (data.estimated_price !== undefined && data.estimated_price !== null) {
    const ep = Number(data.estimated_price);
    if (Number.isNaN(ep) || ep < 0 || ep > 1000000) {
      res.status(400).json({ error: 'Price cannot be negative' });
      return;
    }
    data.estimated_price = ep;
  }

  const updated = updateCartItem(sessionId, itemId, data);
  if (!updated) {
    res.status(404).json({ error: 'Item not found' });
    return;
  }
  const budget = replenishmentService.getBudgetSummary(sessionId);
  eventManager.broadcastToSession(sessionId, 'cart.updated', {
    action: 'item_updated',
    item: updated,
    budget,
  });
  res.json({ success: true, item: updated, budget });
});

app.post('/api/cart/:itemId/toggle', (req, res) => {
  const ok = toggleCartItem(req.kmSessionId, Number(req.params.itemId));
  if (!ok) {
    res.status(404).json({ error: 'Item not found' });
    return;
  }
  res.json({ success: true });
});

app.delete('/api/cart/:itemId', (req, res) => {
  const sessionId = req.kmSessionId;
  const itemId = Number(req.params.itemId);
  const ok = removeCartItem(sessionId, itemId, true);
  if (!ok) {
    res.status(404).json({ error: 'Item not found' });
    return;
  }
  const budget = replenishmentService.getBudgetSummary(sessionId);
  const lastUndo = getLastCartUndo(sessionId);
  eventManager.broadcastToSession(sessionId, 'cart.updated', {
    action: 'item_deleted',
    item_id: itemId,
    budget,
  });
  res.json({
    success: true,
    id: itemId,
    budget,
    can_undo: Boolean(lastUndo),
    message: 'Item removed from cart.',
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 4. PRICE INTELLIGENCE API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/price-intelligence/summary', (req, res) => {
  res.json(priceService.getPriceIntelligenceSummary(req.kmSessionId));
});

app.get('/api/price-intelligence/pantry-value', (req, res) => {
  res.json(priceService.calculatePantryValue(req.kmSessionId));
});

app.get('/api/price-intelligence/history', (req, res) => {
  const productName = String(req.query.product || req.query.name || '').trim();
  if (!productName) {
    res.status(400).json({ error: 'Product name is required' });
    return;
  }
  res.json(priceService.getProductPriceHistory(req.kmSessionId, productName));
});

app.get('/api/price-intelligence/spending', (req, res) => {
  res.json(priceService.getSpendingAnalytics(req.kmSessionId));
});

app.get(/^\/api\/price-intelligence\/benchmark\/(.+)$/, (req, res) => {
  const productName = decodeURIComponent(String(req.params[0] || ''));
  const qty = Number(req.query.quantity || 1.0) || 1.0;
  const unit = String(req.query.unit || 'pcs').trim();
  const [price, priceType, meta] = priceService.getBenchmarkForProduct(
    req.kmSessionId,
    productName,
    qty,
    unit
  );
  res.json({ product_name: productName, quantity: qty, unit, price, price_type: priceType, meta });
});

app.post('/api/price-intelligence/purchases', (req, res) => {
  const data = req.body || {};
  const productName = String(data.product_name || data.name || '').trim();
  if (!productName) {
    res.status(400).json({ error: 'Product name is required' });
    return;
  }
  const qty = Number(data.quantity || 1.0) || 1.0;
  const unit = String(data.unit || 'pcs').trim();
  const price = Number(data.purchase_price !== undefined ? data.purchase_price : data.price || 0);
  if (Number.isNaN(price) || price < 0) {
    res.status(400).json({ error: 'Purchase price cannot be negative' });
    return;
  }

  const record = priceService.recordPurchase({
    sessionId: req.kmSessionId,
    productName,
    quantity: qty,
    unit,
    purchasePrice: price,
    purchaseDate: data.purchase_date ?? null,
    storeName: data.store_name ?? null,
    category: String(data.category || 'General').trim(),
    inventoryId: data.inventory_id ?? null,
  });

  if (!record) {
    res.status(400).json({ error: 'Failed to record purchase or zero price specified' });
    return;
  }
  res.status(201).json({ success: true, purchase: record });
});

app.delete('/api/price-intelligence/purchases/:purchaseId', (req, res) => {
  const purchaseId = Number(req.params.purchaseId);
  const ok = priceService.deletePurchaseRecord(req.kmSessionId, purchaseId);
  if (!ok) {
    res.status(404).json({ error: 'Record not found or already deleted' });
    return;
  }
  res.json({ success: true, id: purchaseId });
});

// ───────────────────────────────────────────────────────────────────────────
// 5. INSIGHTS API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/insights/data', (req, res) => {
  const dateRange = String(req.query.range || 'all').trim();
  const category = req.query.category ? String(req.query.category).trim() : null;
  res.json(insightsService.getInsights(req.kmSessionId, dateRange, category));
});

app.get('/api/insights/coach', async (req, res) => {
  try {
    const brief = await mealPlanService.getKitchenCoachBrief(req.kmSessionId);
    res.json(brief);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Unable to generate coaching brief' });
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 5B. GLOBAL COMMAND PALETTE SEARCH API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/search', (req, res) => {
  const sessionId = req.kmSessionId;
  const q = String(req.query.q || '').trim().toLowerCase();

  const allPages = [
    { title: 'My Kitchen', subtitle: 'Pantry inventory, expiry status & bill scan', url: '/kitchen', group: 'Pages' },
    { title: 'Use First', subtitle: 'Priority queue for items expiring soon', url: '/use-first', group: 'Pages' },
    { title: 'Meal Planner', subtitle: 'AI 7-day weekly meal planner & grocery sync', url: '/meal-planner', group: 'Pages' },
    { title: 'Food Rescue', subtitle: 'Recipes using your pantry with step-by-step Cook Mode', url: '/food-rescue', group: 'Pages' },
    { title: 'Smart Cart', subtitle: 'Auto-replenishment shopping list & checkout to pantry', url: '/cart', group: 'Pages' },
    { title: 'Price Intel', subtitle: 'Grocery price tracking, store comparison & spend analytics', url: '/price-intelligence', group: 'Pages' },
    { title: 'Insights', subtitle: 'Waste analytics, freshness score & AI Kitchen Coach', url: '/insights', group: 'Pages' },
    { title: 'Settings', subtitle: 'Dietary preferences, allergens, targets & backup', url: '/settings', group: 'Pages' },
  ];

  const pages = q
    ? allPages.filter((p) => p.title.toLowerCase().includes(q) || p.subtitle.toLowerCase().includes(q))
    : allPages;

  const inventory = inventoryService.getInventory(sessionId, null, 'active');
  const pantry = (q
    ? inventory.filter((i) => i.name.toLowerCase().includes(q) || (i.category || '').toLowerCase().includes(q))
    : inventory.slice(0, 5)
  ).slice(0, 6).map((i) => ({
    id: i.id,
    name: i.name,
    category: i.category,
    quantity: i.quantity,
    unit: i.unit,
    badge_text: i.badge_text,
    status: i.status,
    url: '/kitchen',
  }));

  const matchedRecipes = recipeService.matchRecipesForUser(sessionId);
  const recipes = (q
    ? matchedRecipes.filter(
        (r) =>
          String(r.title || '').toLowerCase().includes(q) ||
          (r.available_items || []).some((ing: string) => ing.toLowerCase().includes(q))
      )
    : matchedRecipes.slice(0, 4)
  ).slice(0, 5).map((r) => ({
    id: r.id,
    title: r.title,
    match_percentage: r.match_percentage,
    prep_time: `${r.cooking_time_minutes || r.cook_time || 20} min`,
    url: '/food-rescue',
  }));

  const catalog = q.length >= 2
    ? productLookupService.searchProducts(q, 4).map((p) => ({
        product_name: p.product_name,
        category: p.category,
        url: '/kitchen',
      }))
    : [];

  res.json({ query: q, pages, pantry, recipes, catalog });
});

// ───────────────────────────────────────────────────────────────────────────
// 5C. GOOGLE SEARCH GROUNDING API (Gemini 4 Hydrogen + googleSearch)
// ───────────────────────────────────────────────────────────────────────────

app.post('/api/search/grounded', async (req, res) => {
  try {
    const queryText = String(req.body?.query || '').trim();
    const rawMode = String(req.body?.mode || 'general').trim().toLowerCase();
    const allowedModes: GroundedSearchMode[] = ['price', 'safety', 'nutrition', 'recipe', 'general'];
    const mode: GroundedSearchMode = allowedModes.includes(rawMode as GroundedSearchMode)
      ? (rawMode as GroundedSearchMode)
      : 'general';
    const region = String(req.body?.region || 'India').trim().slice(0, 60) || 'India';

    if (!queryText) {
      res.status(400).json({ error: 'Search query is required.' });
      return;
    }

    const result = await searchGroundingService.searchKitchenWeb(queryText, mode, region);
    res.json({ success: true, result });
  } catch (err: any) {
    const msg = err?.message || 'Google Search grounding request failed.';
    res.status(500).json({ success: false, error: msg });
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 5D. FIREBASE AUTH SESSION & FIRESTORE CLOUD HYDRATION BRIDGE
// ───────────────────────────────────────────────────────────────────────────

app.post('/api/auth/session', (req, res) => {
  const uid = String(req.body?.uid || '').trim();
  if (!uid || uid.length > 128 || !/^[a-zA-Z0-9_\-]+$/.test(uid)) {
    res.status(400).json({ error: 'Valid Firebase user ID is required.' });
    return;
  }

  const targetSessionId = `user_${uid}`;
  const switched = req.kmSessionId !== targetSessionId;
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';

  res.cookie('km_session_id', signSessionId(targetSessionId), {
    httpOnly: true,
    sameSite: isHttps ? 'none' : 'lax',
    secure: isHttps,
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });

  store.ensureUserSession(targetSessionId, (sid) => {
    inventoryService.seedDemoPantryItems(sid);
  });

  res.json({ success: true, sessionId: targetSessionId, switched });
});

app.post('/api/auth/logout', (req, res) => {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.cookie('km_session_id', signSessionId('km_default_session'), {
    httpOnly: true,
    sameSite: isHttps ? 'none' : 'lax',
    secure: isHttps,
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
  res.json({ success: true });
});

app.post('/api/cloud/hydrate', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};

  // 1. Hydrate user profile, health preferences, and cart settings
  const profile = data.profile;
  if (profile && typeof profile === 'object') {
    const user = store.ensureUserSession(sessionId);
    if (profile.theme === 'dark' || profile.theme === 'light') user.theme = profile.theme;
    if (typeof profile.language === 'string') user.language = profile.language.slice(0, 16);
    if (typeof profile.dietMode === 'string') user.diet_mode = profile.dietMode.slice(0, 32);
    if (typeof profile.skillLevel === 'string') user.skill_level = profile.skillLevel.slice(0, 32);
    if (Array.isArray(profile.allergies)) {
      user.allergies = profile.allergies.map((a: any) => String(a).trim()).filter(Boolean).slice(0, 20);
    }
    if (Number.isFinite(Number(profile.dailyCalorieTarget))) {
      user.daily_calorie_target = Number(profile.dailyCalorieTarget);
    }
    if (Number.isFinite(Number(profile.dailyProteinTarget))) {
      user.daily_protein_target = Number(profile.dailyProteinTarget);
    }

    const hp = store.getOrCreateHealthProfile(sessionId);
    if (Array.isArray(profile.allergies)) {
      hp.allergies = profile.allergies.map((a: any) => String(a).trim()).filter(Boolean).slice(0, 20);
    }
    if (Array.isArray(profile.conditions)) {
      hp.conditions = profile.conditions.map((c: any) => String(c).trim()).filter(Boolean).slice(0, 20);
    }
    if (typeof profile.dietMode === 'string') hp.diet = profile.dietMode.slice(0, 32);
    hp.updated_at = nowTimestamp();

    const cs = store.cartSettings.get(sessionId);
    if (cs) {
      if (Number.isFinite(Number(profile.budgetLimit))) cs.budget_limit = Number(profile.budgetLimit);
      if (typeof profile.budgetCurrency === 'string') cs.budget_currency = profile.budgetCurrency.slice(0, 8);
      if (typeof profile.autoReplenishEnabled === 'boolean') cs.auto_replenish_enabled = profile.autoReplenishEnabled;
      if (Number.isFinite(Number(profile.thresholdDays))) cs.threshold_days = Number(profile.thresholdDays);
    }
  }

  // 2. Hydrate pantry items
  if (Array.isArray(data.pantryItems)) {
    store.inventory = store.inventory.filter((i) => i.session_id !== sessionId);
    for (const item of data.pantryItems.slice(0, 200)) {
      const id = Number(item.legacyId) > 0 ? Math.floor(Number(item.legacyId)) : store.nextId('inventory');
      store.bumpSeqAtLeast('inventory', id);
      store.inventory.push({
        id,
        session_id: sessionId,
        name: String(item.name || 'Pantry Item').slice(0, 140),
        category: String(item.category || 'General').slice(0, 60),
        quantity: Number(item.quantity ?? 1),
        initial_quantity: Number(item.initialQuantity ?? item.quantity ?? 1),
        unit: String(item.unit || 'pcs').slice(0, 32),
        expiry_date: item.expiryDate ? String(item.expiryDate).slice(0, 32) : null,
        date_type: String(item.dateType || 'best_before').slice(0, 32),
        expiry_confidence: 'high',
        expiry_source: 'firestore',
        status:
          item.status === 'consumed' || item.status === 'discarded' ? item.status : 'active',
        cost: Number(item.cost ?? 0),
        purchase_date: item.purchaseDate ? String(item.purchaseDate).slice(0, 32) : null,
        store_name: item.storeName ? String(item.storeName).slice(0, 100) : null,
        added_at: nowTimestamp(),
        consumed_at: item.status === 'consumed' ? nowTimestamp() : null,
        discarded_at: item.status === 'discarded' ? nowTimestamp() : null,
      });
    }
  }

  // 3. Hydrate Smart Cart items
  if (Array.isArray(data.cartItems)) {
    store.shoppingList = store.shoppingList.filter((c) => c.session_id !== sessionId);
    for (const c of data.cartItems.slice(0, 150)) {
      const cid = Number(c.legacyId) > 0 ? Math.floor(Number(c.legacyId)) : store.nextId('cart');
      store.bumpSeqAtLeast('cart', cid);
      store.shoppingList.push({
        id: cid,
        session_id: sessionId,
        name: String(c.name || 'Grocery Item').slice(0, 140),
        quantity: Number(c.quantity ?? 1),
        unit: String(c.unit || 'pcs').slice(0, 32),
        is_checked: c.isChecked ? 1 : 0,
        origin: String(c.origin || 'manual').slice(0, 40),
        reason: c.reason ? String(c.reason).slice(0, 240) : null,
        source_inventory_id: null,
        barcode: null,
        brand: null,
        estimated_price: Number(c.estimatedPrice ?? 0),
        price_type: 'benchmark',
        is_confirmed: 1,
        category: String(c.category || 'General').slice(0, 60),
        created_at: nowTimestamp(),
        updated_at: nowTimestamp(),
      });
    }
  }

  // 4. Hydrate Weekly Meal Plan
  if (data.mealPlan && Array.isArray(data.mealPlan.days) && data.mealPlan.days.length > 0) {
    store.mealPlans.set(sessionId, {
      session_id: sessionId,
      focus: String(data.mealPlan.focus || 'balanced'),
      diet: String(data.mealPlan.diet || 'non-veg'),
      generated_at: nowTimestamp(),
      engine: String(data.mealPlan.engine || 'firestore-cloud'),
      pantry_items_rescued: Array.isArray(data.mealPlan.pantryItemsRescued)
        ? data.mealPlan.pantryItemsRescued
        : [],
      days: data.mealPlan.days.slice(0, 7),
    });
  }

  // 5. Hydrate Purchases
  if (Array.isArray(data.purchases)) {
    store.productPurchases = store.productPurchases.filter((p) => p.session_id !== sessionId);
    for (const p of data.purchases.slice(0, 200)) {
      const pid = Number(p.legacyId) > 0 ? Math.floor(Number(p.legacyId)) : store.nextId('purchase');
      store.bumpSeqAtLeast('purchase', pid);
      store.productPurchases.push({
        id: pid,
        session_id: sessionId,
        inventory_id: null,
        product_name: String(p.productName || 'Grocery').slice(0, 140),
        category: String(p.category || 'General').slice(0, 60),
        quantity: Number(p.quantity ?? 1),
        unit: String(p.unit || 'pcs').slice(0, 32),
        purchase_price: Number(p.purchasePrice ?? 0),
        unit_price: Number(p.unitPrice ?? 0),
        purchase_date: String(p.purchaseDate || nowTimestamp().slice(0, 10)).slice(0, 32),
        store_name: p.storeName ? String(p.storeName).slice(0, 100) : null,
        currency: String(p.currency || '₹').slice(0, 8),
        created_at: nowTimestamp(),
      });
    }
  }

  res.json({
    success: true,
    hydrated: {
      pantry: store.inventory.filter((i) => i.session_id === sessionId).length,
      cart: store.shoppingList.filter((c) => c.session_id === sessionId).length,
      purchases: store.productPurchases.filter((p) => p.session_id === sessionId).length,
      hasMealPlan: store.mealPlans.has(sessionId),
    },
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 6. PRODUCTS & HEALTH PROFILE API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/products/suggest', async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) {
    res.json({ local: [], ai: [], combined: [] });
    return;
  }
  const localMatches = productLookupService.searchProducts(query, 8);
  const localNames = localMatches.map((p) => p.product_name);

  let aiNames: string[] = [];
  if (query.length >= 3 && localMatches.length < 6) {
    const rawAi = await productLookupService.getAiSuggestions(query);
    const localSet = new Set(localNames.map((n) => n.toLowerCase()));
    aiNames = rawAi.filter((n) => !localSet.has(n.toLowerCase()));
  }

  res.json({
    local: localMatches,
    ai: aiNames,
    combined: [...localNames, ...aiNames].slice(0, 12),
  });
});

app.post('/api/products/lookup', async (req, res) => {
  const productName = String(req.body?.product_name || '').trim();
  if (!productName) {
    res.status(400).json({ error: 'Product name is required' });
    return;
  }
  const productInfo = await productLookupService.fetchIngredients(productName);
  const profile = store.getOrCreateHealthProfile(req.kmSessionId);
  const healthCheck = productLookupService.checkHealthProfile(
    productInfo.classification || {},
    profile,
    productInfo.nutrition || {}
  );
  const verdict = productInfo.verdict || {};
  const userMatch = checkUserMatch(verdict, profile);

  res.json({
    product_name: productInfo.product_name,
    ingredients: productInfo.ingredients || [],
    classification: productInfo.classification || {},
    nutrition: productInfo.nutrition || {},
    verdict,
    user_match: userMatch,
    confidence: productInfo.confidence || 'high',
    source: productInfo.source || 'Curated Catalog Database',
    health_check: healthCheck,
  });
});

app.post('/api/products/save', (req, res) => {
  const data = req.body || {};
  const name = String(data.product_name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Product name is required' });
    return;
  }
  const newItem = inventoryService.addItem({
    sessionId: req.kmSessionId,
    name,
    category: String(data.category || 'Pantry').trim(),
    quantity: Number(data.quantity || 1.0) || 1.0,
    unit: String(data.unit || 'pcs').trim(),
    expiryDate: data.expiry_date ?? null,
    dateType: String(data.date_type || (data.expiry_date ? 'expiry' : 'unknown')).trim(),
    expirySource: data.expiry_date ? 'product_lookup' : 'manual',
    cost: Number(data.cost || 0) || 0,
    purchaseDate: data.purchase_date ?? null,
    storeName: data.store_name ?? null,
  });
  eventManager.broadcastToSession(req.kmSessionId, 'inventory.updated', {
    action: 'added',
    item: newItem,
  });
  res.status(201).json({ success: true, item: newItem });
});

app.get('/api/health-profile', (req, res) => {
  res.json(store.getOrCreateHealthProfile(req.kmSessionId));
});

app.post('/api/health-profile', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};
  const profile = store.getOrCreateHealthProfile(sessionId);

  if (Array.isArray(data.allergies)) profile.allergies = data.allergies.map(String);
  if (Array.isArray(data.conditions)) profile.conditions = data.conditions.map(String);
  if (data.diet) profile.diet = String(data.diet).trim().toLowerCase();
  profile.updated_at = nowTimestamp();

  const user = store.ensureUserSession(sessionId);
  user.allergies = [...profile.allergies];
  user.diet_mode = profile.diet;

  eventManager.broadcastToSession(sessionId, 'health_profile.updated', profile);
  res.json(profile);
});

app.post('/api/health-profile/allergy', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};
  const canonical = String(data.canonical || '').trim().toLowerCase();
  const raw = String(data.raw || '').trim();
  const target = canonical || raw.toLowerCase();
  if (!target) {
    res.status(400).json({ error: 'Allergen identifier is required' });
    return;
  }

  const profile = store.getOrCreateHealthProfile(sessionId);
  if (!profile.allergies.some((a) => a.toLowerCase() === target)) {
    profile.allergies.push(target);
  }
  profile.updated_at = nowTimestamp();

  const user = store.ensureUserSession(sessionId);
  user.allergies = [...profile.allergies];

  eventManager.broadcastToSession(sessionId, 'health_profile.updated', profile);
  res.json({ success: true, added: target, profile });
});

// ───────────────────────────────────────────────────────────────────────────
// 7. SCAN API (PACKAGE OCR, BILL SCANNER, CUSTOM INGREDIENTS)
// ───────────────────────────────────────────────────────────────────────────

app.post('/api/scan/package', async (req, res) => {
  const imageData = req.body?.image;
  if (!imageData) {
    res.status(400).json({ error: 'Image data is required' });
    return;
  }
  if (String(imageData).length > 20_000_000) {
    res.status(400).json({ error: 'Image payload too large (max 15MB)' });
    return;
  }
  const result = await visionService.scanPackageExpiry(String(imageData));
  res.json(result);
});

app.post('/api/scan/report-wrong-data', (req, res) => {
  const data = req.body || {};
  const barcode = String(data.barcode || '').trim().slice(0, 50);
  const productName = String(data.product_name || '').trim().slice(0, 150);
  const correction = String(data.correction || '').trim().slice(0, 500);
  if (!productName && !barcode) {
    res.status(400).json({ error: 'Product name or barcode is required' });
    return;
  }
  store.wrongDataReports.push({
    id: store.nextId('report'),
    session_id: req.kmSessionId,
    barcode,
    product_name: productName,
    correction,
    reported_at: nowTimestamp(),
  });
  res.json({
    success: true,
    message: 'Thank you! Your feedback has been logged for catalog verification.',
  });
});

app.post('/api/scan/analyze-ingredients', (req, res) => {
  const data = req.body || {};
  const productName = String(data.product_name || 'Packaged Food').trim();
  const ingredientsText = String(data.ingredients_text || '').trim();
  if (!ingredientsText) {
    res.status(400).json({ error: 'Ingredients text is required' });
    return;
  }
  const user = store.ensureUserSession(req.kmSessionId);
  const analysis = productLookupService.analyzeCustomIngredients(
    {
      product_name: productName,
      brand: data.brand || 'Custom Item',
      category: data.category || 'General',
      ingredients_text: ingredientsText,
      nutriments: data.nutriments || {},
      source: 'Physical Package Text',
    },
    user.allergies || [],
    user.diet_mode || 'all'
  );
  res.json(analysis);
});

app.post('/api/scan/bill', async (req, res) => {
  const imageData = req.body?.image;
  if (!imageData) {
    res.status(400).json({ error: 'Bill image is required' });
    return;
  }
  if (String(imageData).length > 20_000_000) {
    res.status(400).json({ error: 'Bill image too large (max 15MB)' });
    return;
  }
  const items = await visionService.scanGroceryBill(String(imageData));
  res.json({ items });
});

app.post('/api/scan/bill/confirm', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};
  const items = Array.isArray(data.items) ? data.items : [];
  const batchStore = String(data.store_name || '').trim() || null;
  const batchDate = String(data.purchase_date || '').trim() || null;

  const added: any[] = [];
  for (const it of items) {
    const name = String(it?.name || '').trim();
    if (!name) continue;
    const qty = Math.max(Number(it.quantity || 1.0) || 1.0, 0.001);
    const price = Math.max(
      Number(it.price !== undefined && it.price !== null ? it.price : it.cost || 0) || 0,
      0
    );
    const exp = it.expiry_date || null;
    const newItem = inventoryService.addItem({
      sessionId,
      name,
      category: String(it.category || 'General').trim(),
      quantity: qty,
      unit: String(it.unit || 'pcs').trim(),
      expiryDate: exp,
      dateType: it.date_type || (exp ? 'expiry' : 'unknown'),
      expirySource: exp ? 'manual' : 'receipt_confirmed',
      cost: price,
      purchaseDate: it.purchase_date || batchDate,
      storeName: it.store_name || batchStore,
    });
    added.push(newItem);
  }

  eventManager.broadcastToSession(sessionId, 'notification.new', {
    title: 'Grocery Items Added',
    message: `Successfully added ${added.length} items from your receipt to your pantry.`,
    type: 'success',
  });
  res.status(201).json({ added_count: added.length, items: added });
});

app.get('/api/scan/history', (req, res) => {
  const history = store.productScans
    .filter((s) => s.session_id === req.kmSessionId)
    .sort((a, b) => b.id - a.id)
    .slice(0, 20);
  res.json(history);
});

// ───────────────────────────────────────────────────────────────────────────
// 8. SETTINGS API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/settings', (req, res) => {
  res.json(store.ensureUserSession(req.kmSessionId));
});

app.post('/api/settings', (req, res) => {
  const sessionId = req.kmSessionId;
  const data = req.body || {};
  const user = store.ensureUserSession(sessionId);

  if (data.theme !== undefined) user.theme = String(data.theme).trim();
  if (data.language !== undefined) user.language = String(data.language).trim();
  if (data.diet_mode !== undefined) user.diet_mode = String(data.diet_mode).trim();
  if (data.skill_level !== undefined) user.skill_level = String(data.skill_level).trim();
  if (Array.isArray(data.allergies)) user.allergies = data.allergies.map(String);
  if (data.daily_calorie_target !== undefined) {
    const cal = Number(data.daily_calorie_target);
    if (!Number.isNaN(cal) && cal >= 1000 && cal <= 5000) user.daily_calorie_target = Math.round(cal);
  }
  if (data.daily_protein_target !== undefined) {
    const pro = Number(data.daily_protein_target);
    if (!Number.isNaN(pro) && pro >= 20 && pro <= 300) user.daily_protein_target = Math.round(pro);
  }

  // Sync with health profile
  const profile = store.getOrCreateHealthProfile(sessionId);
  profile.allergies = [...user.allergies];
  profile.diet = user.diet_mode === 'all' ? 'non-veg' : user.diet_mode;
  profile.updated_at = nowTimestamp();

  eventManager.broadcastToSession(sessionId, 'settings.updated', user);
  res.json(user);
});

app.post('/api/settings/reset', (req, res) => {
  const sessionId = req.kmSessionId;
  store.resetSession(sessionId);
  eventManager.broadcastToSession(sessionId, 'data.reset', { reset: true });
  res.json({ success: true, message: 'All session data has been reset to defaults' });
});

app.get('/api/settings/export', (req, res) => {
  const sessionId = req.kmSessionId;
  res.json({
    version: '2.1',
    exported_at: new Date().toISOString(),
    user_profile: store.ensureUserSession(sessionId),
    kitchen_inventory: inventoryService.getInventory(sessionId),
    shopping_cart: getCartItems(sessionId),
    cart_settings: store.getCartSettings(sessionId),
    product_purchases: priceService.getProductPurchases(sessionId, undefined, 500),
    food_waste: store.foodWaste.filter((w) => w.session_id === sessionId),
    reminders: store.reminders.filter((r) => r.session_id === sessionId),
    product_scans: store.productScans.filter((s) => s.session_id === sessionId),
    health_profile: store.getOrCreateHealthProfile(sessionId),
    meal_plan: store.mealPlans.get(sessionId) || null,
  });
});

app.post('/api/settings/import', (req, res) => {
  const sessionId = req.kmSessionId;
  const payload = req.body;
  if (!payload || typeof payload !== 'object') {
    res.status(400).json({ error: 'Invalid backup JSON file.' });
    return;
  }

  store.resetSession(sessionId);
  const user = store.ensureUserSession(sessionId);

  if (payload.user_profile && typeof payload.user_profile === 'object') {
    const up = payload.user_profile;
    if (up.theme) user.theme = String(up.theme);
    if (up.language) user.language = String(up.language);
    if (up.diet_mode) user.diet_mode = String(up.diet_mode);
    if (up.skill_level) user.skill_level = String(up.skill_level);
    if (Array.isArray(up.allergies)) user.allergies = up.allergies.map(String);
    if (up.daily_calorie_target) user.daily_calorie_target = Number(up.daily_calorie_target) || 2000;
    if (up.daily_protein_target) user.daily_protein_target = Number(up.daily_protein_target) || 65;
  }

  if (payload.health_profile && typeof payload.health_profile === 'object') {
    const hp = store.getOrCreateHealthProfile(sessionId);
    if (Array.isArray(payload.health_profile.allergies)) hp.allergies = payload.health_profile.allergies.map(String);
    if (Array.isArray(payload.health_profile.conditions)) hp.conditions = payload.health_profile.conditions.map(String);
    if (payload.health_profile.diet) hp.diet = String(payload.health_profile.diet);
    hp.updated_at = nowTimestamp();
  }

  if (payload.cart_settings && typeof payload.cart_settings === 'object') {
    store.updateCartSettings(sessionId, payload.cart_settings);
  }

  let restoredInventory = 0;
  if (Array.isArray(payload.kitchen_inventory)) {
    for (const it of payload.kitchen_inventory.slice(0, 200)) {
      if (!it || !it.name) continue;
      inventoryService.addItem({
        sessionId,
        name: String(it.name).trim(),
        category: String(it.category || 'General').trim(),
        quantity: Math.max(Number(it.quantity || 1), 0.1),
        unit: String(it.unit || 'pcs').trim(),
        expiryDate: it.expiry_date || null,
        cost: Math.max(Number(it.cost || 0), 0),
        purchaseDate: it.purchase_date || null,
        storeName: it.store_name || null,
      });
      restoredInventory++;
    }
  }

  let restoredCart = 0;
  if (Array.isArray(payload.shopping_cart)) {
    for (const c of payload.shopping_cart.slice(0, 150)) {
      if (!c || !c.name) continue;
      addCartItem({
        sessionId,
        name: String(c.name).trim(),
        quantity: Math.max(Number(c.quantity || 1), 0.1),
        unit: String(c.unit || 'pcs').trim(),
        origin: String(c.origin || 'manual'),
        reason: c.reason || null,
        estimatedPrice: c.estimated_price !== undefined && c.estimated_price !== null ? Number(c.estimated_price) : null,
        category: String(c.category || 'General'),
      });
      restoredCart++;
    }
  }

  if (payload.meal_plan && Array.isArray(payload.meal_plan.days)) {
    store.mealPlans.set(sessionId, {
      ...payload.meal_plan,
      session_id: sessionId,
    });
  }

  eventManager.broadcastToSession(sessionId, 'inventory.updated', { action: 'backup_restored' });
  res.json({
    success: true,
    restored_inventory: restoredInventory,
    restored_cart: restoredCart,
    message: `Restored ${restoredInventory} pantry item(s) and ${restoredCart} cart item(s) from backup.`,
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 9. REAL-TIME SSE EVENTS & EXPIRY ALERTS
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/events', (req, res) => {
  const sessionId = req.kmSessionId;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  eventManager.subscribe(sessionId, res);

  const initPayload = {
    event: 'connected',
    data: { session_id: sessionId, status: 'active' },
    timestamp: Math.floor(Date.now() / 1000),
  };
  res.write(`event: connected\ndata: ${JSON.stringify(initPayload)}\n\n`);

  try {
    const alerts = inventoryService.getActiveExpiryAlerts(sessionId);
    if (alerts.length > 0) {
      const alertPayload = {
        event: 'expiry.alert',
        data: alerts[0],
        timestamp: Math.floor(Date.now() / 1000),
      };
      res.write(`event: expiry.alert\ndata: ${JSON.stringify(alertPayload)}\n\n`);
    }
  } catch {
    // Non-fatal
  }

  const heartbeat = setInterval(() => {
    try {
      res.write(`: heartbeat ${Math.floor(Date.now() / 1000)}\n\n`);
    } catch {
      clearInterval(heartbeat);
      eventManager.unsubscribe(sessionId, res);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    eventManager.unsubscribe(sessionId, res);
  });
});

app.get('/api/expiry/alerts', (req, res) => {
  res.json(inventoryService.getActiveExpiryAlerts(req.kmSessionId));
});

// ───────────────────────────────────────────────────────────────────────────
// 10. MAYA AI 3.0 VOICE & CHAT API
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/maya/status', (req, res) => {
  const sessionId = req.kmSessionId;
  const pending = mayaContextService.getPendingAction(sessionId);
  const briefing = mayaService.getKitchenBriefing(sessionId, String(req.query.lang || 'en'));
  res.json({
    status: 'ready',
    name: 'Maya AI 3.0',
    version: '3.0.0',
    session_id: sessionId,
    ai_powered: briefing.ai_powered,
    tts_available: briefing.tts_available,
    transcribe_available: briefing.transcribe_available,
    urgent_count: briefing.urgent_count,
    languages: [
      { code: 'en', name: 'English', locale: 'en-US' },
      { code: 'ta', name: 'தமிழ் (Tamil)', locale: 'ta-IN' },
    ],
    wake_word: 'Hey Maya',
    wake_phrases: ['Hey Maya', 'Maya'],
    commands_count: mayaService.getCommandRegistryMetadata().length,
    has_pending_confirmation: Boolean(pending),
    pending_prompt: pending ? pending.prompt : null,
  });
});

app.get('/api/maya/commands', (_req, res) => {
  res.json({ commands: mayaService.getCommandRegistryMetadata() });
});

app.get('/api/maya/briefing', (req, res) => {
  const lang = String(req.query.lang || 'en');
  res.json(mayaService.getKitchenBriefing(req.kmSessionId, lang));
});

app.post('/api/maya/chat', async (req, res) => {
  const text = String(req.body?.text || '').trim();
  const language = String(req.body?.language || 'en');
  const pageContext = String(req.body?.page_context || '/kitchen').slice(0, 120);
  const image = req.body?.image ? String(req.body.image) : null;
  const privacyMode = Boolean(req.body?.privacy_mode);

  if (!text && !image) {
    res.status(400).json({ error: 'Empty utterance or image' });
    return;
  }
  if (image && image.length > 20_000_000) {
    res.status(400).json({ error: 'Image payload too large (max 15MB)' });
    return;
  }

  try {
    const result = await mayaService.processQuery(req.kmSessionId, text, language, {
      pageContext,
      imageBase64: image,
      privacyMode,
    });
    res.json(result);
  } catch (err) {
    console.error('[Maya Chat] Unhandled error:', err);
    res.status(500).json({ error: 'Failed to process Maya command' });
  }
});

app.post('/api/maya/tts', async (req, res) => {
  if (req.body?.privacy_mode) {
    res.json({ fallback: true, privacy_mode: true });
    return;
  }
  const text = String(req.body?.text || '').trim();
  const language = String(req.body?.language || 'en');
  if (!text) {
    res.status(400).json({ error: 'Text is required for speech synthesis' });
    return;
  }
  const audio = await mayaService.synthesizeSpeech(text, language);
  if (!audio) {
    res.json({ fallback: true });
    return;
  }
  res.json(audio);
});

app.post('/api/maya/transcribe', async (req, res) => {
  if (req.body?.privacy_mode) {
    res.status(403).json({ error: 'Studio cloud transcription is disabled in Voice Privacy Mode.' });
    return;
  }
  const audio = String(req.body?.audio || '').trim();
  const mimeType = String(req.body?.mime_type || 'audio/webm').trim();
  const language = String(req.body?.language || 'en');
  if (!audio) {
    res.status(400).json({ error: 'Audio data is required' });
    return;
  }
  if (audio.length > 15_000_000) {
    res.status(400).json({ error: 'Audio recording too large' });
    return;
  }
  try {
    const transcript = await mayaService.transcribeAudio(audio, mimeType, language);
    res.json({ text: transcript });
  } catch (err) {
    console.warn('[Maya Transcribe] Error:', (err as Error)?.message || err);
    res.status(503).json({ error: 'Studio transcription unavailable; please use browser mic or text.' });
  }
});

app.post('/api/maya/confirm', async (req, res) => {
  const decision = String(req.body?.decision || 'yes').toLowerCase();
  const language = String(req.body?.language || 'en');
  const privacyMode = Boolean(req.body?.privacy_mode);
  const text = ['yes', 'confirm', 'true'].includes(decision) ? 'yes' : 'no';
  const result = await mayaService.processQuery(req.kmSessionId, text, language, { privacyMode });
  res.json(result);
});

app.post('/api/maya/clear', (req, res) => {
  mayaContextService.clearContext(req.kmSessionId);
  res.json({ success: true, message: 'Conversation context cleared' });
});

app.get('/api/maya/history', (req, res) => {
  res.json({ history: mayaContextService.getHistory(req.kmSessionId) });
});

// ───────────────────────────────────────────────────────────────────────────
// 11. HYBRID AI PLATFORM: HEALTH, MEMORY, PREFERENCES, WORKFLOWS, FORECASTS
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/ai/health', async (req, res) => {
  const privacy = req.query.privacy_mode === '1' || req.query.privacy_mode === 'true';
  const health = await aiProviderManager.getHealthSnapshot(privacy);
  const migrations = sqliteClient.getAppliedMigrations();
  res.json({ ...health, migrations_applied: migrations.length });
});

app.get('/api/inventory/predictions', (req, res) => {
  res.json(inventoryService.getDepletionPredictions(req.kmSessionId));
});

app.get('/api/price-intelligence/forecast', (req, res) => {
  res.json(priceService.getBudgetForecastAndAnomalies(req.kmSessionId));
});

app.get('/api/ai/memory', (req, res) => {
  const category = req.query.category ? String(req.query.category) : undefined;
  res.json({ memories: memoryService.listMemories(req.kmSessionId, category) });
});

app.post('/api/ai/memory', (req, res) => {
  const data = req.body || {};
  try {
    const rec = memoryService.upsertMemory({
      sessionId: req.kmSessionId,
      category: data.category || 'food_preference',
      key: String(data.key || data.mem_key || ''),
      value: String(data.value || data.mem_value || ''),
      source: 'user_ui',
    });
    res.status(201).json({ success: true, record: rec });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to save memory record' });
  }
});

app.delete('/api/ai/memory/:recordId', (req, res) => {
  const ok = memoryService.deleteMemory(req.kmSessionId, Number(req.params.recordId));
  if (!ok) {
    res.status(404).json({ error: 'Memory record not found' });
    return;
  }
  res.json({ success: true });
});

app.delete('/api/ai/memory', (req, res) => {
  const category = req.query.category ? String(req.query.category) : undefined;
  const cleared = memoryService.clearMemories(req.kmSessionId, category);
  res.json({ success: true, cleared });
});

app.get('/api/ai/preferences', (req, res) => {
  res.json(memoryService.getAiPreferences(req.kmSessionId));
});

app.post('/api/ai/preferences', (req, res) => {
  const updated = memoryService.updateAiPreferences(req.kmSessionId, req.body || {});
  res.json({ success: true, preferences: updated });
});

app.get('/api/ai/workflows', (req, res) => {
  res.json({ workflows: workflowEngine.listForSession(req.kmSessionId) });
});

app.post('/api/ai/workflows', async (req, res) => {
  const rawType = String(req.body?.type || 'fridge_expiry_rescue');
  const allowed: WorkflowType[] = ['fridge_expiry_rescue', 'weekly_shopping_prep', 'grocery_budget_analysis'];
  if (!allowed.includes(rawType as WorkflowType)) {
    res.status(400).json({ error: 'Unsupported workflow type' });
    return;
  }
  const wf = await workflowEngine.startWorkflow(req.kmSessionId, rawType as WorkflowType);
  res.status(201).json({ success: true, workflow: wf });
});

app.post('/api/ai/workflows/:workflowId/confirm', (req, res) => {
  const decision = req.body?.decision === 'no' ? 'no' : 'yes';
  const wf = workflowEngine.confirmWorkflow(req.kmSessionId, String(req.params.workflowId), decision);
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found' });
    return;
  }
  res.json({ success: true, workflow: wf });
});

app.post('/api/ai/workflows/:workflowId/cancel', (req, res) => {
  const wf = workflowEngine.cancelWorkflow(req.kmSessionId, String(req.params.workflowId));
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found' });
    return;
  }
  res.json({ success: true, workflow: wf });
});

app.get('/api/ai/logs', (req, res) => {
  res.json({ logs: aiAuditLogger.getExecutionLogs(req.kmSessionId, Number(req.query.limit || 30)) });
});

app.post('/api/ai/feedback', (req, res) => {
  const rating = Number(req.body?.rating) === -1 ? -1 : 1;
  const fb = memoryService.recordFeedback({
    sessionId: req.kmSessionId,
    rating,
    comment: req.body?.comment,
    messageId: req.body?.message_id ?? null,
  });
  res.status(201).json({ success: true, feedback: fb });
});

// 404 fallback renders Kitchen page
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({ error: 'Endpoint not found' });
    return;
  }
  const user = store.ensureUserSession(req.kmSessionId);
  res.status(404).render('kitchen.html', { active_page: 'kitchen', user });
});

export { app };

const PORT = Number(process.env.PORT) || 3000;
if (process.env.KM_NO_LISTEN !== '1') {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Kitchen Mate v2 running at http://0.0.0.0:${PORT}`);
  });
}
