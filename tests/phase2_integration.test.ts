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
  cookieSid = 'p2_main_session'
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
  return { status: res.status, json, text };
}

test.before(async () => {
  await startTestServer();
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('P2-01. Workflows 1-6: Inventory -> Configurable Expiry -> Use First -> Partial Consume -> Surplus Food Rescue Safety', async () => {
  const sid = 'p2_flow_inventory_rescue';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  // Configure expiry_warning_days to 5 & low_stock_threshold to 1
  const settingsRes = await reqJson('/api/settings', 'POST', { expiry_warning_days: 5, low_stock_threshold: 1 }, sid);
  assert.equal(settingsRes.status, 200);
  assert.equal(settingsRes.json.expiry_warning_days, 5);

  // 1. Add product with expiry date inside configurable 5-day window (day +4) + surplus qty
  const addedMilk = await reqJson(
    '/api/inventory',
    'POST',
    {
      name: 'Farm Milk',
      category: 'Dairy',
      quantity: 4,
      unit: 'L',
      expiry_date: todayDateStr(4),
      purchase_date: todayDateStr(-1),
      cost: 240,
      store_name: 'Aavin',
    },
    sid
  );
  assert.equal(addedMilk.status, 201);
  assert.equal(addedMilk.json.status, 'soon');
  assert.equal(addedMilk.json.days_left, 4);
  assert.equal(addedMilk.json.purchase_price, 240);
  assert.equal(addedMilk.json.total_value, 240);
  const milkId = addedMilk.json.id;

  // Add expired product (must stay separate & never be marked safe for donation)
  const expiredCurd = await reqJson(
    '/api/inventory',
    'POST',
    {
      name: 'Spoiled Curd',
      category: 'Dairy',
      quantity: 1,
      unit: 'pack',
      expiry_date: todayDateStr(-2),
      cost: 40,
    },
    sid
  );
  assert.equal(expiredCurd.status, 201);
  const expiredId = expiredCurd.json.id;

  // 2. Verify expiry tracking & deduplicated alerts
  const alerts = await reqJson('/api/expiry/alerts', 'GET', undefined, sid);
  assert.equal(alerts.status, 200);
  const milkAlerts = alerts.json.filter((a: any) => a.item_id === milkId);
  assert.equal(milkAlerts.length, 1);

  // Search/filter/sort inventory API
  const searchRes = await reqJson('/api/inventory?search=Farm&sort=expiry', 'GET', undefined, sid);
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.json.length, 1);
  assert.equal(searchRes.json[0].name, 'Farm Milk');

  // 3. Verify Use First prioritization separates expired & suggests usage/recipes
  const useFirst = await reqJson('/api/use-first', 'GET', undefined, sid);
  assert.equal(useFirst.status, 200);
  assert.ok(useFirst.json.urgent.some((i: any) => i.id === milkId && i.recommended_usage));
  assert.ok(useFirst.json.expired.some((i: any) => i.id === expiredId && i.is_safe_to_use === false));
  assert.ok(!useFirst.json.urgent.some((i: any) => i.id === expiredId));

  // 4. Consume partial quantity (1 L of 4 L) -> quantity becomes 3 L, item remains active
  const partialConsume = await reqJson(`/api/inventory/${milkId}/consume`, 'POST', { quantity: 1 }, sid);
  assert.equal(partialConsume.status, 200);
  assert.equal(partialConsume.json.fully_consumed, false);
  assert.equal(partialConsume.json.remaining_quantity, 3);

  const afterPartial = await reqJson('/api/inventory?search=Farm', 'GET', undefined, sid);
  assert.equal(afterPartial.json[0].quantity, 3);

  // 5. Identify surplus food suitable for rescue & ensure expired food is excluded
  const surplus = await reqJson('/api/food-rescue/surplus', 'GET', undefined, sid);
  assert.equal(surplus.status, 200);
  assert.ok(surplus.json.suitable_items.some((s: any) => s.id === milkId && s.safe_for_donation === true));
  assert.ok(!surplus.json.suitable_items.some((s: any) => s.id === expiredId));
  assert.ok(surplus.json.excluded_unsafe.some((e: any) => e.id === expiredId && e.safe_for_donation === false));

  // Attempting to rescue expired food MUST fail with 400 Safety Block
  const blockedRescue = await reqJson('/api/food-rescue/rescue', 'POST', { item_id: expiredId, rescue_type: 'donated' }, sid);
  assert.equal(blockedRescue.status, 400);
  assert.match(blockedRescue.json.error, /Safety Block/i);

  // 6. Complete partial Food Rescue (2 L donated -> 1 L remains, which triggers low-stock flag!)
  const rescueRes = await reqJson('/api/food-rescue/rescue', 'POST', { item_id: milkId, quantity: 2, rescue_type: 'donated' }, sid);
  assert.equal(rescueRes.status, 200);
  assert.equal(rescueRes.json.success, true);
  assert.equal(rescueRes.json.remaining_quantity, 1);

  const afterRescue = await reqJson('/api/inventory?low_stock=true', 'GET', undefined, sid);
  assert.ok(afterRescue.json.some((i: any) => i.id === milkId && i.is_low_stock === true));
});

test('P2-02. Workflows 7-9: Smart Shopping List Deduplication + Explicit Purchase Checkout + Smart Recipes', async () => {
  const sid = 'p2_flow_shopping_recipes';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  // Add Tomato (expiring soon) & expired Butter (must NOT match recipes)
  inventoryService.addItem({
    sessionId: sid,
    name: 'Tomato',
    category: 'Produce',
    quantity: 1,
    unit: 'kg',
    expiryDate: todayDateStr(1),
    cost: 40,
  });
  inventoryService.addItem({
    sessionId: sid,
    name: 'Spoiled Yogurt',
    category: 'Dairy',
    quantity: 1,
    unit: 'pack',
    expiryDate: todayDateStr(-3),
  });

  // 7. Add low-stock product + verify duplicate prevention
  const cart1 = await reqJson('/api/cart', 'POST', { name: 'Coffee Powder', quantity: 1, unit: 'pack', price: 150, force: true }, sid);
  assert.equal(cart1.status, 201);
  const cartDup = await reqJson('/api/cart', 'POST', { name: 'Coffee Powder', quantity: 2, unit: 'pack', price: 150, force: true }, sid);
  assert.equal(cartDup.status, 201);

  const cartList = await reqJson('/api/cart', 'GET', undefined, sid);
  assert.equal(cartList.status, 200);
  const coffeeRows = cartList.json.items.filter((i: any) => i.name.toLowerCase().includes('coffee'));
  assert.equal(coffeeRows.length, 1, 'Duplicate cart rows must be merged');
  assert.equal(coffeeRows[0].quantity, 3);
  assert.equal(cartList.json.budget.total_cost, 450);

  // Verify toggling purchased does NOT mutate inventory before explicit checkout-to-pantry
  await reqJson(`/api/cart/${coffeeRows[0].id}/toggle`, 'POST', {}, sid);
  assert.ok(!inventoryService.getInventory(sid).some((i) => i.name === 'Coffee Powder'));

  // 8. Purchase/Checkout action updates inventory accurately
  const checkout = await reqJson('/api/cart/checkout-to-pantry', 'POST', { item_ids: [coffeeRows[0].id] }, sid);
  assert.equal(checkout.status, 201);
  const coffeeInv = inventoryService.getInventory(sid).find((i) => i.name === 'Coffee Powder');
  assert.ok(coffeeInv);
  assert.equal(coffeeInv.quantity, 3);
  assert.equal(coffeeInv.cost, 450);

  // 9. Generate/match recipes from actual non-expired inventory
  const recipes = await reqJson('/api/food-rescue', 'GET', undefined, sid);
  assert.equal(recipes.status, 200);
  assert.ok(Array.isArray(recipes.json) && recipes.json.length > 0);
  // Recipes using soon-expiring Tomato should rank above unmatched recipes and never treat Spoiled Yogurt as available
  assert.ok(recipes.json.every((r: any) => !(r.available_items || []).some((a: string) => a.toLowerCase().includes('spoiled yogurt'))));
  assert.ok(recipes.json[0].uses_expiring_items.length > 0 || recipes.json[0].match_percentage >= recipes.json[recipes.json.length - 1].match_percentage);
  assert.ok('available_items' in recipes.json[0] && 'missing_items' in recipes.json[0]);
});

test('P2-03. Workflows 10-12: Unified Maya AI + Authorization Isolation + SQLite Restart Persistence', async () => {
  const sidA = 'p2_maya_user_a';
  const sidB = 'p2_maya_user_b';
  store.resetSession(sidA);
  store.resetSession(sidB);
  store.ensureUserSession(sidA);
  store.ensureUserSession(sidB);

  inventoryService.addItem({
    sessionId: sidA,
    name: 'A2 Cow Milk',
    category: 'Dairy',
    quantity: 3,
    unit: 'L',
    expiryDate: todayDateStr(1),
    cost: 210,
  });
  inventoryService.addItem({
    sessionId: sidB,
    name: 'Secret Almond Milk B',
    category: 'Dairy',
    quantity: 2,
    unit: 'L',
    expiryDate: todayDateStr(2),
  });

  // 10. Ask Maya for inventory, expiring soon, use first, food suitable for rescue, what to buy
  const qInv = await reqJson('/api/maya/chat', 'POST', { text: 'What products are in my inventory?', privacy_mode: true }, sidA);
  assert.equal(qInv.status, 200);
  assert.match(qInv.json.display_text, /A2 Cow Milk/i);
  assert.ok(!qInv.json.display_text.includes('Secret Almond Milk B'));

  const qExp = await reqJson('/api/maya/chat', 'POST', { text: 'Which products expire soon?', privacy_mode: true }, sidA);
  assert.equal(qExp.status, 200);
  assert.match(qExp.json.display_text, /A2 Cow Milk/i);

  const qUf = await reqJson('/api/maya/chat', 'POST', { text: 'What should I use first?', privacy_mode: true }, sidA);
  assert.equal(qUf.status, 200);
  assert.match(qUf.json.display_text, /A2 Cow Milk/i);

  const qRescue = await reqJson('/api/maya/chat', 'POST', { text: 'Show food suitable for rescue.', privacy_mode: true }, sidA);
  assert.equal(qRescue.status, 200);
  assert.match(qRescue.json.display_text, /A2 Cow Milk/i);

  const qCook = await reqJson('/api/maya/chat', 'POST', { text: 'What can I cook with available ingredients?', privacy_mode: true }, sidA);
  assert.equal(qCook.status, 200);
  assert.ok(qCook.json.display_text.length > 10);

  // Make milk low stock via update action & verify "What products should I buy?"
  const qUpdDirect = await reqJson('/api/maya/chat', 'POST', { text: 'Update A2 Cow Milk quantity to 1 L', privacy_mode: true }, sidA);
  assert.equal(qUpdDirect.status, 200);
  assert.match(qUpdDirect.json.display_text, /1 L/i);

  const qBuy = await reqJson('/api/maya/chat', 'POST', { text: 'What products should I buy?', privacy_mode: true }, sidA);
  assert.equal(qBuy.status, 200);
  assert.match(qBuy.json.display_text, /A2 Cow Milk/i);

  // 11. Ambiguous commands ask clarification instead of fabricating or adding placeholder junk
  const ambigUpdate = await reqJson('/api/maya/chat', 'POST', { text: 'Update product quantity.', privacy_mode: true }, sidA);
  assert.equal(ambigUpdate.status, 200);
  assert.match(ambigUpdate.json.display_text, /Which product quantity/i);

  const ambigCart = await reqJson('/api/maya/chat', 'POST', { text: 'Add ingredients to my shopping list.', privacy_mode: true }, sidA);
  assert.equal(ambigCart.status, 200);
  assert.match(ambigCart.json.display_text, /Which ingredients/i);

  // Ambiguous add to inventory asks product name instead of adding literal "a product to my inventory"
  const ambigAdd = await reqJson('/api/maya/chat', 'POST', { text: 'Add a product to my inventory.', privacy_mode: true }, sidA);
  assert.equal(ambigAdd.status, 200);
  assert.match(ambigAdd.json.display_text, /Which product/i);
  const badItems = inventoryService.getInventory(sidA).filter((i) => i.name.toLowerCase().includes('inventory'));
  assert.equal(badItems.length, 0);

  // 12. Unauthorized user B cannot modify or view user A's item by ID
  const userAMilkId = inventoryService.getInventory(sidA).find((i) => i.name === 'A2 Cow Milk')!.id;
  const unauthDel = await reqJson(`/api/inventory/${userAMilkId}`, 'DELETE', undefined, sidB);
  assert.equal(unauthDel.status, 404);
  const unauthConsume = await reqJson(`/api/inventory/${userAMilkId}/consume`, 'POST', { quantity: 1 }, sidB);
  assert.equal(unauthConsume.status, 404);
  const unauthRescue = await reqJson('/api/food-rescue/rescue', 'POST', { item_id: userAMilkId }, sidB);
  assert.equal(unauthRescue.status, 404);
  assert.ok(inventoryService.getInventory(sidA).some((i) => i.id === userAMilkId && i.quantity === 1));

  // SQLite restart recovery verification
  store.persistSessionToDb(sidA);
  store.clearMemoryOnly(sidA);
  assert.equal(inventoryService.getInventory(sidA).length, 0);
  const restored = await reqJson('/api/inventory', 'GET', undefined, sidA);
  assert.equal(restored.status, 200);
  assert.ok(restored.json.some((i: any) => i.name === 'A2 Cow Milk' && i.quantity === 1));
});
