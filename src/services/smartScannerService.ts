import crypto from 'crypto';
import { ThinkingLevel, Type } from '@google/genai';
import { getGeminiClient, MAYA_TEXT_MODEL } from '../geminiClient.js';
import { notificationEventService } from '../notifications/NotificationEventService.js';
import { nowTimestamp, store, todayDateStr } from '../store.js';
import { extractJson, round2, stripBase64DataUri } from '../utils/common.js';
import { inventoryService } from './inventoryService.js';
import { normalizeFoodName } from './replenishmentService.js';

export type ScanMode = 'single_image' | 'bulk_image';
export type DuplicateResolution = 'add_separate' | 'increase_quantity' | 'ignore';

export interface BoundingBox {
  x: number; // 0..1 left
  y: number; // 0..1 top
  width: number; // 0..1
  height: number; // 0..1
}

export interface DuplicateInfo {
  is_duplicate: boolean;
  kind: 'none' | 'in_image' | 'existing_inventory' | 'both';
  in_image_group_id: string | null;
  in_image_count: number;
  existing_matches: Array<{
    inventory_id: number;
    name: string;
    brand: string | null;
    variant: string | null;
    package_size: string | null;
    quantity: number;
    unit: string;
    expiry_date: string | null;
  }>;
  recommended_resolution: DuplicateResolution;
}

export interface DetectedProductCandidate {
  temp_id: string;
  name: string | null;
  brand: string | null;
  category: string;
  variant: string | null;
  package_size: string | null;
  visible_quantity: number | null;
  unit: string;
  manufacturer: string | null;
  expiry_date: string | null;
  mfg_date: string | null;
  date_type: 'expiry' | 'best_before' | 'use_by' | 'mfg_only' | 'unknown';
  batch_no: string | null;
  ingredients_text: string | null;
  bounding_box: BoundingBox | null;
  confidence: number;
  confidence_level: 'high' | 'medium' | 'low';
  needs_review: boolean;
  review_reasons: string[];
  duplicate_info: DuplicateInfo;
}

export interface ImageValidationResult {
  valid: boolean;
  error?: string;
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  base64Data?: string;
  byteSize?: number;
  width?: number;
  height?: number;
  sha256?: string;
}

export interface SmartScanAnalysisResult {
  scan_id: string;
  mode: ScanMode;
  provider: string;
  model: string;
  image_meta: {
    mime_type: string;
    byte_size: number;
    width: number;
    height: number;
    sha256: string;
  };
  products: DetectedProductCandidate[];
  summary: {
    detected_count: number;
    needs_review_count: number;
    duplicate_count: number;
  };
  requires_confirmation: true;
  safety_disclaimer: string;
  message: string;
}

export interface ConfirmScannedItemInput {
  client_key?: string;
  name: string;
  brand?: string | null;
  category?: string;
  variant?: string | null;
  package_size?: string | null;
  manufacturer?: string | null;
  quantity: number;
  unit?: string;
  cost?: number;
  price?: number;
  expiry_date?: string | null;
  mfg_date?: string | null;
  date_type?: string;
  batch_no?: string | null;
  store_name?: string | null;
  purchase_date?: string | null;
  confidence?: number | null;
  duplicate_action?: DuplicateResolution;
  target_inventory_id?: number | null;
  include?: boolean;
}

export interface ConfirmScanResponse {
  submission_id: string;
  scan_id: string | null;
  mode: ScanMode;
  idempotent_replay: boolean;
  partial_failure: boolean;
  summary: {
    requested: number;
    added: number;
    updated: number;
    skipped: number;
    failed: number;
  };
  added: any[];
  updated: any[];
  skipped: Array<{ client_key: string; name: string; reason: string }>;
  failed: Array<{ client_key: string; name: string; error: string }>;
}

export class SmartScannerError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = 'SCANNER_ERROR') {
    super(message);
    this.name = 'SmartScannerError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type VisionTestHook = (params: {
  mode: ScanMode;
  mimeType: string;
  base64Data: string;
  timeoutMs: number;
}) => Promise<string>;

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB decoded image limit
const MIN_IMAGE_BYTES = 32;
const MIN_DIMENSION = 16;
const MAX_DIMENSION = 8192;
const MAX_PIXELS = 40_000_000;
const DEFAULT_VISION_TIMEOUT_MS = 25_000;
const MAX_BULK_ITEMS_PER_REQUEST = 50;
const MAX_IDEMPOTENCY_ENTRIES = 500;

const ALLOWED_CATEGORIES = [
  'Produce',
  'Vegetables',
  'Fruits',
  'Dairy',
  'Bakery',
  'Pantry',
  'Staples',
  'Spices',
  'Snacks',
  'Beverages',
  'Health Drink Mix',
  'Frozen',
  'Meat & Eggs',
  'Grocery',
  'General',
];

const CATEGORY_ALIASES: Record<string, string> = {
  produce: 'Produce',
  vegetable: 'Produce',
  vegetables: 'Produce',
  fruit: 'Produce',
  fruits: 'Produce',
  dairy: 'Dairy',
  milk: 'Dairy',
  bakery: 'Bakery',
  bread: 'Bakery',
  pantry: 'Pantry',
  staples: 'Pantry',
  grains: 'Pantry',
  grocery: 'Pantry',
  oil: 'Pantry',
  spices: 'Spices',
  masala: 'Spices',
  snacks: 'Snacks',
  biscuits: 'Snacks',
  chips: 'Snacks',
  beverages: 'Beverages',
  drinks: 'Beverages',
  'health drink': 'Health Drink Mix',
  'health drink mix': 'Health Drink Mix',
  'nutrition drink': 'Health Drink Mix',
  frozen: 'Frozen',
  meat: 'Meat & Eggs',
  eggs: 'Meat & Eggs',
  'meat & eggs': 'Meat & Eggs',
  general: 'General',
};

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function sanitizeCategory(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean) return 'General';
  const direct = ALLOWED_CATEGORIES.find((c) => c.toLowerCase() === clean.toLowerCase());
  if (direct) return direct;
  const alias = CATEGORY_ALIASES[clean.toLowerCase()];
  if (alias) return alias;
  return clean.slice(0, 50);
}

function sanitizeNullableString(val: unknown, maxLen = 120): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  if (!s || ['null', 'none', 'n/a', 'unknown', 'undefined', 'not visible', 'not readable'].includes(s.toLowerCase())) {
    return null;
  }
  return s.slice(0, maxLen);
}

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function normalizeReadableDate(raw?: string | null): string | null {
  const clean = sanitizeNullableString(raw, 60);
  if (!clean) return null;
  const upper = clean.toUpperCase();

  const iso = upper.match(/\b(20\d\d)[-/](0[1-9]|1[0-2])[-/](0[1-9]|[12]\d|3[01])\b/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    return isValidCalendarDate(y, m, d) ? `${iso[1]}-${iso[2]}-${iso[3]}` : null;
  }

  const dmy = upper.match(/\b(0[1-9]|[12]\d|3[01])[-/.](0[1-9]|1[0-2])[-/.](20\d\d|\d\d)\b/);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const y = Number(dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]);
    return isValidCalendarDate(y, m, d)
      ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      : null;
  }

  const dMmmY = upper.match(/\b(0[1-9]|[12]\d|3[01])[-/\s]([A-Z]{3})[-/\s](20\d\d|\d\d)\b/);
  if (dMmmY) {
    const d = Number(dMmmY[1]);
    const m = MONTH_MAP[dMmmY[2].toLowerCase()];
    const y = Number(dMmmY[3].length === 2 ? `20${dMmmY[3]}` : dMmmY[3]);
    if (m && isValidCalendarDate(y, m, d)) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  return null;
}

function normalizeUnit(raw?: string | null): string {
  const u = String(raw || '').trim().toLowerCase();
  if (!u) return 'pcs';
  if (['pc', 'pcs', 'piece', 'pieces', 'unit', 'units', 'nos', 'no'].includes(u)) return 'pcs';
  if (['pack', 'packs', 'packet', 'packets', 'pouch', 'box', 'jar', 'bottle', 'tin', 'can'].includes(u)) return 'pack';
  if (['kg', 'kgs', 'kilogram', 'kilograms'].includes(u)) return 'kg';
  if (['g', 'gm', 'gms', 'gram', 'grams'].includes(u)) return 'g';
  if (['l', 'lt', 'ltr', 'litre', 'litres', 'liter', 'liters'].includes(u)) return 'L';
  if (['ml', 'millilitre', 'milliliter'].includes(u)) return 'ml';
  return u.slice(0, 20);
}

function normalizePackageSizeKey(raw?: string | null): string {
  if (!raw) return '';
  const cleaned = String(raw).toLowerCase().replace(/\s+/g, '');
  const m = cleaned.match(/^(\d+(?:\.\d+)?)(kg|g|gm|gms|l|ltr|ml)$/);
  if (!m) return cleaned;
  const val = Number(m[1]);
  const unit = m[2];
  if (unit === 'kg') return `${Math.round(val * 1000)}g`;
  if (unit === 'g' || unit === 'gm' || unit === 'gms') return `${Math.round(val)}g`;
  if (unit === 'l' || unit === 'ltr') return `${Math.round(val * 1000)}ml`;
  if (unit === 'ml') return `${Math.round(val)}ml`;
  return cleaned;
}

function normalizeBrandOrVariant(raw?: string | null): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function areProductsDuplicateMatch(
  a: { name?: string | null; brand?: string | null; variant?: string | null; package_size?: string | null },
  b: { name?: string | null; brand?: string | null; variant?: string | null; package_size?: string | null }
): boolean {
  const nameA = normalizeFoodName(String(a.name || ''));
  const nameB = normalizeFoodName(String(b.name || ''));
  if (!nameA || !nameB) return false;
  if (nameA !== nameB) return false;

  const brandA = normalizeBrandOrVariant(a.brand);
  const brandB = normalizeBrandOrVariant(b.brand);
  if (brandA && brandB && brandA !== brandB) return false;

  const variantA = normalizeBrandOrVariant(a.variant);
  const variantB = normalizeBrandOrVariant(b.variant);
  if (variantA && variantB && variantA !== variantB) return false;

  const sizeA = normalizePackageSizeKey(a.package_size);
  const sizeB = normalizePackageSizeKey(b.package_size);
  if (sizeA && sizeB && sizeA !== sizeB) return false;

  return true;
}

function parsePngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;
    const marker = buf[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && offset + 7 <= buf.length) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return { width, height };
    }
    offset += segLen;
  }
  return null;
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  const chunkHeader = buf.toString('ascii', 12, 16);
  if (chunkHeader === 'VP8X') {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunkHeader === 'VP8L' && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height };
  }
  if (chunkHeader === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { width, height };
  }
  return null;
}

/**
 * Validate uploaded image strictly by inspecting binary magic bytes and image headers,
 * rather than trusting file extension or MIME string.
 */
export function validateUploadedImage(rawImage: unknown): ImageValidationResult {
  if (typeof rawImage !== 'string' || !rawImage.trim()) {
    return { valid: false, error: 'Image data is required.' };
  }

  const trimmed = rawImage.trim();
  if (trimmed.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 256) {
    return { valid: false, error: 'Image file exceeds the maximum allowed size of 10 MB.' };
  }

  const { data } = stripBase64DataUri(trimmed);
  const cleanB64 = data.replace(/\s+/g, '');
  if (!cleanB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    return { valid: false, error: 'Image payload is corrupted or not valid base64 image data.' };
  }

  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length < MIN_IMAGE_BYTES) {
    return { valid: false, error: 'Image file is empty or corrupted.' };
  }
  if (buf.length > MAX_IMAGE_BYTES) {
    return { valid: false, error: 'Image file exceeds the maximum allowed size of 10 MB.' };
  }

  let detectedMime: 'image/jpeg' | 'image/png' | 'image/webp' | null = null;
  let dims: { width: number; height: number } | null = null;

  // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    detectedMime = 'image/png';
    dims = parsePngDimensions(buf);
  } else if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    detectedMime = 'image/jpeg';
    dims = parseJpegDimensions(buf);
  } else if (
    buf.length >= 16 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    detectedMime = 'image/webp';
    dims = parseWebpDimensions(buf);
  }

  if (!detectedMime) {
    return {
      valid: false,
      error: 'Unsupported file format. Only valid JPEG, PNG, and WebP images are accepted.',
    };
  }

  if (!dims || !Number.isFinite(dims.width) || !Number.isFinite(dims.height)) {
    return {
      valid: false,
      error: 'Image appears corrupted or unreadable (missing valid image dimensions).',
    };
  }

  if (
    dims.width < MIN_DIMENSION ||
    dims.height < MIN_DIMENSION ||
    dims.width > MAX_DIMENSION ||
    dims.height > MAX_DIMENSION ||
    dims.width * dims.height > MAX_PIXELS
  ) {
    return {
      valid: false,
      error: `Image dimensions (${dims.width}x${dims.height}) are outside supported limits (${MIN_DIMENSION}px to ${MAX_DIMENSION}px).`,
    };
  }

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  return {
    valid: true,
    mimeType: detectedMime,
    base64Data: cleanB64,
    byteSize: buf.length,
    width: dims.width,
    height: dims.height,
    sha256,
  };
}

function sanitizeBoundingBox(raw: any): BoundingBox | null {
  if (!raw) return null;

  // Support standard Gemini [ymin, xmin, ymax, xmax] normalized 0..1000 array
  if (Array.isArray(raw) && raw.length === 4 && raw.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    const [ymin, xmin, ymax, xmax] = raw;
    const scale = Math.max(ymin, xmin, ymax, xmax) > 1.5 ? 1000 : 1;
    const x = Math.max(0, Math.min(1, xmin / scale));
    const y = Math.max(0, Math.min(1, ymin / scale));
    const x2 = Math.max(0, Math.min(1, xmax / scale));
    const y2 = Math.max(0, Math.min(1, ymax / scale));
    const width = round2(x2 - x);
    const height = round2(y2 - y);
    if (width <= 0.01 || height <= 0.01) return null;
    return { x: round2(x), y: round2(y), width, height };
  }

  if (typeof raw === 'object') {
    if (
      typeof raw.ymin === 'number' &&
      typeof raw.xmin === 'number' &&
      typeof raw.ymax === 'number' &&
      typeof raw.xmax === 'number'
    ) {
      return sanitizeBoundingBox([raw.ymin, raw.xmin, raw.ymax, raw.xmax]);
    }
    const rx = Number(raw.x);
    const ry = Number(raw.y);
    const rw = Number(raw.width);
    const rh = Number(raw.height);
    if ([rx, ry, rw, rh].every((n) => Number.isFinite(n))) {
      const scale = Math.max(rx, ry, rw, rh) > 1.5 ? 1000 : 1;
      const x = Math.max(0, Math.min(1, rx / scale));
      const y = Math.max(0, Math.min(1, ry / scale));
      const width = Math.max(0, Math.min(1 - x, rw / scale));
      const height = Math.max(0, Math.min(1 - y, rh / scale));
      if (width <= 0.01 || height <= 0.01) return null;
      return { x: round2(x), y: round2(y), width: round2(width), height: round2(height) };
    }
  }

  return null;
}

const PRODUCT_ITEM_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    name: {
      type: Type.STRING,
      nullable: true,
      description: 'Product name visibly identified on the item/package, separate from brand if distinct. Null if unrecognizable.',
    },
    brand: {
      type: Type.STRING,
      nullable: true,
      description: 'Brand name if visibly printed or clearly identifiable. Null if not visible.',
    },
    category: {
      type: Type.STRING,
      description: 'Grocery category such as Dairy, Produce, Bakery, Pantry, Snacks, Beverages, Health Drink Mix, Spices, Frozen, Meat & Eggs, or General.',
    },
    variant: {
      type: Type.STRING,
      nullable: true,
      description: 'Flavour, variant, or type (e.g. Royal Chocolate, Full Cream, Masala) ONLY if visible on packaging. Null otherwise.',
    },
    package_size: {
      type: Type.STRING,
      nullable: true,
      description: 'Net weight or volume (e.g. 500g, 1L, 200ml) ONLY if clearly readable. Null otherwise.',
    },
    visible_quantity: {
      type: Type.NUMBER,
      nullable: true,
      description: 'Count of visible identical units represented by this detection (usually 1). Null if uncertain.',
    },
    unit: {
      type: Type.STRING,
      nullable: true,
      description: 'Inventory unit such as pack, pcs, kg, g, L, ml.',
    },
    manufacturer: {
      type: Type.STRING,
      nullable: true,
      description: 'Manufacturer company name ONLY if clearly printed on the label. Null otherwise.',
    },
    expiry_date: {
      type: Type.STRING,
      nullable: true,
      description: 'Printed expiry/best-before/use-by date normalized to YYYY-MM-DD ONLY if clearly readable. NEVER invent or estimate.',
    },
    mfg_date: {
      type: Type.STRING,
      nullable: true,
      description: 'Printed manufacturing/packed date normalized to YYYY-MM-DD ONLY if clearly readable. Null otherwise.',
    },
    date_type: {
      type: Type.STRING,
      nullable: true,
      description: 'One of: expiry, best_before, use_by, mfg_only, unknown.',
    },
    batch_no: {
      type: Type.STRING,
      nullable: true,
      description: 'Batch/lot number ONLY if clearly readable. Null otherwise.',
    },
    ingredients_text: {
      type: Type.STRING,
      nullable: true,
      description: 'Printed ingredients list ONLY if readable in the photo. Null otherwise.',
    },
    bounding_box: {
      type: Type.OBJECT,
      nullable: true,
      description: 'Approximate normalized object location on a 0..1000 grid (ymin, xmin, ymax, xmax) ONLY when visually localized.',
      properties: {
        ymin: { type: Type.NUMBER },
        xmin: { type: Type.NUMBER },
        ymax: { type: Type.NUMBER },
        xmax: { type: Type.NUMBER },
      },
    },
    confidence: {
      type: Type.NUMBER,
      description: 'Recognition confidence from 0.0 to 1.0.',
    },
    needs_review: {
      type: Type.BOOLEAN,
      description: 'True if text is blurry, occluded, partially visible, or uncertain.',
    },
  },
  required: ['category', 'confidence', 'needs_review'],
};

const SCAN_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    products: {
      type: Type.ARRAY,
      items: PRODUCT_ITEM_SCHEMA,
    },
  },
  required: ['products'],
};

interface IdempotencyRecord {
  response: ConfirmScanResponse;
  processedKeys: Set<string>;
  createdAt: number;
}

class SmartScannerService {
  private visionTestHook: VisionTestHook | null = null;
  private visionTimeoutMs = DEFAULT_VISION_TIMEOUT_MS;
  private idempotencyStore = new Map<string, IdempotencyRecord>();

  setVisionTestHook(hook: VisionTestHook | null) {
    this.visionTestHook = hook;
  }

  setVisionTimeoutMs(ms: number) {
    this.visionTimeoutMs = Math.max(50, Number(ms) || DEFAULT_VISION_TIMEOUT_MS);
  }

  clearIdempotencyCache() {
    this.idempotencyStore.clear();
  }

  private async runVisionProvider(params: {
    mode: ScanMode;
    mimeType: string;
    base64Data: string;
  }): Promise<{ rawText: string; provider: string; model: string }> {
    const timeoutMs = this.visionTimeoutMs;

    const withTimeout = <T>(promise: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new SmartScannerError('AI image recognition timed out. Please retry with a clearer photo.', 504, 'AI_TIMEOUT'));
        }, timeoutMs);
        promise.then(
          (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          }
        );
      });

    if (this.visionTestHook) {
      const rawText = await withTimeout(
        this.visionTestHook({
          mode: params.mode,
          mimeType: params.mimeType,
          base64Data: params.base64Data,
          timeoutMs,
        })
      );
      return { rawText, provider: 'gemini-test-hook', model: MAYA_TEXT_MODEL };
    }

    const ai = getGeminiClient();
    if (!ai) {
      throw new SmartScannerError(
        'AI Vision service is unavailable because GEMINI_API_KEY is not configured on the server.',
        503,
        'AI_UNAVAILABLE'
      );
    }

    const prompt =
      params.mode === 'single_image'
        ? `You are an expert Grocery & Packaged Food Computer Vision Inspector for Kitchen Mate.
Analyze this SINGLE product image carefully and return ONLY valid JSON matching the schema.
STRICT RULES:
1. Extract ONLY factual details visibly present in the photo. NEVER invent or guess expiry dates, manufacturing dates, batch numbers, package sizes, or manufacturers.
2. Keep product name ("name") and brand ("brand") as SEPARATE fields. Example: for a Complan Royal Chocolate 500g box, name="Complan", brand="Complan", category="Health Drink Mix", variant="Royal Chocolate", package_size="500g".
3. If an expiry date or best-before date is NOT clearly printed and legible, set expiry_date to null.
4. If the photo does not show a recognizable food or grocery product, return {"products": []}.
5. Provide bounding_box (ymin, xmin, ymax, xmax in 0..1000) for the main product if clearly localized, otherwise null.
6. Set needs_review=true whenever any label detail is blurry, partially occluded, or confidence < 0.75.`
        : `You are an expert Multi-Product Grocery Haul Computer Vision Detector for Kitchen Mate.
Inspect the ENTIRE image and detect EVERY individual visible food/grocery product separately (e.g. items on a table, pantry shelf, or shopping haul).
STRICT RULES:
1. Generate ONE separate entry in "products" for EACH individual visible physical product instance (if two identical milk packets are visible side by side, emit two separate detections with their own bounding_box so the user can review duplicates!).
2. For each detected product, extract ONLY visible factual details: name, brand (separate field), category, variant (only if visible), package_size (only if readable), visible_quantity (1 per distinct instance), unit, manufacturer (only if readable), expiry_date (YYYY-MM-DD ONLY if printed and readable; NEVER invent!), mfg_date, batch_no, and bounding_box (ymin, xmin, ymax, xmax on 0..1000 grid) when visually localized.
3. Estimate honest recognition confidence (0.0 to 1.0). Mark needs_review=true for uncertain, blurry, or partially occluded products.
4. Never fabricate products that are not visibly present. If no grocery products are visible, return {"products": []}.`;

    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: MAYA_TEXT_MODEL,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: params.mimeType,
                  data: params.base64Data,
                },
              },
              { text: prompt },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: SCAN_RESPONSE_SCHEMA,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        })
      );
      return {
        rawText: String(response.text || ''),
        provider: 'gemini',
        model: MAYA_TEXT_MODEL,
      };
    } catch (err: any) {
      if (err instanceof SmartScannerError) throw err;
      const msg = String(err?.message || 'Vision provider failed');
      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        throw new SmartScannerError(
          'AI Vision quota limit reached. Please try again shortly or verify your API billing tier.',
          429,
          'AI_QUOTA_EXCEEDED'
        );
      }
      if (msg.includes('403') || msg.includes('API_KEY_INVALID')) {
        throw new SmartScannerError(
          'AI Vision authentication failed. Please check GEMINI_API_KEY configuration.',
          502,
          'AI_AUTH_ERROR'
        );
      }
      throw new SmartScannerError(
        'AI Vision could not process this image right now. Please retry.',
        502,
        'AI_UPSTREAM_ERROR'
      );
    }
  }

  private parseAndNormalizeVisionOutput(rawText: string, mode: ScanMode): Omit<DetectedProductCandidate, 'duplicate_info'>[] {
    const extracted = extractJson(rawText);
    if (!extracted) {
      throw new SmartScannerError(
        'AI Vision returned an unreadable response format. Please retry scanning.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    let parsed: any;
    try {
      parsed = JSON.parse(extracted);
    } catch {
      throw new SmartScannerError(
        'AI Vision returned malformed JSON data. Please retry scanning.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    let rawList: any[] = [];
    if (Array.isArray(parsed)) {
      rawList = parsed;
    } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.products)) {
      rawList = parsed.products;
    } else if (parsed && typeof parsed === 'object' && (parsed.name || parsed.product_name || parsed.brand)) {
      rawList = [parsed];
    } else {
      throw new SmartScannerError(
        'AI Vision response did not match the expected product detection schema.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    const capped = mode === 'single_image' ? rawList.slice(0, 1) : rawList.slice(0, MAX_BULK_ITEMS_PER_REQUEST);
    const normalized: Omit<DetectedProductCandidate, 'duplicate_info'>[] = [];

    capped.forEach((rawItem, idx) => {
      if (!rawItem || typeof rawItem !== 'object') return;

      const name = sanitizeNullableString(rawItem.name ?? rawItem.product_name, 150);
      const brand = sanitizeNullableString(rawItem.brand, 100);
      const variant = sanitizeNullableString(rawItem.variant ?? rawItem.product_variant, 100);
      const packageSize = sanitizeNullableString(rawItem.package_size ?? rawItem.net_quantity ?? rawItem.net_weight, 60);
      const manufacturer = sanitizeNullableString(rawItem.manufacturer, 120);
      const expiryDate = normalizeReadableDate(rawItem.expiry_date ?? rawItem.raw_expiry_text);
      const mfgDate = normalizeReadableDate(rawItem.mfg_date ?? rawItem.raw_mfg_text);
      const batchNo = sanitizeNullableString(rawItem.batch_no, 60);
      const ingredientsText = sanitizeNullableString(rawItem.ingredients_text, 2000);
      const category = sanitizeCategory(rawItem.category);
      const unit = normalizeUnit(rawItem.unit);

      const rawQty = Number(rawItem.visible_quantity ?? rawItem.quantity);
      const visibleQuantity = Number.isFinite(rawQty) && rawQty > 0 && rawQty <= 1000 ? round2(rawQty) : 1;

      const rawConf = Number(rawItem.confidence);
      const confidence = Number.isFinite(rawConf)
        ? Math.max(0, Math.min(1, round2(rawConf > 1 && rawConf <= 100 ? rawConf / 100 : rawConf)))
        : 0.45;
      const confidenceLevel: 'high' | 'medium' | 'low' =
        confidence >= 0.8 ? 'high' : confidence >= 0.55 ? 'medium' : 'low';

      const reviewReasons: string[] = [];
      if (!name) reviewReasons.push('Product name needs manual entry');
      if (!brand) reviewReasons.push('Brand not clearly visible');
      if (!expiryDate) reviewReasons.push('Expiry date not readable — enter manually');
      if (confidence < 0.75) reviewReasons.push('Low/medium AI confidence — verify details');

      const needsReview = Boolean(rawItem.needs_review) || !name || confidence < 0.75;

      let dateType: DetectedProductCandidate['date_type'] = 'unknown';
      const rawDt = String(rawItem.date_type || '').toLowerCase().trim();
      if (expiryDate) {
        if (rawDt === 'best_before' || rawDt === 'use_by' || rawDt === 'expiry') {
          dateType = rawDt;
        } else {
          dateType = 'expiry';
        }
      } else if (mfgDate) {
        dateType = 'mfg_only';
      }

      const bbox = sanitizeBoundingBox(rawItem.bounding_box);

      normalized.push({
        temp_id: `det_${idx + 1}_${crypto.randomBytes(3).toString('hex')}`,
        name,
        brand,
        category,
        variant,
        package_size: packageSize,
        visible_quantity: visibleQuantity,
        unit,
        manufacturer,
        expiry_date: expiryDate,
        mfg_date: mfgDate,
        date_type: dateType,
        batch_no: batchNo,
        ingredients_text: ingredientsText,
        bounding_box: bbox,
        confidence,
        confidence_level: confidenceLevel,
        needs_review: needsReview,
        review_reasons: reviewReasons,
      });
    });

    return normalized;
  }

  private attachDuplicateInfo(
    sessionId: string,
    items: Omit<DetectedProductCandidate, 'duplicate_info'>[]
  ): DetectedProductCandidate[] {
    const activeInventory = inventoryService.getInventory(sessionId, null, 'active');

    // Group in-image duplicates without merging different brands, variants, or package sizes
    const inImageGroups: Array<{ groupId: string; indices: number[] }> = [];
    items.forEach((cand, idx) => {
      if (!cand.name) return;
      let matchedGroup: { groupId: string; indices: number[] } | undefined;
      for (const grp of inImageGroups) {
        const rep = items[grp.indices[0]];
        if (areProductsDuplicateMatch(rep, cand)) {
          matchedGroup = grp;
          break;
        }
      }
      if (matchedGroup) {
        matchedGroup.indices.push(idx);
      } else {
        inImageGroups.push({ groupId: `img_grp_${inImageGroups.length + 1}`, indices: [idx] });
      }
    });

    const idxToGroup = new Map<number, { groupId: string; count: number }>();
    for (const grp of inImageGroups) {
      if (grp.indices.length > 1) {
        for (const i of grp.indices) {
          idxToGroup.set(i, { groupId: grp.groupId, count: grp.indices.length });
        }
      }
    }

    return items.map((cand, idx) => {
      const existingMatches = cand.name
        ? activeInventory
            .filter((inv) => areProductsDuplicateMatch(cand, inv))
            .map((inv) => ({
              inventory_id: inv.id,
              name: inv.name,
              brand: inv.brand ?? null,
              variant: inv.variant ?? null,
              package_size: inv.package_size ?? null,
              quantity: inv.quantity,
              unit: inv.unit,
              expiry_date: inv.expiry_date,
            }))
        : [];

      const imgDup = idxToGroup.get(idx);
      const hasInImage = Boolean(imgDup);
      const hasExisting = existingMatches.length > 0;
      const kind: DuplicateInfo['kind'] =
        hasInImage && hasExisting
          ? 'both'
          : hasExisting
          ? 'existing_inventory'
          : hasInImage
          ? 'in_image'
          : 'none';

      const duplicate_info: DuplicateInfo = {
        is_duplicate: hasInImage || hasExisting,
        kind,
        in_image_group_id: imgDup ? imgDup.groupId : null,
        in_image_count: imgDup ? imgDup.count : 1,
        existing_matches: existingMatches,
        recommended_resolution: hasExisting ? 'increase_quantity' : 'add_separate',
      };

      return {
        ...cand,
        duplicate_info,
      };
    });
  }

  async analyzeImage(params: {
    sessionId: string;
    mode: ScanMode;
    imageData: unknown;
  }): Promise<SmartScanAnalysisResult> {
    if (!params.sessionId || !params.sessionId.trim()) {
      throw new SmartScannerError('Authentication session is required to scan products.', 401, 'UNAUTHORIZED');
    }

    const validation = validateUploadedImage(params.imageData);
    if (!validation.valid || !validation.mimeType || !validation.base64Data) {
      throw new SmartScannerError(validation.error || 'Invalid image uploaded.', 400, 'INVALID_IMAGE');
    }

    const { rawText, provider, model } = await this.runVisionProvider({
      mode: params.mode,
      mimeType: validation.mimeType,
      base64Data: validation.base64Data,
    });

    const normalized = this.parseAndNormalizeVisionOutput(rawText, params.mode);
    const enriched = this.attachDuplicateInfo(params.sessionId, normalized);

    const scanId = `scan_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const needsReviewCount = enriched.filter((p) => p.needs_review).length;
    const duplicateCount = enriched.filter((p) => p.duplicate_info.is_duplicate).length;

    const message =
      enriched.length === 0
        ? 'No grocery products could be confidently recognized in this image. You can retry with a clearer photo or add items manually.'
        : params.mode === 'single_image'
        ? `Recognized ${enriched[0].name || 'a product'} — please review and confirm before saving.`
        : `Detected ${enriched.length} product${enriched.length > 1 ? 's' : ''} — review, resolve any duplicates, and confirm before saving.`;

    return {
      scan_id: scanId,
      mode: params.mode,
      provider,
      model,
      image_meta: {
        mime_type: validation.mimeType,
        byte_size: validation.byteSize!,
        width: validation.width!,
        height: validation.height!,
        sha256: validation.sha256!,
      },
      products: enriched,
      summary: {
        detected_count: enriched.length,
        needs_review_count: needsReviewCount,
        duplicate_count: duplicateCount,
      },
      requires_confirmation: true,
      safety_disclaimer:
        'AI vision only extracts visible details and never invents expiry dates or hidden allergens. Verify before saving.',
      message,
    };
  }

  confirmScannedProducts(params: {
    sessionId: string;
    mode: ScanMode;
    scanId?: string | null;
    submissionId?: string | null;
    items: ConfirmScannedItemInput[];
    defaultStoreName?: string | null;
    defaultPurchaseDate?: string | null;
  }): ConfirmScanResponse {
    if (!params.sessionId || !params.sessionId.trim()) {
      throw new SmartScannerError('Authentication session is required to save scanned products.', 401, 'UNAUTHORIZED');
    }

    const rawItems = Array.isArray(params.items) ? params.items : [];
    if (rawItems.length === 0) {
      throw new SmartScannerError('Select at least one confirmed product to save.', 400, 'EMPTY_SELECTION');
    }
    if (rawItems.length > MAX_BULK_ITEMS_PER_REQUEST) {
      throw new SmartScannerError(
        `Too many items in one batch (max ${MAX_BULK_ITEMS_PER_REQUEST}).`,
        400,
        'BATCH_TOO_LARGE'
      );
    }

    const submissionId =
      String(params.submissionId || '').trim().slice(0, 100) ||
      `sub_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const idempotencyKey = `${params.sessionId}:${submissionId}`;
    const existingRecord = this.idempotencyStore.get(idempotencyKey);

    // Full replay protection: if this exact submission already finished without failures, return prior result safely
    if (existingRecord && !existingRecord.response.partial_failure) {
      return {
        ...existingRecord.response,
        idempotent_replay: true,
      };
    }

    const processedKeys = existingRecord ? new Set(existingRecord.processedKeys) : new Set<string>();
    const added: any[] = [];
    const updated: any[] = [];
    const skipped: Array<{ client_key: string; name: string; reason: string }> = [];
    const failed: Array<{ client_key: string; name: string; error: string }> = [];

    const defaultStore = sanitizeNullableString(params.defaultStoreName, 100);
    const defaultPurchaseDate = normalizeReadableDate(params.defaultPurchaseDate);

    rawItems.forEach((raw, idx) => {
      const clientKey = String(raw?.client_key || `item_${idx}`).trim();
      const rawName = String(raw?.name || '').trim();

      if (raw?.include === false) {
        skipped.push({ client_key: clientKey, name: rawName || `Item #${idx + 1}`, reason: 'Excluded by user' });
        return;
      }

      if (processedKeys.has(clientKey)) {
        skipped.push({
          client_key: clientKey,
          name: rawName || `Item #${idx + 1}`,
          reason: 'Already saved in previous attempt (duplicate prevented)',
        });
        return;
      }

      const duplicateAction: DuplicateResolution =
        raw?.duplicate_action === 'increase_quantity' || raw?.duplicate_action === 'ignore'
          ? raw.duplicate_action
          : 'add_separate';

      if (duplicateAction === 'ignore') {
        processedKeys.add(clientKey);
        skipped.push({ client_key: clientKey, name: rawName || `Item #${idx + 1}`, reason: 'Ignored as duplicate' });
        return;
      }

      // Per-item validation so one invalid item does not corrupt valid items in bulk save
      if (!rawName || rawName.length > 150) {
        failed.push({
          client_key: clientKey,
          name: rawName || `Item #${idx + 1}`,
          error: 'Product name is required and must be 150 characters or fewer.',
        });
        return;
      }

      const qty = Number(raw?.quantity !== undefined && raw?.quantity !== null ? raw.quantity : 1);
      if (Number.isNaN(qty) || qty <= 0 || qty > 100000) {
        failed.push({
          client_key: clientKey,
          name: rawName,
          error: 'Quantity must be greater than zero and within reasonable limits.',
        });
        return;
      }

      const costRaw = raw?.cost !== undefined && raw?.cost !== null ? raw.cost : raw?.price ?? 0;
      const costVal = Number(costRaw);
      if (Number.isNaN(costVal) || costVal < 0 || costVal > 1000000) {
        failed.push({
          client_key: clientKey,
          name: rawName,
          error: 'Purchase price cannot be negative or exceed reasonable limits.',
        });
        return;
      }

      const expRaw = raw?.expiry_date ? String(raw.expiry_date).trim() : null;
      let cleanExp: string | null = null;
      if (expRaw && !['none', 'null', 'undefined', ''].includes(expRaw.toLowerCase())) {
        cleanExp = normalizeReadableDate(expRaw);
        if (!cleanExp) {
          failed.push({
            client_key: clientKey,
            name: rawName,
            error: 'Expiry date must be a valid YYYY-MM-DD date.',
          });
          return;
        }
      }

      const mfgRaw = raw?.mfg_date ? String(raw.mfg_date).trim() : null;
      let cleanMfg: string | null = null;
      if (mfgRaw && !['none', 'null', 'undefined', ''].includes(mfgRaw.toLowerCase())) {
        cleanMfg = normalizeReadableDate(mfgRaw);
        if (!cleanMfg) {
          failed.push({
            client_key: clientKey,
            name: rawName,
            error: 'Manufacturing date must be a valid YYYY-MM-DD date.',
          });
          return;
        }
      }

      const purchaseDateRaw = raw?.purchase_date ? String(raw.purchase_date).trim() : null;
      let cleanPurchaseDate: string | null = defaultPurchaseDate;
      if (purchaseDateRaw && !['none', 'null', 'undefined', ''].includes(purchaseDateRaw.toLowerCase())) {
        cleanPurchaseDate = normalizeReadableDate(purchaseDateRaw);
        if (!cleanPurchaseDate) {
          failed.push({
            client_key: clientKey,
            name: rawName,
            error: 'Purchase date must be a valid YYYY-MM-DD date.',
          });
          return;
        }
      }

      const category = sanitizeCategory(raw?.category);
      const unit = normalizeUnit(raw?.unit);
      const brand = sanitizeNullableString(raw?.brand, 100);
      const variant = sanitizeNullableString(raw?.variant, 100);
      const packageSize = sanitizeNullableString(raw?.package_size, 60);
      const manufacturer = sanitizeNullableString(raw?.manufacturer, 120);
      const batchNo = sanitizeNullableString(raw?.batch_no, 60);
      const storeName = sanitizeNullableString(raw?.store_name, 100) || defaultStore;

      if (duplicateAction === 'increase_quantity') {
        const targetId = Number(raw?.target_inventory_id);
        const targetItem = store.inventory.find(
          (i) => i.session_id === params.sessionId && i.id === targetId && i.status === 'active'
        );
        if (!targetItem) {
          failed.push({
            client_key: clientKey,
            name: rawName,
            error: 'Target inventory item not found or not owned by your account.',
          });
          return;
        }

        const newQty = round2(Number(targetItem.quantity || 0) + qty);
        const newInitQty = round2(Math.max(Number(targetItem.initial_quantity || 0) + qty, newQty));
        const newCost = costVal > 0 ? round2(Number(targetItem.cost || 0) + costVal) : targetItem.cost;

        const patch: Record<string, any> = {
          quantity: newQty,
          initial_quantity: newInitQty,
          cost: newCost,
        };
        if (cleanExp && !targetItem.expiry_date) {
          patch.expiry_date = cleanExp;
          patch.expiry_source = params.mode === 'bulk_image' ? 'smart_scan_bulk' : 'smart_scan_single';
        }
        if (brand && !targetItem.brand) patch.brand = brand;
        if (variant && !targetItem.variant) patch.variant = variant;
        if (packageSize && !targetItem.package_size) patch.package_size = packageSize;
        if (storeName && !targetItem.store_name) patch.store_name = storeName;

        const updatedItem = inventoryService.updateItem(params.sessionId, targetItem.id, patch);
        if (!updatedItem) {
          failed.push({
            client_key: clientKey,
            name: rawName,
            error: 'Failed to increase quantity on existing inventory item.',
          });
          return;
        }
        processedKeys.add(clientKey);
        updated.push({ ...updatedItem, client_key: clientKey, added_quantity: qty });
        return;
      }

      // Standard add via existing inventoryService (preserves reminders, price intel, Use First, Food Rescue, Cart sync)
      const created = inventoryService.addItem({
        sessionId: params.sessionId,
        name: rawName,
        brand,
        variant,
        packageSize,
        manufacturer,
        mfgDate: cleanMfg,
        batchNo,
        category,
        quantity: qty,
        unit,
        expiryDate: cleanExp,
        dateType: raw?.date_type ? String(raw.date_type).trim() : cleanExp ? 'expiry' : 'unknown',
        expiryConfidence: cleanExp ? 'verified' : 'manual',
        expirySource: params.mode === 'bulk_image' ? 'smart_scan_bulk' : 'smart_scan_single',
        scanMode: params.mode,
        scanConfidence:
          raw?.confidence !== undefined && raw?.confidence !== null ? Number(raw.confidence) : null,
        scanId: params.scanId ?? null,
        cost: costVal,
        purchaseDate: cleanPurchaseDate,
        storeName,
      });

      processedKeys.add(clientKey);
      added.push({ ...created, client_key: clientKey });
    });

    // Record compact scan history entry (no private image bytes stored!)
    const savedItemsCount = added.length + updated.length;
    if (savedItemsCount > 0) {
      const lead = added[0] || updated[0];
      store.productScans.push({
        id: store.nextId('scan'),
        session_id: params.sessionId,
        barcode: null,
        product_name:
          savedItemsCount === 1
            ? lead.name
            : `${lead.name} + ${savedItemsCount - 1} more`,
        brand: lead.brand || (params.mode === 'bulk_image' ? 'Bulk Smart Scan' : 'Smart Scan'),
        ingredients_text: null,
        health_score: null,
        verdict:
          params.mode === 'bulk_image'
            ? `Bulk Scan: ${added.length} added${updated.length ? `, ${updated.length} merged` : ''}`
            : `Single Scan: ${updated.length ? 'Quantity updated' : 'Added to pantry'}`,
        analysis: {
          scan_id: params.scanId || null,
          submission_id: submissionId,
          mode: params.mode,
          added_ids: added.map((a) => a.id),
          updated_ids: updated.map((u) => u.id),
        },
        scanned_at: nowTimestamp(),
      });

      store.persistSessionToDb(params.sessionId);

      void notificationEventService.emitEvent({
        sessionId: params.sessionId,
        category: 'inventory',
        eventType: params.mode === 'bulk_image' ? 'scanner.bulk_saved' : 'scanner.single_saved',
        priority: 'normal',
        title: params.mode === 'bulk_image' ? 'Bulk Smart Scan Saved' : 'Smart Scan Saved',
        message: `Saved ${savedItemsCount} product${savedItemsCount > 1 ? 's' : ''} to your pantry${failed.length ? ` (${failed.length} failed)` : ''}.`,
        actionLabel: 'View Pantry',
        actionUrl: '/kitchen',
        dedupeKey: `scan_saved:${submissionId}`,
      });
    }

    const response: ConfirmScanResponse = {
      submission_id: submissionId,
      scan_id: params.scanId || null,
      mode: params.mode,
      idempotent_replay: false,
      partial_failure: failed.length > 0,
      summary: {
        requested: rawItems.length,
        added: added.length,
        updated: updated.length,
        skipped: skipped.length,
        failed: failed.length,
      },
      added,
      updated,
      skipped,
      failed,
    };

    if (this.idempotencyStore.size >= MAX_IDEMPOTENCY_ENTRIES) {
      const oldestKey = this.idempotencyStore.keys().next().value;
      if (oldestKey) this.idempotencyStore.delete(oldestKey);
    }
    this.idempotencyStore.set(idempotencyKey, {
      response,
      processedKeys,
      createdAt: Date.now(),
    });

    return response;
  }

  /**
   * Real-inventory analytics helper used by Maya AI (Phase 7) to answer questions about
   * scanned items, items added today, scanned items expiring soon, items missing expiry dates,
   * and possible duplicates in the user's pantry.
   */
  getScannedInventoryInsights(sessionId: string) {
    const active = inventoryService.getInventory(sessionId, null, 'active');
    const todayPrefix = todayDateStr(0);

    const isScannerItem = (item: any) =>
      Boolean(
        item.scan_mode ||
          ['smart_scan_single', 'smart_scan_bulk', 'package_scan', 'receipt_confirmed'].includes(
            String(item.expiry_source || '')
          )
      );

    const addedToday = active.filter((i) => String(i.added_at || '').startsWith(todayPrefix));
    const scannedAll = active.filter(isScannerItem);
    const scannedToday = addedToday.filter(isScannerItem);
    const scannedExpiringSoon = scannedAll.filter((i) => ['expired', 'today', 'soon'].includes(i.status));
    const needsExpiryDate = active.filter((i) => !i.expiry_date || i.status === 'unknown');

    // Find possible duplicates within the user's active inventory (respecting brand/variant/package_size)
    const duplicateGroups: Array<{ key: string; items: any[] }> = [];
    for (const item of active) {
      let placed = false;
      for (const grp of duplicateGroups) {
        if (areProductsDuplicateMatch(grp.items[0], item)) {
          grp.items.push(item);
          placed = true;
          break;
        }
      }
      if (!placed) {
        duplicateGroups.push({ key: normalizeFoodName(item.name), items: [item] });
      }
    }
    const possibleDuplicates = duplicateGroups
      .filter((g) => g.items.length > 1)
      .map((g) => ({
        product_name: g.items[0].name,
        brand: g.items[0].brand || null,
        variant: g.items[0].variant || null,
        package_size: g.items[0].package_size || null,
        count: g.items.length,
        total_quantity: round2(g.items.reduce((s, it) => s + Number(it.quantity || 0), 0)),
        unit: g.items[0].unit,
        items: g.items.map((it) => ({
          id: it.id,
          name: it.name,
          brand: it.brand || null,
          quantity: it.quantity,
          unit: it.unit,
          expiry_date: it.expiry_date,
        })),
      }));

    return {
      today: todayPrefix,
      total_active: active.length,
      added_today_count: addedToday.length,
      added_today: addedToday,
      scanned_total_count: scannedAll.length,
      scanned_today_count: scannedToday.length,
      scanned_today: scannedToday,
      scanned_expiring_soon_count: scannedExpiringSoon.length,
      scanned_expiring_soon: scannedExpiringSoon,
      needs_expiry_count: needsExpiryDate.length,
      needs_expiry_items: needsExpiryDate,
      possible_duplicates_count: possibleDuplicates.length,
      possible_duplicates: possibleDuplicates,
    };
  }
}

export const smartScannerService = new SmartScannerService();
