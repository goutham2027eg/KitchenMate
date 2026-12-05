import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

process.env.KM_NO_LISTEN = '1';

const { app } = await import('../server.js');
const { store, todayDateStr } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { sqliteClient } = await import('../src/db/sqliteClient.js');
const { autonomousPlanner, validateAutonomousPlan } = await import('../src/ai/planner/autonomousPlanner.js');
const { memoryService } = await import('../src/ai/memory/memoryService.js');
const { proactiveEngine } = await import('../src/ai/proactive/proactiveEngine.js');
const { mayaContextService } = await import('../src/services/mayaService.js');
const { runRegisteredCommand } = await import('../src/services/mayaCommandRegistry.js');
const { aiProviderManager } = await import('../src/ai/providers/providerManager.js');
const { signSessionId } = await import('../src/security/sessionAuth.js');

let server: http.Server;
let baseUrl = '';

async function reqJson(
  route: string,
  method = 'GET',
  body?: any,
  sid = 'maya4_test_main',
  extraHeaders: Record<string, string> = {}
) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Cookie: `km_session_id=${signSessionId(sid)}`,
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, headers: res.headers };
}

function makeDummyCmdCtx(sessionId: string, overrides: Record<string, any> = {}) {
  return {
    sessionId,
    userRole: 'member' as const,
    lang: 'en',
    pageContext: '/kitchen',
    artifacts: {
      actionsExecuted: [],
      selectedActionIds: [],
      richCard: null,
      navigateTo: null,
      uiActions: [],
      timer: null,
      refreshUi: false,
      requiresConfirmation: false,
      pendingPrompt: null,
      suggestions: [],
    },
    setLastEntities: () => {},
    setLastListItems: () => {},
    setLastRecipe: () => {},
    setPendingAction: () => {},
    ...overrides,
  };
}

test.before(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  aiProviderManager.setTestHooks({});
  aiProviderManager.resetCircuits();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('M4-01. Autonomous Goal Planning ("Manage my kitchen for this week") + Approval Gate + Verification + Plan Validator', async () => {
  const sid = 'm4_plan_flow';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  inventoryService.addItem({
    sessionId: sid,
    name: 'Tomato',
    quantity: 1,
    unit: 'kg',
    category: 'Produce',
    expiry_date: todayDateStr(1),
    cost: 60,
  });
  inventoryService.addItem({
    sessionId: sid,
    name: 'Milk',
    quantity: 1,
    unit: 'L',
    category: 'Dairy',
    expiry_date: todayDateStr(2),
    cost: 70,
  });

  // Trigger via unified chat/voice endpoint
  const chatRes = await reqJson('/api/maya/chat', 'POST', {
    text: 'Manage my kitchen for this week',
    language: 'en',
    privacy_mode: true,
  }, sid);

  assert.equal(chatRes.status, 200);
  assert.equal(chatRes.json.detected_intent, 'AUTONOMOUS_GOAL_PLAN');
  assert.ok(chatRes.json.plan?.id, 'Must return created autonomous plan');
  const plan = chatRes.json.plan;
  assert.ok(plan.steps.length >= 6, 'Weekly kitchen management decomposes into multi-step dependency plan');

  // If waiting for approval on Smart Cart writes, confirm via chat ("yes") and verify completion
  if (plan.state === 'WAITING_FOR_CONFIRMATION') {
    assert.equal(chatRes.json.requires_confirmation, true);
    const confirmChat = await reqJson('/api/maya/chat', 'POST', {
      text: 'Yes',
      language: 'en',
      privacy_mode: true,
    }, sid);
    assert.equal(confirmChat.status, 200);
    assert.equal(confirmChat.json.plan?.state, 'COMPLETED');
    assert.equal(confirmChat.json.plan?.progress_pct, 100);
    assert.ok(confirmChat.json.plan?.verification_summary);
  } else {
    assert.equal(plan.state, 'COMPLETED');
  }

  // Task outcome recorded in bounded task memory
  const tasksRes = await reqJson('/api/ai/memory/tasks', 'GET', undefined, sid);
  assert.equal(tasksRes.status, 200);
  assert.ok(Array.isArray(tasksRes.json.tasks) && tasksRes.json.tasks.length >= 1);

  // Plan validator rejects unregistered commands, sensitive auto-scheduling, and over-budget plans
  const badCmdCheck = validateAutonomousPlan({
    budget: { maxSteps: 1, maxDurationMs: 5000, maxWrites: 1, stepsExecuted: 0, writesExecuted: 0, elapsedMs: 0 },
    steps: [
      {
        id: 'a',
        title: 'Bad Unknown',
        commandId: 'drop_all_tables',
        args: {},
        dependsOn: [],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'b',
        title: 'Sensitive Auto',
        commandId: 'confirm_reset_kitchen_data',
        args: {},
        dependsOn: [],
        priority: 'high',
        permission: 'sensitive',
        status: 'pending',
      },
    ],
  });
  assert.equal(badCmdCheck.valid, false);
  assert.ok(badCmdCheck.errors.some((e) => e.includes('Unsupported')));
  assert.ok(badCmdCheck.errors.some((e) => e.includes('Sensitive')));
  assert.ok(badCmdCheck.errors.some((e) => e.includes('exceeding budget')));

  // Plan validator also detects cyclic dependency graphs
  const cycleCheck = validateAutonomousPlan({
    budget: { maxSteps: 5, maxDurationMs: 10000, maxWrites: 1, stepsExecuted: 0, writesExecuted: 0, elapsedMs: 0 },
    steps: [
      {
        id: 'step_1',
        title: 'Step 1',
        commandId: 'get_pantry_inventory',
        args: {},
        dependsOn: ['step_2'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'step_2',
        title: 'Step 2',
        commandId: 'get_smart_cart',
        args: {},
        dependsOn: ['step_1'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
    ],
  });
  assert.equal(cycleCheck.valid, false);
  assert.ok(cycleCheck.errors.some((e) => e.includes('Cyclic')));
});

test('M4-02. Autonomous Plan Pause, Resume, Cancel & Crash Recovery across simulated restart', async () => {
  const sid = 'm4_plan_lifecycle';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  inventoryService.addItem({
    sessionId: sid,
    name: 'Tomato',
    quantity: 1,
    unit: 'kg',
    category: 'Produce',
    expiry_date: todayDateStr(1),
    cost: 45,
  });

  // Start paused via REST API
  const createRes = await reqJson('/api/ai/plans', 'POST', {
    goal: 'Help me reduce food waste this week',
    start_paused: true,
  }, sid);
  assert.equal(createRes.status, 201);
  const planId = createRes.json.plan.id;
  assert.equal(createRes.json.plan.state, 'PAUSED');

  // Resume plan -> runs read steps cleanly
  const resumeRes = await reqJson(`/api/ai/plans/${planId}/resume`, 'POST', {}, sid);
  assert.equal(resumeRes.status, 200);
  assert.ok(
    ['COMPLETED', 'WAITING_FOR_CONFIRMATION'].includes(resumeRes.json.plan.state),
    `Unexpected resumed plan state: ${JSON.stringify(resumeRes.json.plan)}`
  );

  // Simulate crash mid-run: mark plan RUNNING in SQLite and clear planner RAM cache
  sqliteClient
    .getDb()
    .prepare("UPDATE km_workflows SET state = 'RUNNING' WHERE id = ? AND session_id = ?")
    .run(planId, sid);
  autonomousPlanner.clearMemoryCache();

  const recRes = await reqJson('/api/ai/plans/recover', 'POST', {}, sid);
  assert.equal(recRes.status, 200);
  assert.equal(recRes.json.recovered_count, 1);
  assert.equal(recRes.json.plans[0].state, 'PAUSED');

  // Cancel recovered plan
  const cancelRes = await reqJson(`/api/ai/plans/${planId}/cancel`, 'POST', {}, sid);
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.json.plan.state, 'CANCELLED');
});

test('M4-03. Stage 4 & 8 Secure Tool Execution: Idempotency, Sensitive Confirmation Guard, Pre/Post Verification & Audit Trail', async () => {
  const sid = 'm4_secure_tools';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  const milk = inventoryService.addItem({
    sessionId: sid,
    name: 'Milk',
    quantity: 2,
    unit: 'L',
    category: 'Dairy',
  });

  // 1. Unconfirmed sensitive tool call MUST be blocked with permission failure_class
  const blockedDelete = await runRegisteredCommand(
    'confirm_delete_pantry_item',
    { id: milk.id, name: 'Milk' },
    makeDummyCmdCtx(sid, { confirmedSensitive: false })
  );
  assert.ok(blockedDelete.error);
  assert.equal(blockedDelete.failure_class, 'permission');
  assert.equal(inventoryService.getInventory(sid, null, 'active').length, 1, 'Item must remain intact');

  // 2. Unconfirmed memory clear MUST be blocked
  memoryService.upsertMemory({ sessionId: sid, category: 'food_preference', key: 'spice', value: 'medium' });
  const blockedClearMem = await runRegisteredCommand(
    'manage_kitchen_memory',
    { action: 'clear' },
    makeDummyCmdCtx(sid, { confirmedSensitive: false })
  );
  assert.ok(blockedClearMem.error);
  assert.equal(memoryService.listMemories(sid).length, 1);

  // 3. Explicit idempotencyKey prevents duplicate cart writes and verifies live state
  const idemKey = `test-idem-${Date.now()}`;
  const firstAdd = await runRegisteredCommand(
    'add_to_cart',
    { items: [{ name: 'Olive Oil', quantity: 1, unit: 'bottle' }] },
    makeDummyCmdCtx(sid, { idempotencyKey: idemKey })
  );
  assert.equal(firstAdd._verified, true);
  assert.equal(firstAdd.added?.length, 1);

  const dupAdd = await runRegisteredCommand(
    'add_to_cart',
    { items: [{ name: 'Olive Oil', quantity: 1, unit: 'bottle' }] },
    makeDummyCmdCtx(sid, { idempotencyKey: idemKey })
  );
  assert.equal(dupAdd.duplicate_prevented, true);

  // 4. Confirmed sensitive delete executes and passes post-state verification
  const okDelete = await runRegisteredCommand(
    'confirm_delete_pantry_item',
    { id: milk.id, name: 'Milk' },
    makeDummyCmdCtx(sid, { confirmedSensitive: true, idempotencyKey: `del-${milk.id}` })
  );
  assert.equal(okDelete.deleted, true);
  assert.equal(okDelete._verified, true);
  assert.equal(inventoryService.getInventory(sid, null, 'active').length, 0);

  // Audit logs capture every execution
  const logsRes = await reqJson('/api/ai/logs?limit=20', 'GET', undefined, sid);
  assert.equal(logsRes.status, 200);
  assert.ok(logsRes.json.logs.some((l: any) => l.tool_name === 'confirm_delete_pantry_item'));
});

test('M4-04. Stage 5 Advanced Persistent Memory: Correction (PATCH), Relevance Ranking, & Restart Hydration', async () => {
  const sid = 'm4_memory_restart';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  memoryService.clearMemories(sid);

  // Save 2 memories
  const m1 = await reqJson('/api/ai/memory', 'POST', {
    category: 'food_preference',
    key: 'diet_style',
    value: 'vegetarian low oil',
  }, sid);
  assert.equal(m1.status, 201);
  const recId = m1.json.record.id;

  await reqJson('/api/ai/memory', 'POST', {
    category: 'shopping_preference',
    key: 'preferred_store',
    value: 'Organic Farmers Market',
  }, sid);

  // Edit/Correct memory via PATCH
  const patchRes = await reqJson(`/api/ai/memory/${recId}`, 'PATCH', {
    value: 'high protein vegetarian',
  }, sid);
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.json.record.mem_value, 'high protein vegetarian');

  // Reject sensitive credentials on PATCH too
  const badPatch = await reqJson(`/api/ai/memory/${recId}`, 'PATCH', {
    key: 'api_key',
    value: 'secret=123',
  }, sid);
  assert.equal(badPatch.status, 400);

  // Relevance-ranked retrieval prioritizes shopping preference when query mentions store/market
  const ranked = memoryService.retrieveRelevantMemories(sid, 'which store should I shop at', 2);
  assert.equal(ranked[0].mem_key, 'preferred_store');

  // Restart hydration for chat history & pending confirmation
  await reqJson('/api/maya/chat', 'POST', {
    text: 'Show my products',
    language: 'en',
    privacy_mode: true,
  }, sid);
  mayaContextService.setPendingAction(sid, 'CART_CLEAR', {}, 'Clear cart?', 'en');

  // Wipe RAM only (simulate server restart)
  mayaContextService.clearMemoryOnly(sid);

  const hydratedHistory = mayaContextService.getHistory(sid);
  assert.ok(hydratedHistory.length >= 1, 'Chat history must rehydrate from SQLite ai_messages');
  const hydratedPending = mayaContextService.getPendingAction(sid);
  assert.ok(hydratedPending && hydratedPending.action_type === 'CART_CLEAR', 'Pending confirmation must rehydrate from SQLite');
});

test('M4-05. Stage 6 Proactive Intelligence (Real Data) & User Autonomy Permission Controls', async () => {
  const sid = 'm4_proactive_perms';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  // Add real pantry items: 1 expiring tomorrow, 1 missing expiry & price, 2 duplicate entries
  inventoryService.addItem({ sessionId: sid, name: 'Spinach', quantity: 1, unit: 'pack', category: 'Produce', expiry_date: todayDateStr(1), cost: 40 });
  inventoryService.addItem({ sessionId: sid, name: 'Rice', quantity: 2, unit: 'kg', category: 'Pantry', expiry_date: null, cost: 0 });
  inventoryService.addItem({ sessionId: sid, name: 'Curd', quantity: 1, unit: 'pack', category: 'Dairy', expiry_date: todayDateStr(2), cost: 35 });
  inventoryService.addItem({ sessionId: sid, name: 'Curd', quantity: 1, unit: 'pack', category: 'Dairy', expiry_date: todayDateStr(4), cost: 35 });

  const proRes = await reqJson('/api/ai/proactive', 'GET', undefined, sid);
  assert.equal(proRes.status, 200);
  assert.ok(proRes.json.waste_risk_score > 0);
  assert.ok(proRes.json.missing_info.missing_expiry_count >= 1);
  assert.ok(proRes.json.missing_info.missing_price_count >= 1);
  assert.ok(proRes.json.anomalies.some((a: any) => a.type === 'duplicate_pantry_entry'));
  assert.ok(proRes.json.proactive_alerts.length >= 1);

  // Disable proactive alerts via user permissions API
  const permUpdate = await reqJson('/api/ai/permissions', 'POST', {
    allowProactiveAlerts: false,
    allowAutoCartSuggestions: false,
  }, sid);
  assert.equal(permUpdate.status, 200);
  assert.equal(permUpdate.json.permissions.allowProactiveAlerts, false);

  const quietRes = await reqJson('/api/ai/proactive', 'GET', undefined, sid);
  assert.equal(quietRes.status, 200);
  assert.equal(quietRes.json.proactive_alerts.length, 0, 'Must suppress proactive alerts when user disables permission');
  assert.equal(quietRes.json.shopping_suggestions.length, 0, 'Must suppress cart suggestions when disabled');

  // Re-enable permissions cleanly
  proactiveEngine.updatePermissions(sid, { allowProactiveAlerts: true, allowAutoCartSuggestions: true });
});

test('M4-06. Stage 7 Global Stop/Cancel API + Multilingual (Tamil, English, Tanglish) + Wake-Word Sync', async () => {
  const sid = 'm4_stop_multilingual';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  inventoryService.addItem({
    sessionId: sid,
    name: 'Tomato',
    quantity: 3,
    unit: 'kg',
    category: 'Produce',
    expiry_date: todayDateStr(2),
  });

  // Create paused plan + pending confirmation
  const p = await reqJson('/api/ai/plans', 'POST', { goal: 'Manage my kitchen for this week', start_paused: true }, sid);
  assert.equal(p.status, 201);
  mayaContextService.setPendingAction(sid, 'CART_CLEAR', {}, 'Clear cart?', 'en');

  // Global stop endpoint cancels everything atomically
  const stopRes = await reqJson('/api/maya/stop', 'POST', {}, sid);
  assert.equal(stopRes.status, 200);
  assert.equal(stopRes.json.cancelled_plans, 1);
  assert.equal(stopRes.json.cleared_pending_confirmation, true);
  assert.equal(mayaContextService.getPendingAction(sid), null);

  // Multilingual Tamil & Tanglish queries
  const taRes = await reqJson('/api/maya/chat', 'POST', {
    text: 'இந்த வாரம் என் சமையலறையை திட்டமிடு',
    language: 'ta',
    privacy_mode: true,
  }, sid);
  assert.equal(taRes.status, 200);
  assert.equal(taRes.json.detected_intent, 'AUTONOMOUS_GOAL_PLAN');

  // Stop the Tamil plan before testing Tanglish
  await reqJson('/api/maya/stop', 'POST', {}, sid);

  const tanglishRes = await reqJson('/api/maya/chat', 'POST', {
    text: 'tomato evlo irukku',
    language: 'en',
    privacy_mode: true,
  }, sid);
  assert.equal(tanglishRes.status, 200);
  assert.match(tanglishRes.json.display_text, /tomato/i);

  // Verify wake-word script exposes Tamil language sync and global stop hook without removing existing controls
  const wwCode = fs.readFileSync(path.join(process.cwd(), 'static/js/maya_wakeword.js'), 'utf-8');
  const mayaCode = fs.readFileSync(path.join(process.cwd(), 'static/js/maya.js'), 'utf-8');
  assert.ok(wwCode.includes('setLanguage(langCode)'));
  assert.ok(wwCode.includes('ta-IN'));
  assert.ok(mayaCode.includes('/api/maya/stop'));
});

test('M4-07. Stress & Concurrency: 5 Parallel Isolated User Sessions with Zero Cross-User Data Bleed', async () => {
  const sids = ['m4_conc_1', 'm4_conc_2', 'm4_conc_3', 'm4_conc_4', 'm4_conc_5'];
  sids.forEach((sid, idx) => {
    store.resetSession(sid);
    store.ensureUserSession(sid);
    memoryService.clearMemories(sid);
    inventoryService.addItem({
      sessionId: sid,
      name: `UniqueIngredient${idx + 1}`,
      quantity: idx + 1,
      unit: 'kg',
      category: 'Produce',
      expiry_date: todayDateStr(2),
    });
    memoryService.upsertMemory({
      sessionId: sid,
      category: 'food_preference',
      key: 'favorite_dish',
      value: `DishForUser${idx + 1}`,
    });
  });

  const results = await Promise.all(
    sids.map((sid) =>
      Promise.all([
        reqJson('/api/maya/chat', 'POST', { text: 'Show my products', language: 'en', privacy_mode: true }, sid),
        reqJson('/api/ai/proactive', 'GET', undefined, sid),
        reqJson('/api/ai/memory', 'GET', undefined, sid),
      ])
    )
  );

  results.forEach(([chatRes, proRes, memRes], idx) => {
    assert.equal(chatRes.status, 200);
    assert.ok(chatRes.json.display_text.includes(`UniqueIngredient${idx + 1}`));
    for (let other = 0; other < sids.length; other++) {
      if (other !== idx) {
        assert.ok(!chatRes.json.display_text.includes(`UniqueIngredient${other + 1}`), 'No cross-user pantry bleed');
      }
    }
    assert.equal(proRes.status, 200);
    assert.equal(proRes.json.active_items_count, 1);
    assert.equal(memRes.status, 200);
    assert.equal(memRes.json.memories.length, 1);
    assert.equal(memRes.json.memories[0].mem_value, `DishForUser${idx + 1}`);
  });
});
