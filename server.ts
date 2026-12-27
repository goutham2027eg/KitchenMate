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
import { notificationEventService } from './src/notifications/NotificationEventService.js';
import { notificationHistoryService } from './src/notifications/NotificationHistoryService.js';
import { notificationPreferenceService } from './src/notifications/NotificationPreferenceService.js';
import { notificationPushService } from './src/notifications/NotificationPushService.js';
import { notificationEmailService } from './src/notifications/NotificationEmailService.js';
import { gmailOAuthService } from './src/notifications/GmailOAuthService.js';
import { gmailSmtpService } from './src/notifications/GmailSmtpService.js';
import { notificationQueue } from './src/notifications/NotificationQueue.js';
import { notificationScheduler } from './src/notifications/NotificationScheduler.js';
import { emailQueue } from './src/email/emailQueue.js';
import { emailService } from './src/email/emailService.js';
import { isValidEmailAddress } from './src/notifications/NotificationPreferenceService.js';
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
app.get('/sw.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(staticDir, 'sw.js'));
});
app.get('/manifest.json', (_req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(path.join(staticDir, 'manifest.json'));
});

// Vercel Schedules expiry sweep endpoint (mounted before session/CSRF middleware; Bearer CRON_SECRET required)
app.post('/api/cron/check-expiry', async (req: Request, res: Response) => {
  const cronSecret = process.env.CRON_SECRET?.trim() || '';
  if (cronSecret.length < 16) {
    res.status(503).json({
      error: 'CRON_SECRET is not configured on this environment (min 16 characters required).',
    });
    return;
  }

  const authHeader = String(req.headers.authorization || '');
  const expected = `Bearer ${cronSecret}`;
  const actualBuf = Buffer.from(authHeader);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  try {
    const result = await notificationScheduler.runDuePass();
    res.json({
      ok: true,
      sessionsSwept: result.sessionsSwept,
      emittedCount: result.emittedCount,
      jobs: result.jobs,
    });
  } catch (err: any) {
    console.error('[Cron] check-expiry failed:', err?.message || err);
    res.status(500).json({ ok: false, error: 'Expiry sweep failed' });
  }
});

// Session, CSRF & Rate Limit protection
const sessionCsrfTokens = new Map<string, string>();
const authRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 25, prefix: 'auth' });
const apiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 300, prefix: 'api' });
const aiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120, prefix: 'ai' });
const scanRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60, prefix: 'scan' });
const notifApiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120, prefix: 'notif_api' });
const notifTestRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 12, prefix: 'notif_test' });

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
    const isCrossSiteCookie = prodSecure && isHttps;
    res.cookie('km_session_id', signSessionId(sessionId), {
      httpOnly: true,
      sameSite: isCrossSiteCookie ? 'none' : 'lax',
      secure: prodSecure,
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
  try {
    res.locals.unread_notifications_count = notificationHistoryService.getUnreadCount(sessionId);
  } catch {
    res.locals.unread_notifications_count = 0;
  }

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

// Proxy Maya Voice, JARVIS Actions, Chat, Complaints, and Local AI status to preserved Python backend
mountVoiceProxyRoutes(app);

// ───────────────────────────────────────────────────────────────────────────
// HEALTH CHECK & FRONTEND PAGE ROUTES
// ───────────────────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  const safeCfg = getSafeStartupSummary();
  res.json({
    status: 'ok',
    app: 'Kitchen Mate v2',
    version: '2.0.0',
    tagline: 'Smart Food Safety + Expiry Pantry Manager',
    env: safeCfg.node_env,
    scheduler: notificationScheduler.getStatus(),
    db_foreign_keys: sqliteClient.verifyForeignKeysEnabled(),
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

app.get('/notifications', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('notifications.html', { active_page: 'notifications', user });
});

app.get('/notifications/settings', (req, res) => {
  const user = store.ensureUserSession(req.kmSessionId);
  res.render('notification_settings.html', { active_page: 'notification_settings', user });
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

  const rescuePrefs = notificationPreferenceService.ensurePreferences(sessionId);
  if (
    rescuePrefs.email &&
    rescuePrefs.email_enabled &&
    !rescuePrefs.email_unsubscribed &&
    rescuePrefs.categories?.food_rescue?.email
  ) {
    void emailService
      .sendFoodRescueEmail({
        sessionId,
        email: rescuePrefs.email,
        itemName: result.item?.name || 'Kitchen Item',
        quantity: Number(result.rescued_quantity || 1),
        unit: result.item?.unit || 'unit',
        rescueType,
        expiryDate: result.item?.expiry_date || null,
        dedupeKey: `rescue:${itemId}:${rescueType}`,
      })
      .catch(() => {});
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

  if (!(newItem as any).merged_duplicate) {
    void notificationEventService.emitEvent({
      sessionId,
      category: 'shopping',
      eventType: 'shopping.item_added',
      priority: 'low',
      title: `Added ${name} to Smart Cart`,
      message: `${quantity} ${unit} of ${name} added to your shopping list.`,
      actionLabel: 'View Smart Cart',
      actionUrl: '/cart',
      dedupeKey: `cart_manual:${newItem.id}`,
      dedupeWindowMinutes: 24 * 60,
      sourceEntityType: 'cart',
      sourceEntityId: newItem.id,
    });
  }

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

  const orderId = `KM-${Date.now().toString(36).toUpperCase()}`;
  const totalCost = moved.reduce((acc, it) => acc + Number(it.cost || 0), 0);

  void notificationEventService.emitEvent({
    sessionId,
    category: 'order',
    eventType: 'order.restocked',
    priority: 'normal',
    title: `Order ${orderId} restocked (${moved.length} item${moved.length === 1 ? '' : 's'})`,
    message: `Restocked ${moved
      .slice(0, 3)
      .map((it) => it.name)
      .join(', ')}${moved.length > 3 ? '...' : ''} from ${storeName} into your pantry.`,
    actionLabel: 'View Pantry',
    actionUrl: '/kitchen',
    dedupeKey: `order_restocked:${orderId}`,
    dedupeWindowMinutes: 30 * 24 * 60,
    channelsOverride: ['in_app', 'push', 'maya'],
    metadata: { order_id: orderId, store_name: storeName, item_count: moved.length, total_cost: totalCost },
  });

  const orderPrefs = notificationPreferenceService.ensurePreferences(sessionId);
  if (orderPrefs.email && orderPrefs.email_enabled && !orderPrefs.email_unsubscribed) {
    void emailService
      .sendOrderConfirmationEmail({
        sessionId,
        email: orderPrefs.email,
        orderId,
        storeName,
        items: moved.map((it) => ({
          name: it.name,
          quantity: Number(it.quantity || 1),
          unit: it.unit || 'pcs',
          cost: Number(it.cost || 0),
        })),
        totalCost,
      })
      .catch(() => {});
  }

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
    { title: 'Notifications', subtitle: 'Personalized inbox for expiry, low stock, orders & alerts', url: '/notifications', group: 'Pages' },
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

  const isCrossSiteCookie = prodSecure && isHttps;
  res.cookie('km_session_id', signSessionId(targetSessionId), {
    httpOnly: true,
    sameSite: isCrossSiteCookie ? 'none' : 'lax',
    secure: prodSecure,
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

  notificationPreferenceService.syncVerifiedAccountEmail({
    sessionId: targetSessionId,
    ownerUid: verifiedUser.uid,
    email: verifiedUser.email ?? user.email ?? null,
    emailVerified: Boolean(verifiedUser.emailVerified),
  });

  if (!hadEmailBeforeLogin && verifiedUser.email) {
    void emailService
      .sendWelcomeEmail({
        sessionId: targetSessionId,
        email: verifiedUser.email,
        displayName: verifiedUser.name || user.display_name,
      })
      .catch(() => {});
  }

  if (switched) {
    void notificationEventService.emitEvent({
      sessionId: targetSessionId,
      ownerUid: verifiedUser.uid,
      category: 'security',
      eventType: 'security.sign_in',
      priority: 'high',
      title: 'Signed in to Kitchen Mate',
      message: `Your account (${verifiedUser.email || verifiedUser.uid}) signed in and synced with Kitchen Mate.`,
      actionLabel: 'Review Settings',
      actionUrl: '/notifications/settings',
      dedupeKey: `security_signin:${targetSessionId}:${new Date().toISOString().slice(0, 13)}`,
      dedupeWindowMinutes: 60,
    });
  }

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
  const isCrossSiteCookie = prodSecure && isHttps;
  res.cookie('km_session_id', signSessionId(freshGuestSid), {
    httpOnly: true,
    sameSite: isCrossSiteCookie ? 'none' : 'lax',
    secure: prodSecure,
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

  void notificationEventService.emitEvent({
    sessionId,
    category: 'inventory',
    eventType: 'scanner.bill_confirmed',
    priority: 'normal',
    title: 'Grocery Items Added',
    message: `Successfully added ${added.length} items from your receipt to your pantry.`,
    actionLabel: 'View Pantry',
    actionUrl: '/kitchen',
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
    const unread = notificationHistoryService.getUnreadCount(sessionId);
    res.write(
      `event: notification.unread_count\ndata: ${JSON.stringify({ event: 'notification.unread_count', data: { unread_count: unread }, timestamp: Math.floor(Date.now() / 1000) })}\n\n`
    );
  } catch {
    // Non-fatal
  }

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
// 12. SMART MULTI-CHANNEL NOTIFICATION SYSTEM API
// ───────────────────────────────────────────────────────────────────────────

const VALID_NOTIFICATION_ID_RX = /^[a-zA-Z0-9_\-]{6,96}$/;

function isValidNotificationId(raw: unknown): string | null {
  const s = String(raw || '').trim();
  if (!VALID_NOTIFICATION_ID_RX.test(s)) return null;
  return s;
}

function requireNotificationAuth(req: Request, res: Response, next: NextFunction) {
  if (req.kmInvalidBearer || !req.kmHasEstablishedSession) {
    res.status(401).json({
      error: 'Valid authenticated session is required to access notifications.',
      code: 'UNAUTHORIZED',
    });
    return;
  }
  next();
}

function broadcastNotificationChange(
  sessionId: string,
  action: string,
  extra: Record<string, unknown> = {}
) {
  const counts = notificationHistoryService.getInboxCounts(sessionId);
  eventManager.broadcastToSession(sessionId, 'notification.unread_count', {
    unread_count: counts.unread_count,
  });
  eventManager.broadcastToSession(sessionId, 'notification.updated', {
    action,
    ...counts,
    ...extra,
  });
  return counts;
}

app.use('/api/notifications', notifApiRateLimiter);

app.use('/api/notifications', (req: Request, res: Response, next: NextFunction) => {
  // Public token-verified/webhook-verified routes handle their own authentication
  if (
    req.path === '/unsubscribe' ||
    req.path === '/email/webhook' ||
    req.path === '/push/vapid-key'
  ) {
    next();
    return;
  }
  requireNotificationAuth(req, res, next);
});

app.get('/api/notifications', (req, res) => {
  const sessionId = req.kmSessionId;
  const category = req.query.category
    ? String(req.query.category).trim()
    : req.query.type
    ? String(req.query.type).trim()
    : null;
  const tab = req.query.tab ? String(req.query.tab).trim().toLowerCase() : null;
  const priority = req.query.priority ? String(req.query.priority).trim().toLowerCase() : null;
  const unreadOnly = req.query.unread_only === '1' || req.query.unread_only === 'true';
  const search = req.query.q
    ? String(req.query.q).trim()
    : req.query.search
    ? String(req.query.search).trim()
    : null;
  const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
  const offset = req.query.offset !== undefined ? Number(req.query.offset) : undefined;
  const page = req.query.page !== undefined ? Number(req.query.page) : undefined;
  const pageSize = req.query.page_size !== undefined ? Number(req.query.page_size) : undefined;

  res.json(
    notificationHistoryService.listNotifications(sessionId, {
      category,
      tab,
      priority,
      unreadOnly,
      search,
      limit: Number.isFinite(limit) ? limit : 40,
      offset: Number.isFinite(offset) ? offset : 0,
      page: Number.isFinite(page) ? page : undefined,
      pageSize: Number.isFinite(pageSize) ? pageSize : undefined,
    })
  );
});

app.get('/api/notifications/unread-count', (req, res) => {
  res.json(notificationHistoryService.getInboxCounts(req.kmSessionId));
});

const handleMarkAllRead = (req: Request, res: Response) => {
  const sessionId = req.kmSessionId;
  const category = req.body?.category ? String(req.body.category).trim() : null;
  const updated = notificationHistoryService.markAllRead(sessionId, category);
  const counts = broadcastNotificationChange(sessionId, 'read_all', { category });
  res.json({ success: true, updated, ...counts });
};
app.post('/api/notifications/read-all', handleMarkAllRead);
app.patch('/api/notifications/read-all', handleMarkAllRead);

// MUST be registered before DELETE /api/notifications/:id
app.delete('/api/notifications/read', (req, res) => {
  const sessionId = req.kmSessionId;
  const deletedCount = notificationHistoryService.clearReadNotifications(sessionId);
  const counts = broadcastNotificationChange(sessionId, 'clear_read', {
    deleted_count: deletedCount,
  });
  res.json({ success: true, deleted_count: deletedCount, ...counts });
});

const handleMarkOneRead = (req: Request, res: Response) => {
  const notifId = isValidNotificationId(req.params.id);
  if (!notifId) {
    res.status(400).json({ error: 'Invalid notification ID format' });
    return;
  }
  const sessionId = req.kmSessionId;
  const notif = notificationHistoryService.markRead(sessionId, notifId);
  if (!notif) {
    res.status(404).json({ error: 'Notification not found' });
    return;
  }
  const counts = broadcastNotificationChange(sessionId, 'mark_read', { id: notifId });
  res.json({ success: true, notification: notif, ...counts });
};
app.post('/api/notifications/:id/read', handleMarkOneRead);
app.patch('/api/notifications/:id/read', handleMarkOneRead);

const handleMarkOneUnread = (req: Request, res: Response) => {
  const notifId = isValidNotificationId(req.params.id);
  if (!notifId) {
    res.status(400).json({ error: 'Invalid notification ID format' });
    return;
  }
  const sessionId = req.kmSessionId;
  const notif = notificationHistoryService.markUnread(sessionId, notifId);
  if (!notif) {
    res.status(404).json({ error: 'Notification not found' });
    return;
  }
  const counts = broadcastNotificationChange(sessionId, 'mark_unread', { id: notifId });
  res.json({ success: true, notification: notif, ...counts });
};
app.post('/api/notifications/:id/unread', handleMarkOneUnread);
app.patch('/api/notifications/:id/unread', handleMarkOneUnread);

app.delete('/api/notifications/:id', (req, res) => {
  const notifId = isValidNotificationId(req.params.id);
  if (!notifId) {
    res.status(400).json({ error: 'Invalid notification ID format' });
    return;
  }
  const sessionId = req.kmSessionId;
  const deleted = notificationHistoryService.deleteNotification(sessionId, notifId);
  if (!deleted) {
    res.status(404).json({ error: 'Notification not found' });
    return;
  }
  const counts = broadcastNotificationChange(sessionId, 'delete', { id: notifId });
  res.json({ success: true, id: notifId, ...counts });
});

function getRequestOrigin(req: express.Request): string {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = fwdProto === 'https' || req.secure ? 'https' : req.protocol === 'https' ? 'https' : 'http';
  const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost').split(',')[0].trim();
  const safeHost = /^[a-zA-Z0-9.\-:[\]]+$/.test(rawHost) ? rawHost : 'localhost';
  return `${proto}://${safeHost}`;
}

app.get('/api/notifications/preferences', async (req, res) => {
  const sessionId = req.kmSessionId;
  const prefs = notificationPreferenceService.ensurePreferences(sessionId);
  const vapid = notificationPushService.getVapidConfig();
  const emailStatus = notificationEmailService.getProviderStatus();
  const origin = getRequestOrigin(req);
  const gmailApiStatus = gmailOAuthService.getPublicStatus(sessionId, origin);
  const gmailSmtpStatus = await gmailSmtpService.getPublicStatus({ verifyLive: false });
  const subscriptions = notificationPushService.listSubscriptions(sessionId);
  res.json({
    preferences: prefs,
    providers: {
      push: {
        configured: vapid.configured,
        public_key_available: Boolean(vapid.publicKey),
        active_devices_count: subscriptions.length,
        reason: vapid.reason || null,
      },
      email: {
        configured: emailStatus.configured || gmailApiStatus.status === 'connected',
        provider: gmailApiStatus.status === 'connected' ? 'gmail_api' : emailStatus.provider,
        reason: emailStatus.reason || null,
      },
      gmail_api: gmailApiStatus,
      gmail_smtp: gmailSmtpStatus,
      maya: {
        enabled: prefs.maya_enabled,
        muted: prefs.maya_muted,
        language: prefs.maya_language,
        active_clients: eventManager.getClientCount(sessionId),
      },
    },
    subscriptions,
  });
});

app.get('/api/notifications/gmail/status', async (req, res) => {
  const verifyLive = req.query.verify === '1' || req.query.verify === 'true';
  const origin = getRequestOrigin(req);
  const gmailApi = gmailOAuthService.getPublicStatus(req.kmSessionId, origin);
  const gmailSmtp = await gmailSmtpService.getPublicStatus({ verifyLive });
  res.json({ gmail_api: gmailApi, gmail_smtp: gmailSmtp });
});

app.get('/api/notifications/gmail/oauth/status', (req, res) => {
  const origin = getRequestOrigin(req);
  res.json({ gmail_api: gmailOAuthService.getPublicStatus(req.kmSessionId, origin) });
});

app.get('/api/notifications/gmail/connect', (req, res) => {
  const origin = getRequestOrigin(req);
  const returnTo = req.query.return_to ? String(req.query.return_to) : '/notifications/settings';
  const out = gmailOAuthService.createAuthorizationUrl({
    sessionId: req.kmSessionId,
    requestOrigin: origin,
    returnTo,
  });
  const wantsJson = req.query.json === '1' || req.accepts(['json', 'html']) === 'json' || String(req.headers.accept || '').includes('application/json');
  if (!out.ok || !out.authUrl) {
    res.status(out.status || 400).json({
      success: false,
      code: out.code || 'GMAIL_CONNECT_FAILED',
      error: out.error || 'Unable to start Gmail authorization.',
      gmail_api: gmailOAuthService.getPublicStatus(req.kmSessionId, origin),
    });
    return;
  }
  if (wantsJson) {
    res.json({ success: true, auth_url: out.authUrl, redirect_uri: out.redirectUri });
    return;
  }
  res.redirect(302, out.authUrl);
});

app.get('/api/notifications/gmail/callback', async (req, res) => {
  const result = await gmailOAuthService.handleCallback({
    sessionId: req.kmSessionId,
    code: req.query.code ? String(req.query.code) : null,
    state: req.query.state ? String(req.query.state) : null,
    error: req.query.error ? String(req.query.error) : null,
    errorDescription: req.query.error_description ? String(req.query.error_description) : null,
  });

  if (result.ok) {
    notificationPreferenceService.updatePreferences(req.kmSessionId, {
      email_enabled: true,
      email_unsubscribed: false,
      email_sender_mode: 'gmail_api',
    });
    void notificationEventService.emitEvent({
      sessionId: req.kmSessionId,
      category: 'security',
      eventType: 'gmail_api.connected',
      priority: 'normal',
      title: 'Gmail Notifications Connected',
      message: `Gmail API send permission was authorized for ${result.gmailEmail || 'your Google account'}. You can disconnect anytime without signing out.`,
      actionLabel: 'Notification Settings',
      actionUrl: '/notifications/settings',
      dedupeKey: `gmail_connected:${new Date().toISOString().slice(0, 16)}`,
      channelsOverride: ['in_app'],
    });
  }

  const dest = new URL(result.returnTo || '/notifications/settings', getRequestOrigin(req));
  dest.searchParams.set('gmail_oauth', result.outcome);
  if (!result.ok && result.errorMessage) {
    dest.searchParams.set('reason', result.errorMessage.slice(0, 180));
  }
  res.redirect(302, `${dest.pathname}${dest.search}`);
});

app.post('/api/notifications/gmail/oauth/disconnect', async (req, res) => {
  const sessionId = req.kmSessionId;
  const out = await gmailOAuthService.disconnect(sessionId);
  const origin = getRequestOrigin(req);
  const gmailApi = gmailOAuthService.getPublicStatus(sessionId, origin);
  res.json({
    success: out.ok,
    revoked_remote: out.revokedRemote,
    message: 'Gmail notifications disconnected. Your Google Sign-In session remains active.',
    gmail_api: gmailApi,
    preferences: notificationPreferenceService.ensurePreferences(sessionId),
  });
});

app.post('/api/notifications/gmail/oauth/test', notifTestRateLimiter, async (req, res) => {
  const sessionId = req.kmSessionId;
  const origin = getRequestOrigin(req);
  const rec = notificationEmailService.resolveRecipientForSession(sessionId);
  if (!rec.recipient || !isValidEmailAddress(rec.recipient)) {
    res.status(400).json({
      success: false,
      code: 'NO_VERIFIED_RECIPIENT',
      error: rec.reason || 'Connect Gmail or sign in with Google first.',
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const sampleRendered = notificationEmailService.renderSingleNotificationEmail({
    notification: {
      id: `gmail_api_test_${Date.now()}`,
      session_id: sessionId,
      user_id: sessionId,
      owner_uid: sessionId.startsWith('user_') ? sessionId.slice(5) : null,
      product_id: null,
      category: 'system',
      type: 'system',
      event_type: 'gmail_api.test',
      priority: 'normal',
      title: 'Kitchen Mate Gmail API Test',
      message: `Your incremental Gmail API authorization is active and delivering Inventory, Fridge, Pantry, Expiry, and Maya AI notifications to ${rec.recipient}.`,
      action_label: 'Open Notification Settings',
      action_url: '/notifications/settings',
      dedupe_key: null,
      group_key: null,
      source_entity_type: null,
      source_entity_id: null,
      metadata: {},
      is_read: false,
      is_important: false,
      read_at: null,
      deleted_at: null,
      expires_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    },
    unsubscribeUrl: null,
  });

  const sendOut = await gmailOAuthService.sendEmail({
    sessionId,
    to: rec.recipient,
    subject: sampleRendered.subject,
    html: sampleRendered.html,
    text: sampleRendered.text,
  });

  const gmailApi = gmailOAuthService.getPublicStatus(sessionId, origin);
  if (!sendOut.ok) {
    const httpStatus =
      sendOut.status === 'skipped_unconfigured'
        ? 409
        : sendOut.errorCode === 'GMAIL_HOURLY_LIMIT' || sendOut.errorCode === 'GMAIL_RATE_LIMITED'
        ? 429
        : sendOut.errorCode === 'GMAIL_DAILY_QUOTA_EXCEEDED' || sendOut.errorCode === 'GMAIL_QUOTA_EXCEEDED'
        ? 429
        : 502;
    res.status(httpStatus).json({
      success: false,
      error: sendOut.errorMessage || 'Failed to send test email via Gmail API.',
      code: sendOut.errorCode || 'GMAIL_API_SEND_FAILED',
      gmail_api: gmailApi,
    });
    return;
  }

  // Record successful send in notification_deliveries so free-tier quota tracking stays accurate
  try {
    const db = sqliteClient.getDb();
    db.prepare(
      `INSERT INTO notification_deliveries (
        id, job_id, notification_id, session_id, channel, recipient_or_endpoint,
        provider, status, provider_message_id, error_code, error_message, attempt_number, created_at
      ) VALUES (?, ?, ?, ?, 'email', ?, 'gmail_api', 'sent', ?, NULL, NULL, 1, ?)`
    ).run(
      `ntfd_${crypto.randomBytes(10).toString('hex')}`,
      'test_manual',
      'gmail_api_test',
      sessionId,
      rec.recipient,
      sendOut.messageId || null,
      nowIso
    );
  } catch {}

  res.json({
    success: true,
    provider: 'gmail_api',
    from: sendOut.fromEmail || rec.recipient,
    to: rec.recipient,
    message_id: sendOut.messageId || null,
    gmail_api: gmailOAuthService.getPublicStatus(sessionId, origin),
  });
});

app.post('/api/notifications/gmail/test', notifTestRateLimiter, async (req, res) => {
  const sessionId = req.kmSessionId;
  const rec = notificationEmailService.resolveRecipientForSession(sessionId);
  if (!rec.recipient || !isValidEmailAddress(rec.recipient)) {
    res.status(400).json({
      success: false,
      error:
        rec.reason ||
        'No verified recipient email is configured. Add your Notification Email or EMAIL_USER first.',
      code: 'NO_VERIFIED_RECIPIENT',
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const sampleRendered = notificationEmailService.renderSingleNotificationEmail({
    notification: {
      id: `gmail_smtp_test_${Date.now()}`,
      session_id: sessionId,
      user_id: sessionId,
      owner_uid: sessionId.startsWith('user_') ? sessionId.slice(5) : null,
      product_id: null,
      category: 'system',
      type: 'system',
      event_type: 'gmail_smtp.test',
      priority: 'normal',
      title: 'Gmail SMTP Connection Test',
      message: `Your free Gmail SMTP configuration (smtp.gmail.com:587 STARTTLS) is working properly and delivering Kitchen Mate alerts to ${rec.recipient}.`,
      action_label: 'Open Notification Settings',
      action_url: '/notifications/settings',
      dedupe_key: null,
      group_key: null,
      source_entity_type: null,
      source_entity_id: null,
      metadata: {},
      is_read: false,
      is_important: false,
      read_at: null,
      deleted_at: null,
      expires_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    },
    unsubscribeUrl: null,
  });

  const sendOut = await gmailSmtpService.sendEmail({
    sessionId,
    to: rec.recipient,
    subject: sampleRendered.subject,
    html: sampleRendered.html,
    text: sampleRendered.text,
  });

  const gmailSmtp = await gmailSmtpService.getPublicStatus({ verifyLive: false });
  if (!sendOut.ok) {
    res.status(sendOut.status === 'skipped_unconfigured' ? 409 : 502).json({
      success: false,
      error: sendOut.errorMessage || 'Failed to send test email via Gmail SMTP.',
      code: sendOut.errorCode || 'GMAIL_SMTP_SEND_FAILED',
      gmail_smtp: gmailSmtp,
    });
    return;
  }

  res.json({
    success: true,
    provider: sendOut.provider,
    from: sendOut.fromEmail,
    to: rec.recipient,
    message_id: sendOut.messageId || null,
    gmail_smtp: gmailSmtp,
  });
});

app.post('/api/notifications/recipient/otp/send', notifTestRateLimiter, async (req, res) => {
  const sessionId = req.kmSessionId;
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!isValidEmailAddress(email)) {
    res.status(400).json({ error: 'Valid custom notification email address is required.' });
    return;
  }
  notificationPreferenceService.updatePreferences(sessionId, {
    custom_recipient_email: email,
  });
  const result = await emailService.requestOtpVerification({
    sessionId,
    email,
    purposeLabel: 'Custom Notification Recipient Verification',
    immediate: true,
  });
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Unable to send recipient verification OTP.' });
    return;
  }
  res.json({
    success: true,
    email,
    expires_at: result.expiresAt,
    delivery_status: result.outcome?.delivery?.status || 'queued',
  });
});

app.post('/api/notifications/recipient/otp/verify', (req, res) => {
  const sessionId = req.kmSessionId;
  const prefs = notificationPreferenceService.ensurePreferences(sessionId);
  const email = String(req.body?.email || prefs.custom_recipient_email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  if (!isValidEmailAddress(email) || !code) {
    res.status(400).json({ error: 'Email and 6-digit verification code are required.' });
    return;
  }
  const result = emailService.verifyCustomRecipientOtp({ sessionId, email, code });
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Invalid or expired verification code.' });
    return;
  }
  res.json({
    success: true,
    verified: true,
    custom_recipient_email: email,
    preferences: notificationPreferenceService.ensurePreferences(sessionId),
  });
});

app.get('/api/notifications/maya/history', (req, res) => {
  const limit = Number(req.query.limit || 30) || 30;
  res.json({
    announcements: notificationHistoryService.getMayaAnnouncementHistory(req.kmSessionId, limit),
  });
});

app.post('/api/notifications/maya/:id/announced', (req, res) => {
  const rawStatus = String(req.body?.status || 'announced').trim();
  const status =
    rawStatus === 'skipped_muted' || rawStatus === 'skipped_inactive' || rawStatus === 'failed'
      ? rawStatus
      : 'announced';
  const language = req.body?.language ? String(req.body.language).trim() : undefined;
  const updated = notificationHistoryService.updateMayaAnnouncementStatus(
    req.kmSessionId,
    String(req.params.id),
    status,
    language
  );
  res.json({ success: updated });
});

const handleUpdatePreferences = (req: Request, res: Response) => {
  const sessionId = req.kmSessionId;
  try {
    // Strictly ignore any client-supplied user_id / session_id / owner_uid
    const body = req.body || {};
    const updated = notificationPreferenceService.updatePreferences(sessionId, {
      email: body.email,
      custom_recipient_email: body.custom_recipient_email,
      email_sender_mode: body.email_sender_mode,
      in_app_enabled: body.in_app_enabled,
      push_enabled: body.push_enabled,
      email_enabled: body.email_enabled,
      maya_enabled: body.maya_enabled,
      maya_muted: body.maya_muted,
      maya_language: body.maya_language,
      email_unsubscribed: body.email_unsubscribed,
      frequency_mode: body.frequency_mode,
      daily_digest_hour: body.daily_digest_hour,
      preferred_timezone: body.preferred_timezone,
      quiet_hours_enabled: body.quiet_hours_enabled,
      quiet_hours_start: body.quiet_hours_start,
      quiet_hours_end: body.quiet_hours_end,
      important_categories: body.important_categories,
      post_expiry_policy: body.post_expiry_policy,
      general_enabled: body.general_enabled,
      expiry_reminders_enabled: body.expiry_reminders_enabled,
      low_stock_alerts_enabled: body.low_stock_alerts_enabled,
      inventory_notifications_enabled: body.inventory_notifications_enabled,
      categories: body.categories,
    });
    res.json({ success: true, preferences: updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Invalid notification preferences' });
  }
};
app.post('/api/notifications/preferences', handleUpdatePreferences);
app.patch('/api/notifications/preferences', handleUpdatePreferences);
app.put('/api/notifications/preferences', handleUpdatePreferences);

app.get('/api/notifications/push/vapid-key', (_req, res) => {
  const vapid = notificationPushService.getVapidConfig();
  res.json({
    configured: vapid.configured,
    publicKey: vapid.publicKey,
    reason: vapid.reason || null,
  });
});

app.get('/api/notifications/push/subscriptions', (req, res) => {
  res.json({ subscriptions: notificationPushService.listSubscriptions(req.kmSessionId) });
});

app.post('/api/notifications/push/subscribe', (req, res) => {
  const sessionId = req.kmSessionId;
  try {
    const ownerUid = sessionId.startsWith('user_') ? sessionId.slice(5) : null;
    const saved = notificationPushService.saveSubscription({
      sessionId,
      ownerUid,
      subscription: req.body?.subscription || req.body,
      userAgent: req.headers['user-agent'] ? String(req.headers['user-agent']) : null,
    });
    res.status(201).json({ success: true, subscription: saved });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Invalid push subscription' });
  }
});

app.delete('/api/notifications/push/subscribe', (req, res) => {
  const sessionId = req.kmSessionId;
  const id = req.body?.id || req.query.id ? String(req.body?.id || req.query.id) : null;
  const endpoint =
    req.body?.endpoint || req.query.endpoint
      ? String(req.body?.endpoint || req.query.endpoint)
      : null;
  if (!id && !endpoint) {
    res.status(400).json({ error: 'Subscription id or endpoint is required.' });
    return;
  }
  const removed = notificationPushService.removeSubscription({ sessionId, id, endpoint });
  if (!removed) {
    res.status(404).json({ error: 'Push subscription not found for your session.' });
    return;
  }
  res.json({ success: true, subscriptions: notificationPushService.listSubscriptions(sessionId) });
});

app.post('/api/notifications/test', notifTestRateLimiter, async (req, res) => {
  const sessionId = req.kmSessionId;
  const rawChan = String(req.body?.channel || 'all').toLowerCase();
  const channelsOverride =
    rawChan === 'in_app'
      ? (['in_app'] as const)
      : rawChan === 'push'
      ? (['push'] as const)
      : rawChan === 'email'
      ? (['email'] as const)
      : rawChan === 'maya'
      ? (['maya'] as const)
      : (['in_app', 'push', 'email', 'maya'] as const);

  const outcome = await notificationEventService.emitEvent({
    sessionId,
    category: 'inventory',
    eventType: 'notification.test',
    priority: 'critical',
    title: 'Kitchen Mate Notification Test',
    message:
      rawChan === 'email'
        ? 'Your transactional email notification channel is working properly.'
        : rawChan === 'push'
        ? 'Your browser push notification channel is working properly.'
        : 'Multi-channel notification delivery test completed.',
    actionLabel: 'Open Notification Center',
    actionUrl: '/notifications',
    channelsOverride: [...channelsOverride],
    bypassFrequencyCap: true,
    ignoreCategoryPreference: true,
    processImmediately: true,
  });

  res.status(200).json({
    success: outcome.emitted,
    notification: outcome.notification || null,
    decision: outcome.decision,
    delivery_results: outcome.immediateResults || [],
  });
});

app.get('/api/notifications/unsubscribe', (req, res) => {
  const token = String(req.query.token || '').trim();
  const result = notificationPreferenceService.verifyAndApplyUnsubscribeToken(token);
  const wantsJson = req.headers.accept?.includes('application/json');
  if (wantsJson) {
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }
  const title = result.ok ? 'Unsubscribed — Kitchen Mate' : 'Unsubscribe Error — Kitchen Mate';
  const msg = result.ok
    ? `You have been unsubscribed from ${result.category === 'all' ? 'Kitchen Mate non-security email alerts' : `${result.category} email alerts`}. Critical account security alerts remain active.`
    : result.error || 'Invalid or expired unsubscribe link.';
  res.status(result.ok ? 200 : 400).send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="font-family:system-ui,sans-serif;background:#0F172A;color:#F8FAFC;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;margin:0;">
  <div style="max-width:460px;background:#1E293B;border:1px solid #334155;border-radius:16px;padding:28px;text-align:center;">
    <div style="font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#2DD4BF;">Kitchen Mate</div>
    <h1 style="font-size:20px;margin:10px 0 12px;">${result.ok ? 'Email Preferences Updated' : 'Unable to Unsubscribe'}</h1>
    <p style="font-size:14px;line-height:1.6;color:#CBD5E1;margin:0 0 20px;">${msg.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>
    <a href="/notifications/settings" style="display:inline-block;padding:10px 18px;border-radius:10px;background:#0D9488;color:#fff;font-weight:700;font-size:13px;text-decoration:none;">Manage Notification Settings</a>
  </div>
</body></html>`);
});

app.post('/api/notifications/unsubscribe', (req, res) => {
  const token = String(req.body?.token || req.query.token || '').trim();
  const result = notificationPreferenceService.verifyAndApplyUnsubscribeToken(token);
  res.status(result.ok ? 200 : 400).json(result);
});

app.post('/api/notifications/email/webhook', (req, res) => {
  const configuredSecret = (process.env.EMAIL_WEBHOOK_SECRET || '').trim();
  if (!configuredSecret && process.env.NODE_ENV === 'production') {
    res.status(401).json({ error: 'Email webhook secret is required in production.' });
    return;
  }
  if (configuredSecret) {
    const provided = String(req.headers['x-webhook-secret'] || '').trim();
    const a = Buffer.from(provided);
    const b = Buffer.from(configuredSecret);
    if (!provided || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(401).json({ error: 'Invalid email webhook signature' });
      return;
    }
  }
  const eventType = String(req.body?.type || '').toLowerCase();
  const email = String(req.body?.email || req.body?.data?.to?.[0] || '').trim().toLowerCase();
  if (email && (eventType.includes('bounce') || eventType.includes('complained'))) {
    const db = sqliteClient.getDb();
    db.prepare(
      `UPDATE notification_preferences SET email_unsubscribed = 1, updated_at = ? WHERE LOWER(email) = ?`
    ).run(new Date().toISOString(), email);
  }
  res.json({ received: true });
});

app.get('/api/notifications/queue/status', (req, res) => {
  res.json(notificationQueue.getSessionQueueSummary(req.kmSessionId));
});

// Single notification fetch (declared after all static /api/notifications/* paths)
app.get('/api/notifications/:id', (req, res) => {
  const notifId = isValidNotificationId(req.params.id);
  if (!notifId) {
    res.status(400).json({ error: 'Invalid notification ID format' });
    return;
  }
  const notif = notificationHistoryService.getById(req.kmSessionId, notifId);
  if (!notif) {
    res.status(404).json({ error: 'Notification not found' });
    return;
  }
  res.json({ notification: notif });
});

// ───────────────────────────────────────────────────────────────────────────
// LOCAL EMAIL INFRASTRUCTURE (OTP, PASSWORD RESET, PROTECTED HEALTH & TEST)
// ───────────────────────────────────────────────────────────────────────────

function requireLocalOrInternalEmailAccess(req: Request, res: Response, next: NextFunction) {
  const internalSecret = getInternalSecret();
  const providedSecret = String(req.headers['x-km-internal-secret'] || '').trim();
  if (providedSecret && internalSecret) {
    const a = Buffer.from(providedSecret);
    const b = Buffer.from(internalSecret);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      next();
      return;
    }
  }

  const forwarded = Boolean(
    req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers.forwarded
  );
  const remoteIp = String(req.socket?.remoteAddress || req.ip || '').trim();
  const isLoopback =
    remoteIp === '127.0.0.1' ||
    remoteIp === '::1' ||
    remoteIp === '::ffff:127.0.0.1' ||
    remoteIp.startsWith('127.');

  if (isLoopback && !forwarded) {
    next();
    return;
  }

  res.status(403).json({
    error: 'Email diagnostic and test endpoints are restricted to local or internal access.',
  });
}

app.post('/api/auth/email/otp/send', async (req, res) => {
  const sessionId = req.kmSessionId;
  const prefs = notificationPreferenceService.ensurePreferences(sessionId);
  const email = String(req.body?.email || prefs.email || '').trim().toLowerCase();
  if (!isValidEmailAddress(email)) {
    res.status(400).json({ error: 'Valid email address is required for OTP verification.' });
    return;
  }
  const result = await emailService.requestOtpVerification({
    sessionId,
    email,
    purposeLabel: req.body?.purpose_label ? String(req.body.purpose_label).slice(0, 60) : undefined,
    immediate: true,
  });
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Failed to issue OTP verification.' });
    return;
  }
  res.json({
    success: true,
    expires_at: result.expiresAt,
    delivery_status: result.outcome?.delivery?.status || (result.outcome?.queued ? 'queued' : 'unknown'),
    provider: result.outcome?.delivery?.provider || emailService.getConfigSummary().provider,
  });
});

app.post('/api/auth/email/otp/verify', (req, res) => {
  const sessionId = req.kmSessionId;
  const prefs = notificationPreferenceService.ensurePreferences(sessionId);
  const email = String(req.body?.email || prefs.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const result = emailService.verifyOtpCode({ sessionId, email, code });
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Invalid or expired OTP code.' });
    return;
  }
  res.json({ success: true, verified: true, email });
});

app.post('/api/auth/email/password-reset/request', async (req, res) => {
  const sessionId = req.kmSessionId;
  const prefs = notificationPreferenceService.ensurePreferences(sessionId);
  const email = String(req.body?.email || prefs.email || '').trim().toLowerCase();
  if (!isValidEmailAddress(email)) {
    res.status(400).json({ error: 'Valid email address is required.' });
    return;
  }
  const result = await emailService.requestPasswordReset({
    sessionId,
    email,
    immediate: true,
  });
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Failed to dispatch password reset verification.' });
    return;
  }
  res.json({
    success: true,
    expires_at: result.expiresAt,
    delivery_status: result.outcome?.delivery?.status || 'queued',
  });
});

app.post('/api/auth/email/password-reset/verify', async (req, res) => {
  const sessionId = req.kmSessionId;
  const prefs = notificationPreferenceService.ensurePreferences(sessionId);
  const email = String(req.body?.email || prefs.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const result = await emailService.verifyPasswordResetToken({ sessionId, email, code });
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Invalid or expired password reset code.' });
    return;
  }
  res.json({ success: true, reset_verified: true, email });
});

app.get('/api/email/health', requireLocalOrInternalEmailAccess, async (_req, res) => {
  const health = await emailService.checkHealth();
  res.json(health);
});

app.get('/api/email/logs', requireLocalOrInternalEmailAccess, (req, res) => {
  const sessionId = req.kmSessionId;
  res.json({
    config: emailService.getConfigSummary(),
    queue: emailService.getQueueSummary(sessionId),
    logs: emailService.getRecentLogs(sessionId, 30),
  });
});

app.post('/api/email/test', requireLocalOrInternalEmailAccess, notifTestRateLimiter, async (req, res) => {
  const sessionId = req.kmSessionId;
  const prefs = notificationPreferenceService.ensurePreferences(sessionId);
  const recipient = String(req.body?.to || prefs.email || 'test@kitchenmate.local').trim().toLowerCase();
  if (!isValidEmailAddress(recipient)) {
    res.status(400).json({ error: 'Valid recipient email address is required.' });
    return;
  }
  const tpl = String(req.body?.template || 'welcome').toLowerCase();
  let outcome;

  if (tpl === 'otp') {
    const r = await emailService.requestOtpVerification({ sessionId, email: recipient, immediate: true });
    outcome = r.outcome;
  } else if (tpl === 'password_reset') {
    const r = await emailService.requestPasswordReset({ sessionId, email: recipient, immediate: true });
    outcome = r.outcome;
  } else if (tpl === 'order_confirmation') {
    outcome = await emailService.sendOrderConfirmationEmail({
      sessionId,
      email: recipient,
      orderId: `TEST-${Date.now().toString(36).toUpperCase()}`,
      storeName: 'Local Test Market',
      items: [{ name: 'Organic Milk', quantity: 2, unit: 'L', cost: 140 }],
      totalCost: 140,
      immediate: true,
    });
  } else if (tpl === 'food_rescue') {
    outcome = await emailService.sendFoodRescueEmail({
      sessionId,
      email: recipient,
      itemName: 'Fresh Spinach',
      quantity: 1,
      unit: 'bunch',
      rescueType: 'cooked',
      dedupeKey: `test_rescue_${Date.now()}`,
      immediate: true,
    });
  } else if (tpl === 'security') {
    outcome = await emailService.sendSecurityAlertEmail({
      sessionId,
      email: recipient,
      eventTitle: 'Security Diagnostics Test',
      detail: 'Verifying mandatory local security email delivery via Kitchen Mate.',
      immediate: true,
    });
  } else {
    outcome = await emailService.sendWelcomeEmail({
      sessionId,
      email: recipient,
      displayName: 'Kitchen Mate Tester',
      immediate: true,
    });
  }

  res.json({
    success: Boolean(outcome?.delivery?.ok),
    template: tpl,
    config: emailService.getConfigSummary(),
    outcome,
  });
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
      notificationScheduler.start();
    } catch (err: any) {
      console.warn('[KitchenMate] Notification scheduler startup failed:', err?.message || err);
    }
    try {
      emailQueue.start();
    } catch (err: any) {
      console.warn('[KitchenMate] Email queue startup failed:', err?.message || err);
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
      notificationScheduler.stop();
    } catch {}
    try {
      emailQueue.stop();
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
