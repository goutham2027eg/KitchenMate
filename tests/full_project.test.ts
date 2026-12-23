import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.KM_NO_LISTEN = '1';

const { app } = await import('../server.js');
const { store, todayDateStr } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');

let server: http.Server;
let baseUrl = '';

async function startTestServer() {
  return new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

async function reqJson(
  route: string,
  method = 'GET',
  body?: any,
  cookieSid = 'qa_full_main'
) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Cookie: `km_session_id=${cookieSid}`,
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

async function reqText(route: string, cookieSid = 'qa_full_main') {
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'GET',
    headers: { Cookie: `km_session_id=${cookieSid}` },
  });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}

test.before(async () => {
  await startTestServer();
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('QA-01. Healthcheck, favicon & all 9 HTML pages render cleanly without template errors', async () => {
  const health = await reqJson('/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.status, 'ok');

  const fav = await reqText('/favicon.ico');
  assert.equal(fav.status, 200);
  assert.match(fav.headers.get('content-type') || '', /image\/svg\+xml/);

  const pages = [
    '/',
    '/kitchen',
    '/use-first',
    '/food-rescue',
    '/meal-planner',
    '/cart',
    '/price-intelligence',
    '/insights',
    '/settings',
  ];

  for (const page of pages) {
    const r = await reqText(page);
    assert.equal(r.status, 200, `Expected 200 for ${page}`);
    assert.ok(r.text.includes('<!DOCTYPE html>') || r.text.includes('<html'), `HTML root missing on ${page}`);
    assert.ok(!r.text.includes('Template render error'), `Nunjucks render error on ${page}`);
    assert.ok(!r.text.includes('/static/js/maya.js'), `maya.js should not be included on ${page}`);
    assert.ok(!r.text.includes('/static/js/maya_wakeword.js'), `maya_wakeword.js should not be included on ${page}`);
    assert.ok(!r.text.includes('/static/css/maya.css'), `maya.css should not be included on ${page}`);
  }
});

test('QA-02. Inventory CRUD, validation guards, consume/discard, waste stats, alerts & sidebar', async () => {
  const sid = 'qa_inventory_suite';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  // Validation guards
  const badEmpty = await reqJson('/api/inventory', 'POST', { name: '  ' }, sid);
  assert.equal(badEmpty.status, 400);

  const badQty = await reqJson('/api/inventory', 'POST', { name: 'Milk', quantity: -2 }, sid);
  assert.equal(badQty.status, 400);

  const badCost = await reqJson('/api/inventory', 'POST', { name: 'Milk', quantity: 1, cost: -10 }, sid);
  assert.equal(badCost.status, 400);

  const badDate = await reqJson('/api/inventory', 'POST', { name: 'Milk', quantity: 1, expiry_date: '2026/12/99' }, sid);
  assert.equal(badDate.status, 400);

  // Valid create, read, update
  const created = await reqJson(
    '/api/inventory',
    'POST',
    {
      name: 'QA Organic Milk',
      category: 'Dairy',
      quantity: 2,
      unit: 'L',
      expiry_date: todayDateStr(1),
      cost: 120,
      store_name: 'Reliance Fresh',
    },
    sid
  );
  assert.equal(created.status, 201);
  assert.equal(created.json.name, 'QA Organic Milk');
  const itemId = created.json.id;

  const updated = await reqJson(`/api/inventory/${itemId}`, 'PUT', { quantity: 3, cost: 180 }, sid);
  assert.equal(updated.status, 200);
  assert.equal(updated.json.quantity, 3);
  assert.equal(updated.json.cost, 180);

  const list = await reqJson('/api/inventory', 'GET', undefined, sid);
  assert.equal(list.status, 200);
  assert.ok(list.json.some((i: any) => i.id === itemId));

  // Add a second item to discard + a third to delete
  const stale = await reqJson(
    '/api/inventory',
    'POST',
    { name: 'QA Old Yogurt', category: 'Dairy', quantity: 1, unit: 'pack', expiry_date: todayDateStr(-1), cost: 50 },
    sid
  );
  const tempDel = await reqJson(
    '/api/inventory',
    'POST',
    { name: 'QA Delete Item', category: 'General', quantity: 1, unit: 'pcs' },
    sid
  );

  const consumeRes = await reqJson(`/api/inventory/${itemId}/consume`, 'POST', {}, sid);
  assert.equal(consumeRes.status, 200);
  assert.equal(consumeRes.json.success, true);

  const discardRes = await reqJson(`/api/inventory/${stale.json.id}/discard`, 'POST', { reason: 'expired', cost: 50 }, sid);
  assert.equal(discardRes.status, 200);

  const delRes = await reqJson(`/api/inventory/${tempDel.json.id}`, 'DELETE', undefined, sid);
  assert.equal(delRes.status, 200);

  const missingDel = await reqJson('/api/inventory/9999999', 'DELETE', undefined, sid);
  assert.equal(missingDel.status, 404);

  const stats = await reqJson('/api/stats', 'GET', undefined, sid);
  assert.equal(stats.status, 200);
  assert.ok(stats.json.consumed_count >= 1 || stats.json.total_items >= 0);

  const waste = await reqJson('/api/stats/waste', 'GET', undefined, sid);
  assert.equal(waste.status, 200);
  assert.ok(Array.isArray(waste.json.recent_waste) && waste.json.recent_waste.some((w: any) => w.item_name === 'QA Old Yogurt'));

  const useFirst = await reqJson('/api/use-first', 'GET', undefined, sid);
  assert.equal(useFirst.status, 200);
  assert.ok('urgent' in useFirst.json && 'expired' in useFirst.json);

  const alerts = await reqJson('/api/expiry/alerts', 'GET', undefined, sid);
  assert.equal(alerts.status, 200);

  const cats = await reqJson('/api/categories/counts', 'GET', undefined, sid);
  assert.equal(cats.status, 200);

  const sidebar = await reqJson('/api/kitchen/sidebar-data', 'GET', undefined, sid);
  assert.equal(sidebar.status, 200);
});

test('QA-03. Food Rescue recipes & 7-Day Meal Planner APIs', async () => {
  const sid = 'qa_recipes_mealplan';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  // Empty pantry rescue generation returns 422 (strict inventory-verified recipes)
  const emptyGen = await reqJson('/api/food-rescue/generate', 'POST', {}, sid);
  assert.equal(emptyGen.status, 422);

  // Add pantry ingredients
  const tom = inventoryService.addItem({
    sessionId: sid,
    name: 'Tomato',
    category: 'Produce',
    quantity: 3,
    unit: 'pcs',
    expiryDate: todayDateStr(1),
  });
  inventoryService.addItem({
    sessionId: sid,
    name: 'Onion',
    category: 'Produce',
    quantity: 2,
    unit: 'pcs',
    expiryDate: todayDateStr(2),
  });

  const rescueList = await reqJson('/api/food-rescue', 'GET', undefined, sid);
  assert.equal(rescueList.status, 200);
  assert.ok(Array.isArray(rescueList.json) && rescueList.json.length > 0);
  const firstRecipeId = rescueList.json[0].id;

  const rescueGen = await reqJson('/api/food-rescue/generate', 'POST', { item_id: tom.id }, sid);
  assert.equal(rescueGen.status, 201);
  assert.ok(rescueGen.json.recipe?.title);

  const addMissing = await reqJson(`/api/recipes/${firstRecipeId}/add-missing-to-cart`, 'POST', {}, sid);
  assert.equal(addMissing.status, 200);
  assert.equal(addMissing.json.success, true);

  const markCooked = await reqJson(`/api/recipes/${firstRecipeId}/mark-cooked`, 'POST', {}, sid);
  assert.equal(markCooked.status, 200);
  assert.equal(markCooked.json.success, true);

  const badRecipe = await reqJson('/api/recipes/999999/mark-cooked', 'POST', {}, sid);
  assert.equal(badRecipe.status, 404);

  // Meal planner
  const mpGet = await reqJson('/api/meal-planner', 'GET', undefined, sid);
  assert.equal(mpGet.status, 200);
  assert.equal(mpGet.json.days.length, 7);

  const mpGen = await reqJson('/api/meal-planner/generate', 'POST', { focus: 'high_protein', max_prep_minutes: 25 }, sid);
  assert.equal(mpGen.status, 201);
  assert.equal(mpGen.json.plan.days.length, 7);

  const badSlot = await reqJson('/api/meal-planner/slot', 'PATCH', { day_index: 0, meal_type: 'brunch' }, sid);
  assert.equal(badSlot.status, 400);

  const okSlot = await reqJson('/api/meal-planner/slot', 'PATCH', {
    day_index: 0,
    meal_type: 'lunch',
    title: 'QA Millet Khichdi',
    cooked: true,
  }, sid);
  assert.equal(okSlot.status, 200);

  const syncCart = await reqJson('/api/meal-planner/sync-cart', 'POST', {}, sid);
  assert.equal(syncCart.status, 200);
  assert.equal(syncCart.json.success, true);
});

test('QA-04. Smart Cart lifecycle, pantry awareness warning, clear/undo, auto-replenish & checkout', async () => {
  const sid = 'qa_cart_suite';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  inventoryService.addItem({ sessionId: sid, name: 'Basmati Rice', category: 'Grains', quantity: 2, unit: 'kg', expiryDate: todayDateStr(10) });
  inventoryService.addItem({ sessionId: sid, name: 'Urgent Paneer', category: 'Dairy', quantity: 1, unit: 'pack', expiryDate: todayDateStr(0) });

  // Validation
  const badCart = await reqJson('/api/cart', 'POST', { name: '' }, sid);
  assert.equal(badCart.status, 400);

  const badPrice = await reqJson('/api/cart', 'POST', { name: 'Honey', price: -50 }, sid);
  assert.equal(badPrice.status, 400);

  // Pantry awareness triggers soft warning without force
  const warnRes = await reqJson('/api/cart', 'POST', { name: 'Basmati Rice', quantity: 1, unit: 'kg' }, sid);
  assert.equal(warnRes.status, 200);
  assert.equal(warnRes.json.pantry_warning, true);

  // Force add item to cart
  const addRes = await reqJson('/api/cart', 'POST', { name: 'Basmati Rice', quantity: 2, unit: 'kg', price: 240, force: true }, sid);
  assert.equal(addRes.status, 201);
  const cartItemId = addRes.json.item.id;

  // Toggle, update, check-pantry, settings, auto-replenish, quick-add
  const tog = await reqJson(`/api/cart/${cartItemId}/toggle`, 'POST', {}, sid);
  assert.equal(tog.status, 200);

  const upd = await reqJson(`/api/cart/${cartItemId}`, 'PUT', { quantity: 3, price: 360, is_checked: 0 }, sid);
  assert.equal(upd.status, 200);

  const chkPantry = await reqJson('/api/cart/check-pantry', 'POST', { name: 'Basmati Rice' }, sid);
  assert.equal(chkPantry.status, 200);
  assert.equal(chkPantry.json.has_usable_stock, true);

  const settingsPut = await reqJson('/api/cart/settings', 'PUT', { budget_limit: 2500, threshold_days: 3 }, sid);
  assert.equal(settingsPut.status, 200);
  assert.equal(settingsPut.json.settings.budget_limit, 2500);

  const autoRep = await reqJson('/api/cart/run-auto-replenish', 'POST', {}, sid);
  assert.equal(autoRep.status, 200);

  const badQuick = await reqJson('/api/cart/quick-add', 'POST', { name: 'Olive Oil', quantity: -3 }, sid);
  assert.equal(badQuick.status, 400);

  const quick = await reqJson('/api/cart/quick-add', 'POST', { name: 'Olive Oil', quantity: 1, unit: 'bottle' }, sid);
  assert.equal(quick.status, 200);

  const cntBefore = await reqJson('/api/cart/count', 'GET', undefined, sid);
  assert.ok(cntBefore.json.count >= 2);

  // Clear + Undo
  const clr = await reqJson('/api/cart/clear', 'POST', {}, sid);
  assert.equal(clr.status, 200);
  assert.equal(clr.json.can_undo, true);

  const undo = await reqJson('/api/cart/undo', 'POST', {}, sid);
  assert.equal(undo.status, 200);

  // Empty undo stack returns 400
  const undo2 = await reqJson('/api/cart/undo', 'POST', {}, sid);
  assert.equal(undo2.status, 400);

  // Checkout to pantry
  const co = await reqJson('/api/cart/checkout-to-pantry', 'POST', {}, sid);
  assert.equal(co.status, 201);
  assert.ok(co.json.moved_count >= 1);
  assert.ok(inventoryService.getInventory(sid).some((i) => i.name === 'Olive Oil'));

  // Delete non-existent returns 404
  const del404 = await reqJson('/api/cart/999999', 'DELETE', undefined, sid);
  assert.equal(del404.status, 404);
});

test('QA-05. Price Intelligence, Insights, Coach & Global Search APIs', async () => {
  const sid = 'qa_price_insights';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  inventoryService.addItem({ sessionId: sid, name: 'Ghee', category: 'Dairy', quantity: 1, unit: 'L', cost: 650, expiryDate: todayDateStr(15) });

  const badHist = await reqJson('/api/price-intelligence/history', 'GET', undefined, sid);
  assert.equal(badHist.status, 400);

  const badPurchase = await reqJson('/api/price-intelligence/purchases', 'POST', { product_name: 'Ghee', purchase_price: -5 }, sid);
  assert.equal(badPurchase.status, 400);

  const addPur = await reqJson(
    '/api/price-intelligence/purchases',
    'POST',
    { product_name: 'Ghee', quantity: 1, unit: 'L', purchase_price: 620, store_name: 'D-Mart', category: 'Dairy' },
    sid
  );
  assert.equal(addPur.status, 201);
  const pid = addPur.json.purchase.id;

  const hist = await reqJson('/api/price-intelligence/history?product=Ghee', 'GET', undefined, sid);
  assert.equal(hist.status, 200);

  const summary = await reqJson('/api/price-intelligence/summary', 'GET', undefined, sid);
  assert.equal(summary.status, 200);

  const val = await reqJson('/api/price-intelligence/pantry-value', 'GET', undefined, sid);
  assert.equal(val.status, 200);

  const spend = await reqJson('/api/price-intelligence/spending', 'GET', undefined, sid);
  assert.equal(spend.status, 200);

  const bench = await reqJson('/api/price-intelligence/benchmark/Ghee?quantity=1&unit=L', 'GET', undefined, sid);
  assert.equal(bench.status, 200);

  const delPur = await reqJson(`/api/price-intelligence/purchases/${pid}`, 'DELETE', undefined, sid);
  assert.equal(delPur.status, 200);

  const insights = await reqJson('/api/insights/data', 'GET', undefined, sid);
  assert.equal(insights.status, 200);
  assert.ok('kpis' in insights.json);

  const coach = await reqJson('/api/insights/coach', 'GET', undefined, sid);
  assert.equal(coach.status, 200);

  const search = await reqJson('/api/search?q=Ghee', 'GET', undefined, sid);
  assert.equal(search.status, 200);
  assert.ok(search.json.pantry.some((p: any) => p.name === 'Ghee'));

  const badGround = await reqJson('/api/search/grounded', 'POST', { query: '  ' }, sid);
  assert.equal(badGround.status, 400);
});

test('QA-06. Product Lookup, Health Profile & Scanner APIs', async () => {
  const sid = 'qa_lookup_scan';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  const suggestEmpty = await reqJson('/api/products/suggest?q=', 'GET', undefined, sid);
  assert.equal(suggestEmpty.status, 200);

  const suggest = await reqJson('/api/products/suggest?q=com', 'GET', undefined, sid);
  assert.equal(suggest.status, 200);
  assert.ok(Array.isArray(suggest.json.combined) && suggest.json.combined.length > 0);

  const badLookup = await reqJson('/api/products/lookup', 'POST', { product_name: '' }, sid);
  assert.equal(badLookup.status, 400);

  const lookup = await reqJson('/api/products/lookup', 'POST', { product_name: 'Complan' }, sid);
  assert.equal(lookup.status, 200);
  assert.ok(lookup.json.nutrition);

  const saveProd = await reqJson('/api/products/save', 'POST', { product_name: 'QA Complan', category: 'Beverages', quantity: 1, unit: 'pack', cost: 299 }, sid);
  assert.equal(saveProd.status, 201);

  const hpPost = await reqJson('/api/health-profile', 'POST', { allergies: ['peanut'], conditions: ['diabetes'], diet: 'vegetarian' }, sid);
  assert.equal(hpPost.status, 200);
  assert.equal(hpPost.json.diet, 'vegetarian');

  const hpAllergy = await reqJson('/api/health-profile/allergy', 'POST', { raw: 'Soy' }, sid);
  assert.equal(hpAllergy.status, 200);
  assert.ok(hpAllergy.json.profile.allergies.includes('soy'));

  const pkgMissing = await reqJson('/api/scan/package', 'POST', {}, sid);
  assert.equal(pkgMissing.status, 400);

  const billMissing = await reqJson('/api/scan/bill', 'POST', {}, sid);
  assert.equal(billMissing.status, 400);

  const billConfirm = await reqJson(
    '/api/scan/bill/confirm',
    'POST',
    {
      store_name: 'Nilgiris',
      items: [{ name: 'QA Bill Oats', quantity: 2, unit: 'pack', price: 180, category: 'Grains' }],
    },
    sid
  );
  assert.equal(billConfirm.status, 201);
  assert.equal(billConfirm.json.added_count, 1);

  const ingAnalyze = await reqJson(
    '/api/scan/analyze-ingredients',
    'POST',
    { product_name: 'Peanut Chikki', ingredients_text: 'Roasted Peanuts, Jaggery, Liquid Glucose' },
    sid
  );
  assert.equal(ingAnalyze.status, 200);

  const wrongReport = await reqJson('/api/scan/report-wrong-data', 'POST', { product_name: 'Test Item', correction: 'Wrong sugar value' }, sid);
  assert.equal(wrongReport.status, 200);

  const scanHist = await reqJson('/api/scan/history', 'GET', undefined, sid);
  assert.equal(scanHist.status, 200);
});

test('QA-07. Auth Session, Cloud Hydrate, Settings Backup/Restore & Cross-Session Isolation', async () => {
  const sidA = 'qa_session_a';
  const sidB = 'qa_session_b';
  store.resetSession(sidA);
  store.resetSession(sidB);

  // Raw unsigned UID without verified Firebase ID token MUST be rejected (401)
  const badUid = await reqJson('/api/auth/session', 'POST', { uid: 'qa_firebase_user_01' }, sidA);
  assert.equal(badUid.status, 401);

  const logout = await reqJson('/api/auth/logout', 'POST', {}, sidA);
  assert.equal(logout.status, 200);
  assert.ok(String(logout.json.sessionId || '').startsWith('guest_'));

  // Cloud hydrate (including legacyId sequence collision protection)
  const hyd = await reqJson(
    '/api/cloud/hydrate',
    'POST',
    {
      profile: { theme: 'dark', language: 'ta', dailyCalorieTarget: 2300 },
      pantryItems: [{ legacyId: 900, name: 'Hydrated Rice', category: 'Grains', quantity: 5, unit: 'kg' }],
    },
    sidA
  );
  assert.equal(hyd.status, 200);
  assert.equal(hyd.json.hydrated.pantry, 1);

  const postHyd = await reqJson('/api/inventory', 'POST', { name: 'Post Hydrate Honey', quantity: 1, unit: 'bottle' }, sidA);
  assert.equal(postHyd.status, 201);
  assert.ok(postHyd.json.id > 900);

  // Settings update + export + reset + import round-trip (requires explicit confirm: true)
  const setPost = await reqJson(
    '/api/settings',
    'POST',
    { theme: 'dark', language: 'en', daily_calorie_target: 2150, daily_protein_target: 80, allergies: ['sesame'] },
    sidA
  );
  assert.equal(setPost.status, 200);
  assert.equal(setPost.json.daily_calorie_target, 2150);

  const exported = await reqJson('/api/settings/export', 'GET', undefined, sidA);
  assert.equal(exported.status, 200);
  assert.ok(exported.json.kitchen_inventory.some((i: any) => i.name === 'Hydrated Rice'));

  // Session B isolation check: Session B must not be able to mutate Session A's inventory item
  const itemInA = exported.json.kitchen_inventory[0];
  const crossDelete = await reqJson(`/api/inventory/${itemInA.id}`, 'DELETE', undefined, sidB);
  assert.equal(crossDelete.status, 404);

  const resetRes = await reqJson('/api/settings/reset', 'POST', {}, sidA);
  assert.equal(resetRes.status, 200);

  const badImport = await reqJson('/api/settings/import', 'POST', 'not-an-object', sidA);
  assert.equal(badImport.status, 400);

  const importRes = await reqJson('/api/settings/import', 'POST', { ...exported.json, confirm: true }, sidA);
  assert.equal(importRes.status, 200);
  assert.ok(importRes.json.restored_inventory >= 1);
});

test('QA-08. Real-time SSE (/api/events) connection headers and initial connected frame', async () => {
  const sid = 'qa_sse_stream';
  const res = await fetch(`${baseUrl}/api/events`, {
    headers: { Cookie: `km_session_id=${sid}` },
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);

  const reader = res.body!.getReader();
  const chunk = await reader.read();
  const decoded = new TextDecoder().decode(chunk.value || new Uint8Array());
  assert.ok(decoded.includes('event: connected'), `Expected connected SSE event, got: ${decoded}`);
  await reader.cancel();
});
