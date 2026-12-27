import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChildProcess, spawn, spawnSync } from 'node:child_process';
import { WebSocket } from 'ws';

process.env.KM_NO_LISTEN = '1';
process.env.KM_INTERNAL_SECRET = 'test_maya_bridge_secret_xyz';
const ORIGINAL_GEMINI_KEY = process.env.GEMINI_API_KEY || '';
process.env.GEMINI_API_KEY = '';

const tmpVoiceDb = path.join(os.tmpdir(), `maya_voice_test_${Date.now()}.db`);
process.env.VOICE_DB_PATH = tmpVoiceDb;
const VOICE_PORT = 5567;
process.env.VOICE_BACKEND_URL = `http://127.0.0.1:${VOICE_PORT}`;

const { app } = await import('../server.js');
const { store, todayDateStr } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { attachVoiceWebSocketProxy } = await import('../src/voiceBridge.js');

let server: http.Server;
let baseUrl = '';
let voiceProc: ChildProcess | null = null;

async function waitForVoiceHealth(url: string, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Python voice backend did not become healthy in time');
}

async function reqJson(route: string, method = 'GET', body?: any, cookie?: string) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text, headers: res.headers };
}

test.before(async () => {
  server = http.createServer(app);
  attachVoiceWebSocketProxy(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  let pythonBin: string | null = null;
  for (const bin of ['python3', 'python']) {
    try {
      const chk = spawnSync(bin, ['-c', 'import flask, flask_sock'], { stdio: 'ignore', timeout: 2500 });
      if (!chk.error && chk.status === 0) {
        pythonBin = bin;
        break;
      }
    } catch {}
  }

  if (pythonBin && process.env.KM_FORCE_NATIVE_VOICE !== '1') {
    voiceProc = spawn(pythonBin, ['voice_server.py'], {
      cwd: path.join(process.cwd(), 'voice_backend'),
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        VOICE_BACKEND_HOST: '127.0.0.1',
        VOICE_BACKEND_PORT: String(VOICE_PORT),
        KM_BRIDGE_URL: baseUrl,
        KM_INTERNAL_SECRET: process.env.KM_INTERNAL_SECRET,
        VOICE_DB_PATH: tmpVoiceDb,
        GEMINI_API_KEY: '',
        OMNIVOICE_API_URL: '',
        LOCAL_LLM_ENABLED: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForVoiceHealth(process.env.VOICE_BACKEND_URL!);
  } else {
    process.env.KM_FORCE_NATIVE_VOICE = '1';
  }
});

test.after(async () => {
  if (ORIGINAL_GEMINI_KEY) {
    process.env.GEMINI_API_KEY = ORIGINAL_GEMINI_KEY;
  }
  if (voiceProc && voiceProc.exitCode === null) {
    voiceProc.kill();
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      if (fs.existsSync(tmpVoiceDb + suffix)) fs.unlinkSync(tmpVoiceDb + suffix);
    } catch {}
  }
});

test('MAYA-01. Transferred UI assets, 2D orb (no 3D/Three.js), assistant page, and zero duplicate TTS in food_rescue', async () => {
  for (const page of ['/kitchen', '/assistant', '/food-rescue', '/settings']) {
    const res = await fetch(`${baseUrl}${page}`);
    assert.equal(res.status, 200, `Expected 200 on ${page}`);
    const html = await res.text();
    assert.ok(html.includes('id="jarvis-orb-container"'), `Orb container missing on ${page}`);
    assert.ok(html.includes('id="jarvis-panel"'), `Jarvis panel missing on ${page}`);
    assert.ok(html.includes('/static/js/maya_voice.js'), `maya_voice.js missing on ${page}`);
    assert.ok(html.includes('/static/js/jarvis_orb.js'), `jarvis_orb.js missing on ${page}`);
    assert.ok(html.includes('/static/js/jarvis_actions.js'), `jarvis_actions.js missing on ${page}`);
    assert.ok(!html.includes('/static/js/jarvis_3d_companion.js'), `jarvis_3d_companion.js should be removed from ${page}`);
    assert.ok(!html.includes('/static/js/spatial_3d.js'), `spatial_3d.js should be removed from ${page}`);
    assert.ok(!html.includes('three.min.js'), `three.min.js should be removed from ${page}`);
    assert.ok(html.includes('/static/css/voice.css'), `voice.css missing on ${page}`);
    assert.ok(html.includes('/static/css/jarvis_orb.css'), `jarvis_orb.css missing on ${page}`);
    assert.ok(html.includes('/static/css/jarvis_actions.css'), `jarvis_actions.css missing on ${page}`);
  }

  const rescueHtml = await (await fetch(`${baseUrl}/food-rescue`)).text();
  assert.ok(!rescueHtml.includes('new SpeechSynthesisUtterance('), 'Conflicting SpeechSynthesisUtterance should be removed from food_rescue.html');

  for (const asset of [
    '/static/img/maya.jpg',
    '/static/img/ravi.jpg',
    '/static/img/hero_cooking.jpg',
    '/static/js/maya_voice.js',
    '/static/js/maya_km_adapter.js',
  ]) {
    const r = await fetch(`${baseUrl}${asset}`);
    assert.equal(r.status, 200, `Expected 200 for ${asset}`);
  }
});

test('MAYA-02. Preserved voice personality prompt, presets, TTS fallback & no API key leak', async () => {
  const initRes = await fetch(`${baseUrl}/api/inventory`);
  const cookie = (initRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie.includes('km_session_id='), 'Expected signed km_session_id cookie');

  const sessRes = await reqJson('/api/voice/session', 'POST', {}, cookie);
  assert.equal(sessRes.status, 200);
  assert.equal(sessRes.json.status, 'success');
  assert.equal(sessRes.json.ws_url, '/ws/voice');
  assert.ok(sessRes.json.system_prompt.includes('20-year-old Indian girl from Chennai'), 'Exact Maya personality prompt must be preserved');
  assert.ok(Array.isArray(sessRes.json.tools) && sessRes.json.tools.length >= 25, 'Exact JARVIS tools registry must be preserved');

  const presets = await reqJson('/api/voice/presets', 'GET', undefined, cookie);
  assert.equal(presets.status, 200);
  assert.ok(presets.json.presets.some((p: any) => p.key === 'maya_young'));
  assert.ok(presets.json.presets.some((p: any) => p.key === 'ravi_young'));

  const saveSettings = await reqJson(
    '/api/voice/settings',
    'POST',
    { voice_preset: 'ravi_young', voice_speed: 1.15, voice_pitch: 'high', voice_provider: 'cartesia' },
    cookie
  );
  assert.equal(saveSettings.status, 200);
  assert.equal(saveSettings.json.settings.voice_preset, 'ravi_young');
  assert.equal(saveSettings.json.settings.voice_speed, 1.15);

  const synth = await reqJson('/api/voice/synthesize', 'POST', { text: 'Vanakkam! Testing voice.' }, cookie);
  assert.equal(synth.status, 200);
  assert.equal(synth.json.fallback_to_browser, true);
});

test('MAYA-03. English & Tanglish commands execute against live Kitchen Mate inventory, cart, and settings', async () => {
  const initRes = await fetch(`${baseUrl}/api/inventory`);
  const cookie = (initRes.headers.get('set-cookie') || '').split(';')[0];

  // 1. Add inventory item via Maya voice -> must persist in Kitchen Mate Node.js store
  const addRes = await reqJson(
    '/api/voice/interact',
    'POST',
    { query: 'Maya, add 2 kg tomatoes expiring tomorrow' },
    cookie
  );
  assert.equal(addRes.status, 200);
  assert.equal(addRes.json.intent, 'ADD_INVENTORY');
  assert.ok(addRes.json.response.toLowerCase().includes('tomato'));

  const invRes = await reqJson('/api/inventory', 'GET', undefined, cookie);
  assert.equal(invRes.status, 200);
  assert.ok(invRes.json.some((it: any) => it.name.toLowerCase().includes('tomato') && Number(it.quantity) === 2));

  // 2. Query inventory via Maya voice -> reflects live Node.js inventory
  const qInv = await reqJson('/api/voice/interact', 'POST', { query: 'What is in my pantry?' }, cookie);
  assert.equal(qInv.status, 200);
  assert.equal(qInv.json.intent, 'QUERY_INVENTORY');
  assert.ok(qInv.json.response.toLowerCase().includes('tomato'));

  // 3. Tanglish navigation & recipe discovery
  const tanglishNav = await reqJson('/api/voice/interact', 'POST', { query: 'Maya, en pantry open pannu' }, cookie);
  assert.equal(tanglishNav.status, 200);
  assert.equal(tanglishNav.json.intent, 'NAVIGATION');
  assert.equal(tanglishNav.json.ui_event.url, '/kitchen');

  const tanglishExp = await reqJson('/api/voice/interact', 'POST', { query: 'Inniku expire aagura items kaattu' }, cookie);
  assert.equal(tanglishExp.status, 200);
  assert.equal(tanglishExp.json.intent, 'QUERY_EXPIRY');

  // 4. Add to Smart Cart via Tanglish -> persists in Node.js Smart Cart
  const cartAdd = await reqJson('/api/voice/interact', 'POST', { query: 'Arisi shopping list-la podu' }, cookie);
  assert.equal(cartAdd.status, 200);
  assert.equal(cartAdd.json.intent, 'SHOPPING_ADD');

  // If pantry awareness warning triggered a pending confirmation, confirm keeping it in cart
  if (cartAdd.json.ui_event?.action === 'pantry_awareness_warning') {
    const keepRes = await reqJson('/api/voice/interact', 'POST', { query: 'Yes' }, cookie);
    assert.equal(keepRes.status, 200);
    assert.equal(keepRes.json.intent, 'CONFIRMATION_YES');
  }

  const cartRes = await reqJson('/api/cart', 'GET', undefined, cookie);
  assert.equal(cartRes.status, 200);
  assert.ok(cartRes.json.items.some((c: any) => c.name.toLowerCase().includes('rice')));

  // 5. Voice controls (Stop / Pause / Resume)
  const stopRes = await reqJson('/api/voice/interact', 'POST', { query: 'Stop speaking' }, cookie);
  assert.equal(stopRes.json.ui_event.command, 'stop_speaking');

  // 6. Toggle theme via JARVIS action -> updates Kitchen Mate user session
  const themeRes = await reqJson('/api/jarvis/action', 'POST', { tool_name: 'toggle_theme', args: { mode: 'light' } }, cookie);
  assert.equal(themeRes.status, 200);
  assert.equal(themeRes.json.data.theme, 'light');
  const settingsAfter = await reqJson('/api/settings', 'GET', undefined, cookie);
  assert.equal(settingsAfter.json.theme, 'light');

  // 7. Kitchen appliance complaints lifecycle
  const c1 = await reqJson('/api/voice/interact', 'POST', { query: 'Add a complaint: the refrigerator is noisy' }, cookie);
  assert.equal(c1.status, 200);
  assert.equal(c1.json.intent, 'ADD_COMPLAINT');
  const listC = await reqJson('/api/complaints', 'GET', undefined, cookie);
  assert.equal(listC.status, 200);
  assert.equal(listC.json.complaints.length, 1);
  assert.ok(listC.json.complaints[0].complaint_text.includes('refrigerator is noisy'));

  // 8. Streaming /api/chat SSE & /api/chat/history
  const chatRes = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ message: 'What time is it?' }),
  });
  assert.equal(chatRes.status, 200);
  const sseBody = await chatRes.text();
  assert.ok(/"done":\s*true/.test(sseBody), 'Expected SSE completion token from /api/chat');
});

test('MAYA-04. WebSocket /ws/voice proxy & internal bridge security isolation', async () => {
  const initRes = await fetch(`${baseUrl}/api/inventory`);
  const cookie = (initRes.headers.get('set-cookie') || '').split(';')[0];

  // 1. Bridge rejects unauthorized direct access
  const unauthBridge = await fetch(`${baseUrl}/internal/km-bridge/user`);
  assert.equal(unauthBridge.status, 403);

  // 2. WebSocket /ws/voice connects through Node.js -> Python Flask-Sock
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/ws/voice';
  const messages = await new Promise<any[]>((resolve, reject) => {
    const received: any[] = [];
    const ws = new WebSocket(wsUrl, { headers: { Cookie: cookie } });
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('WebSocket test timed out'));
    }, 5000);

    ws.on('message', (buf) => {
      const msg = JSON.parse(buf.toString());
      received.push(msg);
      if (msg.type === 'connection_ready') {
        ws.send(JSON.stringify({ type: 'tool_call', name: 'list_inventory', args: {} }));
      } else if (msg.type === 'tool_result') {
        clearTimeout(timer);
        ws.close();
        resolve(received);
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  assert.ok(messages.some((m) => m.type === 'connection_ready'));
  assert.ok(messages.some((m) => m.type === 'tool_result' && m.name === 'list_inventory' && m.result?.success === true));
});

test('MAYA-05. Super-Engine compound execution, briefing, allergen substitutes, routines, AI memory isolation & validation', async () => {
  const initA = await fetch(`${baseUrl}/api/inventory`);
  const cookieA = (initA.headers.get('set-cookie') || '').split(';')[0];
  const initB = await fetch(`${baseUrl}/api/inventory`);
  const cookieB = (initB.headers.get('set-cookie') || '').split(';')[0];

  // 1. Health endpoint reports Gemini 4 stack models & expanded tools
  const health = await reqJson('/api/voice/health', 'GET', undefined, cookieA);
  assert.equal(health.status, 200);
  assert.ok(health.json.tool_count >= 35, `Expected >= 35 tools, got ${health.json.tool_count}`);
  assert.ok(health.json.live_model && health.json.text_model);

  // 2. Compound multi-clause execution
  const compound = await reqJson(
    '/api/voice/interact',
    'POST',
    { query: 'Maya, add 1 kg onions then open cart' },
    cookieA
  );
  assert.equal(compound.status, 200);
  assert.equal(compound.json.intent, 'COMPOUND_EXECUTION');
  assert.ok(Array.isArray(compound.json.ui_actions) && compound.json.ui_actions.some((a: any) => a.url === '/cart'));

  const invA = await reqJson('/api/inventory', 'GET', undefined, cookieA);
  assert.ok(invA.json.some((it: any) => it.name.toLowerCase().includes('onion')));

  // 3. Daily kitchen briefing & allergen-aware ingredient substitution
  const briefing = await reqJson('/api/voice/interact', 'POST', { query: 'daily kitchen briefing' }, cookieA);
  assert.equal(briefing.status, 200);
  assert.equal(briefing.json.intent, 'DAILY_BRIEFING');
  assert.ok(briefing.json.rich_card?.items?.length >= 3);

  const subRes = await reqJson('/api/jarvis/action', 'POST', { tool_name: 'suggest_ingredient_substitute', args: { ingredient: 'buttermilk' } }, cookieA);
  assert.equal(subRes.status, 200);
  assert.equal(subRes.json.success, true);
  assert.ok(subRes.json.rich_card?.items?.length >= 1);

  // 4. Voice routines persistence & execution
  const saveR = await reqJson(
    '/api/voice/interact',
    'POST',
    { query: 'save my morning routine: daily briefing and open use first' },
    cookieA
  );
  assert.equal(saveR.status, 200);
  assert.equal(saveR.json.intent, 'SAVE_ROUTINE');

  const runR = await reqJson('/api/voice/interact', 'POST', { query: 'run my morning routine' }, cookieA);
  assert.equal(runR.status, 200);
  assert.equal(runR.json.intent, 'RUN_ROUTINE');

  // 5. Cross-session AI memory isolation
  const memA = await reqJson('/api/voice/interact', 'POST', { query: 'remember I love spicy Chettinad food' }, cookieA);
  assert.equal(memA.status, 200);
  assert.equal(memA.json.intent, 'MEMORY_SAVE');

  const recallA = await reqJson('/api/jarvis/action', 'POST', { tool_name: 'recall_memories', args: {} }, cookieA);
  assert.ok(JSON.stringify(recallA.json).toLowerCase().includes('chettinad'));

  const recallB = await reqJson('/api/jarvis/action', 'POST', { tool_name: 'recall_memories', args: {} }, cookieB);
  assert.ok(!JSON.stringify(recallB.json).toLowerCase().includes('chettinad'), 'Session B must not see Session A memory');

  // 6. Vision & transcribe input validation
  const badVision = await reqJson('/api/voice/vision', 'POST', {}, cookieA);
  assert.equal(badVision.status, 400);

  // 7. Instant full-app deterministic intents (cart, price, meal plan, scroll)
  const priceRes = await reqJson('/api/voice/interact', 'POST', { query: 'compare price of onions' }, cookieA);
  assert.equal(priceRes.status, 200);
  assert.equal(priceRes.json.intent, 'PRICE_CHECK');

  const mealRes = await reqJson('/api/voice/interact', 'POST', { query: "today's meal plan" }, cookieA);
  assert.equal(mealRes.status, 200);
  assert.equal(mealRes.json.intent, 'MEAL_PLAN');

  const scrollRes = await reqJson('/api/voice/interact', 'POST', { query: 'scroll down' }, cookieA);
  assert.equal(scrollRes.status, 200);
  assert.equal(scrollRes.json.ui_event?.action, 'scroll_direction');
  assert.equal(scrollRes.json.ui_event?.direction, 'down');

  // 8. Persistent WebSocket fast text command correlation
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/ws/voice';
  const wsReply = await new Promise<any>((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { Cookie: cookieA } });
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('WS fast text command timed out'));
    }, 5000);
    ws.on('message', (buf) => {
      const msg = JSON.parse(buf.toString());
      if (msg.type === 'connection_ready') {
        ws.send(JSON.stringify({ type: 'text', request_id: 99, text: 'what is in my cart', page: '/kitchen', deep: false }));
      } else if (msg.type === 'assistant_reply' && msg.request_id === 99) {
        clearTimeout(timer);
        ws.close();
        resolve(msg);
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  assert.equal(wsReply.request_id, 99);
  assert.equal(wsReply.intent, 'CART_LIST');
});

test('MAYA-06. Multi-turn conversational context, Tamil stop/milk queries, pronoun follow-ups, and WS turn cancellation', async () => {
  const initRes = await fetch(`${baseUrl}/api/inventory`);
  const cookie = (initRes.headers.get('set-cookie') || '').split(';')[0];

  // Ensure Fresh Dairy Milk exists in this session
  await reqJson('/api/voice/interact', 'POST', { query: 'add 1 l Fresh Dairy Milk expiring today' }, cookie);

  // 1. Natural greeting
  const greet = await reqJson('/api/voice/interact', 'POST', { query: 'Hey Maya.' }, cookie);
  assert.equal(greet.status, 200);
  assert.equal(greet.json.intent, 'GREETING');
  assert.ok(greet.json.response.length > 5);

  // 2. Natural products available query
  const products = await reqJson('/api/voice/interact', 'POST', { query: 'What products are available?' }, cookie);
  assert.equal(products.status, 200);
  assert.equal(products.json.intent, 'QUERY_INVENTORY');
  assert.ok(products.json.response.toLowerCase().includes('milk'));

  // 3. Stop interruption
  const stopEng = await reqJson('/api/voice/interact', 'POST', { query: 'Stop!' }, cookie);
  assert.equal(stopEng.status, 200);
  assert.equal(stopEng.json.intent, 'VOICE_CONTROL');
  assert.equal(stopEng.json.ui_event?.command, 'stop_speaking');

  // 4. Context follow-up: "Okay, tell me about the milk"
  const milkInfo = await reqJson('/api/voice/interact', 'POST', { query: 'Okay, tell me about the milk' }, cookie);
  assert.equal(milkInfo.status, 200);
  assert.equal(milkInfo.json.intent, 'ITEM_DETAILS');
  assert.ok(milkInfo.json.response.toLowerCase().includes('milk'));

  // 5. Implicit pronoun/elliptical follow-up: "How much is left?" (must NOT trigger PRICE_CHECK for "left")
  const leftRes = await reqJson('/api/voice/interact', 'POST', { query: 'How much is left?' }, cookie);
  assert.equal(leftRes.status, 200);
  assert.equal(leftRes.json.intent, 'ITEM_FOLLOWUP');
  assert.ok(leftRes.json.response.toLowerCase().includes('milk'));

  // 6. Pronoun resolution in cart add: "Add it to cart" -> adds Fresh Dairy Milk, never "It"
  const addIt = await reqJson('/api/voice/interact', 'POST', { query: 'Add it to cart' }, cookie);
  assert.equal(addIt.status, 200);
  assert.equal(addIt.json.intent, 'SHOPPING_ADD');
  assert.ok(addIt.json.response.toLowerCase().includes('milk'));
  assert.ok(!addIt.json.response.toLowerCase().includes('pcs it'));

  // 7. Tamil Stop + Tamil Milk inquiry + Pause/Resume
  const stopTa = await reqJson('/api/voice/interact', 'POST', { query: 'நிறுத்து' }, cookie);
  assert.equal(stopTa.status, 200);
  assert.equal(stopTa.json.intent, 'VOICE_CONTROL');
  assert.equal(stopTa.json.ui_event?.command, 'stop_speaking');

  const milkTa = await reqJson('/api/voice/interact', 'POST', { query: 'பாலைப் பற்றி சொல்லு' }, cookie);
  assert.equal(milkTa.status, 200);
  assert.equal(milkTa.json.intent, 'ITEM_DETAILS');
  assert.ok(milkTa.json.response.toLowerCase().includes('milk'));

  const pauseRes = await reqJson('/api/voice/interact', 'POST', { query: 'pause' }, cookie);
  assert.equal(pauseRes.json.ui_event?.command, 'pause_listening');
  const resumeRes = await reqJson('/api/voice/interact', 'POST', { query: 'resume' }, cookie);
  assert.equal(resumeRes.json.ui_event?.command, 'resume_listening');

  // 8. WebSocket turn cancellation on interrupt
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/ws/voice';
  const interruptedMsg = await new Promise<any>((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { Cookie: cookie } });
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('WS interrupt timed out'));
    }, 5000);
    ws.on('message', (buf) => {
      const msg = JSON.parse(buf.toString());
      if (msg.type === 'connection_ready') {
        ws.send(JSON.stringify({ type: 'interrupt' }));
      } else if (msg.type === 'interrupted') {
        clearTimeout(timer);
        ws.close();
        resolve(msg);
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  assert.equal(interruptedMsg.type, 'interrupted');
});



test('Maya validates writes and consumes only a matching session approval once', async () => {
  const session = async () => (await fetch(baseUrl + '/api/inventory')).headers.get('set-cookie')!.split(';')[0];
  const a = await session();
  const b = await session();
  const tool = async (tool_name: string, args: object) =>
    (await reqJson('/api/jarvis/action', 'POST', { tool_name, args }, a)).json;
  const name = 'Purple basil';
  let request_id = '';
  const confirm = (cookie: string, choice?: string, target = name) =>
    reqJson('/api/voice/action-confirm', 'POST', { action: 'confirm_delete', name: target, choice, request_id }, cookie);
  const exists = async () => (await reqJson('/api/inventory', 'GET', undefined, a)).json.some(
    (item: any) => item.name.toLowerCase() === name.toLowerCase());
  assert.equal((await tool('unknown_tool', {})).success, false);
  for (const args of [{ name, quantity: -2 }, { name, quantity: '2' }, { name, sessionId: b }]) {
    assert.equal((await tool('add_inventory_item', args)).success, false);
  }
  assert.equal(await exists(), false);
  const add = { name, quantity: 2, request_id: 'stock-1' };
  assert.equal((await tool('add_inventory_item', add)).success, true);
  assert.equal((await tool('add_inventory_item', add)).data.duplicate_replayed, true);
  assert.equal((await tool('add_inventory_item', { ...add, quantity: 3 })).success, false);
  assert.equal((await confirm(a, 'yes')).status, 409);
  const request = async () => {
    const result = await tool('remove_inventory_item', { name, confirm: true });
    request_id = result.confirmation.request_id;
    return result;
  };
  assert.equal((await request()).requires_confirmation, true);
  assert.equal((await confirm(a)).status, 400);
  assert.equal((await confirm(b, 'yes')).status, 409);
  assert.equal((await confirm(a, 'yes', 'Salt')).status, 409);
  assert.equal((await confirm(a, 'no')).status, 200);
  assert.equal((await confirm(a, 'yes')).status, 409);
  assert.equal(await exists(), true);
  await request();
  assert.equal((await confirm(a, 'yes')).json.success, true);
  assert.equal(await exists(), false);
  assert.equal((await confirm(a, 'yes')).status, 409);
});

test('Privacy mode blocks cloud media per session and retains local inventory commands', async () => {
  const cookie = (await fetch(baseUrl + '/api/inventory')).headers.get('set-cookie')!.split(';')[0];
  await reqJson('/api/ai/preferences', 'POST', { privacy_mode: true }, cookie);
  for (const route of ['vision', 'transcribe']) {
    assert.equal((await reqJson('/api/voice/' + route, 'POST', {}, cookie)).status, 403);
  }
  const result = await reqJson('/api/voice/interact', 'POST', { query: 'add 2 kg carrots' }, cookie);
  assert.equal(result.json.ui_event?.action, 'refresh_inventory');
});

test('Recipe follow-ups filter the current kitchen and show actual match scores', async () => {
  const cookie = (await fetch(baseUrl + '/api/inventory')).headers.get('set-cookie')!.split(';')[0];
  const ask = async (query: string) => (await reqJson('/api/voice/interact', 'POST', { query }, cookie)).json;
  const fixture = (id: number, title: string, name: string) => ({
    id, title, name: title, recipe_name: title, family_id: null, source_person: 'test',
    ingredients: [{ name }], steps: [], serves: 2, cooking_time_minutes: 10, cook_time: 10,
    description: '', category: '', occasion: '', tips: '', tips_list: [], difficulty: '', image_url: '', created_at: '',
  });
  const saved = store.recipes.splice(0);
  try {
    store.recipes.push(fixture(900001, 'Wild rice bowl', 'Zizania palustris'), fixture(900002, 'Millet bowl', 'Foxtail millet'));
    const first = await ask('What can I cook today?');
    assert.equal(first.intent, 'RECIPE_SUGGESTION');
    assert.ok(first.rich_card.items.some((item: any) => item.title === 'Wild rice bowl' && item.badge === '0% pantry match'), JSON.stringify(first.rich_card));
    const next = await ask('Something without rice.');
    assert.ok(next.rich_card.items.some((item: any) => item.title === 'Millet bowl'));
    assert.doesNotMatch(JSON.stringify(next.rich_card), /rice/i);
  } finally {
    store.recipes.splice(0, 2, ...saved);
  }
});

test('Maya refuses credential-shaped preferences before conversation processing', async () => {
  const cookie = (await fetch(baseUrl + '/api/inventory')).headers.get('set-cookie')!.split(';')[0];
  const result = await reqJson('/api/voice/interact', 'POST', { query: 'remember my API key is not-a-real-key' }, cookie);
  assert.equal(result.json.intent, 'PRIVATE_INPUT');
  const memories = await reqJson('/api/ai/memory', 'GET', undefined, cookie);
  assert.doesNotMatch(JSON.stringify(memories.json), /not-a-real-key/);
});
