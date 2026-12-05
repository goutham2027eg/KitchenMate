import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';

process.env.KM_NO_LISTEN = '1';

const { app } = await import('../server.js');
const { store, todayDateStr } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { smartScannerService, validateUploadedImage, SmartScannerError } = await import(
  '../src/services/smartScannerService.js'
);
const { mayaService } = await import('../src/services/mayaService.js');

/**
 * Generates a real valid binary PNG buffer of arbitrary width/height (with valid signature, IHDR, IDAT, IEND & CRC32)
 * so magic-byte and image-dimension validators execute against genuine PNG binary payloads.
 */
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createValidPngDataUri(width = 64, height = 64): string {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height, 0x44);
  for (let y = 0; y < height; y++) raw[y * rowBytes] = 0;
  const compressed = zlib.deflateSync(raw);

  const png = Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

const VALID_PNG = createValidPngDataUri(80, 80);

let server: http.Server;
let baseUrl = '';

async function createSessionCookie(): Promise<string> {
  const res = await fetch(`${baseUrl}/api/inventory`);
  const setCookie = res.headers.get('set-cookie') || '';
  const pair = setCookie.split(';')[0];
  assert.ok(pair.startsWith('km_session_id='), 'Expected signed km_session_id cookie');
  return pair;
}

before(async () => {
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  smartScannerService.setVisionTestHook(null);
  smartScannerService.setVisionTimeoutMs(25_000);
  smartScannerService.clearIdempotencyCache();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. SINGLE PRODUCT SCANNING TESTS
// ─────────────────────────────────────────────────────────────────────────────

test('SCAN-01. Single product scan extracts separate name & brand, never invents expiry, and requires user confirmation', async () => {
  const cookie = await createSessionCookie();
  const beforeInv = (await (await fetch(`${baseUrl}/api/inventory`, { headers: { Cookie: cookie } })).json()) as any[];

  smartScannerService.setVisionTestHook(async ({ mode }) => {
    assert.equal(mode, 'single_image');
    return JSON.stringify({
      products: [
        {
          name: 'Complan',
          brand: 'Complan',
          category: 'Health Drink Mix',
          variant: 'Royal Chocolate',
          package_size: '500g',
          visible_quantity: 1,
          unit: 'pack',
          manufacturer: 'Zydus Wellness',
          expiry_date: null,
          mfg_date: '2026-01-15',
          date_type: 'mfg_only',
          batch_no: 'CMP26A',
          bounding_box: { ymin: 100, xmin: 150, ymax: 900, xmax: 850 },
          confidence: 0.93,
          needs_review: false,
        },
      ],
    });
  });

  const analyzeRes = await fetch(`${baseUrl}/api/scan/smart/single`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ image: VALID_PNG }),
  });
  assert.equal(analyzeRes.status, 200);
  const analysis = (await analyzeRes.json()) as any;
  assert.equal(analysis.success, true);
  assert.equal(analysis.requires_confirmation, true);
  assert.equal(analysis.products.length, 1);

  const det = analysis.products[0];
  assert.equal(det.name, 'Complan');
  assert.equal(det.brand, 'Complan');
  assert.equal(det.category, 'Health Drink Mix');
  assert.equal(det.variant, 'Royal Chocolate');
  assert.equal(det.package_size, '500g');
  assert.equal(det.manufacturer, 'Zydus Wellness');
  assert.equal(det.expiry_date, null, 'Expiry date MUST NOT be invented when unreadable');
  assert.equal(det.confidence_level, 'high');
  assert.ok(det.bounding_box && det.bounding_box.width > 0);

  // Confirm nothing was auto-saved before explicit user confirmation
  const midInv = (await (await fetch(`${baseUrl}/api/inventory`, { headers: { Cookie: cookie } })).json()) as any[];
  assert.equal(midInv.length, beforeInv.length);

  // User corrects variant & enters price + expiry date manually before confirming
  const expiryDate = todayDateStr(2);
  const confirmRes = await fetch(`${baseUrl}/api/scan/smart/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      mode: 'single_image',
      scan_id: analysis.scan_id,
      submission_id: 'sub_single_complan_01',
      items: [
        {
          client_key: det.temp_id,
          name: 'Complan Nutrition Drink',
          brand: det.brand,
          category: det.category,
          variant: 'Royale Chocolate',
          package_size: det.package_size,
          manufacturer: det.manufacturer,
          quantity: 2,
          unit: 'pack',
          cost: 345,
          expiry_date: expiryDate,
          date_type: 'best_before',
          mfg_date: det.mfg_date,
          batch_no: det.batch_no,
          store_name: 'DMart',
          confidence: det.confidence,
        },
      ],
    }),
  });
  assert.equal(confirmRes.status, 201);
  const confirmed = (await confirmRes.json()) as any;
  assert.equal(confirmed.summary.added, 1);
  assert.equal(confirmed.summary.failed, 0);

  // Verify saved inside existing Kitchen Mate inventory & Use First
  const afterInv = (await (await fetch(`${baseUrl}/api/inventory`, { headers: { Cookie: cookie } })).json()) as any[];
  const saved = afterInv.find((i) => i.name === 'Complan Nutrition Drink');
  assert.ok(saved, 'Confirmed product must exist in Kitchen Mate inventory');
  assert.equal(saved.brand, 'Complan');
  assert.equal(saved.variant, 'Royale Chocolate');
  assert.equal(saved.package_size, '500g');
  assert.equal(saved.quantity, 2);
  assert.equal(saved.cost, 345);
  assert.equal(saved.expiry_date, expiryDate);
  assert.equal(saved.scan_mode, 'single_image');

  // Verify expiry date propagates into Use First queue (expiring in 2 days)
  const useFirst = (await (await fetch(`${baseUrl}/api/use-first`, { headers: { Cookie: cookie } })).json()) as any;
  const urgentList = Array.isArray(useFirst?.urgent) ? useFirst.urgent : [];
  assert.ok(urgentList.some((u: any) => u.id === saved.id), 'Expiring scanned item must appear in Use First urgent queue');
});

test('SCAN-02. Unrecognized product & missing product details mark needs_review and never auto-save', async () => {
  const cookie = await createSessionCookie();

  // Case A: Unrecognized image -> empty array
  smartScannerService.setVisionTestHook(async () => JSON.stringify({ products: [] }));
  const emptyRes = await fetch(`${baseUrl}/api/scan/smart/single`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ image: VALID_PNG }),
  });
  assert.equal(emptyRes.status, 200);
  const emptyJson = (await emptyRes.json()) as any;
  assert.equal(emptyJson.products.length, 0);
  assert.match(emptyJson.message, /no grocery products/i);

  // Case B: Blurry product with missing name & missing expiry -> needs_review=true
  smartScannerService.setVisionTestHook(async () =>
    JSON.stringify({
      products: [
        {
          name: null,
          brand: null,
          category: 'Pantry',
          expiry_date: 'not-a-real-date',
          confidence: 0.32,
          needs_review: false,
        },
      ],
    })
  );
  const missingRes = await fetch(`${baseUrl}/api/scan/smart/single`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ image: VALID_PNG }),
  });
  assert.equal(missingRes.status, 200);
  const missingJson = (await missingRes.json()) as any;
  assert.equal(missingJson.products.length, 1);
  assert.equal(missingJson.products[0].name, null);
  assert.equal(missingJson.products[0].expiry_date, null);
  assert.equal(missingJson.products[0].needs_review, true);
  assert.equal(missingJson.products[0].confidence_level, 'low');
  assert.ok(missingJson.products[0].review_reasons.length >= 2);
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. MULTI-PRODUCT BULK SCANNING, DUPLICATES, PARTIAL FAILURES & RETRY
// ─────────────────────────────────────────────────────────────────────────────

test('SCAN-03. Bulk scan detects multiple items, flags true duplicates without merging distinct brands/variants/sizes', async () => {
  const cookie = await createSessionCookie();

  // Seed one existing inventory item: Brand A Full Cream Milk 1L
  const seedRes = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      name: 'Milk',
      brand: 'Amul',
      variant: 'Full Cream',
      package_size: '1L',
      category: 'Dairy',
      quantity: 1,
      unit: 'pack',
    }),
  });
  assert.equal(seedRes.status, 201);
  const existingMilk = (await seedRes.json()) as any;

  smartScannerService.setVisionTestHook(async ({ mode }) => {
    assert.equal(mode, 'bulk_image');
    return JSON.stringify({
      products: [
        // 1 & 2: Two identical Amul Full Cream Milk 1L packets -> in_image AND existing_inventory duplicate
        {
          name: 'Milk',
          brand: 'Amul',
          variant: 'Full Cream',
          package_size: '1L',
          category: 'Dairy',
          visible_quantity: 1,
          unit: 'pack',
          bounding_box: { ymin: 50, xmin: 50, ymax: 400, xmax: 300 },
          confidence: 0.91,
          needs_review: false,
        },
        {
          name: 'Milk',
          brand: 'Amul',
          variant: 'Full Cream',
          package_size: '1L',
          category: 'Dairy',
          visible_quantity: 1,
          unit: 'pack',
          bounding_box: { ymin: 50, xmin: 320, ymax: 400, xmax: 560 },
          confidence: 0.88,
          needs_review: false,
        },
        // 3: Different variant & package size (Amul Toned 500ml) -> MUST NOT be flagged as duplicate
        {
          name: 'Milk',
          brand: 'Amul',
          variant: 'Toned',
          package_size: '500ml',
          category: 'Dairy',
          visible_quantity: 1,
          unit: 'pack',
          bounding_box: { ymin: 50, xmin: 580, ymax: 400, xmax: 820 },
          confidence: 0.87,
          needs_review: false,
        },
        // 4: Different brand (Nandini Full Cream 1L) -> MUST NOT be flagged as duplicate
        {
          name: 'Milk',
          brand: 'Nandini',
          variant: 'Full Cream',
          package_size: '1L',
          category: 'Dairy',
          visible_quantity: 1,
          unit: 'pack',
          bounding_box: { ymin: 450, xmin: 50, ymax: 850, xmax: 350 },
          confidence: 0.85,
          needs_review: false,
        },
        // 5: Uncertain product -> needs_review=true
        {
          name: 'Cooking Oil',
          brand: null,
          category: 'Pantry',
          visible_quantity: 1,
          unit: 'bottle',
          bounding_box: null,
          confidence: 0.58,
          needs_review: true,
        },
      ],
    });
  });

  const bulkRes = await fetch(`${baseUrl}/api/scan/smart/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ image: VALID_PNG }),
  });
  assert.equal(bulkRes.status, 200);
  const bulk = (await bulkRes.json()) as any;

  assert.equal(bulk.products.length, 5);
  assert.equal(bulk.summary.detected_count, 5);
  assert.equal(bulk.summary.duplicate_count, 2);

  // Items 0 & 1 flagged as 'both' (in_image + existing_inventory)
  assert.equal(bulk.products[0].duplicate_info.is_duplicate, true);
  assert.equal(bulk.products[0].duplicate_info.kind, 'both');
  assert.equal(bulk.products[0].duplicate_info.in_image_count, 2);
  assert.equal(bulk.products[0].duplicate_info.existing_matches[0].inventory_id, existingMilk.id);
  assert.equal(bulk.products[1].duplicate_info.is_duplicate, true);

  // Items 2 & 3 (different variant/size or different brand) MUST NOT be flagged as duplicate
  assert.equal(bulk.products[2].duplicate_info.is_duplicate, false);
  assert.equal(bulk.products[3].duplicate_info.is_duplicate, false);

  // Item 4 uncertain product has bounding_box=null (provider returned null, never fabricated) & needs_review=true
  assert.equal(bulk.products[4].bounding_box, null);
  assert.equal(bulk.products[4].needs_review, true);

  // Bulk confirm testing: increase_quantity, ignore, add_separate, and include=false
  const confirmRes = await fetch(`${baseUrl}/api/scan/smart/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      mode: 'bulk_image',
      scan_id: bulk.scan_id,
      submission_id: 'sub_bulk_dups_01',
      store_name: 'Reliance Fresh',
      items: [
        {
          client_key: bulk.products[0].temp_id,
          include: true,
          name: 'Milk',
          brand: 'Amul',
          variant: 'Full Cream',
          package_size: '1L',
          category: 'Dairy',
          quantity: 1,
          unit: 'pack',
          cost: 66,
          duplicate_action: 'increase_quantity',
          target_inventory_id: existingMilk.id,
        },
        {
          client_key: bulk.products[1].temp_id,
          include: true,
          name: 'Milk',
          brand: 'Amul',
          variant: 'Full Cream',
          package_size: '1L',
          category: 'Dairy',
          quantity: 1,
          unit: 'pack',
          duplicate_action: 'ignore',
        },
        {
          client_key: bulk.products[2].temp_id,
          include: true,
          name: 'Milk',
          brand: 'Amul',
          variant: 'Toned',
          package_size: '500ml',
          category: 'Dairy',
          quantity: 1,
          unit: 'pack',
          cost: 28,
          duplicate_action: 'add_separate',
        },
        {
          client_key: bulk.products[3].temp_id,
          include: false, // Deselected by user
          name: 'Milk',
          brand: 'Nandini',
          variant: 'Full Cream',
          package_size: '1L',
          category: 'Dairy',
          quantity: 1,
          unit: 'pack',
        },
      ],
    }),
  });

  assert.equal(confirmRes.status, 201);
  const conf = (await confirmRes.json()) as any;
  assert.equal(conf.summary.added, 1);
  assert.equal(conf.summary.updated, 1);
  assert.equal(conf.summary.skipped, 2); // 1 ignored duplicate + 1 deselected
  assert.equal(conf.summary.failed, 0);

  const inv = (await (await fetch(`${baseUrl}/api/inventory`, { headers: { Cookie: cookie } })).json()) as any[];
  const merged = inv.find((i) => i.id === existingMilk.id);
  assert.equal(merged.quantity, 2, 'Existing Milk quantity should have increased from 1 to 2');
  assert.ok(inv.some((i) => i.brand === 'Amul' && i.variant === 'Toned' && i.package_size === '500ml'));
  assert.ok(!inv.some((i) => i.brand === 'Nandini'), 'Deselected item must NOT be saved');
});

test('SCAN-04. Partial bulk save reports exact successes & failures and retries safely without duplicating saved items', async () => {
  const cookie = await createSessionCookie();
  const subId = 'sub_partial_retry_01';

  // Attempt 1: 2 valid items + 1 invalid item (empty name)
  const attempt1 = await fetch(`${baseUrl}/api/scan/smart/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      mode: 'bulk_image',
      submission_id: subId,
      items: [
        { client_key: 'k1', name: 'Organic Jasmine Rice', brand: 'India Gate', category: 'Staples', quantity: 1, unit: 'kg', cost: 140 },
        { client_key: 'k2', name: 'Marie Biscuits', brand: 'Britannia', category: 'Snacks', quantity: 2, unit: 'pack', cost: 40 },
        { client_key: 'k3', name: '', brand: 'Unknown', category: 'Pantry', quantity: 1, unit: 'pcs' },
      ],
    }),
  });
  assert.equal(attempt1.status, 207);
  const res1 = (await attempt1.json()) as any;
  assert.equal(res1.partial_failure, true);
  assert.equal(res1.summary.added, 2);
  assert.equal(res1.summary.failed, 1);
  assert.equal(res1.failed[0].client_key, 'k3');

  // Attempt 2: Retry same submission_id with full list (k3 fixed) -> k1 & k2 MUST NOT be duplicated!
  const attempt2 = await fetch(`${baseUrl}/api/scan/smart/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      mode: 'bulk_image',
      submission_id: subId,
      items: [
        { client_key: 'k1', name: 'Organic Jasmine Rice', brand: 'India Gate', category: 'Staples', quantity: 1, unit: 'kg', cost: 140 },
        { client_key: 'k2', name: 'Marie Biscuits', brand: 'Britannia', category: 'Snacks', quantity: 2, unit: 'pack', cost: 40 },
        { client_key: 'k3', name: 'Sunflower Oil', brand: 'Fortune', category: 'Pantry', quantity: 1, unit: 'L', cost: 160 },
      ],
    }),
  });
  assert.equal(attempt2.status, 201);
  const res2 = (await attempt2.json()) as any;
  assert.equal(res2.partial_failure, false);
  assert.equal(res2.summary.added, 1);
  assert.equal(res2.summary.skipped, 2); // k1 and k2 prevented from duplicate insertion
  assert.equal(res2.summary.failed, 0);

  // Attempt 3: Repeated submission after completion -> full idempotent replay
  const attempt3 = await fetch(`${baseUrl}/api/scan/smart/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      mode: 'bulk_image',
      submission_id: subId,
      items: [
        { client_key: 'k3', name: 'Sunflower Oil', brand: 'Fortune', category: 'Pantry', quantity: 1, unit: 'L', cost: 160 },
      ],
    }),
  });
  assert.equal(attempt3.status, 200);
  const res3 = (await attempt3.json()) as any;
  assert.equal(res3.idempotent_replay, true);

  const inv = (await (await fetch(`${baseUrl}/api/inventory`, { headers: { Cookie: cookie } })).json()) as any[];
  assert.equal(inv.filter((i) => i.name === 'Organic Jasmine Rice').length, 1);
  assert.equal(inv.filter((i) => i.name === 'Marie Biscuits').length, 1);
  assert.equal(inv.filter((i) => i.name === 'Sunflower Oil').length, 1);
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. SECURITY & RELIABILITY TESTS
// ─────────────────────────────────────────────────────────────────────────────

test('SCAN-05. Security: blocks unauthorized uploads, tampered cookies, cross-user merges, spoofed files & oversized images', async () => {
  // 1. Unauthorized upload (no session cookie) -> 401
  const noCookieRes = await fetch(`${baseUrl}/api/scan/smart/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'single_image', image: VALID_PNG }),
  });
  assert.equal(noCookieRes.status, 401);

  // 2. Tampered session cookie -> 401
  const tamperedRes = await fetch(`${baseUrl}/api/scan/smart/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: 'km_session_id=user_victim.invalidsig' },
    body: JSON.stringify({ mode: 'single_image', items: [{ name: 'Milk', quantity: 1 }] }),
  });
  assert.equal(tamperedRes.status, 401);

  // 3. Cross-user merge attack: User B cannot increase_quantity on User A's inventory item
  const cookieA = await createSessionCookie();
  const cookieB = await createSessionCookie();

  const itemARes = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieA },
    body: JSON.stringify({ name: 'Private Saffron', quantity: 1, unit: 'pack' }),
  });
  const itemA = (await itemARes.json()) as any;

  const crossMerge = await fetch(`${baseUrl}/api/scan/smart/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieB },
    body: JSON.stringify({
      mode: 'single_image',
      submission_id: 'sub_cross_user_attack',
      items: [
        {
          client_key: 'atk1',
          name: 'Private Saffron',
          quantity: 5,
          unit: 'pack',
          duplicate_action: 'increase_quantity',
          target_inventory_id: itemA.id,
        },
      ],
    }),
  });
  assert.equal(crossMerge.status, 400);
  const crossJson = (await crossMerge.json()) as any;
  assert.equal(crossJson.summary.updated, 0);
  assert.equal(crossJson.summary.failed, 1);
  assert.match(crossJson.failed[0].error, /not found or not owned/i);

  // Verify User A's item was completely untouched
  const invA = (await (await fetch(`${baseUrl}/api/inventory`, { headers: { Cookie: cookieA } })).json()) as any[];
  const untouchedA = invA.find((i) => i.id === itemA.id);
  assert.equal(untouchedA.quantity, 1);

  // 4. Invalid file type / spoofed MIME (SVG or HTML disguised as image/jpeg) -> 400
  const svgPayload = `data:image/jpeg;base64,${Buffer.from('<svg onload="alert(1)"></svg>').toString('base64')}`;
  const badTypeRes = await fetch(`${baseUrl}/api/scan/smart/single`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieA },
    body: JSON.stringify({ image: svgPayload }),
  });
  assert.equal(badTypeRes.status, 400);
  const badTypeJson = (await badTypeRes.json()) as any;
  assert.equal(badTypeJson.code, 'INVALID_IMAGE');

  // 5. Oversized file (> 10MB decoded) rejected cleanly by validateUploadedImage
  const oversizedBuf = Buffer.alloc(10 * 1024 * 1024 + 512, 0xff);
  oversizedBuf[0] = 0xff;
  oversizedBuf[1] = 0xd8;
  oversizedBuf[2] = 0xff;
  const oversizedCheck = validateUploadedImage(`data:image/jpeg;base64,${oversizedBuf.toString('base64')}`);
  assert.equal(oversizedCheck.valid, false);
  assert.match(oversizedCheck.error || '', /10 MB/i);
});

test('SCAN-06. Reliability: handles AI timeout (504), malformed JSON (502), and provider failures (503) gracefully', async () => {
  const cookie = await createSessionCookie();

  // 1. AI Timeout -> 504
  smartScannerService.setVisionTimeoutMs(60);
  smartScannerService.setVisionTestHook(
    async () =>
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('{"products":[]}'), 250);
      })
  );
  const timeoutRes = await fetch(`${baseUrl}/api/scan/smart/single`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ image: VALID_PNG }),
  });
  assert.equal(timeoutRes.status, 504);
  const timeoutJson = (await timeoutRes.json()) as any;
  assert.equal(timeoutJson.code, 'AI_TIMEOUT');

  // Restore timeout
  smartScannerService.setVisionTimeoutMs(5000);

  // 2. Malformed AI JSON -> 502
  smartScannerService.setVisionTestHook(async () => '<<< NOT VALID JSON AT ALL >>>');
  const malformedRes = await fetch(`${baseUrl}/api/scan/smart/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ image: VALID_PNG }),
  });
  assert.equal(malformedRes.status, 502);
  const malformedJson = (await malformedRes.json()) as any;
  assert.equal(malformedJson.code, 'AI_MALFORMED_RESPONSE');

  // 3. Network / provider unavailable error -> 503
  smartScannerService.setVisionTestHook(async () => {
    throw new SmartScannerError('Vision provider temporarily unavailable.', 503, 'AI_UNAVAILABLE');
  });
  const providerErrRes = await fetch(`${baseUrl}/api/scan/smart/single`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ image: VALID_PNG }),
  });
  assert.equal(providerErrRes.status, 503);
  const providerErrJson = (await providerErrRes.json()) as any;
  assert.equal(providerErrJson.code, 'AI_UNAVAILABLE');

  smartScannerService.setVisionTestHook(null);
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. MAYA AI INTEGRATION TESTS (PHASE 7)
// ─────────────────────────────────────────────────────────────────────────────

test('SCAN-07. Maya AI accurately answers all 5 scanner awareness queries using real authorized inventory data', async () => {
  const sid = 'maya_scanner_insights_session';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  // Save scanned items via smartScannerService (real persistence flow)
  smartScannerService.confirmScannedProducts({
    sessionId: sid,
    mode: 'bulk_image',
    submissionId: 'sub_maya_phase7_01',
    items: [
      {
        client_key: 'm1',
        name: 'Complan',
        brand: 'Complan',
        category: 'Health Drink Mix',
        package_size: '500g',
        quantity: 1,
        unit: 'pack',
        expiry_date: todayDateStr(2), // Expiring soon!
      },
      {
        client_key: 'm2',
        name: 'Toor Dal',
        brand: 'Tata Sampann',
        category: 'Staples',
        package_size: '1kg',
        quantity: 1,
        unit: 'pack',
        expiry_date: null, // Needs expiry date!
      },
      {
        client_key: 'm3',
        name: 'Toor Dal',
        brand: 'Tata Sampann',
        category: 'Staples',
        package_size: '1kg',
        quantity: 1,
        unit: 'pack',
        expiry_date: null, // Duplicate of m2 + needs expiry date!
        duplicate_action: 'add_separate',
      },
    ],
  });

  const askMaya = async (text: string) => {
    const r = await fetch(`${baseUrl}/api/maya/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `km_session_id=${sid}` },
      body: JSON.stringify({ text, language: 'en', privacy_mode: true }),
    });
    assert.equal(r.status, 200);
    return (await r.json()) as any;
  };

  // 1. "What products did I scan today?"
  const q1 = await askMaya('What products did I scan today?');
  assert.equal(q1.detected_intent, 'SCANNER_TODAY');
  assert.match(q1.display_text, /scanned 3 products today/i);
  assert.match(q1.display_text, /Complan/i);

  // 2. "How many products were added?"
  const q2 = await askMaya('How many products were added?');
  assert.equal(q2.detected_intent, 'SCANNER_ADDED_COUNT');
  assert.match(q2.display_text, /3 products were added/i);

  // 3. "Which scanned products expire soon?"
  const q3 = await askMaya('Which scanned products expire soon?');
  assert.equal(q3.detected_intent, 'SCANNER_EXPIRING_SOON');
  assert.match(q3.display_text, /Complan/i);

  // 4. "Show products that need expiry dates"
  const q4 = await askMaya('Show products that need expiry dates');
  assert.equal(q4.detected_intent, 'SCANNER_NEEDS_EXPIRY');
  assert.match(q4.display_text, /Toor Dal/i);

  // 5. "Find possible duplicate products"
  const q5 = await askMaya('Find possible duplicate products');
  assert.equal(q5.detected_intent, 'SCANNER_DUPLICATES');
  assert.match(q5.display_text, /Toor Dal/i);
  assert.match(q5.display_text, /2 entries/i);
});
