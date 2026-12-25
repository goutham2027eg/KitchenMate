import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { ChildProcess, spawn, spawnSync } from 'child_process';
import type { Express, Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';

import { eventManager } from './eventManager.js';
import { nowTimestamp, store } from './store.js';
import { inventoryService } from './services/inventoryService.js';
import { recipeService } from './services/recipeService.js';
import { checkUserMatch, productLookupService } from './services/productLookupService.js';
import {
  addCartItem,
  applyCartUndo,
  getCartItems,
  getLastCartUndo,
  removeCartItem,
  replenishmentService,
} from './services/replenishmentService.js';
import { verifySignedSessionCookie } from './security/sessionAuth.js';
import { memoryService } from './ai/memory/memoryService.js';
import { createNativeMayaRouter } from './voice/mayaHttpRouter.js';
import { handleNativeVoiceWebSocket } from './voice/mayaLiveWs.js';

const DEFAULT_INTERNAL_SECRET = crypto.randomBytes(24).toString('hex');
let voiceChildProcess: ChildProcess | null = null;
let cleanupBound = false;
let lastBackendCheck = { url: '', checkedAt: 0, alive: false };
const nativeMayaRouter = createNativeMayaRouter();

export function getInternalSecret(): string {
  return (process.env.KM_INTERNAL_SECRET || '').trim() || DEFAULT_INTERNAL_SECRET;
}

export function getVoiceBackendUrl(): string {
  return (process.env.VOICE_BACKEND_URL || 'http://127.0.0.1:5055').trim().replace(/\/$/, '');
}

function isLoopbackIp(ip: string | undefined): boolean {
  const raw = String(ip || '').trim();
  return (
    raw === '127.0.0.1' ||
    raw === '::1' ||
    raw === '::ffff:127.0.0.1' ||
    raw.startsWith('127.')
  );
}

function verifyInternalBridgeRequest(req: Request): boolean {
  if (!isLoopbackIp(req.ip || req.socket?.remoteAddress)) {
    return false;
  }
  const expected = getInternalSecret();
  const provided = String(req.headers['x-km-internal-secret'] || '').trim();
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getBridgeSessionId(req: Request): string {
  const sid = String(req.headers['x-km-session-id'] || req.query.session_id || req.body?.session_id || '').trim();
  return sid || 'km_default_session';
}

export function mountInternalBridgeRoutes(app: Express): void {
  app.use('/internal/km-bridge', (req: Request, res: Response, next) => {
    if (!verifyInternalBridgeRequest(req)) {
      res.status(403).json({ error: 'Forbidden internal bridge request' });
      return;
    }
    next();
  });

  app.get('/internal/km-bridge/user', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const user = store.ensureUserSession(sid, (newSid) => {
      if (!newSid.startsWith('user_')) {
        inventoryService.seedDemoPantryItems(newSid);
      }
    });
    res.json(user);
  });

  app.post('/internal/km-bridge/user-settings', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const user = store.ensureUserSession(sid);
    const data = req.body || {};

    if (data.theme !== undefined) user.theme = String(data.theme).trim() || user.theme;
    if (data.language !== undefined) user.language = String(data.language).trim() || user.language;
    if (data.diet_mode !== undefined) user.diet_mode = String(data.diet_mode).trim() || user.diet_mode;
    if (data.buddy_name !== undefined) user.buddy_name = String(data.buddy_name).trim() || 'Maya';
    if (data.buddy_gender !== undefined) user.buddy_gender = String(data.buddy_gender).trim() || 'girl';
    if (Array.isArray(data.allergies)) user.allergies = data.allergies.map(String);

    const profile = store.getOrCreateHealthProfile(sid);
    profile.allergies = [...user.allergies];
    profile.diet = user.diet_mode === 'all' ? 'non-veg' : user.diet_mode;
    profile.updated_at = nowTimestamp();

    store.persistSessionToDb(sid);
    eventManager.broadcastToSession(sid, 'settings.updated', user);
    res.json(user);
  });

  app.get('/internal/km-bridge/health-profile', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    store.ensureUserSession(sid);
    res.json(store.getOrCreateHealthProfile(sid));
  });

  app.post('/internal/km-bridge/health-profile', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const user = store.ensureUserSession(sid);
    const profile = store.getOrCreateHealthProfile(sid);
    const data = req.body || {};

    if (Array.isArray(data.allergies)) {
      profile.allergies = data.allergies.map((a: unknown) => String(a).trim().toLowerCase()).filter(Boolean);
      user.allergies = [...profile.allergies];
    }
    if (Array.isArray(data.conditions)) {
      profile.conditions = data.conditions.map((c: unknown) => String(c).trim().toLowerCase()).filter(Boolean);
    }
    if (data.diet !== undefined) {
      const cleanDiet = String(data.diet).trim().toLowerCase();
      profile.diet = cleanDiet || profile.diet;
      user.diet_mode = cleanDiet || user.diet_mode;
    }
    profile.updated_at = nowTimestamp();
    store.persistSessionToDb(sid);
    eventManager.broadcastToSession(sid, 'settings.updated', user);
    res.json(profile);
  });

  app.get('/internal/km-bridge/inventory', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    store.ensureUserSession(sid, (newSid) => {
      if (!newSid.startsWith('user_')) inventoryService.seedDemoPantryItems(newSid);
    });
    const category = req.query.category ? String(req.query.category) : undefined;
    const rawStatus = req.query.status ? String(req.query.status) : 'active';
    const status: 'active' | 'consumed' | 'discarded' =
      rawStatus === 'consumed' || rawStatus === 'discarded' ? rawStatus : 'active';
    const items = inventoryService.getInventory(sid, category || undefined, status);
    res.json({ items });
  });

  app.get('/internal/km-bridge/inventory/stats', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    store.ensureUserSession(sid);
    res.json(inventoryService.getStats(sid));
  });

  app.post('/internal/km-bridge/inventory/add', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    store.ensureUserSession(sid);
    const d = req.body || {};
    const item = inventoryService.addItem({
      sessionId: sid,
      name: String(d.name || 'Item'),
      category: String(d.category || 'General'),
      quantity: Number(d.quantity || 1),
      unit: String(d.unit || 'pcs'),
      expiryDate: d.expiry_date || null,
      dateType: d.date_type || 'expiry',
      expiryConfidence: d.expiry_confidence || 'manual',
      expirySource: d.expiry_source || 'voice',
      cost: Number(d.cost || 0),
    });
    store.persistSessionToDb(sid);
    res.json({ success: true, item });
  });

  app.post('/internal/km-bridge/inventory/update', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const itemId = Number(req.body?.item_id);
    const updates = req.body?.updates || {};
    const updated = Number.isFinite(itemId) ? inventoryService.updateItem(sid, itemId, updates) : null;
    if (updated) store.persistSessionToDb(sid);
    res.json({ success: Boolean(updated), item: updated });
  });

  app.post('/internal/km-bridge/inventory/update-by-name', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const targetName = String(req.body?.name || '').trim().toLowerCase();
    const updates = req.body?.updates || {};
    const items = inventoryService.getInventory(sid);
    const match = items.find(
      (it) => it.name.toLowerCase().includes(targetName) || targetName.includes(it.name.toLowerCase())
    );
    if (!match) {
      res.json({ updated: false, item: null });
      return;
    }
    const updated = inventoryService.updateItem(sid, match.id, updates);
    if (updated) store.persistSessionToDb(sid);
    res.json({ updated: Boolean(updated), item: updated });
  });

  app.post('/internal/km-bridge/inventory/consume', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const itemId = Number(req.body?.item_id);
    const ok = Number.isFinite(itemId) ? inventoryService.markItemConsumed(sid, itemId) : false;
    if (ok) store.persistSessionToDb(sid);
    res.json({ success: ok });
  });

  app.post('/internal/km-bridge/inventory/unconsume', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const itemId = Number(req.body?.item_id);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      res.status(400).json({ success: false, error: 'Invalid item_id' });
      return;
    }
    const target = store.inventory.find((it) => it.id === itemId && it.session_id === sid);
    if (!target) {
      res.status(404).json({ success: false, error: 'Item not found' });
      return;
    }
    target.status = 'active';
    target.consumed_at = null;
    store.persistSessionToDb(sid);
    eventManager.broadcastToSession(sid, 'inventory.updated', target);
    res.json({ success: true });
  });

  app.post('/internal/km-bridge/inventory/delete', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const itemId = Number(req.body?.item_id);
    const ok = Number.isFinite(itemId) ? inventoryService.deleteItem(sid, itemId) : false;
    if (ok) store.persistSessionToDb(sid);
    res.json({ success: ok });
  });

  app.post('/internal/km-bridge/inventory/discard-expired', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const items = inventoryService.getInventory(sid, undefined, 'active');
    let count = 0;
    for (const it of items) {
      if ((it as any).status === 'expired' || ((it as any).days_left !== null && (it as any).days_left < 0)) {
        if (inventoryService.markItemDiscarded(sid, it.id, 'expired', Number(it.cost || 0))) {
          count += 1;
        }
      }
    }
    if (count > 0) store.persistSessionToDb(sid);
    res.json({ count });
  });

  app.get('/internal/km-bridge/recipes', (req: Request, res: Response) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const category = String(req.query.category || '').trim().toLowerCase();
    const sourcePerson = String(req.query.source_person || '').trim().toLowerCase();

    const recipes = store.recipes
      .filter((r) => {
        if (sourcePerson && sourcePerson !== 'all' && !(r.source_person || '').toLowerCase().includes(sourcePerson)) {
          return false;
        }
        if (category && category !== 'all' && !(r.category || '').toLowerCase().includes(category)) {
          return false;
        }
        if (search) {
          const hay = `${r.title} ${r.recipe_name} ${JSON.stringify(r.ingredients || [])}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .map((r) => ({
        ...r,
        name: r.recipe_name || r.title,
        cook_time: r.cooking_time_minutes || 20,
      }));

    res.json({ recipes });
  });

  app.get('/internal/km-bridge/recipes/match', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const matched = recipeService.matchRecipesForUser(sid).map((r: any) => ({
      ...r,
      name: r.recipe_name || r.title,
    }));
    res.json({ recipes: matched });
  });

  app.get('/internal/km-bridge/recipes/:recipeId', (req: Request, res: Response) => {
    const rId = Number(req.params.recipeId);
    const rec = store.recipes.find((r) => r.id === rId) || null;
    res.json({
      recipe: rec
        ? { ...rec, name: rec.recipe_name || rec.title, cook_time: rec.cooking_time_minutes || 20 }
        : null,
    });
  });

  app.post('/internal/km-bridge/recipes/rescue', async (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    try {
      const focusId = req.body?.focus_item_id !== undefined && req.body?.focus_item_id !== null
        ? Number(req.body.focus_item_id)
        : undefined;
      const recipe = await recipeService.generatePantryRescueRecipe(sid, focusId);
      store.persistSessionToDb(sid);
      res.json({ recipe: { ...recipe, name: recipe.recipe_name || recipe.title } });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Could not generate rescue recipe' });
    }
  });

  app.post('/internal/km-bridge/product/lookup', async (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const productName = String(req.body?.product_name || '').trim();
    if (!productName) {
      res.status(400).json({ error: 'product_name required' });
      return;
    }
    try {
      const info = await productLookupService.fetchIngredients(productName);
      const profile = store.getOrCreateHealthProfile(sid);
      const healthCheck = productLookupService.checkHealthProfile(
        info.classification || {},
        profile,
        info.nutrition || {}
      );
      const userMatch = checkUserMatch(info.verdict || {}, profile);
      const allergensDetected = Array.isArray(info.classification?.allergens)
        ? info.classification.allergens
        : [];
      res.json({
        product: {
          product_name: info.product_name || productName,
          ingredients: info.ingredients || [],
          nutrition: info.nutrition || {},
          health_score: (healthCheck as any)?.health_score ?? (userMatch.user_in_avoid ? 35 : 80),
          verdict: userMatch.user_in_avoid ? 'avoid' : (userMatch.user_in_limit ? 'limit' : 'safe'),
          allergens_detected: allergensDetected,
          source: info.source || 'local',
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Lookup failed' });
    }
  });

  app.get('/internal/km-bridge/cart', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    res.json({ items: getCartItems(sid) });
  });

  app.post('/internal/km-bridge/cart/add', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const d = req.body || {};
    const item = addCartItem({
      sessionId: sid,
      name: String(d.name || 'Item'),
      quantity: Number(d.quantity || 1),
      unit: String(d.unit || 'pcs'),
      origin: String(d.origin || 'manual'),
      reason: d.reason || null,
      category: String(d.category || 'General'),
    });
    store.persistSessionToDb(sid);
    eventManager.broadcastToSession(sid, 'cart.item_added', { item });
    res.json({ item });
  });

  app.post('/internal/km-bridge/cart/remove', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const itemId = Number(req.body?.item_id);
    const desc = req.body?.description ? String(req.body.description) : undefined;
    const ok = Number.isFinite(itemId) ? removeCartItem(sid, itemId, true, desc) : false;
    if (ok) {
      store.persistSessionToDb(sid);
      eventManager.broadcastToSession(sid, 'cart.item_removed', { id: itemId });
    }
    res.json({ success: ok });
  });

  app.post('/internal/km-bridge/cart/pantry-awareness', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const itemName = String(req.body?.item_name || '').trim();
    res.json(replenishmentService.checkPantryAwareness(sid, itemName));
  });

  app.get('/internal/km-bridge/cart/budget', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    res.json(replenishmentService.getBudgetSummary(sid));
  });

  app.get('/internal/km-bridge/cart/last-undo', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    res.json({ undo: getLastCartUndo(sid) });
  });

  app.post('/internal/km-bridge/cart/undo', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const result = applyCartUndo(sid);
    if (result?.success) {
      store.persistSessionToDb(sid);
      eventManager.broadcastToSession(sid, 'cart.updated', result);
    }
    res.json(result);
  });

  app.post('/internal/km-bridge/emit-event', (req: Request, res: Response) => {
    const sid = getBridgeSessionId(req);
    const eventType = String(req.body?.event_type || '').trim();
    const data = req.body?.data ?? {};
    if (eventType) {
      eventManager.broadcastToSession(sid, eventType, data);
    }
    res.json({ ok: true });
  });
}

async function isVoiceBackendListeningCached(timeoutMs = 200): Promise<boolean> {
  const url = getVoiceBackendUrl();
  const now = Date.now();
  if (lastBackendCheck.url === url && now - lastBackendCheck.checkedAt < 3000) {
    return lastBackendCheck.alive;
  }
  const alive = await isVoiceBackendListening(timeoutMs);
  lastBackendCheck = { url, checkedAt: now, alive };
  return alive;
}

function dispatchNative(req: Request, res: Response, next: () => void): void {
  const prevUrl = req.url;
  req.url = req.originalUrl || `${req.baseUrl || ''}${prevUrl}`;
  nativeMayaRouter(req, res, () => {
    req.url = prevUrl;
    next();
  });
}

function proxyToVoiceBackend(req: Request, res: Response, next: () => void): void {
  const path = req.originalUrl.split('?')[0].toLowerCase().replace(/\/$/, '');
  const protectedRoute = /^\/api\/(?:jarvis\/|chat$|voice\/(?:interact|action-confirm|tool-call|vision|transcribe)$)/.test(path);
  if (protectedRoute || memoryService.getAiPreferences(req.kmSessionId).privacy_mode || process.env.KM_FORCE_NATIVE_VOICE === '1') {
    dispatchNative(req, res, next);
    return;
  }

  isVoiceBackendListeningCached(200)
    .then((alive) => {
      if (!alive) {
        dispatchNative(req, res, next);
        return;
      }

      const targetBase = new URL(getVoiceBackendUrl());
      const headers: Record<string, string | string[]> = {};

      for (const [k, v] of Object.entries(req.headers)) {
        if (!v) continue;
        const lower = k.toLowerCase();
        if (lower === 'host' || lower === 'connection' || lower === 'content-length') continue;
        headers[k] = v;
      }

      headers['x-km-session-id'] = req.kmSessionId || 'km_default_session';
      headers['x-km-internal-secret'] = getInternalSecret();

      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      const hasJsonBody =
        ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
        contentType.includes('application/json') &&
        req.body !== undefined;
      const bodyBuf = hasJsonBody ? Buffer.from(JSON.stringify(req.body), 'utf-8') : null;
      if (bodyBuf) {
        headers['content-length'] = String(bodyBuf.length);
      }

      const upstreamReq = http.request(
        {
          protocol: targetBase.protocol,
          hostname: targetBase.hostname,
          port: Number(targetBase.port) || 5055,
          method: req.method,
          path: req.originalUrl,
          headers,
        },
        (upstreamRes) => {
          res.status(upstreamRes.statusCode || 502);
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (!v) continue;
            const lower = k.toLowerCase();
            if (lower === 'set-cookie' || lower === 'transfer-encoding') continue;
            res.setHeader(k, v);
          }
          upstreamRes.pipe(res);
        }
      );

      upstreamReq.on('error', () => {
        lastBackendCheck = { url: getVoiceBackendUrl(), checkedAt: Date.now(), alive: false };
        if (!res.headersSent) {
          dispatchNative(req, res, next);
        }
      });

      if (bodyBuf) {
        upstreamReq.end(bodyBuf);
      } else if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        req.pipe(upstreamReq);
      } else {
        upstreamReq.end();
      }
    })
    .catch(() => {
      dispatchNative(req, res, next);
    });
}

export function mountVoiceProxyRoutes(app: Express): void {
  app.use('/api/voice', proxyToVoiceBackend);
  app.use('/api/jarvis', proxyToVoiceBackend);
  app.use('/api/chat', proxyToVoiceBackend);
  app.use('/api/complaints', proxyToVoiceBackend);
  app.get('/api/system/health', proxyToVoiceBackend);
  app.post('/api/ai/select-model', proxyToVoiceBackend);
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function attachVoiceWebSocketProxy(server: http.Server): void {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    if (reqUrl.pathname !== '/ws/voice') {
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const verified = verifySignedSessionCookie(cookies.km_session_id);
    if (verified.tampered || verified.expiredOrRevoked || !cookies.km_session_id) {
      socket.destroy();
      return;
    }
    const sessionId = verified.sessionId;

    wss.handleUpgrade(req, socket, head, async (clientWs) => {
      const usePython =
        !memoryService.getAiPreferences(sessionId).privacy_mode && process.env.KM_FORCE_NATIVE_VOICE !== '1' && (await isVoiceBackendListeningCached(200));

      if (!usePython) {
        handleNativeVoiceWebSocket(clientWs, sessionId);
        return;
      }

      const wsTarget = getVoiceBackendUrl().replace(/^http/, 'ws');
      const upstreamUrl = `${wsTarget}/ws/voice?session_id=${encodeURIComponent(sessionId)}`;
      const upstreamWs = new WebSocket(upstreamUrl, {
        headers: {
          'X-KM-Session-Id': sessionId,
          'X-KM-Internal-Secret': getInternalSecret(),
        },
      });

      const pendingClientMsgs: Array<{ data: any; isBinary: boolean }> = [];
      let switchedToNative = false;

      upstreamWs.on('open', () => {
        while (pendingClientMsgs.length > 0 && upstreamWs.readyState === WebSocket.OPEN) {
          const item = pendingClientMsgs.shift()!;
          upstreamWs.send(item.data, { binary: item.isBinary });
        }
      });

      upstreamWs.on('message', (data, isBinary) => {
        if (!switchedToNative && clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary });
        }
      });

      clientWs.on('message', (data, isBinary) => {
        if (switchedToNative) return;
        if (memoryService.getAiPreferences(sessionId).privacy_mode) {
          clientWs.close(1008, 'Privacy mode enabled');
          return;
        }
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(data, { binary: isBinary });
        } else if (upstreamWs.readyState === WebSocket.CONNECTING) {
          pendingClientMsgs.push({ data, isBinary });
        }
      });

      const closeBoth = () => {
        if (switchedToNative) return;
        try {
          if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
            clientWs.close();
          }
        } catch {}
        try {
          if (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING) {
            upstreamWs.close();
          }
        } catch {}
      };

      upstreamWs.on('error', () => {
        if (upstreamWs.readyState !== WebSocket.OPEN && !switchedToNative) {
          switchedToNative = true;
          lastBackendCheck = { url: getVoiceBackendUrl(), checkedAt: Date.now(), alive: false };
          handleNativeVoiceWebSocket(clientWs, sessionId);
        } else {
          closeBoth();
        }
      });
      upstreamWs.on('close', closeBoth);
      clientWs.on('close', closeBoth);
      clientWs.on('error', closeBoth);
    });
  });
}

async function isVoiceBackendListening(timeoutMs = 700): Promise<boolean> {
  try {
    const res = await fetch(`${getVoiceBackendUrl()}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function resolvePythonBinary(): string | null {
  const candidates = [
    process.env.PYTHON_BIN,
    path.join(process.cwd(), '.venv', 'bin', 'python'),
    path.join(process.cwd(), 'voice_backend', '.venv', 'bin', 'python'),
    'python3',
    'python',
  ].filter((v): v is string => Boolean(v && v.trim()));

  for (const bin of candidates) {
    try {
      const check = spawnSync(bin, ['-c', 'import flask, flask_sock'], {
        stdio: 'ignore',
        timeout: 2500,
      });
      if (!check.error && check.status === 0) {
        return bin;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function startVoiceBackendProcess(appPort: number): Promise<void> {
  if (process.env.KM_DISABLE_VOICE_SPAWN === '1') return;
  if (voiceChildProcess && voiceChildProcess.exitCode === null) return;
  if (await isVoiceBackendListening()) return;

  const voiceEntry = path.join(process.cwd(), 'voice_backend', 'voice_server.py');
  if (!fs.existsSync(voiceEntry)) {
    console.warn('[MayaVoice] voice_server.py not found; skipping Python voice backend.');
    return;
  }

  const pythonBin = resolvePythonBinary();
  if (!pythonBin) {
    console.warn('[MayaVoice] Python runtime with flask/flask_sock unavailable; skipping Python voice backend.');
    return;
  }

  const targetUrl = new URL(getVoiceBackendUrl());
  const voicePort = targetUrl.port || '5055';

  const child = spawn(pythonBin, [voiceEntry], {
    cwd: path.join(process.cwd(), 'voice_backend'),
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      VOICE_BACKEND_HOST: targetUrl.hostname || '127.0.0.1',
      VOICE_BACKEND_PORT: voicePort,
      KM_BRIDGE_URL: `http://127.0.0.1:${appPort}`,
      KM_INTERNAL_SECRET: getInternalSecret(),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  voiceChildProcess = child;

  child.on('error', (err) => {
    console.warn(`[MayaVoice] Failed to start Python voice backend (${pythonBin}): ${err.message}`);
    if (voiceChildProcess === child) {
      voiceChildProcess = null;
    }
  });

  child.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.warn(`[MayaVoice] Python voice backend exited with code ${code}`);
    }
    if (voiceChildProcess === child) {
      voiceChildProcess = null;
    }
  });

  child.stdout?.on('data', (buf) => {
    const msg = buf.toString().trim();
    if (msg) console.log(msg);
  });
  child.stderr?.on('data', (buf) => {
    const msg = buf.toString().trim();
    if (msg && !msg.includes('WARNING: This is a development server')) {
      console.error(`[MayaVoice] ${msg}`);
    }
  });

  if (!cleanupBound) {
    cleanupBound = true;
    const stop = () => stopVoiceBackendProcess();
    process.on('exit', stop);
  }
}

export function stopVoiceBackendProcess(): void {
  if (voiceChildProcess && voiceChildProcess.exitCode === null) {
    try {
      voiceChildProcess.kill();
    } catch {}
  }
  voiceChildProcess = null;
}
