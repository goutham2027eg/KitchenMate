import 'dotenv/config';
import crypto from 'crypto';
import http from 'http';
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
import { expiryReminderService } from './src/services/expiryReminderService.js';
import { webPushService } from './src/services/webPushService.js';
import { insightsService } from './src/services/insightsService.js';
import {
  checkUserMatch,
  productLookupService,
  visionService,
} from './src/services/productLookupService.js';
import { mealPlanService } from './src/services/mealPlanService.js';
import { sqliteClient } from './src/db/sqliteClient.js';
import { verifyFirebaseIdToken } from './src/security/firebaseTokenVerifier.js';
import { enforceStartupEnv, getSafeStartupSummary } from './src/security/envValidator.js';
import {
  AUTH_SESSION_TTL_MS,
  GUEST_SESSION_TTL_MS,
  deriveCsrfToken,
  generateGuestSessionId,
  registerSessionRecord,
  revokeSessionRecord,
  signSessionId,
  verifySignedSessionCookie,
} from './src/security/sessionAuth.js';
import { createRateLimiter, validateBrowserCsrf } from './src/security/csrfAndRateLimit.js';
import { sanitizeUntrustedInput } from './src/security/promptGuard.js';
import { aiProviderManager } from './src/ai/providers/providerManager.js';
import { getOllamaConfig } from './src/ai/providers/ollamaProvider.js';
import { memoryService } from './src/ai/memory/memoryService.js';
import { aiAuditLogger } from './src/ai/orchestrator/auditLogger.js';
import { autonomousPlanner } from './src/ai/planner/autonomousPlanner.js';
import { proactiveEngine } from './src/ai/proactive/proactiveEngine.js';
import { workflowEngine, WorkflowType } from './src/ai/workflows/workflowEngine.js';
import {
  GroundedSearchMode,
  searchGroundingService,
} from './src/services/searchGroundingService.js';
import {
  ScanMode,
  SmartScannerError,
  smartScannerService,
} from './src/services/smartScannerService.js';
import {
  attachVoiceWebSocketProxy,
  getInternalSecret,
  mountInternalBridgeRoutes,
  mountVoiceProxyRoutes,
  startVoiceBackendProcess,
  stopVoiceBackendProcess,
} from './src/voiceBridge.js';

// Validate environment configuration safely (never prints secrets)
enforceStartupEnv();

// Ensure versioned SQLite AI tables/migrations are initialized cleanly
sqliteClient.getDb();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Defense-in-depth: block HTTP requests targeting secrets, databases, backups, or VCS metadata
const BLOCKED_SENSITIVE_PATH_RX =
  /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.git(?:\/|$)|backups(?:\/|$)|cookies\.txt$|[^/]*\.(?:db|db-wal|db-shm|sqlite|sqlite3|bak|pem|key|p12)$)/i;
app.use((req: Request, res: Response, next: NextFunction) => {
  let decodedPath = req.path || '';
  try {
    decodedPath = decodeURIComponent(decodedPath);
  } catch {
    res.status(400).json({ error: 'Malformed request path' });
    return;
  }
  if (BLOCKED_SENSITIVE_PATH_RX.test(decodedPath) || decodedPath.includes('\0')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
});

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));
app.use(cookieParser());

// Internal loop-back bridge for the preserved Python Maya Voice Backend
mountInternalBridgeRoutes(app);

// Configure Nunjucks to render existing Jinja2-style templates cleanly
const templatesDir = path.join(process.cwd(), 'templates');
const njkEnv = nunjucks.configure(templatesDir, {
  autoescape: true,
  express: app,
  noCache: process.env.NODE_ENV !== 'production',
});

njkEnv.addFilter('tojson', (val: any) =>
  JSON.stringify(val ?? null)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/'/g, '\\u0027')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
);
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
const publicAssetsDir = path.join(process.cwd(), 'public', 'assets');
app.use('/static', express.static(staticDir, { maxAge: '1h' }));
app.use('/assets', express.static(publicAssetsDir, { maxAge: '7d' }));
app.use('/public/assets', express.static(publicAssetsDir, { maxAge: '7d' }));
app.get('/favicon.ico', (_req, res) => {
  res.type('image/svg+xml');
  res.sendFile(path.join(staticDir, 'img', 'favicon.svg'));
});
app.get('/manifest.json', (_req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(path.join(staticDir, 'manifest.json'));
});
app.get('/sw.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(staticDir, 'sw.js'));
});

// Session, CSRF & Rate Limit protection
const sessionCsrfTokens = new Map<string, string>();
const authRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 25, prefix: 'auth' });
const apiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 300, prefix: 'api' });
const aiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120, prefix: 'ai' });
const scanRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60, prefix: 'scan' });
const pushRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 30, prefix: 'push' });

// Baseline Security Headers (CSP, X-Content-Type-Options, Frame Guard, Referrer, HSTS)
app.use((req: Request, res: Response, next: NextFunction) => {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://apis.google.com https://accounts.google.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https: blob:; media-src 'self' blob: data:; connect-src 'self' ws: wss: https://*.googleapis.com https://apis.google.com https://accounts.google.com https://www.gstatic.com https://*.firebaseio.com https://*.firebaseapp.com wss://*.firebaseio.com wss://*.firestore.googleapis.com; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://apis.google.com https://*.google.com; frame-ancestors 'self' https://aistudio.google.com https://*.google.com https://*.usercontent.goog;"
  );
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

const MAX_CSRF_TOKENS = 5000;
function getOrCreateCsrf(sessionId: string): string {
  // Deterministic HMAC-derived token survives restarts and multi-tab reloads,
  // while rotating cleanly on sign-in / logout when sessionId changes.
  const token = deriveCsrfToken(sessionId);
  if (sessionCsrfTokens.size >= MAX_CSRF_TOKENS && !sessionCsrfTokens.has(sessionId)) {
    const oldest = sessionCsrfTokens.keys().next().value;
    if (oldest) sessionCsrfTokens.delete(oldest);
  }
  sessionCsrfTokens.set(sessionId, token);
  return token;
}

function parsePositiveIntParam(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > Number.MAX_SAFE_INTEGER) return null;
  return n;
}

function isValidDateFormat(dStr?: string | null): boolean {
  if (!dStr || ['none', 'null', '', 'undefined'].includes(String(dStr).trim().toLowerCase())) {
    return true;
  }
  const clean = String(dStr).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  const [y, m, d] = clean.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function commitSessionOrFail(req: Request, res: Response): boolean {
  const ok = store.persistSessionToDb(req.kmSessionId);
  if (!ok) {
    res.status(503).json({ error: 'Unable to persist change to database. Please retry.' });
    return false;
  }
  req.kmPersisted = true;
  return true;
}

declare global {
  namespace Express {
    interface Request {
      kmSessionId: string;
      kmCsrfToken: string;
      kmHasEstablishedSession: boolean;
      kmInvalidBearer?: boolean;
      kmAuthMethod?: 'cookie' | 'firebase_bearer';
      kmPersisted?: boolean;
    }
  }
}

// Session middleware (HMAC signed cookies + verified Firebase Bearer fallback + SQLite state recovery)
app.use(async (req: Request, res: Response, next: NextFunction) => {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const prodSecure = process.env.NODE_ENV === 'production' || isHttps;
  const cookieSid = req.cookies?.km_session_id;
  const isAuthLoginEndpoint = req.path === '/api/auth/session' && req.method === 'POST';

  if (isAuthLoginEndpoint && !cookieSid) {
    req.kmSessionId = 'pending_auth_exchange';
    req.kmCsrfToken = getOrCreateCsrf('pending_auth_exchange');
    next();
    return;
  }

  const verified = verifySignedSessionCookie(cookieSid);
  let sessionId = verified.sessionId;
  let authMethod: 'cookie' | 'firebase_bearer' = 'cookie';
  let hasEstablished = Boolean(
    cookieSid && !verified.needsSetCookie && !verified.tampered && !verified.expiredOrRevoked
  );

  // Fallback for embedded iframes where third-party session cookies are blocked by browser privacy rules:
  // If no valid authenticated user_* cookie was sent, allow a cryptographically verified Firebase Bearer ID token.
  const authHeader = String(req.headers.authorization || '');
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  let invalidBearer = false;
  if (
    bearerToken &&
    req.path !== '/api/auth/session' &&
    req.path !== '/api/auth/logout'
  ) {
    try {
      const verifiedUser = await verifyFirebaseIdToken(bearerToken);
      const bearerSessionId = `user_${verifiedUser.uid}`;
      if (sessionId.startsWith('user_') && sessionId !== bearerSessionId) {
        // Explicit conflicting identity between cookie and Authorization Bearer token
        invalidBearer = true;
      } else {
        registerSessionRecord({
          sessionId: bearerSessionId,
          kind: 'firebase',
          ownerUid: verifiedUser.uid,
          ttlMs: AUTH_SESSION_TTL_MS,
        });
        sessionId = bearerSessionId;
        authMethod = 'firebase_bearer';
        hasEstablished = true;
      }
    } catch {
      invalidBearer = true;
    }
  }

  if (authMethod !== 'firebase_bearer' && (!cookieSid || verified.needsSetCookie)) {
    const ttl = sessionId.startsWith('user_') ? AUTH_SESSION_TTL_MS : GUEST_SESSION_TTL_MS;
    const isIframeContext =
      req.headers['sec-fetch-dest'] === 'iframe' || req.headers['sec-fetch-site'] === 'cross-site';
    const isCrossSiteCookie = isHttps && isIframeContext;
    res.cookie('km_session_id', signSessionId(sessionId), {
      httpOnly: true,
      sameSite: isCrossSiteCookie ? 'none' : 'lax',
      secure: isHttps,
      partitioned: isCrossSiteCookie,
      maxAge: ttl,
    });
  }

  const user = store.ensureUserSession(sessionId, (sid) => {
    if (!sid.startsWith('user_')) {
      inventoryService.seedDemoPantryItems(sid);
    }
  });

  const csrfToken = getOrCreateCsrf(sessionId);
  req.kmSessionId = sessionId;
  req.kmCsrfToken = csrfToken;
  req.kmHasEstablishedSession = hasEstablished;
  req.kmInvalidBearer = invalidBearer;
  req.kmAuthMethod = authMethod;

  const cartCount = store.shoppingList.filter(
    (c) => c.session_id === sessionId && c.is_checked === 0
  ).length;

  res.locals.csrf_token = csrfToken;
  res.locals.cart_count = cartCount;
  res.locals.user = user;
  res.locals.voice_ws_supported = !Boolean(process.env.VERCEL);

  if (req.path.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    res.on('finish', () => {
      if (!req.kmPersisted && res.statusCode < 400 && !req.path.startsWith('/api/auth/logout')) {
        store.persistSessionToDb(req.kmSessionId);
      }
    });
  }

  next();
});

app.use('/api', validateBrowserCsrf);
app.use('/api', apiRateLimiter);
app.use('/api/auth', authRateLimiter);
app.use('/api/ai', aiRateLimiter);
app.use('/api/scan', scanRateLimiter);
app.use('/api/push', pushRateLimiter);

// Proxy Maya Voice, JARVIS Actions, Chat, Complaints, and Local AI status to preserved Python backend
mountVoiceProxyRoutes(app);

// ───────────────────────────────────────────────────────────────────────────
// HEALTH CHECK & FRONTEND PAGE ROUTES
// ───────────────────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  const safeCfg = getSafeStartupSummary();
  const webPushReady = webPushService.isConfigured();
  res.json({
    status: 'ok',
    app: 'Kitchen Mate v2',
    version: '2.0.0',
    tagline: 'Smart Food Safety + Expiry Pantry Manager',
    env: safeCfg.node_env,
    db_foreign_keys: sqliteClient.verifyForeignKeysEnabled(),
    db_mode: safeCfg.database_mode,
    persistent_db_configured: safeCfg.persistent_db_configured,
    notification_mode: webPushReady ? 'web_push_and_browser_popup' : safeCfg.notification_mode,
    web_push_configured: webPushReady,
    ai_provider_configured: safeCfg.gemini_configured || safeCfg.local_llm_enabled,
  });
});

app.get(['/', '/kitchen'], (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('kitchen.html', { active_page: 'kitchen', user });
});

app.get('/dashboard', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('dashboard.html', { active_page: 'dashboard', user });
});

app.get('/assistant', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('assistant.html', { active_page: 'assistant', user });
});

app.get('/recipes', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('food_rescue.html', { active_page: 'food_rescue', user });
});

app.get('/recipe/:recipeId', (_req, res) => {
  res.redirect('/food-rescue');
});

app.get('/scan', (_req, res) => {
  res.redirect('/kitchen');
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
  const autoItems = cartItems.filter((it) => it.origin === 'auto_expiry' || it.origin === 'auto_low_stock');
  const manualItems = cartItems.filter((it) => it.origin !== 'auto_expiry' && it.origin !== 'auto_low_stock');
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

  const items = inventoryService.getInventory(sessionId, category, status, {
    search: req.query.search ? String(req.query.search) : null,
    sort: req.query.sort ? String(req.query.sort) : null,
    lowStockOnly: String(req.query.low_stock || '').toLowerCase() === 'true',
    expiryStatus: req.query.expiry_status ? String(req.query.expiry_status) : null,
  });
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
  if (data.mfg_date && !isValidDateFormat(data.mfg_date)) {
    res.status(400).json({ error: 'Manufacturing date must be in YYYY-MM-DD format' });
    return;
  }
  if (data.purchase_date && !isValidDateFormat(data.purchase_date)) {
    res.status(400).json({ error: 'Purchase date must be in YYYY-MM-DD format' });
    return;
  }

  const idempotencyKey = String(
    req.headers['idempotency-key'] || data.idempotency_key || data.client_request_id || ''
  ).trim().slice(0, 128);
  const storageLocation = data.storage_location
    ? sanitizeUntrustedInput(String(data.storage_location), 60)
    : null;

  const newItem = inventoryService.addItem({
    sessionId,
    name,
    brand: data.brand ? String(data.brand).trim().slice(0, 100) : null,
    variant: data.variant ? String(data.variant).trim().slice(0, 100) : null,
    packageSize: data.package_size ? String(data.package_size).trim().slice(0, 60) : null,
    manufacturer: data.manufacturer ? String(data.manufacturer).trim().slice(0, 120) : null,
    mfgDate: data.mfg_date ?? null,
    batchNo: data.batch_no ? String(data.batch_no).trim().slice(0, 60) : null,
    category: String(data.category || 'General').trim().slice(0, 50),
    quantity,
    unit: String(data.unit || 'pcs').trim().slice(0, 20),
    expiryDate: data.expiry_date ?? null,
    dateType: String(data.date_type || 'expiry').trim(),
    expiryConfidence: String(data.expiry_confidence || 'manual').trim(),
    expirySource: String(data.expiry_source || 'manual').trim(),
    scanMode:
      data.scan_mode === 'single_image' || data.scan_mode === 'bulk_image'
        ? data.scan_mode
        : null,
    scanConfidence:
      data.scan_confidence !== undefined && data.scan_confidence !== null
        ? Number(data.scan_confidence)
        : null,
    scanId: data.scan_id ? String(data.scan_id).trim().slice(0, 80) : null,
    cost,
    purchaseDate: data.purchase_date ?? null,
    storeName: data.store_name ? String(data.store_name).trim().slice(0, 100) : null,
    storageLocation,
    idempotencyKey: idempotencyKey || null,
  });

  if (!commitSessionOrFail(req, res)) return;
  res.status((newItem as any).duplicate_replayed ? 200 : 201).json(newItem);
});

app.put('/api/inventory/:itemId', (req, res) => {
  const sessionId = req.kmSessionId;
  const itemId = parsePositiveIntParam(req.params.itemId);
  if (!itemId) {
    res.status(400).json({ error: 'Invalid item ID' });
    return;
  }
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

  if (data.storage_location !== undefined && data.storage_location !== null) {
    data.storage_location = sanitizeUntrustedInput(String(data.storage_location), 60) || null;
  }

  const updated = inventoryService.updateItem(sessionId, itemId, data);
  if (!updated) {
    res.status(404).json({ error: 'Item not found or update failed' });
    return;
  }
  if (!commitSessionOrFail(req, res)) return;
  res.json(updated);
});

app.delete('/api/inventory/:itemId', (req, res) => {
  const itemId = parsePositiveIntParam(req.params.itemId);
  if (!itemId) {
    res.status(400).json({ error: 'Invalid item ID' });
    return;
  }
  const ok = inventoryService.deleteItem(req.kmSessionId, itemId);
  if (!ok) {
    res.status(404).json({ error: 'Item not found' });
    return;
  }
  if (!commitSessionOrFail(req, res)) return;
  res.json({ success: true, id: itemId });
});

app.post('/api/inventory/:itemId/consume', (req, res) => {
  const itemId = parsePositiveIntParam(req.params.itemId);
  if (!itemId) {
    res.status(400).json({ error: 'Invalid item ID' });
    return;
  }
  const rawQty = req.body?.quantity;
  const consumeQty = rawQty !== undefined && rawQty !== null && rawQty !== '' ? Number(rawQty) : undefined;
  const result = inventoryService.consumeItem(req.kmSessionId, itemId, consumeQty);
  if (!result.success) {
    res.status(result.error?.includes('greater than zero') ? 400 : 404).json({ error: result.error || 'Item not found' });
    return;
  }
  if (!commitSessionOrFail(req, res)) return;
  res.json({
    success: true,
    fully_consumed: result.fully_consumed,
    consumed_quantity: result.consumed_quantity,
    remaining_quantity: result.remaining_quantity,
    item: result.item,
    message: result.fully_consumed
      ? 'Marked as consumed! Food saved.'
      : `Consumed ${result.consumed_quantity}. Remaining: ${result.remaining_quantity}.`,
  });
});

app.post('/api/inventory/:itemId/discard', (req, res) => {
  const itemId = parsePositiveIntParam(req.params.itemId);
  if (!itemId) {
    res.status(400).json({ error: 'Invalid item ID' });
    return;
  }
  const data = req.body || {};
  const reason = String(data.reason || 'expired').trim();
  const cost = Math.max(0, Number(data.cost || 0) || 0);
  const ok = inventoryService.markItemDiscarded(req.kmSessionId, itemId, reason, cost);
  if (!ok) {
    res.status(404).json({ error: 'Item not found' });
    return;
  }
  if (!commitSessionOrFail(req, res)) return;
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

app.get('/api/stats/waste-intelligence', (req, res) => {
  const months = Number(req.query.months || 6) || 6;
  const category = req.query.category ? String(req.query.category) : null;
  res.json(insightsService.getWasteIntelligence(req.kmSessionId, months, category));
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

app.get('/api/food-rescue/surplus', (req, res) => {
  res.json(recipeService.getSurplusFoodForRescue(req.kmSessionId));
});

app.post('/api/food-rescue/rescue', (req, res) => {
  const sessionId = req.kmSessionId;
  const itemId = Number(req.body?.item_id);
  if (!itemId || Number.isNaN(itemId)) {
    res.status(400).json({ error: 'Valid inventory item_id is required to mark food as rescued.' });
    return;
  }
  const rawQty = req.body?.quantity;
  const rescueQty = rawQty !== undefined && rawQty !== null && rawQty !== '' ? Number(rawQty) : undefined;
  const rescueTypeRaw = String(req.body?.rescue_type || 'donated').toLowerCase();
  const rescueType =
    rescueTypeRaw === 'shared' || rescueTypeRaw === 'cooked' || rescueTypeRaw === 'preserved'
      ? rescueTypeRaw
      : 'donated';

  const result = inventoryService.rescueItem(sessionId, itemId, rescueQty, rescueType);
  if (!result.success) {
    res.status(result.error?.includes('Safety Block') || result.error?.includes('greater than zero') ? 400 : 404).json({
      error: result.error || 'Could not complete food rescue',
    });
    return;
  }

  res.json({
    success: true,
    ...result,
    message: `Rescued ${result.rescued_quantity} ${result.item?.unit || 'unit'} of ${result.item?.name || 'item'} (${rescueType}).`,
  });
});

app.post('/api/food-rescue/generate', async (req, res) => {
  try {
    const itemId = req.body?.item_id;
    if (!req.kmHasEstablishedSession) {
      res.status(401).json({ error: 'Session required to suggest recipes from your My Kitchen inventory.' });
      return;
    }
    const recipes = recipeService.suggestFromKitchen(req.kmSessionId, itemId);
    if (!recipes.length) {
      res.status(422).json({ error: 'No verified recipe fits these ingredients. Check quantities, units, expiry dates and dietary settings in My Kitchen.' });
      return;
    }
    res.status(201).json({ status: 'ok', recipe: recipes[0], recipes });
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
  const missing = Array.isArray(recipe.missing_items) ? recipe.missing_items : [];
  const added: any[] = [];
  for (const raw of missing) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const item = addCartItem({
      sessionId,
      name: clean,
      quantity: 1,
      unit: 'pack',
      origin: 'recipe',
      reason: `Missing ingredient for ${recipe.title}`,
    });
    if (!(item as any).merged_duplicate) {
      added.push(item);
    }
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
  if (recipe.source_person === 'My Kitchen') {
    if (!recipeService.cookSuggestion(sessionId, recipe)) {
      res.status(409).json({ error: 'Kitchen changed. Suggest recipes again.' });
      return;
    }
    res.json({ success: true, consumed_count: recipe.ingredients.length,
      consumed_names: recipe.ingredients.map(i => i.name), message: 'Updated My Kitchen.' });
    return;
  }
  const activeItems = inventoryService.getInventory(sessionId, null, 'active');
  const matchedNames = (recipe.available_items || []).map((n: string) => String(n).toLowerCase());
  const consumedNames: string[] = [];

  for (const item of activeItems) {
    if (item.status === 'expired') continue;
    const iName = item.name.toLowerCase();
    const isUsed = matchedNames.some((m: string) => iName.includes(m) || m.includes(iName));
    if (isUsed) {
      inventoryService.consumeItem(sessionId, item.id, 1);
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
  const lowStockSuggestions = replenishmentService.getLowStockSuggestions(sessionId);

  res.json({
    items,
    budget,
    settings,
    low_stock_suggestions: lowStockSuggestions,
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
    const qty = Math.max(Number(item.quantity || 1), 0.1);
    const unitPrice = Math.max(Number(item.estimated_price || 0), 0);
    const batchCost = Math.round(unitPrice * qty * 100) / 100;
    const newInv = inventoryService.addItem({
      sessionId,
      name: item.name,
      category: item.category || 'General',
      quantity: qty,
      unit: item.unit || 'pcs',
      expiryDate: defaultExpStr,
      dateType: 'best_before',
      expiryConfidence: 'estimated',
      expirySource: 'smart_cart_checkout',
      cost: batchCost,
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

app.get('/api/price-intelligence/benchmark/:productName', (req, res) => {
  const productName = String(req.params.productName || '').trim();
  if (!productName) {
    res.status(400).json({ error: 'Product name is required.' });
    return;
  }
  const qty = Number(req.query.quantity || 1) || 1;
  const unit = String(req.query.unit || 'pcs');
  const [price, priceType, meta] = priceService.getBenchmarkForProduct(req.kmSessionId, productName, qty, unit);
  res.json({
    product_name: productName,
    price,
    price_type: priceType,
    meta,
  });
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
    const statusCode = Number(err?.statusCode);
    const httpStatus = statusCode >= 400 && statusCode < 600 ? statusCode : 500;
    const msg = err?.message || 'Google Search grounding request failed.';
    res.status(httpStatus).json({ success: false, error: msg });
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 5D. FIREBASE AUTH SESSION & FIRESTORE CLOUD HYDRATION BRIDGE
// ───────────────────────────────────────────────────────────────────────────

app.post('/api/auth/session', async (req, res) => {
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const idToken = String(req.body?.idToken || bearer || '').trim();

  if (!idToken) {
    res.status(401).json({ error: 'Valid Firebase ID token is required.' });
    return;
  }

  let verifiedUser;
  try {
    verifiedUser = await verifyFirebaseIdToken(idToken);
  } catch (err: any) {
    res.status(401).json({ error: err?.message || 'Invalid or expired Firebase ID token.' });
    return;
  }

  const claimedUid = req.body?.uid ? String(req.body.uid).trim() : '';
  if (claimedUid && claimedUid !== verifiedUser.uid) {
    res.status(403).json({ error: 'Token UID does not match requested identity.' });
    return;
  }

  const targetSessionId = `user_${verifiedUser.uid}`;
  const switched = req.kmSessionId !== targetSessionId;
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const prodSecure = process.env.NODE_ENV === 'production' || isHttps;

  registerSessionRecord({
    sessionId: targetSessionId,
    kind: 'firebase',
    ownerUid: verifiedUser.uid,
    ttlMs: AUTH_SESSION_TTL_MS,
  });

  const isIframeContext =
    req.headers['sec-fetch-dest'] === 'iframe' || req.headers['sec-fetch-site'] === 'cross-site';
  const isCrossSiteCookie = isHttps && isIframeContext;
  res.cookie('km_session_id', signSessionId(targetSessionId), {
    httpOnly: true,
    sameSite: isCrossSiteCookie ? 'none' : 'lax',
    secure: isHttps || prodSecure,
    partitioned: isCrossSiteCookie,
    maxAge: AUTH_SESSION_TTL_MS,
  });

  const hadEmailBeforeLogin = Boolean(store.users.get(targetSessionId)?.email);
  // Real registered Firebase-authenticated accounts start with a clean pantry (no fake demo items)
  const user = store.ensureUserSession(targetSessionId);
  if (verifiedUser.email) {
    user.email = verifiedUser.email;
    user.email_verified = Boolean(verifiedUser.emailVerified);
  }
  if (verifiedUser.name) {
    user.display_name = verifiedUser.name;
  }
  req.kmSessionId = targetSessionId;
  if (!commitSessionOrFail(req, res)) return;

  const newCsrfToken = getOrCreateCsrf(targetSessionId);
  req.kmSessionId = targetSessionId;
  req.kmCsrfToken = newCsrfToken;

  res.json({
    success: true,
    sessionId: targetSessionId,
    uid: verifiedUser.uid,
    switched,
    csrfToken: newCsrfToken,
  });
});

app.post('/api/auth/logout', (req, res) => {
  const currentSid = req.kmSessionId;
  revokeSessionRecord(currentSid);
  sessionCsrfTokens.delete(currentSid);

  const freshGuestSid = generateGuestSessionId();
  registerSessionRecord({ sessionId: freshGuestSid, kind: 'guest', ttlMs: GUEST_SESSION_TTL_MS });
  const freshCsrfToken = getOrCreateCsrf(freshGuestSid);

  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const prodSecure = process.env.NODE_ENV === 'production' || isHttps;
  const isIframeContext =
    req.headers['sec-fetch-dest'] === 'iframe' || req.headers['sec-fetch-site'] === 'cross-site';
  const isCrossSiteCookie = isHttps && isIframeContext;
  res.cookie('km_session_id', signSessionId(freshGuestSid), {
    httpOnly: true,
    sameSite: isCrossSiteCookie ? 'none' : 'lax',
    secure: isHttps || prodSecure,
    partitioned: isCrossSiteCookie,
    maxAge: GUEST_SESSION_TTL_MS,
  });
  res.json({ success: true, sessionId: freshGuestSid, csrfToken: freshCsrfToken });
});

app.post('/api/cloud/hydrate', (req, res) => {
  const sessionId = req.kmSessionId;
  const isUnauthGuest =
    sessionId.startsWith('guest_') ||
    sessionId === 'pending_auth_exchange' ||
    (!sessionId.startsWith('user_') && process.env.KM_NO_LISTEN !== '1');
  if (isUnauthGuest) {
    res.status(401).json({ error: 'Authenticated Firebase session is required for cloud synchronization.' });
    return;
  }
  if (req.kmInvalidBearer) {
    res.status(401).json({ error: 'Invalid or conflicting authorization bearer token.' });
    return;
  }
  const data = req.body || {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    res.status(400).json({ error: 'Invalid cloud hydration payload.' });
    return;
  }
  if (data?.profile?.ownerId && `user_${String(data.profile.ownerId).trim()}` !== sessionId) {
    res.status(403).json({ error: 'Cross-user cloud hydration denied.' });
    return;
  }
  const hydrateMode: 'merge' | 'replace' =
    String(data.mode || 'replace').toLowerCase() === 'merge' ? 'merge' : 'replace';

  const assertRecordOwner = (records: unknown, label: string): boolean => {
    if (!Array.isArray(records)) return true;
    for (const rec of records) {
      if (rec && typeof rec === 'object' && (rec as any).ownerId) {
        const recOwner = `user_${String((rec as any).ownerId).trim()}`;
        if (sessionId.startsWith('user_') && recOwner !== sessionId) {
          res.status(403).json({ error: `Cross-user ${label} record denied.` });
          return false;
        }
      }
    }
    return true;
  };
  if (
    !assertRecordOwner(data.pantryItems, 'pantry') ||
    !assertRecordOwner(data.cartItems, 'cart') ||
    !assertRecordOwner(data.purchases, 'purchase')
  ) {
    return;
  }

  const preHydrateSnap = store.exportSessionSnapshot(sessionId);
  try {
    // 1. Hydrate user profile, health preferences, and cart settings
    const profile = data.profile;
    if (profile && typeof profile === 'object') {
      const user = store.ensureUserSession(sessionId);
      if (profile.theme === 'dark' || profile.theme === 'light' || profile.theme === 'sunset') user.theme = profile.theme;
      if (typeof profile.language === 'string') user.language = sanitizeUntrustedInput(profile.language, 16);
      if (typeof profile.dietMode === 'string') user.diet_mode = sanitizeUntrustedInput(profile.dietMode, 32);
      if (typeof profile.skillLevel === 'string') user.skill_level = sanitizeUntrustedInput(profile.skillLevel, 32);
      if (Array.isArray(profile.allergies)) {
        user.allergies = profile.allergies.map((a: any) => sanitizeUntrustedInput(a, 60)).filter(Boolean).slice(0, 20);
      }
      if (Number.isFinite(Number(profile.dailyCalorieTarget))) {
        const cal = Number(profile.dailyCalorieTarget);
        if (cal >= 1000 && cal <= 5000) user.daily_calorie_target = Math.round(cal);
      }
      if (Number.isFinite(Number(profile.dailyProteinTarget))) {
        const pro = Number(profile.dailyProteinTarget);
        if (pro >= 20 && pro <= 300) user.daily_protein_target = Math.round(pro);
      }

      const hp = store.getOrCreateHealthProfile(sessionId);
      if (Array.isArray(profile.allergies)) {
        hp.allergies = profile.allergies.map((a: any) => sanitizeUntrustedInput(a, 60)).filter(Boolean).slice(0, 20);
      }
      if (Array.isArray(profile.conditions)) {
        hp.conditions = profile.conditions.map((c: any) => sanitizeUntrustedInput(c, 60)).filter(Boolean).slice(0, 20);
      }
      if (typeof profile.dietMode === 'string') hp.diet = sanitizeUntrustedInput(profile.dietMode, 32);
      hp.updated_at = nowTimestamp();

      const cs = store.cartSettings.get(sessionId);
      if (cs) {
        if (Number.isFinite(Number(profile.budgetLimit)) && Number(profile.budgetLimit) >= 0) {
          cs.budget_limit = Math.min(1_000_000, Number(profile.budgetLimit));
        }
        if (typeof profile.budgetCurrency === 'string') cs.budget_currency = sanitizeUntrustedInput(profile.budgetCurrency, 8) || '₹';
        if (typeof profile.autoReplenishEnabled === 'boolean') cs.auto_replenish_enabled = profile.autoReplenishEnabled;
        if (Number.isFinite(Number(profile.thresholdDays)) && Number(profile.thresholdDays) >= 0) {
          cs.threshold_days = Math.min(60, Math.round(Number(profile.thresholdDays)));
        }
      }
    }

    // 2. Hydrate pantry items (validated, bounded; merge mode keeps local offline writes while clearing placeholder starter items)
    if (Array.isArray(data.pantryItems)) {
      if (hydrateMode === 'replace') {
        store.inventory = store.inventory.filter((i) => i.session_id !== sessionId);
      } else {
        store.inventory = store.inventory.filter(
          (i) => !(i.session_id === sessionId && i.expiry_source === 'starter')
        );
      }
      for (const item of data.pantryItems.slice(0, 200)) {
        if (!item || typeof item !== 'object') continue;
        const cleanName = sanitizeUntrustedInput(item.name || 'Pantry Item', 140);
        if (!cleanName) continue;
        const qty = Number(item.quantity ?? 1);
        const initQty = Number(item.initialQuantity ?? qty ?? 1);
        const costVal = Number(item.cost ?? 0);
        const id = Number(item.legacyId) > 0 && Number.isInteger(Number(item.legacyId)) ? Number(item.legacyId) : store.nextId('inventory');
        store.bumpSeqAtLeast('inventory', id);
        const nextRecord = {
          id,
          session_id: sessionId,
          name: cleanName,
          category: sanitizeUntrustedInput(item.category || 'General', 60) || 'General',
          quantity: Number.isFinite(qty) && qty > 0 && qty <= 100_000 ? qty : 1,
          initial_quantity: Number.isFinite(initQty) && initQty > 0 && initQty <= 100_000 ? initQty : 1,
          unit: sanitizeUntrustedInput(item.unit || 'pcs', 32) || 'pcs',
          expiry_date: item.expiryDate && isValidDateFormat(item.expiryDate) ? String(item.expiryDate).trim() : null,
          date_type: sanitizeUntrustedInput(item.dateType || 'best_before', 32) || 'best_before',
          expiry_confidence: 'high',
          expiry_source: 'firestore',
          status:
            (item.status === 'consumed' || item.status === 'discarded' ? item.status : 'active') as
              | 'active'
              | 'consumed'
              | 'discarded',
          cost: Number.isFinite(costVal) && costVal >= 0 && costVal <= 1_000_000 ? costVal : 0,
          purchase_date: item.purchaseDate && isValidDateFormat(item.purchaseDate) ? String(item.purchaseDate).trim() : null,
          store_name: item.storeName ? sanitizeUntrustedInput(item.storeName, 100) : null,
          storage_location: item.storageLocation ? sanitizeUntrustedInput(item.storageLocation, 60) : null,
          added_at: nowTimestamp(),
          consumed_at: item.status === 'consumed' ? nowTimestamp() : null,
          discarded_at: item.status === 'discarded' ? nowTimestamp() : null,
        };
        const existingIdx = store.inventory.findIndex((i) => i.session_id === sessionId && i.id === id);
        if (existingIdx !== -1 && hydrateMode === 'merge') {
          store.inventory[existingIdx] = { ...store.inventory[existingIdx], ...nextRecord };
        } else {
          store.inventory.push(nextRecord);
        }
      }
    }

    // 3. Hydrate Smart Cart items (validated, bounded, merge-safe)
    if (Array.isArray(data.cartItems)) {
      if (hydrateMode === 'replace') {
        store.shoppingList = store.shoppingList.filter((c) => c.session_id !== sessionId);
      }
      for (const c of data.cartItems.slice(0, 150)) {
        if (!c || typeof c !== 'object') continue;
        const cleanCartName = sanitizeUntrustedInput(c.name || 'Grocery Item', 140);
        if (!cleanCartName) continue;
        const cQty = Number(c.quantity ?? 1);
        const cPrice = Number(c.estimatedPrice ?? 0);
        const cid = Number(c.legacyId) > 0 && Number.isInteger(Number(c.legacyId)) ? Number(c.legacyId) : store.nextId('cart');
        store.bumpSeqAtLeast('cart', cid);
        const nextCart = {
          id: cid,
          session_id: sessionId,
          name: cleanCartName,
          quantity: Number.isFinite(cQty) && cQty > 0 && cQty <= 100_000 ? cQty : 1,
          unit: sanitizeUntrustedInput(c.unit || 'pcs', 32) || 'pcs',
          is_checked: c.isChecked ? 1 : 0,
          origin: sanitizeUntrustedInput(c.origin || 'manual', 40) || 'manual',
          reason: c.reason ? sanitizeUntrustedInput(c.reason, 240) : null,
          source_inventory_id: null,
          barcode: null,
          brand: null,
          estimated_price: Number.isFinite(cPrice) && cPrice >= 0 && cPrice <= 1_000_000 ? cPrice : 0,
          price_type: 'benchmark',
          is_confirmed: 1,
          category: sanitizeUntrustedInput(c.category || 'General', 60) || 'General',
          created_at: nowTimestamp(),
          updated_at: nowTimestamp(),
        };
        const existingCartIdx = store.shoppingList.findIndex((x) => x.session_id === sessionId && x.id === cid);
        if (existingCartIdx !== -1 && hydrateMode === 'merge') {
          store.shoppingList[existingCartIdx] = { ...store.shoppingList[existingCartIdx], ...nextCart };
        } else {
          store.shoppingList.push(nextCart);
        }
      }
    }
  } catch (err) {
    store.restoreSessionSnapshot(sessionId, preHydrateSnap);
    res.status(400).json({ error: (err as Error)?.message || 'Cloud hydration failed; previous session state preserved.' });
    return;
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

  // 5. Hydrate Purchases (merge-safe)
  if (Array.isArray(data.purchases)) {
    if (hydrateMode === 'replace') {
      store.productPurchases = store.productPurchases.filter((p) => p.session_id !== sessionId);
    }
    for (const p of data.purchases.slice(0, 200)) {
      if (!p || typeof p !== 'object') continue;
      const pid = Number(p.legacyId) > 0 ? Math.floor(Number(p.legacyId)) : store.nextId('purchase');
      store.bumpSeqAtLeast('purchase', pid);
      const nextPurchase = {
        id: pid,
        session_id: sessionId,
        inventory_id: null,
        product_name: sanitizeUntrustedInput(String(p.productName || 'Grocery'), 140),
        category: sanitizeUntrustedInput(String(p.category || 'General'), 60),
        quantity: Number.isFinite(Number(p.quantity)) && Number(p.quantity) > 0 ? Number(p.quantity) : 1,
        unit: sanitizeUntrustedInput(String(p.unit || 'pcs'), 32),
        purchase_price: Number.isFinite(Number(p.purchasePrice)) && Number(p.purchasePrice) >= 0 ? Number(p.purchasePrice) : 0,
        unit_price: Number.isFinite(Number(p.unitPrice)) && Number(p.unitPrice) >= 0 ? Number(p.unitPrice) : 0,
        purchase_date: String(p.purchaseDate || nowTimestamp().slice(0, 10)).slice(0, 32),
        store_name: p.storeName ? sanitizeUntrustedInput(String(p.storeName), 100) : null,
        currency: sanitizeUntrustedInput(String(p.currency || '₹'), 8) || '₹',
        created_at: nowTimestamp(),
      };
      const existingPIdx = store.productPurchases.findIndex((x) => x.session_id === sessionId && x.id === pid);
      if (existingPIdx !== -1 && hydrateMode === 'merge') {
        store.productPurchases[existingPIdx] = { ...store.productPurchases[existingPIdx], ...nextPurchase };
      } else {
        store.productPurchases.push(nextPurchase);
      }
    }
  }

  if (!commitSessionOrFail(req, res)) return;

  const sessionKind = sessionId.startsWith('user_') ? 'firebase' : 'guest';
  console.log('[CloudSync] hydrated session', {
    session_kind: sessionKind,
    mode: hydrateMode,
    pantry: store.inventory.filter((i) => i.session_id === sessionId).length,
    cart: store.shoppingList.filter((c) => c.session_id === sessionId).length,
  });

  res.json({
    success: true,
    mode: hydrateMode,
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

// Smart Product Scanner (Single Product + Multi-Product Bulk Vision Recognition)
function requireScannerSession(req: Request, res: Response): boolean {
  if (!req.kmHasEstablishedSession) {
    res.status(401).json({
      error: 'Valid Kitchen Mate session is required to use the Smart Product Scanner.',
      code: 'UNAUTHORIZED',
    });
    return false;
  }
  return true;
}

async function handleSmartScanAnalyze(req: Request, res: Response, forcedMode?: ScanMode) {
  if (!requireScannerSession(req, res)) return;

  const rawMode = String(forcedMode || req.body?.mode || 'single_image').trim().toLowerCase();
  const mode: ScanMode =
    rawMode === 'bulk_image' || rawMode === 'bulk' || rawMode === 'multi'
      ? 'bulk_image'
      : 'single_image';

  const imageData = req.body?.image;
  if (!imageData || typeof imageData !== 'string') {
    res.status(400).json({ error: 'Image payload is required (JPG, PNG, or WebP).', code: 'MISSING_IMAGE' });
    return;
  }

  try {
    const result = await smartScannerService.analyzeImage({
      sessionId: req.kmSessionId,
      mode,
      imageData,
    });
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err instanceof SmartScannerError) {
      res.status(err.statusCode).json({
        success: false,
        error: err.message,
        code: err.code,
      });
      return;
    }
    res.status(500).json({
      success: false,
      error: 'Unable to analyze product image right now. Please retry.',
      code: 'SCANNER_INTERNAL_ERROR',
    });
  }
}

app.post('/api/scan/smart/analyze', (req, res) => {
  void handleSmartScanAnalyze(req, res);
});

app.post('/api/scan/smart/single', (req, res) => {
  void handleSmartScanAnalyze(req, res, 'single_image');
});

app.post('/api/scan/smart/bulk', (req, res) => {
  void handleSmartScanAnalyze(req, res, 'bulk_image');
});

app.post('/api/scan/smart/confirm', (req, res) => {
  if (!requireScannerSession(req, res)) return;

  const body = req.body || {};
  const rawMode = String(body.mode || 'single_image').trim().toLowerCase();
  const mode: ScanMode =
    rawMode === 'bulk_image' || rawMode === 'bulk' || rawMode === 'multi'
      ? 'bulk_image'
      : 'single_image';

  try {
    const result = smartScannerService.confirmScannedProducts({
      sessionId: req.kmSessionId,
      mode,
      scanId: body.scan_id ? String(body.scan_id).trim().slice(0, 100) : null,
      submissionId: body.submission_id ? String(body.submission_id).trim().slice(0, 100) : null,
      items: Array.isArray(body.items) ? body.items : [],
      defaultStoreName: body.store_name ?? null,
      defaultPurchaseDate: body.purchase_date ?? null,
    });

    const savedTotal = result.summary.added + result.summary.updated;
    const status = result.idempotent_replay
      ? 200
      : result.partial_failure
      ? savedTotal > 0
        ? 207
        : 400
      : savedTotal > 0
      ? 201
      : 200;

    res.status(status).json({
      success: !result.partial_failure || savedTotal > 0,
      ...result,
    });
  } catch (err: any) {
    if (err instanceof SmartScannerError) {
      res.status(err.statusCode).json({
        success: false,
        error: err.message,
        code: err.code,
      });
      return;
    }
    res.status(500).json({
      success: false,
      error: 'Failed to save confirmed scanned products.',
      code: 'SCANNER_CONFIRM_ERROR',
    });
  }
});

app.get('/api/scan/smart/insights', (req, res) => {
  if (!requireScannerSession(req, res)) return;
  res.json(smartScannerService.getScannedInventoryInsights(req.kmSessionId));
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
  if (data.buddy_name !== undefined && String(data.buddy_name).trim()) {
    user.buddy_name = String(data.buddy_name).trim().slice(0, 40);
  }
  if (data.buddy_gender !== undefined && ['girl', 'boy'].includes(String(data.buddy_gender).trim().toLowerCase())) {
    user.buddy_gender = String(data.buddy_gender).trim().toLowerCase();
  }
  if (Array.isArray(data.allergies)) user.allergies = data.allergies.map(String);
  if (data.daily_calorie_target !== undefined) {
    const cal = Number(data.daily_calorie_target);
    if (!Number.isNaN(cal) && cal >= 1000 && cal <= 5000) user.daily_calorie_target = Math.round(cal);
  }
  if (data.daily_protein_target !== undefined) {
    const pro = Number(data.daily_protein_target);
    if (!Number.isNaN(pro) && pro >= 20 && pro <= 300) user.daily_protein_target = Math.round(pro);
  }
  if (data.expiry_warning_days !== undefined) {
    const warn = Number(data.expiry_warning_days);
    if (!Number.isNaN(warn) && warn >= 1 && warn <= 30) user.expiry_warning_days = Math.round(warn);
  }
  if (data.low_stock_threshold !== undefined) {
    const low = Number(data.low_stock_threshold);
    if (!Number.isNaN(low) && low >= 0.1 && low <= 50) user.low_stock_threshold = Math.round(low * 100) / 100;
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
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    res.status(400).json({ error: 'Invalid backup JSON file.' });
    return;
  }

  if (payload.confirm !== true) {
    res.status(400).json({ error: 'Explicit confirmation (confirm: true) is required before replacing existing data.' });
    return;
  }

  const hasKnownSection = [
    'user_profile',
    'health_profile',
    'cart_settings',
    'kitchen_inventory',
    'shopping_cart',
    'meal_plan',
  ].some((k) => payload[k] !== undefined);
  if (!hasKnownSection) {
    res.status(400).json({ error: 'Backup JSON is incomplete or missing Kitchen Mate data sections.' });
    return;
  }

  if (payload.kitchen_inventory !== undefined && !Array.isArray(payload.kitchen_inventory)) {
    res.status(400).json({ error: 'Malformed backup: kitchen_inventory must be an array.' });
    return;
  }
  if (payload.shopping_cart !== undefined && !Array.isArray(payload.shopping_cart)) {
    res.status(400).json({ error: 'Malformed backup: shopping_cart must be an array.' });
    return;
  }
  if (Array.isArray(payload.kitchen_inventory) && payload.kitchen_inventory.length > 200) {
    res.status(400).json({ error: 'Oversized backup: kitchen_inventory exceeds max 200 items.' });
    return;
  }
  if (Array.isArray(payload.shopping_cart) && payload.shopping_cart.length > 150) {
    res.status(400).json({ error: 'Oversized backup: shopping_cart exceeds max 150 items.' });
    return;
  }

  for (const it of payload.kitchen_inventory || []) {
    if (!it || typeof it !== 'object' || Array.isArray(it) || !String(it.name || '').trim()) {
      res.status(400).json({ error: 'Malformed pantry item inside backup (missing name).' });
      return;
    }
    if (it.quantity !== undefined && it.quantity !== null) {
      const q = Number(it.quantity);
      if (!Number.isFinite(q) || q <= 0 || q > 100_000) {
        res.status(400).json({ error: `Invalid quantity in backup for "${String(it.name).slice(0, 40)}".` });
        return;
      }
    }
    if (it.cost !== undefined && it.cost !== null) {
      const c = Number(it.cost);
      if (!Number.isFinite(c) || c < 0 || c > 1_000_000) {
        res.status(400).json({ error: `Invalid cost in backup for "${String(it.name).slice(0, 40)}".` });
        return;
      }
    }
    if (it.expiry_date && !isValidDateFormat(it.expiry_date)) {
      res.status(400).json({ error: `Invalid expiry date format in backup for "${String(it.name).slice(0, 40)}".` });
      return;
    }
    if (it.purchase_date && !isValidDateFormat(it.purchase_date)) {
      res.status(400).json({ error: `Invalid purchase date format in backup for "${String(it.name).slice(0, 40)}".` });
      return;
    }
  }
  for (const c of payload.shopping_cart || []) {
    if (!c || typeof c !== 'object' || Array.isArray(c) || !String(c.name || '').trim()) {
      res.status(400).json({ error: 'Malformed shopping cart item inside backup (missing name).' });
      return;
    }
    if (c.quantity !== undefined && c.quantity !== null) {
      const q = Number(c.quantity);
      if (!Number.isFinite(q) || q <= 0 || q > 100_000) {
        res.status(400).json({ error: `Invalid cart quantity in backup for "${String(c.name).slice(0, 40)}".` });
        return;
      }
    }
    if (c.estimated_price !== undefined && c.estimated_price !== null) {
      const ep = Number(c.estimated_price);
      if (!Number.isFinite(ep) || ep < 0 || ep > 1_000_000) {
        res.status(400).json({ error: `Invalid cart price in backup for "${String(c.name).slice(0, 40)}".` });
        return;
      }
    }
  }
  if (payload.cart_settings !== undefined) {
    if (!payload.cart_settings || typeof payload.cart_settings !== 'object' || Array.isArray(payload.cart_settings)) {
      res.status(400).json({ error: 'Malformed backup: cart_settings must be an object.' });
      return;
    }
    const bl = payload.cart_settings.budget_limit;
    if (bl !== undefined && (!Number.isFinite(Number(bl)) || Number(bl) < 0 || Number(bl) > 1_000_000)) {
      res.status(400).json({ error: 'Invalid budget_limit inside backup cart_settings.' });
      return;
    }
    const td = payload.cart_settings.threshold_days;
    if (td !== undefined && (!Number.isFinite(Number(td)) || Number(td) < 0 || Number(td) > 60)) {
      res.status(400).json({ error: 'Invalid threshold_days inside backup cart_settings.' });
      return;
    }
  }
  if (payload.meal_plan !== undefined && payload.meal_plan !== null) {
    if (
      typeof payload.meal_plan !== 'object' ||
      !Array.isArray(payload.meal_plan.days) ||
      payload.meal_plan.days.length > 14 ||
      payload.meal_plan.days.some((d: any) => !d || typeof d !== 'object')
    ) {
      res.status(400).json({ error: 'Malformed backup: meal_plan days array is invalid.' });
      return;
    }
  }

  const preImportSnapshot = store.exportSessionSnapshot(sessionId);
  try {
    store.resetSession(sessionId);
    const user = store.ensureUserSession(sessionId);

    if (payload.user_profile && typeof payload.user_profile === 'object') {
      const up = payload.user_profile;
      if (up.theme) user.theme = sanitizeUntrustedInput(up.theme, 16);
      if (up.language) user.language = sanitizeUntrustedInput(up.language, 16);
      if (up.diet_mode) user.diet_mode = sanitizeUntrustedInput(up.diet_mode, 32);
      if (up.skill_level) user.skill_level = sanitizeUntrustedInput(up.skill_level, 32);
      if (Array.isArray(up.allergies)) user.allergies = up.allergies.map((a: any) => sanitizeUntrustedInput(a, 60)).filter(Boolean).slice(0, 20);
      if (up.daily_calorie_target) {
        const cal = Number(up.daily_calorie_target);
        if (Number.isFinite(cal) && cal >= 1000 && cal <= 5000) user.daily_calorie_target = Math.round(cal);
      }
      if (up.daily_protein_target) {
        const pro = Number(up.daily_protein_target);
        if (Number.isFinite(pro) && pro >= 20 && pro <= 300) user.daily_protein_target = Math.round(pro);
      }
      if (up.expiry_warning_days) {
        const warn = Number(up.expiry_warning_days);
        if (Number.isFinite(warn) && warn >= 1 && warn <= 30) user.expiry_warning_days = Math.round(warn);
      }
      if (up.low_stock_threshold) {
        const low = Number(up.low_stock_threshold);
        if (Number.isFinite(low) && low >= 0.1 && low <= 50) user.low_stock_threshold = Math.round(low * 100) / 100;
      }
    }

    if (payload.health_profile && typeof payload.health_profile === 'object') {
      const hp = store.getOrCreateHealthProfile(sessionId);
      if (Array.isArray(payload.health_profile.allergies)) hp.allergies = payload.health_profile.allergies.map((a: any) => sanitizeUntrustedInput(a, 60)).filter(Boolean).slice(0, 20);
      if (Array.isArray(payload.health_profile.conditions)) hp.conditions = payload.health_profile.conditions.map((c: any) => sanitizeUntrustedInput(c, 60)).filter(Boolean).slice(0, 20);
      if (payload.health_profile.diet) hp.diet = sanitizeUntrustedInput(payload.health_profile.diet, 32);
      hp.updated_at = nowTimestamp();
    }

    if (payload.cart_settings && typeof payload.cart_settings === 'object') {
      store.updateCartSettings(sessionId, payload.cart_settings);
    }

    let restoredInventory = 0;
    if (Array.isArray(payload.kitchen_inventory)) {
      for (const it of payload.kitchen_inventory) {
        inventoryService.addItem({
          sessionId,
          name: sanitizeUntrustedInput(it.name, 150),
          category: sanitizeUntrustedInput(it.category || 'General', 50) || 'General',
          quantity: Number(it.quantity ?? 1),
          unit: sanitizeUntrustedInput(it.unit || 'pcs', 20) || 'pcs',
          expiryDate: it.expiry_date || null,
          cost: Number(it.cost ?? 0),
          purchaseDate: it.purchase_date || null,
          storeName: it.store_name ? sanitizeUntrustedInput(it.store_name, 100) : null,
        });
        restoredInventory++;
      }
    }

    let restoredCart = 0;
    if (Array.isArray(payload.shopping_cart)) {
      for (const c of payload.shopping_cart) {
        addCartItem({
          sessionId,
          name: sanitizeUntrustedInput(c.name, 150),
          quantity: Number(c.quantity ?? 1),
          unit: sanitizeUntrustedInput(c.unit || 'pcs', 20) || 'pcs',
          origin: sanitizeUntrustedInput(c.origin || 'manual', 40) || 'manual',
          reason: c.reason ? sanitizeUntrustedInput(c.reason, 200) : null,
          estimatedPrice: c.estimated_price !== undefined && c.estimated_price !== null ? Number(c.estimated_price) : null,
          category: sanitizeUntrustedInput(c.category || 'General', 50) || 'General',
          allowDuplicate: true,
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

    store.persistSessionToDb(sessionId);
    eventManager.broadcastToSession(sessionId, 'inventory.updated', { action: 'backup_restored' });
    res.json({
      success: true,
      restored_inventory: restoredInventory,
      restored_cart: restoredCart,
      message: `Restored ${restoredInventory} pantry item(s) and ${restoredCart} cart item(s) from backup.`,
    });
  } catch (err: any) {
    store.restoreSessionSnapshot(sessionId, preImportSnapshot);
    store.persistSessionToDb(sessionId);
    res.status(400).json({ error: err?.message || 'Backup import failed; previous data restored safely.' });
  }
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
// 11. HYBRID AI PLATFORM: HEALTH, MEMORY, PREFERENCES, WORKFLOWS, FORECASTS
// ───────────────────────────────────────────────────────────────────────────

app.get('/api/ai/health', async (req, res) => {
  const prefs = memoryService.getAiPreferences(req.kmSessionId);
  const privacy = req.query.privacy_mode === '1' || req.query.privacy_mode === 'true' || prefs.privacy_mode;
  const health = await aiProviderManager.getHealthSnapshot(privacy, prefs.ai_mode_preference);
  const migrations = sqliteClient.getAppliedMigrations();
  res.json({
    ...health,
    preferred_mode: prefs.ai_mode_preference,
    migrations_applied: migrations.length,
  });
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

app.get('/api/ai/memory/tasks', (req, res) => {
  const limit = Math.max(1, Math.min(20, Number(req.query.limit || 8) || 8));
  res.json({ tasks: memoryService.getRecentTaskHistory(req.kmSessionId, limit) });
});

app.patch('/api/ai/memory/:recordId', (req, res) => {
  const recordId = Number(req.params.recordId);
  if (!Number.isFinite(recordId) || recordId <= 0) {
    res.status(400).json({ error: 'Valid memory record ID is required' });
    return;
  }
  const data = req.body || {};
  try {
    const updated = memoryService.updateMemory(req.kmSessionId, recordId, {
      value: data.value !== undefined ? String(data.value) : data.mem_value !== undefined ? String(data.mem_value) : undefined,
      key: data.key !== undefined ? String(data.key) : data.mem_key !== undefined ? String(data.mem_key) : undefined,
      category: data.category || undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'Memory record not found' });
      return;
    }
    res.json({ success: true, record: updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to update memory record' });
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
  const allowed: WorkflowType[] = [
    'fridge_expiry_rescue',
    'weekly_shopping_prep',
    'grocery_budget_analysis',
    'smart_pantry_audit',
  ];
  if (!allowed.includes(rawType as WorkflowType)) {
    res.status(400).json({ error: 'Unsupported workflow type' });
    return;
  }
  const wf = await workflowEngine.startWorkflow(req.kmSessionId, rawType as WorkflowType);
  res.status(201).json({ success: true, workflow: wf });
});

app.post('/api/ai/workflows/:workflowId/confirm', (req, res) => {
  const decision = String(req.body?.decision ?? '').trim().toLowerCase();
  if (decision !== 'yes' && decision !== 'no') {
    res.status(400).json({ error: "Explicit decision ('yes' or 'no') is required." });
    return;
  }
  const outcome = workflowEngine.confirmWorkflow(req.kmSessionId, String(req.params.workflowId), decision as 'yes' | 'no');
  if (!outcome.ok) {
    res.status(outcome.status || 400).json({ error: outcome.error, workflow: outcome.workflow });
    return;
  }
  res.json({ success: true, workflow: outcome.workflow });
});

app.post('/api/ai/workflows/:workflowId/cancel', (req, res) => {
  const wf = workflowEngine.cancelWorkflow(req.kmSessionId, String(req.params.workflowId));
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found' });
    return;
  }
  res.json({ success: true, workflow: wf });
});

app.get('/api/ai/proactive', (req, res) => {
  res.json(proactiveEngine.analyzeKitchen(req.kmSessionId));
});

app.get('/api/ai/permissions', (req, res) => {
  res.json({ permissions: proactiveEngine.getPermissions(req.kmSessionId) });
});

app.post('/api/ai/permissions', (req, res) => {
  const updated = proactiveEngine.updatePermissions(req.kmSessionId, req.body || {});
  res.json({ success: true, permissions: updated });
});

app.get('/api/ai/plans', (req, res) => {
  res.json({ plans: autonomousPlanner.listPlans(req.kmSessionId) });
});

app.post('/api/ai/plans', async (req, res) => {
  const data = req.body || {};
  const goal = sanitizeUntrustedInput(String(data.goal || 'Manage my kitchen for this week'), 240);
  const startPaused = Boolean(data.start_paused);
  const budget = data.budget && typeof data.budget === 'object' ? data.budget : undefined;
  const plan = await autonomousPlanner.startPlan({
    sessionId: req.kmSessionId,
    goal,
    goalType: data.goal_type || undefined,
    startPaused,
    budget,
  });
  res.status(201).json({ success: true, plan });
});

app.post('/api/ai/plans/recover', (req, res) => {
  const recovered = autonomousPlanner.recoverInterruptedPlans(req.kmSessionId);
  res.json({ success: true, recovered_count: recovered.length, plans: recovered });
});

app.get('/api/ai/plans/:planId', (req, res) => {
  const plan = autonomousPlanner.getPlan(req.kmSessionId, String(req.params.planId));
  if (!plan) {
    res.status(404).json({ error: 'Autonomous plan not found' });
    return;
  }
  res.json({ plan });
});

app.post('/api/ai/plans/:planId/pause', (req, res) => {
  const out = autonomousPlanner.pausePlan(req.kmSessionId, String(req.params.planId));
  if (!out.ok) {
    res.status(out.status || 400).json({ error: out.error, plan: out.plan });
    return;
  }
  res.json({ success: true, plan: out.plan });
});

app.post('/api/ai/plans/:planId/resume', async (req, res) => {
  const out = await autonomousPlanner.resumePlan(req.kmSessionId, String(req.params.planId));
  if (!out.ok) {
    res.status(out.status || 400).json({ error: out.error, plan: out.plan });
    return;
  }
  res.json({ success: true, plan: out.plan });
});

app.post('/api/ai/plans/:planId/confirm', async (req, res) => {
  const decision = String(req.body?.decision ?? '').trim().toLowerCase();
  if (decision !== 'yes' && decision !== 'no') {
    res.status(400).json({ error: "Explicit decision ('yes' or 'no') is required." });
    return;
  }
  const out = await autonomousPlanner.confirmPendingStep(
    req.kmSessionId,
    String(req.params.planId),
    decision as 'yes' | 'no'
  );
  if (!out.ok) {
    res.status(out.status || 400).json({ error: out.error, plan: out.plan });
    return;
  }
  res.json({ success: true, plan: out.plan });
});

app.post('/api/ai/plans/:planId/cancel', (req, res) => {
  const cancelled = autonomousPlanner.cancelPlan(req.kmSessionId, String(req.params.planId));
  if (!cancelled) {
    res.status(404).json({ error: 'Autonomous plan not found' });
    return;
  }
  res.json({ success: true, plan: cancelled });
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

// ───────────────────────────────────────────────────────────────────────────
// EXACT-TIME EXPIRY REMINDERS API (Browser-Popup-Only, Session-Isolated)
// ───────────────────────────────────────────────────────────────────────────

const VALID_REMINDER_ID_RX = /^rem_[a-f0-9]{16}$/;

function isValidReminderId(raw: unknown): string | null {
  const s = String(raw || '').trim();
  return VALID_REMINDER_ID_RX.test(s) ? s : null;
}

app.get('/api/reminders/preferences', (req, res) => {
  try {
    res.json(expiryReminderService.getPreferences(req.kmSessionId));
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to load reminder preferences.' });
  }
});

app.put('/api/reminders/preferences', (req, res) => {
  try {
    const prefs = expiryReminderService.updatePreferences(req.kmSessionId, req.body || {});
    res.json({ success: true, preferences: prefs });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to update reminder preferences.' });
  }
});

app.get('/api/reminders/deliveries', (req, res) => {
  const reminderId = req.query.reminder_id ? String(req.query.reminder_id) : undefined;
  const productId = req.query.product_id ? Number(req.query.product_id) : undefined;
  const limit = req.query.limit ? Number(req.query.limit) : 50;
  const deliveries = expiryReminderService.getDeliveryHistory(req.kmSessionId, {
    reminderId,
    productId: Number.isFinite(productId) ? productId : undefined,
    limit,
  });
  res.json({ deliveries });
});

app.get('/api/reminders/due', (req, res) => {
  try {
    const due = expiryReminderService.claimDueReminders({
      sessionId: req.kmSessionId,
      broadcastSse: false,
    });
    res.json({ due });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to fetch due reminders.' });
  }
});

app.get('/api/reminders', (req, res) => {
  const productId = req.query.product_id !== undefined ? Number(req.query.product_id) : undefined;
  const status = req.query.status ? String(req.query.status) : undefined;
  const rawScope = String(req.query.scope || 'all');
  const scope = (['upcoming', 'today', 'failed', 'completed', 'all'].includes(rawScope)
    ? rawScope
    : 'all') as 'upcoming' | 'today' | 'failed' | 'completed' | 'all';
  const reminders = expiryReminderService.listReminders(req.kmSessionId, {
    productId: Number.isFinite(productId) ? productId : undefined,
    status,
    scope,
  });
  const prefs = expiryReminderService.getPreferences(req.kmSessionId);
  res.json({ reminders, preferences: prefs });
});

app.get('/api/reminders/:id', (req, res) => {
  const remId = isValidReminderId(req.params.id);
  if (!remId) {
    res.status(400).json({ error: 'Invalid reminder ID format.' });
    return;
  }
  const reminder = expiryReminderService.getReminder(req.kmSessionId, remId);
  if (!reminder) {
    res.status(404).json({ error: 'Reminder not found.' });
    return;
  }
  const deliveries = expiryReminderService.getDeliveryHistory(req.kmSessionId, {
    reminderId: remId,
  });
  res.json({ reminder, deliveries });
});

app.post('/api/reminders', (req, res) => {
  try {
    const body = req.body || {};
    if (Array.isArray(body.reminders)) {
      const productId = Number(body.product_id);
      if (!Number.isFinite(productId) || productId <= 0) {
        res.status(400).json({ error: 'Valid product_id is required.' });
        return;
      }
      const created = expiryReminderService.createMultipleReminders(
        req.kmSessionId,
        productId,
        body.reminders
      );
      res.status(201).json({ success: true, reminders: created, count: created.length });
      return;
    }
    const created = expiryReminderService.createReminder(req.kmSessionId, body);
    res.status(201).json({ success: true, reminder: created });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Could not create reminder.' });
  }
});

const handleUpdateReminder = (req: Request, res: Response) => {
  const remId = isValidReminderId(req.params.id);
  if (!remId) {
    res.status(400).json({ error: 'Invalid reminder ID format.' });
    return;
  }
  try {
    const updated = expiryReminderService.updateReminder(req.kmSessionId, remId, req.body || {});
    if (!updated) {
      res.status(404).json({ error: 'Reminder not found.' });
      return;
    }
    res.json({ success: true, reminder: updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Could not update reminder.' });
  }
};
app.put('/api/reminders/:id', handleUpdateReminder);
app.patch('/api/reminders/:id', handleUpdateReminder);

app.post('/api/reminders/:id/ack', (req, res) => {
  const remId = isValidReminderId(req.params.id);
  if (!remId) {
    res.status(400).json({ error: 'Invalid reminder ID format.' });
    return;
  }
  const status = req.body?.status === 'failed' ? 'failed' : 'delivered';
  const updated = expiryReminderService.acknowledgeDelivery(req.kmSessionId, remId, {
    status,
    error: req.body?.error ? String(req.body.error) : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'Reminder not found.' });
    return;
  }
  res.json({ success: true, reminder: updated });
});

app.delete('/api/reminders/:id', (req, res) => {
  const remId = isValidReminderId(req.params.id);
  if (!remId) {
    res.status(400).json({ error: 'Invalid reminder ID format.' });
    return;
  }
  const deleted = expiryReminderService.deleteReminder(req.kmSessionId, remId);
  if (!deleted) {
    res.status(404).json({ error: 'Reminder not found.' });
    return;
  }
  res.json({ success: true, id: remId });
});

app.post('/api/products/:productId/reminders/toggle', (req, res) => {
  const productId = Number(req.params.productId);
  if (!Number.isFinite(productId) || productId <= 0) {
    res.status(400).json({ error: 'Valid productId is required.' });
    return;
  }
  const enabled = Boolean(req.body?.enabled);
  const affected = expiryReminderService.toggleProductReminders(req.kmSessionId, productId, enabled);
  res.json({ success: true, product_id: productId, enabled, affected });
});

// ───────────────────────────────────────────────────────────────────────────
// WEB PUSH SUBSCRIPTIONS, PREFERENCES, ACK & SCHEDULED DISPATCH APIs
// ───────────────────────────────────────────────────────────────────────────

const VALID_PUSH_SUB_ID_RX = /^psub_[a-f0-9]{16}$/;
const VALID_PUSH_JOB_ID_RX = /^pjob_[a-f0-9]{16}$/;

function requirePushSession(req: Request, res: Response): boolean {
  if (!req.kmSessionId || req.kmSessionId === 'pending_auth_exchange' || req.kmInvalidBearer) {
    res.status(401).json({ error: 'Valid session required for Web Push management.' });
    return false;
  }
  return true;
}

app.get('/api/push/config', (_req, res) => {
  res.json(webPushService.getPublicConfig());
});

app.get('/api/push/status', (req, res) => {
  if (!requirePushSession(req, res)) return;
  try {
    res.json(webPushService.getStatus(req.kmSessionId));
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Could not load Web Push status.' });
  }
});

app.get('/api/push/preferences', (req, res) => {
  if (!requirePushSession(req, res)) return;
  res.json(webPushService.getPreferences(req.kmSessionId));
});

app.put('/api/push/preferences', (req, res) => {
  if (!requirePushSession(req, res)) return;
  try {
    const prefs = webPushService.updatePreferences(req.kmSessionId, req.body || {});
    res.json({ success: true, preferences: prefs });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Could not update Web Push preferences.' });
  }
});

app.post('/api/push/subscribe', (req, res) => {
  if (!requirePushSession(req, res)) return;
  if (!webPushService.isConfigured()) {
    res.status(503).json({
      error:
        'Server VAPID keys are not configured yet. Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (generate with `npx web-push generate-vapid-keys`).',
    });
    return;
  }
  try {
    const ownerUid = req.kmSessionId.startsWith('user_') ? req.kmSessionId.slice(5) : null;
    const sub = webPushService.subscribe(
      req.kmSessionId,
      ownerUid,
      req.body?.subscription || req.body,
      req.headers['user-agent']
    );
    res.status(201).json({ success: true, subscription: sub });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Invalid push subscription.' });
  }
});

app.post('/api/push/unsubscribe', (req, res) => {
  if (!requirePushSession(req, res)) return;
  const endpoint = req.body?.endpoint ? String(req.body.endpoint) : undefined;
  const subscriptionId = req.body?.subscription_id ? String(req.body.subscription_id) : undefined;
  const removed = webPushService.unsubscribe(req.kmSessionId, { endpoint, subscriptionId });
  res.json({ success: true, removed });
});

app.delete('/api/push/subscriptions/:id', (req, res) => {
  if (!requirePushSession(req, res)) return;
  const subId = String(req.params.id || '').trim();
  if (!VALID_PUSH_SUB_ID_RX.test(subId)) {
    res.status(400).json({ error: 'Invalid subscription ID format.' });
    return;
  }
  const removed = webPushService.unsubscribe(req.kmSessionId, { subscriptionId: subId });
  if (removed === 0) {
    res.status(404).json({ error: 'Subscription not found.' });
    return;
  }
  res.json({ success: true, id: subId });
});

app.get('/api/push/attempts', (req, res) => {
  if (!requirePushSession(req, res)) return;
  const limit = Number(req.query.limit || 25);
  res.json({ attempts: webPushService.listDeliveryAttempts(req.kmSessionId, limit) });
});

app.post('/api/push/test', async (req, res) => {
  if (!requirePushSession(req, res)) return;
  try {
    const out = await webPushService.sendTestPush(req.kmSessionId);
    if (!out.ok) {
      res.status(webPushService.isConfigured() ? 400 : 503).json({
        success: false,
        error: out.error || 'Could not send test push notification.',
        summary: out.summary,
      });
      return;
    }
    res.json({
      success: true,
      stage: 'provider_accepted',
      job_id: out.jobId,
      summary: out.summary,
      note: 'Push provider accepted the message. Device display depends on browser reception & OS notification settings.',
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Test push failed.' });
  }
});

// Service Worker delivery stage ACK (authenticated via HMAC ack_token embedded in push payload)
app.post('/api/push/ack', (req, res) => {
  const jobId = String(req.body?.job_id || '').trim();
  const subId = String(req.body?.subscription_id || '').trim();
  const ackToken = String(req.body?.ack_token || '').trim();
  const rawStage = String(req.body?.stage || '').trim();
  if (!VALID_PUSH_JOB_ID_RX.test(jobId) || !VALID_PUSH_SUB_ID_RX.test(subId)) {
    res.status(400).json({ error: 'Invalid job or subscription identifier.' });
    return;
  }
  if (rawStage !== 'browser_received' && rawStage !== 'notification_displayed') {
    res.status(400).json({ error: 'Invalid delivery stage.' });
    return;
  }
  const out = webPushService.acknowledgeClientStage({
    jobId,
    subscriptionId: subId,
    stage: rawStage,
    ackToken,
    errorMessage: req.body?.error ? String(req.body.error).slice(0, 200) : null,
  });
  if (!out.ok) {
    res.status(403).json({ error: out.error || 'Forbidden acknowledgement.' });
    return;
  }
  res.json({ success: true, stage: rawStage });
});

// Protected scheduled dispatch endpoint invoked by Vercel Schedules (CRON_SECRET Bearer required)
app.post('/api/internal/push-dispatch', async (req, res) => {
  const cronSecret = String(process.env.CRON_SECRET || '').trim();
  if (!cronSecret || cronSecret.length < 16) {
    res.status(503).json({ error: 'CRON_SECRET is not configured on the server.' });
    return;
  }
  const authHeader = String(req.headers.authorization || '').trim();
  const expected = `Bearer ${cronSecret}`;
  const a = Buffer.from(authHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json({ error: 'Unauthorized scheduler invocation.' });
    return;
  }
  if (!webPushService.isConfigured()) {
    res.status(503).json({ error: 'VAPID keys are not configured.' });
    return;
  }
  try {
    const summary = await webPushService.dispatchDueJobs({ limit: 50 });
    res.json({ success: true, summary, executed_at: new Date().toISOString() });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Push dispatch failed.' });
  }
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

// Global error handler: sanitizes malformed JSON (400) and prevents leaking stack traces/paths/secrets
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) return;
  const isParseError =
    err?.type === 'entity.parse.failed' ||
    (err instanceof SyntaxError && (err as any).status === 400);
  if (isParseError) {
    res.status(400).json({ error: 'Malformed JSON request body.' });
    return;
  }
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    res.status(413).json({ error: 'Request payload exceeds allowed size limit.' });
    return;
  }
  const status = Number(err?.status || err?.statusCode || 500);
  const safeStatus = status >= 400 && status < 600 ? status : 500;
  console.error('[KitchenMate] Unhandled request error:', {
    method: req.method,
    path: req.path,
    status: safeStatus,
    error: String(err?.message || 'internal error').slice(0, 200),
  });
  const isProd = String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
  if (req.path.startsWith('/api/')) {
    res.status(safeStatus).json({
      error: safeStatus >= 500 && isProd ? 'Internal server error.' : safeStatus >= 500 ? 'Internal server error.' : 'Request could not be processed.',
    });
    return;
  }
  res.status(safeStatus).send('An unexpected error occurred.');
});

export { app };
export default app;

const PORT = Number(process.env.PORT) || 3000;
if (process.env.KM_NO_LISTEN !== '1' && !process.env.VERCEL) {
  const httpServer = http.createServer(app);
  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`[KitchenMate] Failed to listen on port ${PORT}:`, err.message);
    process.exit(1);
  });
  attachVoiceWebSocketProxy(httpServer);
  httpServer.listen(PORT, '0.0.0.0', () => {
    try {
      expiryReminderService.start();
    } catch (err: any) {
      console.warn('[ExpiryReminderService] startup failed:', err?.message || err);
    }
    try {
      webPushService.start();
    } catch (err: any) {
      console.warn('[WebPushService] startup failed:', err?.message || err);
    }
    startVoiceBackendProcess(PORT).catch((err) => {
      console.warn('[MayaVoice] Voice backend startup skipped:', err?.message || err);
    });
    console.log(`Kitchen Mate v2 running at http://localhost:${PORT}`);
    if (getOllamaConfig().enabled) {
      import('./src/ai/providers/ollamaProvider.js')
        .then(({ ollamaProvider }) => ollamaProvider.warmup())
        .catch(() => {});
    }
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[KitchenMate] Received ${signal}; shutting down gracefully...`);
    const forceExitTimer = setTimeout(() => {
      console.warn('[KitchenMate] Forced exit after shutdown timeout.');
      process.exit(1);
    }, 8000);
    forceExitTimer.unref?.();

    try {
      expiryReminderService.stop();
    } catch {}
    try {
      webPushService.stop();
    } catch {}
    try {
      stopVoiceBackendProcess();
    } catch {}

    httpServer.close(() => {
      try {
        sqliteClient.close();
      } catch {}
      clearTimeout(forceExitTimer);
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
