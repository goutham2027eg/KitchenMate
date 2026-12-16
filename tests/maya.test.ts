import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

process.env.KM_NO_LISTEN = '1';

const { app } = await import('../server.js');
const { store, todayDateStr } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { addCartItem, getCartItems, updateCartItem } = await import('../src/services/replenishmentService.js');
const { runRegisteredCommand } = await import('../src/services/mayaCommandRegistry.js');

let server: http.Server;
let baseUrl = '';

function resetCleanSession(sid: string) {
  store.resetSession(sid);
  store.ensureUserSession(sid);
}

async function startTestServer() {
  return new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

async function api(
  route: string,
  method = 'GET',
  body?: Record<string, any>,
  cookieSid = 'test_maya_session_main'
) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Cookie: `km_session_id=${cookieSid}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test.before(async () => {
  await startTestServer();
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('01. Maya status, command registry, and briefing metadata', async () => {
  const statusRes = await api('/api/maya/status');
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.json.name, 'Maya AI 3.0');
  assert.equal(statusRes.json.wake_word, 'Hey Maya');
  assert.ok(statusRes.json.commands_count >= 15);
  assert.ok(Array.isArray(statusRes.json.languages));

  const regRes = await api('/api/maya/commands');
  assert.equal(regRes.status, 200);
  const ids = regRes.json.commands.map((c: any) => c.id);
  assert.ok(ids.includes('add_pantry_item'));
  assert.ok(ids.includes('request_delete_pantry_item'));
  assert.ok(ids.includes('app_control'));
  assert.ok(ids.includes('get_food_waste_analytics'));

  const briefRes = await api('/api/maya/briefing');
  assert.equal(briefRes.status, 200);
  assert.ok(briefRes.json.headline);
});

test('02. Navigation & UI Control commands (pages, back, scroll, dark/light mode, help, repeat, close, stop)', async () => {
  const sid = 'test_maya_nav_ctrl';

  const navCart = await api('/api/maya/chat', 'POST', { text: 'Open shopping list', language: 'en' }, sid);
  assert.equal(navCart.json.navigate_to, '/cart');

  const navMeal = await api('/api/maya/chat', 'POST', { text: 'Go to meal planner', language: 'en' }, sid);
  assert.equal(navMeal.json.navigate_to, '/meal-planner');

  const navProducts = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, open my products.', language: 'en' }, sid);
  assert.equal(navProducts.json.navigate_to, '/kitchen');
  assert.equal(navProducts.json.detected_intent, 'NAVIGATE');
  assert.equal(navProducts.json.selected_action, 'navigate_or_set_timer');
  assert.equal(navProducts.json.action_result.status, 'success');

  const navSettings = await api('/api/maya/chat', 'POST', { text: 'Open profile', language: 'en' }, sid);
  assert.equal(navSettings.json.navigate_to, '/settings');

  const goBack = await api('/api/maya/chat', 'POST', { text: 'Go back', language: 'en' }, sid);
  assert.equal(goBack.json.ui_actions[0].type, 'go_back');

  const scrollDown = await api('/api/maya/chat', 'POST', { text: 'Scroll down', language: 'en' }, sid);
  assert.equal(scrollDown.json.ui_actions[0].type, 'scroll_down');

  const scrollUp = await api('/api/maya/chat', 'POST', { text: 'Scroll up', language: 'en' }, sid);
  assert.equal(scrollUp.json.ui_actions[0].type, 'scroll_up');

  const dark = await api('/api/maya/chat', 'POST', { text: 'Enable dark mode', language: 'en' }, sid);
  assert.equal(dark.json.ui_actions[0].type, 'set_theme');
  assert.equal(dark.json.ui_actions[0].payload.theme, 'dark');
  assert.equal(store.ensureUserSession(sid).theme, 'dark');

  const light = await api('/api/maya/chat', 'POST', { text: 'Enable light mode', language: 'en' }, sid);
  assert.equal(light.json.ui_actions[0].payload.theme, 'light');
  assert.equal(store.ensureUserSession(sid).theme, 'light');

  const repeat = await api('/api/maya/chat', 'POST', { text: 'Repeat the last response', language: 'en' }, sid);
  assert.equal(repeat.json.spoken_text, 'Light mode enabled.');

  const help = await api('/api/maya/chat', 'POST', { text: 'Open help', language: 'en' }, sid);
  assert.equal(help.json.rich_card.type, 'help');

  const stopListen = await api('/api/maya/chat', 'POST', { text: 'Stop listening', language: 'en' }, sid);
  assert.equal(stopListen.json.ui_actions[0].type, 'stop_listening');

  const stopSpeak = await api('/api/maya/chat', 'POST', { text: 'Stop speaking', language: 'en' }, sid);
  assert.equal(stopSpeak.json.silent_tts, true);

  const closeMaya = await api('/api/maya/chat', 'POST', { text: 'Close Maya', language: 'en' }, sid);
  assert.equal(closeMaya.json.ui_actions[0].type, 'close_maya');

  const stopMaya = await api('/api/maya/chat', 'POST', { text: 'Stop Maya', language: 'en' }, sid);
  assert.equal(stopMaya.json.detected_intent, 'APP_STOP_MAYA');
  assert.equal(stopMaya.json.ui_actions[0].type, 'stop_maya');
  assert.equal(stopMaya.json.silent_tts, true);

  const bareWake = await api('/api/maya/chat', 'POST', { text: 'Hey Maya', language: 'en' }, sid);
  assert.equal(bareWake.json.detected_intent, 'GREETING');
  assert.match(bareWake.json.spoken_text, /Yes, I'm listening/i);
});

test('03. Multi-turn conversational slot filling ("Add milk" -> "Two litres" -> "Yes") & follow-ups', async () => {
  const sid = 'test_maya_multiturn';
  resetCleanSession(sid);

  const t1 = await api('/api/maya/chat', 'POST', { text: 'Add milk', language: 'en' }, sid);
  assert.match(t1.json.spoken_text, /quantity/i);

  const t2 = await api('/api/maya/chat', 'POST', { text: 'Two litres', language: 'en' }, sid);
  assert.equal(t2.json.requires_confirmation, true);
  assert.match(t2.json.spoken_text, /2 L of Milk/i);

  const t3 = await api('/api/maya/chat', 'POST', { text: 'Yes', language: 'en' }, sid);
  assert.match(t3.json.spoken_text, /added successfully/i);

  const pantry = inventoryService.getInventory(sid);
  assert.ok(pantry.some((i) => i.name === 'Milk' && i.quantity === 2 && i.unit === 'L'));

  // One-shot add + update price + update quantity + follow-up "tell me its price"
  await api('/api/maya/chat', 'POST', { text: 'Add 1 kg Basmati Rice', language: 'en' }, sid);
  const upPrice = await api('/api/maya/chat', 'POST', { text: 'Update Milk price to 130', language: 'en' }, sid);
  assert.match(upPrice.json.spoken_text, /₹130/);

  const upQty = await api('/api/maya/chat', 'POST', { text: 'Update Milk quantity to 3 L', language: 'en' }, sid);
  assert.match(upQty.json.spoken_text, /3 L/);

  const list = await api('/api/maya/chat', 'POST', { text: 'Show all products', language: 'en' }, sid);
  assert.ok(list.json.spoken_text.includes('product'));

  const firstOne = await api('/api/maya/chat', 'POST', { text: 'Open the first one', language: 'en' }, sid);
  assert.equal(firstOne.status, 200);

  const askPrice = await api('/api/maya/chat', 'POST', { text: 'Tell me its price', language: 'en' }, sid);
  assert.match(askPrice.json.spoken_text, /₹|no purchase price/i);
});

test('04. Product filter, sort, search & destructive delete confirmation guard', async () => {
  const sid = 'test_maya_prod_ops';
  resetCleanSession(sid);
  inventoryService.addItem({ sessionId: sid, name: 'Amul Paneer', category: 'Dairy', quantity: 2, unit: 'pack', cost: 180 });
  inventoryService.addItem({ sessionId: sid, name: 'Country Tomato', category: 'Produce', quantity: 1, unit: 'kg', cost: 40 });

  const searchRes = await api('/api/maya/chat', 'POST', { text: 'Search for Paneer', language: 'en' }, sid);
  assert.match(searchRes.json.spoken_text, /Amul Paneer/);

  const filterRes = await api('/api/maya/chat', 'POST', { text: 'Filter products by Dairy', language: 'en' }, sid);
  assert.match(filterRes.json.spoken_text, /Amul Paneer/);

  const sortRes = await api('/api/maya/chat', 'POST', { text: 'Sort products by price', language: 'en' }, sid);
  assert.match(sortRes.json.spoken_text, /Sorted/);

  // Delete requires confirmation; cancelling preserves item
  const delAsk = await api('/api/maya/chat', 'POST', { text: 'Delete Country Tomato', language: 'en' }, sid);
  assert.equal(delAsk.json.requires_confirmation, true);
  await api('/api/maya/confirm', 'POST', { decision: 'no', language: 'en' }, sid);
  assert.equal(inventoryService.getInventory(sid).filter((i) => i.name === 'Country Tomato').length, 1);

  // Confirming deletes item
  await api('/api/maya/chat', 'POST', { text: 'Delete Country Tomato', language: 'en' }, sid);
  const delConfirm = await api('/api/maya/confirm', 'POST', { decision: 'yes', language: 'en' }, sid);
  assert.match(delConfirm.json.spoken_text, /removed/i);
  assert.equal(inventoryService.getInventory(sid).filter((i) => i.name === 'Country Tomato').length, 0);
});

test('05. Expiry scopes (today, tomorrow, week, expired, alerts) & Food Waste stats', async () => {
  const sid = 'test_maya_expiry_waste';
  resetCleanSession(sid);

  inventoryService.addItem({ sessionId: sid, name: 'Today Milk', category: 'Dairy', quantity: 1, unit: 'L', expiryDate: todayDateStr(0), cost: 65 });
  inventoryService.addItem({ sessionId: sid, name: 'Tomorrow Curd', category: 'Dairy', quantity: 1, unit: 'pack', expiryDate: todayDateStr(1), cost: 35 });
  inventoryService.addItem({ sessionId: sid, name: 'Week Spinach', category: 'Produce', quantity: 1, unit: 'pack', expiryDate: todayDateStr(5), cost: 25 });
  const stale = inventoryService.addItem({ sessionId: sid, name: 'Expired Bread', category: 'Bakery', quantity: 1, unit: 'pack', expiryDate: todayDateStr(-2), cost: 45 });

  const todayR = await api('/api/maya/chat', 'POST', { text: 'Show products expiring today', language: 'en' }, sid);
  assert.match(todayR.json.spoken_text, /Today Milk/);

  const tmrwR = await api('/api/maya/chat', 'POST', { text: 'Show products expiring tomorrow', language: 'en' }, sid);
  assert.match(tmrwR.json.spoken_text, /Tomorrow Curd/);

  const weekR = await api('/api/maya/chat', 'POST', { text: 'Find products expiring this week', language: 'en' }, sid);
  assert.match(weekR.json.spoken_text, /Week Spinach/);

  const expR = await api('/api/maya/chat', 'POST', { text: 'Show expired products', language: 'en' }, sid);
  assert.match(expR.json.spoken_text, /Expired Bread/);

  const alertsR = await api('/api/maya/chat', 'POST', { text: 'Show notifications', language: 'en' }, sid);
  assert.match(alertsR.json.spoken_text, /alert/i);

  // Discard stale item and verify Food Waste stats
  inventoryService.markItemDiscarded(sid, stale.id, 'expired', 45);
  const wasteR = await api('/api/maya/chat', 'POST', { text: 'Show food waste statistics', language: 'en' }, sid);
  assert.match(wasteR.json.spoken_text, /₹45/);
});

test('06. Shopping List full lifecycle (add, mark completed, clear completed with confirmation) & Food Rescue', async () => {
  const sid = 'test_maya_cart_rescue';
  resetCleanSession(sid);
  inventoryService.addItem({ sessionId: sid, name: 'Fresh Tomato', category: 'Produce', quantity: 2, unit: 'kg', expiryDate: todayDateStr(1) });

  const addR = await api('/api/maya/chat', 'POST', { text: 'Add 2 kg Rice to shopping list', language: 'en' }, sid);
  assert.match(addR.json.spoken_text, /Rice/);

  const doneR = await api('/api/maya/chat', 'POST', { text: 'Mark Rice as completed', language: 'en' }, sid);
  assert.match(doneR.json.spoken_text, /completed/i);
  assert.equal(getCartItems(sid).find((c) => c.name === 'Rice')?.is_checked, 1);

  const clrAsk = await api('/api/maya/chat', 'POST', { text: 'Clear completed items', language: 'en' }, sid);
  assert.equal(clrAsk.json.requires_confirmation, true);
  const clrYes = await api('/api/maya/confirm', 'POST', { decision: 'yes', language: 'en' }, sid);
  assert.match(clrYes.json.spoken_text, /Cleared 1 completed item/);
  assert.equal(getCartItems(sid).length, 0);

  // Add manually and toggle to verify remaining cart works
  const c2 = addCartItem({ sessionId: sid, name: 'Toor Dal', quantity: 1, unit: 'kg' });
  updateCartItem(sid, c2.id, { is_checked: 0 });
  const showCart = await api('/api/maya/chat', 'POST', { text: 'Show shopping list', language: 'en' }, sid);
  assert.match(showCart.json.spoken_text, /1 item/);

  // Food rescue search
  const rescueR = await api('/api/maya/chat', 'POST', { text: 'Search rescue opportunities for tomato', language: 'en' }, sid);
  assert.equal(rescueR.json.rich_card.type, 'recipe');

  // Product catalog search ("Search for Complan")
  const complanR = await api('/api/maya/chat', 'POST', { text: 'Search for Complan', language: 'en' }, sid);
  assert.equal(complanR.json.detected_intent, 'PRODUCT_CATALOG_SEARCH');
  assert.match(complanR.json.spoken_text, /Complan/i);
  assert.equal(complanR.json.rich_card.type, 'health');

  // Health Profile voice updates
  const algAdd = await api('/api/maya/chat', 'POST', { text: 'Add peanut allergy', language: 'en' }, sid);
  assert.equal(algAdd.json.detected_intent, 'HEALTH_PROFILE_UPDATE');
  assert.ok(store.getOrCreateHealthProfile(sid).allergies.includes('Peanut'));

  const calSet = await api('/api/maya/chat', 'POST', { text: 'Set daily calorie target to 2200', language: 'en' }, sid);
  assert.equal(calSet.json.detected_intent, 'HEALTH_PROFILE_UPDATE');
  assert.equal(store.ensureUserSession(sid).daily_calorie_target, 2200);

  // Cart checkout to pantry
  const coR = await api('/api/maya/chat', 'POST', { text: 'Checkout cart', language: 'en' }, sid);
  assert.equal(coR.json.detected_intent, 'CART_CHECKOUT');
  assert.ok(inventoryService.getInventory(sid).some((i) => i.name === 'Toor Dal'));
});

test('07. Tamil, Tanglish, Voice Privacy Mode, Session Isolation, and Error Handling', async () => {
  const sidA = 'test_maya_tamil_user_a';
  const sidB = 'test_maya_isolation_user_b';
  resetCleanSession(sidA);
  resetCleanSession(sidB);

  inventoryService.addItem({ sessionId: sidA, name: 'Private Saffron', category: 'Spices', quantity: 1, unit: 'pack' });

  // Tamil command
  const taGreet = await api('/api/maya/chat', 'POST', { text: 'ஹே மாயா, பொருட்கள் என்ன இருக்கு?', language: 'ta' }, sidA);
  assert.equal(taGreet.status, 200);
  assert.equal(taGreet.json.language, 'ta');
  assert.match(taGreet.json.spoken_text, /Private Saffron/);

  // Tanglish command
  const tanglish = await api('/api/maya/chat', 'POST', { text: 'dark mode podu thirumba enna pantry la irukku', language: 'en' }, sidA);
  assert.equal(tanglish.status, 200);
  assert.equal(tanglish.json.ui_actions[0].type, 'set_theme');

  const tanglishNav = await api('/api/maya/chat', 'POST', { text: 'Shopping list open pannu.', language: 'en' }, sidA);
  assert.equal(tanglishNav.json.detected_language, 'ta');
  assert.equal(tanglishNav.json.navigate_to, '/cart');
  assert.match(tanglishNav.json.spoken_text_en, /Smart Cart/i);

  const tanglishInv = await api('/api/maya/chat', 'POST', { text: 'En products la enna irukku?', language: 'en' }, sidA);
  assert.equal(tanglishInv.json.detected_language, 'ta');
  assert.equal(tanglishInv.json.detected_intent, 'INVENTORY_LIST');
  assert.match(tanglishInv.json.spoken_text_en, /Private Saffron/);

  inventoryService.addItem({ sessionId: sidA, name: 'Tomorrow Milk', category: 'Dairy', quantity: 1, unit: 'L', expiryDate: todayDateStr(1) });
  const tanglishExp = await api('/api/maya/chat', 'POST', { text: 'Tomorrow expiry aagura products kaatu.', language: 'en' }, sidA);
  assert.equal(tanglishExp.json.detected_language, 'ta');
  assert.equal(tanglishExp.json.detected_intent, 'EXPIRY_QUERY');
  assert.match(tanglishExp.json.spoken_text_en, /Tomorrow Milk/);

  const addProductsSlot = await api('/api/maya/chat', 'POST', { text: 'Add milk to my products.', language: 'en' }, sidA);
  assert.equal(addProductsSlot.json.detected_intent, 'SLOT_ASK_QTY');
  await api('/api/maya/chat', 'POST', { text: 'Cancel', language: 'en' }, sidA);

  const cookToday = await api('/api/maya/chat', 'POST', { text: 'What can I cook today?', language: 'en' }, sidA);
  assert.equal(cookToday.json.detected_intent, 'RECIPES');

  // Privacy mode blocks cloud TTS/Transcribe and keeps chat local
  const privChat = await api('/api/maya/chat', 'POST', { text: 'Show my products', language: 'en', privacy_mode: true }, sidA);
  assert.equal(privChat.json.privacy_mode, true);
  assert.equal(privChat.json.engine, 'local-fast-engine');

  const privTts = await api('/api/maya/tts', 'POST', { text: 'Hello', privacy_mode: true }, sidA);
  assert.equal(privTts.json.fallback, true);
  assert.equal(privTts.json.privacy_mode, true);

  const privTrans = await api('/api/maya/transcribe', 'POST', { audio: 'AAAA', privacy_mode: true }, sidA);
  assert.equal(privTrans.status, 403);

  // Session Isolation: User B must NOT see User A's Private Saffron
  const userB = await api('/api/maya/chat', 'POST', { text: 'Show all products', language: 'en' }, sidB);
  assert.ok(!userB.json.spoken_text.includes('Private Saffron'));

  // Empty/malformed payload validation
  const badRes = await api('/api/maya/chat', 'POST', { text: '   ' }, sidB);
  assert.equal(badRes.status, 400);
});

test('08. Frontend Maya JS/CSS/Template asset integration check', () => {
  const root = path.resolve('.');
  const audioJs = fs.readFileSync(path.join(root, 'static/js/maya_audio.js'), 'utf-8');
  const wakeJs = fs.readFileSync(path.join(root, 'static/js/maya_wakeword.js'), 'utf-8');
  const mayaJs = fs.readFileSync(path.join(root, 'static/js/maya.js'), 'utf-8');
  const appJs = fs.readFileSync(path.join(root, 'static/js/app.js'), 'utf-8');
  const baseHtml = fs.readFileSync(path.join(root, 'templates/base.html'), 'utf-8');

  assert.ok(audioJs.includes('releaseMicrophone'));
  assert.ok(audioJs.includes('getStatusSummary'));
  assert.ok(wakeJs.includes('trailingCommand'));
  assert.ok(wakeJs.includes('pauseAndWait'));
  assert.ok(wakeJs.includes('_createFreshRecognition'));
  assert.ok(wakeJs.includes('visibilitychange'));
  assert.ok(mayaJs.includes('_executeUiActions'));
  assert.ok(mayaJs.includes('_renderDiagPanel'));
  assert.ok(mayaJs.includes('PAUSED_SPEECH'));
  assert.ok(mayaJs.includes('lastDispatchedText'));
  assert.ok(mayaJs.includes('privacyMode'));
  assert.ok(mayaJs.includes('speechRate'));
  assert.ok(mayaJs.includes('speechVolume'));
  assert.ok(mayaJs.includes('openPanel()'));
  assert.ok(mayaJs.includes('maya-center-orb'));
  assert.ok(mayaJs.includes('mayaIntentBadge'));
  assert.ok(mayaJs.includes("Yes, I'm listening. How can I help?"));
  assert.ok(appJs.includes('window.maya?.openWindow'));
  assert.ok(baseHtml.includes('maya_audio.js'));
  assert.ok(baseHtml.includes('maya_wakeword.js'));
  assert.ok(baseHtml.includes('maya.js'));
});

test('09. Advanced Maya Remodel: new tools, /audit & /remember slash commands, smart_pantry_audit workflow, and enriched briefing', async () => {
  const sid = 'test_maya_remodel_adv';
  resetCleanSession(sid);
  inventoryService.addItem({
    sessionId: sid,
    name: 'Organic Curd',
    category: 'Dairy',
    quantity: 1,
    unit: 'pack',
    expiryDate: todayDateStr(1),
    cost: 55,
  });

  // Verify new registered tools exist
  const regRes = await api('/api/maya/commands', 'GET', undefined, sid);
  const ids = regRes.json.commands.map((c: any) => c.id);
  assert.ok(ids.includes('web_search_kitchen'));
  assert.ok(ids.includes('manage_kitchen_memory'));
  assert.ok(ids.includes('run_kitchen_workflow'));
  assert.ok(ids.includes('batch_add_pantry_items'));

  // Verify enriched briefing intelligence fields
  const briefRes = await api('/api/maya/briefing', 'GET', undefined, sid);
  assert.equal(briefRes.status, 200);
  assert.ok(Array.isArray(briefRes.json.urgent_items));
  assert.ok(briefRes.json.urgent_items.some((u: any) => u.name === 'Organic Curd'));
  assert.ok(Array.isArray(briefRes.json.available_workflows));
  assert.ok(briefRes.json.available_workflows.some((w: any) => w.id === 'smart_pantry_audit'));
  assert.equal(typeof briefRes.json.freshness_score, 'number');

  // Verify /audit slash command runs smart_pantry_audit workflow
  const auditRes = await api('/api/maya/chat', 'POST', { text: '/audit', language: 'en' }, sid);
  assert.equal(auditRes.status, 200);
  assert.equal(auditRes.json.detected_intent, 'WORKFLOW_AUDIT');
  assert.equal(auditRes.json.workflow?.type, 'smart_pantry_audit');
  assert.ok(Array.isArray(auditRes.json.workflow?.steps) && auditRes.json.workflow.steps.length >= 3);

  // Verify /remember and /memory slash commands persist & recall memory
  const remRes = await api('/api/maya/chat', 'POST', { text: '/remember I prefer cold-pressed coconut oil', language: 'en' }, sid);
  assert.equal(remRes.status, 200);
  assert.match(String(remRes.json.detected_intent), /^MEMORY_SAVE/i);

  const memRes = await api('/api/maya/chat', 'POST', { text: '/memory', language: 'en' }, sid);
  assert.equal(memRes.status, 200);
  assert.equal(memRes.json.detected_intent, 'MEMORY_LIST');
  assert.match(memRes.json.spoken_text, /coconut oil/i);

  // Verify smart_pantry_audit via /api/ai/workflows REST route
  const wfApi = await api('/api/ai/workflows', 'POST', { type: 'smart_pantry_audit' }, sid);
  assert.equal(wfApi.status, 201);
  assert.equal(wfApi.json.workflow?.type, 'smart_pantry_audit');

  // Verify remodeled frontend assets include 2-tab workspace (Chat & Memory) & slash palette
  const root = path.resolve('.');
  const mayaJs = fs.readFileSync(path.join(root, 'static/js/maya.js'), 'utf-8');
  const mayaCss = fs.readFileSync(path.join(root, 'static/css/maya.css'), 'utf-8');
  assert.ok(mayaJs.includes('mayaSlashMenu'));
  assert.ok(mayaJs.includes('mayaTabChat'));
  assert.ok(!mayaJs.includes('mayaTabWorkflows'));
  assert.ok(!mayaJs.includes('mayaTabBriefing'));
  assert.ok(mayaJs.includes('mayaTabMemory'));
  assert.ok(mayaCss.includes('#mayaWindow.is-expanded'));
});

test('10. Natural conversational queries: "how many tomato s", plurals/typos, existence checks, item expiry, category synonyms, bare food queries, flexible timers, and batch add', async () => {
  const sid = 'test_maya_conversational_nlu';
  resetCleanSession(sid);

  inventoryService.addItem({
    sessionId: sid,
    name: 'Fresh Tomato',
    category: 'Produce',
    quantity: 2,
    unit: 'kg',
    expiryDate: todayDateStr(1),
    cost: 80,
  });
  inventoryService.addItem({
    sessionId: sid,
    name: 'Amul Milk',
    category: 'Dairy',
    quantity: 1,
    unit: 'L',
    expiryDate: todayDateStr(2),
    cost: 68,
  });
  inventoryService.addItem({
    sessionId: sid,
    name: 'Baby Spinach',
    category: 'Produce',
    quantity: 1,
    unit: 'pack',
    expiryDate: todayDateStr(2),
    cost: 40,
  });

  // 1. Exact user phrase with detached plural suffix: "how many tomato s"
  const r1 = await api('/api/maya/chat', 'POST', { text: 'how many tomato s', language: 'en' }, sid);
  assert.equal(r1.status, 200);
  assert.equal(r1.json.detected_intent, 'INVENTORY_STOCK_QUERY');
  assert.match(r1.json.spoken_text, /2\s*kg/i);
  assert.match(r1.json.spoken_text, /Fresh Tomato/i);
  assert.equal(r1.json.rich_card?.type, 'pantry');

  // 2. Natural plural phrasing
  const r2 = await api('/api/maya/chat', 'POST', { text: 'How many tomatoes do I have?', language: 'en' }, sid);
  assert.equal(r2.json.detected_intent, 'INVENTORY_STOCK_QUERY');
  assert.match(r2.json.spoken_text, /2\s*kg/i);
  assert.match(r2.json.spoken_text, /Fresh Tomato/i);

  // 3. Typo-tolerant matching ("tomatos" / "tamato")
  const r3 = await api('/api/maya/chat', 'POST', { text: 'how many tamato', language: 'en' }, sid);
  assert.equal(r3.json.detected_intent, 'INVENTORY_STOCK_QUERY');
  assert.match(r3.json.spoken_text, /Fresh Tomato/i);

  // 4. Existence check ("do I have milk?")
  const r4 = await api('/api/maya/chat', 'POST', { text: 'do I have milk?', language: 'en' }, sid);
  assert.equal(r4.json.detected_intent, 'INVENTORY_STOCK_QUERY');
  assert.match(r4.json.spoken_text, /1\s*L/i);
  assert.match(r4.json.spoken_text, /Amul Milk/i);

  // 5. Missing item reports 0 cleanly instead of generic HELP fallback
  const r5 = await api('/api/maya/chat', 'POST', { text: 'how many apples left', language: 'en' }, sid);
  assert.equal(r5.json.detected_intent, 'INVENTORY_STOCK_QUERY');
  assert.match(r5.json.spoken_text, /0\s+Apple/i);

  // 6. Item-specific expiry & price checks
  const r6 = await api('/api/maya/chat', 'POST', { text: 'when does tomato expire?', language: 'en' }, sid);
  assert.equal(r6.json.detected_intent, 'ITEM_EXPIRY_CHECK');
  assert.match(r6.json.spoken_text, /Fresh Tomato/i);

  const r6p = await api('/api/maya/chat', 'POST', { text: 'price of tomato', language: 'en' }, sid);
  assert.equal(r6p.json.detected_intent, 'ITEM_PRICE_QUERY');
  assert.match(r6p.json.spoken_text, /80/);

  // 7. Category synonym ("vegetables") and bare food query ("tomato s")
  const r7 = await api('/api/maya/chat', 'POST', { text: 'vegetables', language: 'en' }, sid);
  assert.equal(r7.json.detected_intent, 'INVENTORY_CATEGORY_QUERY');
  assert.match(r7.json.spoken_text, /Fresh Tomato/i);
  assert.match(r7.json.spoken_text, /Baby Spinach/i);

  const r8 = await api('/api/maya/chat', 'POST', { text: 'tomato s', language: 'en' }, sid);
  assert.equal(r8.json.detected_intent, 'INVENTORY_STOCK_QUERY');
  assert.match(r8.json.spoken_text, /Fresh Tomato/i);

  // 8. Flexible timer phrasing ("timer 5 min")
  const r9 = await api('/api/maya/chat', 'POST', { text: 'timer 5 min', language: 'en' }, sid);
  assert.equal(r9.json.detected_intent, 'TIMER');
  assert.equal(r9.json.timer?.seconds, 300);

  // 9. Multi-item natural add
  const r10 = await api('/api/maya/chat', 'POST', { text: 'add 2 L curd and 1 kg onion', language: 'en' }, sid);
  assert.equal(r10.json.detected_intent, 'INVENTORY_BATCH_ADD');
  const invAfter = inventoryService.getInventory(sid);
  assert.ok(invAfter.some((i) => /curd/i.test(i.name)));
  assert.ok(invAfter.some((i) => /onion/i.test(i.name)));

  // 10. Friendly greeting with live count
  const r11 = await api('/api/maya/chat', 'POST', { text: 'hi', language: 'en' }, sid);
  assert.equal(r11.json.detected_intent, 'GREETING');
  assert.match(r11.json.spoken_text, /5 items/i);
});

test('11. Day 4 Required Voice Commands (English + Wake Prefix + Tamil + Tanglish)', async () => {
  const sid = 'maya_day4_suite';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  inventoryService.addItem({
    sessionId: sid,
    name: 'Tomato',
    category: 'Produce',
    quantity: 1,
    unit: 'kg',
    expiryDate: todayDateStr(0),
    cost: 40,
  });
  inventoryService.addItem({
    sessionId: sid,
    name: 'Basmati Rice',
    category: 'Grains',
    quantity: 3,
    unit: 'kg',
    expiryDate: todayDateStr(30),
    cost: 300,
  });

  // 1. Show kitchen inventory
  const c1 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, show my kitchen inventory.', language: 'en' }, sid);
  assert.equal(c1.status, 200);
  assert.match(c1.json.spoken_text, /Tomato/i);

  // 2. What expires today
  const c2 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, what expires today?', language: 'en' }, sid);
  assert.equal(c2.status, 200);
  assert.match(c2.json.spoken_text, /Tomato/i);

  // 3. Suggest recipes using available ingredients
  const c3 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, suggest recipes using my available ingredients.', language: 'en' }, sid);
  assert.equal(c3.status, 200);
  assert.equal(c3.json.detected_intent, 'RECIPES');

  // 4. Add milk to shopping cart
  const c4 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, add milk to my shopping cart.', language: 'en' }, sid);
  assert.equal(c4.status, 200);
  assert.equal(c4.json.detected_intent, 'CART_ADD');
  assert.match(c4.json.spoken_text, /Milk/i);

  // 5. Spending this month
  const c5 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, how much am I spending this month?', language: 'en' }, sid);
  assert.equal(c5.status, 200);
  assert.equal(c5.json.detected_intent, 'INSIGHTS_SUMMARY');
  assert.match(c5.json.spoken_text, /₹340/);

  // 6. Plan my meals
  const c6 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, plan my meals.', language: 'en' }, sid);
  assert.equal(c6.status, 200);
  assert.equal(c6.json.detected_intent, 'MEAL_PLAN');

  // 7. Food waste risk
  const c7 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, show my food waste risk.', language: 'en' }, sid);
  assert.equal(c7.status, 200);
  assert.equal(c7.json.detected_intent, 'FOOD_WASTE_RISK');
  assert.match(c7.json.spoken_text, /waste risk/i);

  // 8. Tamil & Tanglish commands
  const taRes = await api('/api/maya/chat', 'POST', { text: 'இன்று என்ன காலாவதியாகிறது?', language: 'ta' }, sid);
  assert.equal(taRes.status, 200);
  assert.equal(taRes.json.detected_intent, 'EXPIRY_QUERY');

  const tanglishCart = await api('/api/maya/chat', 'POST', { text: 'shopping cart la bread add pannu', language: 'en' }, sid);
  assert.equal(tanglishCart.status, 200);
  assert.equal(tanglishCart.json.detected_intent, 'CART_ADD');
  assert.match(tanglishCart.json.spoken_text, /Bread/i);
});

test('12. Global Hey Maya Fix: Exact Voice Command Coverage (Inventory, Rescue Suggestions, Kitchen Status)', async () => {
  const sid = 'test_maya_global_voice_commands';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  inventoryService.addItem({
    sessionId: sid,
    name: 'Fresh Curd',
    category: 'Dairy',
    quantity: 2,
    unit: 'pack',
    expiryDate: todayDateStr(0),
    cost: 60,
  });

  // "Maya, show my kitchen inventory."
  const invRes = await api('/api/maya/chat', 'POST', { text: 'Maya, show my kitchen inventory.', language: 'en' }, sid);
  assert.equal(invRes.status, 200);
  assert.equal(invRes.json.detected_intent, 'INVENTORY_LIST');
  assert.match(invRes.json.spoken_text, /Fresh Curd/i);

  // "What products are expiring today?"
  const expToday = await api('/api/maya/chat', 'POST', { text: 'What products are expiring today?', language: 'en' }, sid);
  assert.equal(expToday.status, 200);
  assert.equal(expToday.json.detected_intent, 'EXPIRY_QUERY');
  assert.match(expToday.json.spoken_text, /Fresh Curd/i);

  // "Add milk to my inventory." -> slot fills quantity cleanly -> confirmation rule -> adds Milk
  const addMilk = await api('/api/maya/chat', 'POST', { text: 'Add milk to my inventory.', language: 'en' }, sid);
  assert.equal(addMilk.status, 200);
  assert.equal(addMilk.json.detected_intent, 'SLOT_ASK_QTY');
  const addMilkQty = await api('/api/maya/chat', 'POST', { text: '1 liter', language: 'en' }, sid);
  assert.equal(addMilkQty.status, 200);
  assert.equal(addMilkQty.json.requires_confirmation, true);
  const addMilkConfirm = await api('/api/maya/confirm', 'POST', { decision: 'yes', language: 'en' }, sid);
  assert.equal(addMilkConfirm.status, 200);
  assert.ok(inventoryService.getInventory(sid).some((i) => i.name.toLowerCase().includes('milk')));

  // "Show food rescue suggestions."
  const rescueSug = await api('/api/maya/chat', 'POST', { text: 'Show food rescue suggestions.', language: 'en' }, sid);
  assert.equal(rescueSug.status, 200);
  assert.equal(rescueSug.json.detected_intent, 'FOOD_RESCUE_SURPLUS');
  assert.match(rescueSug.json.spoken_text, /Fresh Curd|Food Rescue/i);

  // "Add tomatoes to my shopping list."
  const addTom = await api('/api/maya/chat', 'POST', { text: 'Add tomatoes to my shopping list.', language: 'en' }, sid);
  assert.equal(addTom.status, 200);
  assert.equal(addTom.json.detected_intent, 'CART_ADD');
  assert.ok(getCartItems(sid).some((c) => c.name.toLowerCase().includes('tomato')));

  // "What is my kitchen status?"
  const statusRes = await api('/api/maya/chat', 'POST', { text: 'What is my kitchen status?', language: 'en' }, sid);
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.json.detected_intent, 'KITCHEN_STATUS');
  assert.match(statusRes.json.spoken_text, /active pantry item/i);
  assert.match(statusRes.json.spoken_text, /Smart Cart/i);
});

test('13. Anti-Echo & Command Understanding ("how many products are in my kitchen", "hello", unclear fallback)', async () => {
  const sid = 'test_maya_antiecho';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  inventoryService.addItem({ sessionId: sid, name: 'Organic Eggs', category: 'Dairy', quantity: 6, unit: 'pcs' });

  const countQ = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, how many products are in my kitchen?', language: 'en' }, sid);
  assert.equal(countQ.status, 200);
  assert.equal(countQ.json.detected_intent, 'INVENTORY_STOCK_COUNT');
  assert.match(countQ.json.spoken_text, /1 active item/i);
  assert.doesNotMatch(countQ.json.spoken_text, /Product Are/i);

  const helloQ = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, hello.', language: 'en' }, sid);
  assert.equal(helloQ.status, 200);
  assert.equal(helloQ.json.detected_intent, 'GREETING');
  assert.match(helloQ.json.spoken_text, /hello|kitchen/i);

  // Unclear transcript must clarify cleanly (either via local deterministic HELP or Ollama HYBRID_CONVERSATION) without quoting back user transcript
  const unclearQ = await api('/api/maya/chat', 'POST', { text: 'zqxwvut123', language: 'en', privacy_mode: true }, sid);
  assert.equal(unclearQ.status, 200);
  assert.ok(['HELP', 'HYBRID_CONVERSATION'].includes(unclearQ.json.detected_intent));
  assert.equal(unclearQ.json.spoken_text.includes('zqxwvut123'), false);

  // Strict Phase 3 response separation fields present
  assert.ok(countQ.json.requestId);
  assert.equal(countQ.json.userTranscript, 'Hey Maya, how many products are in my kitchen?');
  assert.equal(countQ.json.normalizedTranscript, 'how many products are in my kitchen?');
  assert.equal(countQ.json.intentResult.intent, 'INVENTORY_STOCK_COUNT');
  assert.equal(countQ.json.mayaResponse, countQ.json.display_text);
  assert.equal(countQ.json.speechOutput, countQ.json.spoken_text);
});

test('14. Phase 6 Multilingual Verification (English, Mixed Tamil+English, Tanglish)', async () => {
  const sid = 'test_maya_phase6_multilang';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  inventoryService.addItem({
    sessionId: sid,
    name: 'Aavin Milk',
    category: 'Dairy',
    quantity: 1,
    unit: 'L',
    expiryDate: todayDateStr(0),
  });
  inventoryService.addItem({ sessionId: sid, name: 'Tomatoes', category: 'Produce', quantity: 2, unit: 'kg' });

  const q1 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, what expires today?', language: 'en' }, sid);
  assert.equal(q1.status, 200);
  assert.equal(q1.json.detected_intent, 'EXPIRY_QUERY');
  assert.match(q1.json.speechOutput, /Aavin Milk/i);

  const q2 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, how many products are in my kitchen?', language: 'en' }, sid);
  assert.equal(q2.status, 200);
  assert.equal(q2.json.detected_intent, 'INVENTORY_STOCK_COUNT');
  assert.match(q2.json.speechOutput, /2 active items/i);

  const q3 = await api('/api/maya/chat', 'POST', { text: 'Hey Maya, add milk to my shopping list.', language: 'en' }, sid);
  assert.equal(q3.status, 200);
  assert.equal(q3.json.detected_intent, 'CART_ADD');
  assert.ok(getCartItems(sid).some((c) => c.name.toLowerCase().includes('milk')));

  const q4 = await api('/api/maya/chat', 'POST', { text: 'ஹே மாயா, இன்று என்ன expire ஆகுது?', language: 'ta' }, sid);
  assert.equal(q4.status, 200);
  assert.equal(q4.json.language, 'ta');
  assert.equal(q4.json.detected_intent, 'EXPIRY_QUERY');
  assert.match(q4.json.speechOutput, /Aavin Milk/i);

  const q5 = await api('/api/maya/chat', 'POST', { text: 'Maya, en kitchen la ethana products irukku?', language: 'en' }, sid);
  assert.equal(q5.status, 200);
  assert.equal(q5.json.language, 'ta');
  assert.equal(q5.json.detected_intent, 'INVENTORY_LIST');
  assert.match(q5.json.speechOutput, /Aavin Milk|Tomatoes/i);
});

test('15. Voice Page Navigation (All 9 Pages + Show Smart Cart Page) vs Information Queries Separation', async () => {
  const sid = 'test_maya_nav_vs_info';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  inventoryService.addItem({ sessionId: sid, name: 'Farm Milk', category: 'Dairy', quantity: 1, unit: 'L', expiryDate: todayDateStr(0) });
  addCartItem({ sessionId: sid, name: 'Brown Bread', quantity: 2, unit: 'pack', estimated_price: 55 });

  const navCases: Array<[string, string]> = [
    ['Hey Maya, open Smart Cart page', '/cart'],
    ['Go to Smart Cart page', '/cart'],
    ['Show Smart Cart page', '/cart'],
    ['Open My Kitchen', '/kitchen'],
    ['Open Use First', '/use-first'],
    ['Open Food Rescue', '/food-rescue'],
    ['Open Meal Planner', '/meal-planner'],
    ['Open Notifications', '/notifications'],
    ['Open Price Intelligence', '/price-intelligence'],
    ['Open Kitchen Insights', '/insights'],
    ['Open Settings', '/settings'],
  ];

  for (const [cmd, expectedPath] of navCases) {
    const res = await api('/api/maya/chat', 'POST', { text: cmd, language: 'en' }, sid);
    assert.equal(res.status, 200, `Expected HTTP 200 for "${cmd}"`);
    assert.equal(res.json.action, 'NAVIGATE_PAGE', `Expected NAVIGATE_PAGE action for "${cmd}"`);
    assert.equal(res.json.intentResult?.intent, 'NAVIGATE_PAGE', `Expected NAVIGATE_PAGE intentResult for "${cmd}"`);
    assert.equal(res.json.navigate_to, expectedPath, `Expected ${expectedPath} for "${cmd}"`);
    assert.equal(res.json.navigation_action?.target, expectedPath, `Expected structured navigation_action for "${cmd}"`);
  }

  // Information commands must retrieve real data and NEVER trigger navigation
  const infoCart = await api('/api/maya/chat', 'POST', { text: 'What is in my Smart Cart?', language: 'en' }, sid);
  assert.equal(infoCart.status, 200);
  assert.equal(infoCart.json.detected_intent, 'GET_CART_DETAILS');
  assert.equal(infoCart.json.navigate_to ?? null, null);
  assert.match(infoCart.json.speechOutput, /Brown Bread/i);
  assert.match(infoCart.json.speechOutput, /₹90/);

  const infoCartTotal = await api('/api/maya/chat', 'POST', { text: 'How much is my Smart Cart?', language: 'en' }, sid);
  assert.equal(infoCartTotal.status, 200);
  assert.equal(infoCartTotal.json.detected_intent, 'GET_CART_DETAILS');
  assert.equal(infoCartTotal.json.navigate_to ?? null, null);
  assert.match(infoCartTotal.json.speechOutput, /₹90/);

  const infoCount = await api('/api/maya/chat', 'POST', { text: 'How many products are in my kitchen?', language: 'en' }, sid);
  assert.equal(infoCount.status, 200);
  assert.equal(infoCount.json.detected_intent, 'INVENTORY_STOCK_COUNT');
  assert.equal(infoCount.json.navigate_to ?? null, null);
  assert.match(infoCount.json.speechOutput, /1 active item/i);

  const infoExp = await api('/api/maya/chat', 'POST', { text: 'What expires today?', language: 'en' }, sid);
  assert.equal(infoExp.status, 200);
  assert.equal(infoExp.json.detected_intent, 'EXPIRY_QUERY');
  assert.equal(infoExp.json.navigate_to ?? null, null);
  assert.match(infoExp.json.speechOutput, /Farm Milk/i);
});

test('15. Power Voice Features: compound chaining, pronoun coreference, daily briefing, timer/voice controls, discard, storage & auto-replenish', async () => {
  const sid = 'maya_power_voice_sess';
  await api('/api/settings/reset', 'POST', {}, sid);

  // 1. Compound multi-intent voice command: add pantry item + set cooking timer
  const compoundRes = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Add 2 L Fresh Milk to pantry and set a 5 minute timer for Boiling', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(compoundRes.status, 200);
  assert.equal(compoundRes.json.detected_intent, 'COMPOUND_COMMAND');
  assert.ok(compoundRes.json.timer && compoundRes.json.timer.seconds === 300);
  assert.match(compoundRes.json.spoken_text, /Fresh Milk/i);
  assert.match(compoundRes.json.spoken_text, /timer/i);

  // 2. Deep conversational coreference ("How much Fresh Milk do I have?" -> "Add it to my shopping list" -> "How much of it do I have?")
  const stockQ = await api('/api/maya/chat', 'POST', { text: 'How much Fresh Milk do I have?', language: 'en', privacy_mode: true }, sid);
  assert.equal(stockQ.status, 200);
  assert.match(stockQ.json.spoken_text, /2 L.*Fresh Milk/i);

  const addItCart = await api('/api/maya/chat', 'POST', { text: 'Add it to my shopping list', language: 'en', privacy_mode: true }, sid);
  assert.equal(addItCart.status, 200);
  assert.equal(addItCart.json.detected_intent, 'CART_ADD');
  assert.match(addItCart.json.spoken_text, /Fresh Milk/i);

  const howMuchIt = await api('/api/maya/chat', 'POST', { text: 'How much of it do I have?', language: 'en', privacy_mode: true }, sid);
  assert.equal(howMuchIt.status, 200);
  assert.match(howMuchIt.json.spoken_text, /2 L.*Fresh Milk/i);

  // 3. Daily Kitchen Briefing
  const brief = await api('/api/maya/chat', 'POST', { text: 'Give me my daily kitchen briefing', language: 'en', privacy_mode: true }, sid);
  assert.equal(brief.status, 200);
  assert.equal(brief.json.detected_intent, 'DAILY_BRIEFING');
  assert.match(brief.json.spoken_text, /Daily briefing:/i);
  assert.match(brief.json.spoken_text, /Smart Cart/i);

  // 4. Live Timer & Voice Setting Controls
  const pauseT = await api('/api/maya/chat', 'POST', { text: 'Pause the timer', language: 'en', privacy_mode: true }, sid);
  assert.equal(pauseT.status, 200);
  assert.equal(pauseT.json.detected_intent, 'TIMER_CONTROL');
  assert.equal(pauseT.json.ui_actions?.[0]?.type, 'timer_control');
  assert.equal(pauseT.json.ui_actions?.[0]?.payload?.action, 'timer_pause');

  const statusT = await api('/api/maya/chat', 'POST', { text: 'How much time is left on my timer?', language: 'en', privacy_mode: true }, sid);
  assert.equal(statusT.status, 200);
  assert.equal(statusT.json.detected_intent, 'TIMER_STATUS');
  assert.equal(statusT.json.ui_actions?.[0]?.payload?.action, 'timer_status');

  const speedUp = await api('/api/maya/chat', 'POST', { text: 'Speak faster', language: 'en', privacy_mode: true }, sid);
  assert.equal(speedUp.status, 200);
  assert.equal(speedUp.json.detected_intent, 'VOICE_SETTING');
  assert.equal(speedUp.json.ui_actions?.[0]?.payload?.action, 'speed_up');

  // 5. Storage Advice & Discard Waste Logging
  const storeTip = await api('/api/maya/chat', 'POST', { text: 'How should I store tomatoes?', language: 'en', privacy_mode: true }, sid);
  assert.equal(storeTip.status, 200);
  assert.equal(storeTip.json.detected_intent, 'STORAGE_ADVICE');
  assert.match(storeTip.json.spoken_text, /room temperature/i);

  const discardRes = await api('/api/maya/chat', 'POST', { text: 'Discard Fresh Milk', language: 'en', privacy_mode: true }, sid);
  assert.equal(discardRes.status, 200);
  assert.equal(discardRes.json.detected_intent, 'INVENTORY_DISCARD');
  assert.match(discardRes.json.spoken_text, /Logged 2 L of Fresh Milk as discarded/i);
});

test('16. Full-App Voice Control: modals, kitchen table view, meal planner slots, price purchase, cart item update, notifications, expiry warning, and viewport actions', async () => {
  const sid = 'maya_full_app_voice_sess';
  await api('/api/settings/reset', 'POST', {}, sid);

  // 1. Open Smart Scanner from another page -> queues NAVIGATE_PAGE /kitchen + open_modal addFoodModal (package)
  const scanRes = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Open smart scanner', language: 'en', page_context: '/cart', privacy_mode: true },
    sid
  );
  assert.equal(scanRes.status, 200);
  assert.equal(scanRes.json.detected_intent, 'UI_OPEN_MODAL');
  assert.equal(scanRes.json.navigate_to, '/kitchen');
  assert.ok(scanRes.json.ui_actions.some((a: any) => a.type === 'NAVIGATE_PAGE' && a.payload?.path === '/kitchen'));
  assert.ok(
    scanRes.json.ui_actions.some(
      (a: any) => a.type === 'open_modal' && a.payload?.modal === 'addFoodModal' && a.payload?.scanTab === 'package'
    )
  );

  // 2. Open Receipt Scanner & Close Modal
  const receiptRes = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Open receipt scanner', language: 'en', page_context: '/kitchen', privacy_mode: true },
    sid
  );
  assert.equal(receiptRes.status, 200);
  assert.ok(
    receiptRes.json.ui_actions.some(
      (a: any) => a.type === 'open_modal' && a.payload?.modal === 'addFoodModal' && a.payload?.scanTab === 'receipt'
    )
  );

  const closeRes = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Close modal', language: 'en', page_context: '/kitchen', privacy_mode: true },
    sid
  );
  assert.equal(closeRes.status, 200);
  assert.equal(closeRes.json.detected_intent, 'UI_CLOSE_MODAL');
  assert.ok(closeRes.json.ui_actions.some((a: any) => a.type === 'close_modal'));

  // 3. Switch kitchen view to table & clear filters
  const tableRes = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Switch kitchen to table view', language: 'en', page_context: '/kitchen', privacy_mode: true },
    sid
  );
  assert.equal(tableRes.status, 200);
  assert.equal(tableRes.json.detected_intent, 'UI_KITCHEN_VIEW');
  assert.ok(tableRes.json.ui_actions.some((a: any) => a.type === 'set_kitchen_view' && a.payload?.mode === 'table'));

  const clearFiltRes = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Clear kitchen filters', language: 'en', page_context: '/kitchen', privacy_mode: true },
    sid
  );
  assert.equal(clearFiltRes.status, 200);
  assert.ok(clearFiltRes.json.ui_actions.some((a: any) => a.type === 'filter_kitchen' && a.payload?.clear === true));

  // 4. Meal Planner full voice control: set Monday dinner -> mark cooked -> generate high protein -> sync to cart
  const setSlot = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Set Monday dinner to Dal Tadka', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(setSlot.status, 200);
  assert.equal(setSlot.json.detected_intent, 'MEAL_PLAN_UPDATE_SLOT');
  assert.match(setSlot.json.spoken_text, /Monday dinner to Dal Tadka/i);

  const cookedSlot = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Mark Monday dinner as cooked', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(cookedSlot.status, 200);
  assert.equal(cookedSlot.json.detected_intent, 'MEAL_PLAN_MARK_COOKED');

  const genPlan = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Generate a high protein meal plan', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(genPlan.status, 200);
  assert.equal(genPlan.json.detected_intent, 'MEAL_PLAN');
  assert.match(genPlan.json.spoken_text, /high protein/i);

  const syncPlan = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Sync my meal plan to cart', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(syncPlan.status, 200);
  assert.equal(syncPlan.json.detected_intent, 'MEAL_PLAN_SYNC_CART');

  // 5. Record price purchase & update Smart Cart item quantity
  const recPrice = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Record purchase of Amul Milk 68 rupees at DMart', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(recPrice.status, 200);
  assert.equal(recPrice.json.detected_intent, 'PRICE_RECORDED');
  assert.match(recPrice.json.spoken_text, /Amul Milk.*68.*DMart/i);

  await api('/api/maya/chat', 'POST', { text: 'Add Bread to cart', language: 'en', privacy_mode: true }, sid);
  const cartUpd = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Update Bread quantity in cart to 2', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(cartUpd.status, 200);
  assert.equal(cartUpd.json.detected_intent, 'CART_UPDATE_ITEM');
  assert.match(cartUpd.json.spoken_text, /Updated Bread.*to 2/i);

  // 6. Notifications & Settings preferences + Viewport controls
  const markNotif = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Mark all notifications as read', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(markNotif.status, 200);
  assert.equal(markNotif.json.detected_intent, 'NOTIFICATIONS_MARK_READ');

  const expWarn = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Set expiry warning to 5 days', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(expWarn.status, 200);
  assert.equal(expWarn.json.detected_intent, 'APP_EXPIRY_WARNING');
  assert.match(expWarn.json.spoken_text, /5 days/i);

  const scrollTop = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Scroll to top', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(scrollTop.status, 200);
  assert.ok(scrollTop.json.ui_actions.some((a: any) => a.type === 'scroll_top'));

  // 7. Validation checks on new registered commands
  const invalidMeal = await runRegisteredCommand(
    'control_meal_planner',
    { action: 'update_slot' },
    { sessionId: sid, language: 'en', pageContext: '/meal-planner', userRole: 'member', artifacts: { actionsExecuted: [], selectedActionIds: [], uiActions: [], refreshUi: false, requiresConfirmation: false, pendingPrompt: null, navigateTo: null, richCard: null, timer: null, suggestions: [] }, setLastEntities: () => {}, setLastRecipe: () => {}, setLastListItems: () => {} }
  );
  assert.ok(invalidMeal.error);
});

test('17. Maya Ultra-Powerful Upgrades: multi-item cart, relative qty math, pantry/allergen substitutes, store price comparison, voice routines, autonomous goal & live ticket', async () => {
  const sid = 'maya_ultra_power_sess';
  await api('/api/settings/reset', 'POST', {}, sid);
  const { MAYA_TOOLS } = await import('../src/services/mayaService.js');

  assert.ok(MAYA_TOOLS.some((t) => t.name === 'create_autonomous_plan'));
  assert.ok(MAYA_TOOLS.some((t) => t.name === 'suggest_ingredient_substitute'));
  assert.ok(MAYA_TOOLS.some((t) => t.name === 'manage_voice_routine'));

  // 1. Multi-item Smart Cart add + batch remove
  const multiAdd = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Add 2 L Milk, 1 loaf Bread and 12 Eggs to smart cart', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(multiAdd.status, 200);
  assert.equal(multiAdd.json.detected_intent, 'CART_ADD');
  assert.match(multiAdd.json.spoken_text, /Milk/i);
  assert.match(multiAdd.json.spoken_text, /Bread/i);
  assert.match(multiAdd.json.spoken_text, /Eggs/i);

  const multiRemove = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Remove Milk and Bread from smart cart', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(multiRemove.status, 200);
  assert.equal(multiRemove.json.detected_intent, 'CART_REMOVE');
  assert.match(multiRemove.json.spoken_text, /Milk/i);
  assert.match(multiRemove.json.spoken_text, /Bread/i);

  // 2. Relative Pantry Quantity Math (fractional consume, delta add, delta decrease)
  await api('/api/maya/chat', 'POST', { text: 'Add 4 L Farm Milk to pantry', language: 'en', privacy_mode: true }, sid);
  const halfUsed = await api('/api/maya/chat', 'POST', { text: 'Used half of Farm Milk', language: 'en', privacy_mode: true }, sid);
  assert.equal(halfUsed.status, 200);
  assert.equal(halfUsed.json.detected_intent, 'INVENTORY_UPDATE_QTY');
  assert.match(halfUsed.json.spoken_text, /Remaining:\s*2 L/i);

  const addMore = await api('/api/maya/chat', 'POST', { text: 'Add 2 more Farm Milk', language: 'en', privacy_mode: true }, sid);
  assert.equal(addMore.status, 200);
  assert.match(addMore.json.spoken_text, /Total now:\s*4 L/i);

  const decBy = await api('/api/maya/chat', 'POST', { text: 'Decrease Farm Milk by 1', language: 'en', privacy_mode: true }, sid);
  assert.equal(decBy.status, 200);
  assert.match(decBy.json.spoken_text, /Remaining:\s*3 L/i);

  // 3. Pantry-aware & allergen-aware substitute advisor
  await api('/api/maya/chat', 'POST', { text: 'Add 1 kg Curd to pantry', language: 'en', privacy_mode: true }, sid);
  const subRes = await api('/api/maya/chat', 'POST', { text: 'Substitute for buttermilk', language: 'en', privacy_mode: true }, sid);
  assert.equal(subRes.status, 200);
  assert.equal(subRes.json.detected_intent, 'INGREDIENT_SUBSTITUTE');
  assert.equal(subRes.json.rich_card?.type, 'substitute');
  assert.match(subRes.json.spoken_text, /buttermilk/i);

  // 4. Store Price Comparison across recorded stores
  await api('/api/maya/chat', 'POST', { text: 'Record purchase of Amul Milk 68 rupees at DMart', language: 'en', privacy_mode: true }, sid);
  await api('/api/maya/chat', 'POST', { text: 'Record purchase of Amul Milk 62 rupees at Reliance Fresh', language: 'en', privacy_mode: true }, sid);
  const cmpRes = await api('/api/maya/chat', 'POST', { text: 'Compare prices for Amul Milk', language: 'en', privacy_mode: true }, sid);
  assert.equal(cmpRes.status, 200);
  assert.equal(cmpRes.json.detected_intent, 'PRICE_COMPARE');
  assert.equal(cmpRes.json.rich_card?.type, 'store_comparison');
  assert.equal(cmpRes.json.rich_card?.cheapest?.store_name, 'Reliance Fresh');

  // 5. Custom Voice Routines (Save -> List -> Run -> Delete) & 4-clause compound chain
  const saveRoutine = await api(
    '/api/maya/chat',
    'POST',
    { text: 'Save routine morning reset as daily briefing then show cart', language: 'en', privacy_mode: true },
    sid
  );
  assert.equal(saveRoutine.status, 200);
  assert.equal(saveRoutine.json.detected_intent, 'ROUTINE_SAVED');

  const listRoutine = await api('/api/maya/chat', 'POST', { text: 'List routines', language: 'en', privacy_mode: true }, sid);
  assert.equal(listRoutine.status, 200);
  assert.equal(listRoutine.json.detected_intent, 'ROUTINE_LIST');
  assert.match(listRoutine.json.spoken_text, /morning reset/i);

  const runRoutine = await api('/api/maya/chat', 'POST', { text: 'Run routine morning reset', language: 'en', privacy_mode: true }, sid);
  assert.equal(runRoutine.status, 200);
  assert.equal(runRoutine.json.detected_intent, 'ROUTINE_RUN');
  assert.match(runRoutine.json.spoken_text, /morning reset complete/i);

  const delRoutine = await api('/api/maya/chat', 'POST', { text: 'Delete routine morning reset', language: 'en', privacy_mode: true }, sid);
  assert.equal(delRoutine.status, 200);
  assert.equal(delRoutine.json.detected_intent, 'ROUTINE_DELETED');

  // 6. Autonomous goal planning + 4-clause compound command + Privacy gate on /api/maya/live-ticket
  const autoGoal = await api('/api/maya/chat', 'POST', { text: '/plan-goal zero waste rescue', language: 'en', privacy_mode: true }, sid);
  assert.equal(autoGoal.status, 200);
  assert.equal(autoGoal.json.detected_intent, 'AUTONOMOUS_PLAN');
  assert.equal(autoGoal.json.rich_card?.type, 'autonomous_plan');

  const fourChain = await api(
    '/api/maya/chat',
    'POST',
    {
      text: 'Add 1 kg Sugar to pantry, then add Coffee to cart, then set a 3 minute timer for Tea, then scroll down',
      language: 'en',
      privacy_mode: true,
    },
    sid
  );
  assert.equal(fourChain.status, 200);
  assert.equal(fourChain.json.detected_intent, 'COMPOUND_COMMAND');
  assert.ok(fourChain.json.timer && fourChain.json.timer.seconds === 180);
  assert.ok(fourChain.json.ui_actions?.some((a: any) => a.type === 'scroll_down'));

  const privTicket = await api('/api/maya/live-ticket', 'POST', { privacy_mode: true, language: 'en' }, sid);
  assert.equal(privTicket.status, 403);
});
