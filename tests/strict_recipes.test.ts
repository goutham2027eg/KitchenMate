import test from 'node:test';
import assert from 'node:assert/strict';

process.env.KM_SQLITE_IN_MEMORY = '1';
process.env.KM_NO_LISTEN = '1';
const { store, todayDateStr } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { recipeService } = await import('../src/services/recipeService.js');

function add(sessionId: string, name: string, quantity: number, unit: string, days = 4) {
  store.ensureUserSession(sessionId);
  return inventoryService.addItem({sessionId, name, quantity, unit, expiryDate: todayDateStr(days)});
}

test('exact stock, dates, units and session boundaries', () => {
  const id = 'strict-empty';
  assert.deepEqual(recipeService.suggestFromKitchen(id), []);
  add(id,'Rice',100,'g');
  add('other','Water',200,'ml');
  add(id,'Water',199,'ml');
  add(id,'Water',300,'g');
  add(id,'Water',300,'ml',-1);
  add(id,'Coconut water',300,'ml');
  assert.deepEqual(recipeService.suggestFromKitchen(id), []);
  add(id,'Water',0.2,'L');
  const [rice] = recipeService.suggestFromKitchen(id);
  assert.deepEqual(rice.ingredients.map(i => i.name), ['Rice','Water']);
  assert.equal(recipeService.cookSuggestion(id,rice), true);
  assert.equal(recipeService.cookSuggestion(id,rice), false);
});

test('rank, focus, allergies, diet and stale stock', () => {
  const id = 'strict-mix';
  add(id,'Eggs',2,'pcs');
  add(id,'Milk',1,'L');
  const fruit = add(id,'Banana',1,'pc',0);
  const options = recipeService.suggestFromKitchen(id);
  assert.ok(options.length >= 3);
  assert.ok(options[0].ingredients.some(i => i.name === 'Banana'));
  assert.ok(recipeService.suggestFromKitchen(id,fruit.id).every(r => r.ingredients.some(i => i.name === 'Banana')));
  store.ensureUserSession(id).allergies = ['Dairy'];
  store.getOrCreateHealthProfile(id).diet = 'vegetarian';
  assert.deepEqual(recipeService.suggestFromKitchen(id).map(r => r.title), ['Frozen banana cream']);
  assert.equal(recipeService.cookSuggestion(id, options[0]), false);
  inventoryService.consumeItem(id,fruit.id);
  assert.deepEqual(recipeService.suggestFromKitchen(id), []);
});

test('Jain restrictions and unsupported foods', () => {
  const id = 'strict-diet';
  add(id,'Potato',1,'pc');
  add(id,'Tomato sauce',1,'pc');
  store.ensureUserSession(id).diet_mode = 'jain';
  assert.deepEqual(recipeService.suggestFromKitchen(id), []);
});

test('Suggest Recipe API requires an account and returns only its inventory', async () => {
  const { app } = await import('../server.js');
  const { registerSessionRecord, signSessionId } = await import('../src/security/sessionAuth.js');
  const sid = 'user_recipe_test';
  registerSessionRecord({sessionId:sid, kind:'firebase', ownerUid:'recipe_test', ttlMs:60000});
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise(resolve => server.once('listening', resolve));
    const url = 'http://127.0.0.1:' + (server.address() as any).port + '/api/food-rescue/generate';
    const post = (cookie = '') => fetch(url, {method:'POST',headers:{
      'Content-Type':'application/json', Cookie:cookie
    },body:'{}'});
    assert.equal((await post()).status,401);
    const cookie = 'km_session_id=' + signSessionId(sid);
    assert.equal((await post(cookie)).status,422);
    add(sid,'Apple',1,'pcs');
    add(sid,'Banana',1,'pcs');
    const res = await post(cookie);
    assert.equal(res.status,201);
    const data = await res.json();
    assert.equal(data.recipes.length,3);
    assert.ok(data.recipes.every(r => r.ingredients.every(i => ['Apple','Banana'].includes(i.name))));
  } finally {
    server.close();
  }
});
