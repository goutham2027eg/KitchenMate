import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Unsubscribe,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

// ─────────────────────────────────────────────────────────────────────────────
// Initialize Firebase SDK with provisioned Enterprise Firestore Database ID
// ─────────────────────────────────────────────────────────────────────────────

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

// ─────────────────────────────────────────────────────────────────────────────
// Structured Firestore Error Handling (Mandatory per Skill Guidelines)
// ─────────────────────────────────────────────────────────────────────────────

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// ─────────────────────────────────────────────────────────────────────────────
// Startup Firestore Connectivity Verification
// ─────────────────────────────────────────────────────────────────────────────

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

// ─────────────────────────────────────────────────────────────────────────────
// Payload Sanitizers Synchronized Verbatim with firebase-blueprint.json
// ─────────────────────────────────────────────────────────────────────────────

const ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;

function clampStr(val: unknown, maxLen: number, fallback = ''): string {
  const s = String(val ?? fallback).trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampStringList(val: unknown, maxItems: number, maxItemLen = 140): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((item) => clampStr(item, maxItemLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

function safeDocId(prefix: string, rawId: string | number): string {
  const cleaned = `${prefix}_${String(rawId)}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 120);
  return ID_PATTERN.test(cleaned) ? cleaned : `${prefix}_${Date.now()}`;
}

interface CloudSyncState {
  authReady: boolean;
  user: User | null;
  syncing: boolean;
  lastSyncedAt: string | null;
  pantryCount: number;
  cartCount: number;
  searchHistory: Array<{
    id: string;
    query: string;
    mode: string;
    answerSummary: string;
    sources: Array<{ title: string; uri: string }>;
  }>;
  unsubscribers: Unsubscribe[];
  syncTimer: ReturnType<typeof setTimeout> | null;
  isHydrating: boolean;
  knownPantryIds: Set<string>;
  knownCartIds: Set<string>;
  knownPurchaseIds: Set<string>;
  hasMealPlanDoc: boolean;
  hasUserDoc: boolean;
}

const state: CloudSyncState = {
  authReady: false,
  user: null,
  syncing: false,
  lastSyncedAt: null,
  pantryCount: 0,
  cartCount: 0,
  searchHistory: [],
  unsubscribers: [],
  syncTimer: null,
  isHydrating: false,
  knownPantryIds: new Set(),
  knownCartIds: new Set(),
  knownPurchaseIds: new Set(),
  hasMealPlanDoc: false,
  hasUserDoc: false,
};

function notifyToast(message: string, type: 'success' | 'info' | 'warning' | 'error' = 'info') {
  const w = window as any;
  if (typeof w.showToast === 'function') {
    w.showToast(message, type);
  }
}

function getCsrfToken(): string {
  const w = window as any;
  if (w.csrfToken) return w.csrfToken;
  const meta = document.querySelector('meta[name="csrf-token"]');
  return meta?.getAttribute('content') || '';
}

function updateAuthUI() {
  const signedIn = Boolean(state.user);
  const user = state.user;

  // Sidebar account block
  const signedOutBox = document.getElementById('kmAuthSignedOut');
  const signedInBox = document.getElementById('kmAuthSignedIn');
  const avatarEl = document.getElementById('kmAuthAvatar') as HTMLImageElement | null;
  const nameEl = document.getElementById('kmAuthName');
  const emailEl = document.getElementById('kmAuthEmail');
  const statusEl = document.getElementById('kmCloudSyncStatus');

  if (signedOutBox) signedOutBox.classList.toggle('hidden', signedIn);
  if (signedInBox) signedInBox.classList.toggle('hidden', !signedIn);

  if (signedIn && user) {
    if (nameEl) nameEl.textContent = user.displayName || 'Kitchen Member';
    if (emailEl) emailEl.textContent = user.email || '';
    if (avatarEl) {
      if (user.photoURL) {
        avatarEl.src = user.photoURL;
        avatarEl.classList.remove('hidden');
      } else {
        avatarEl.classList.add('hidden');
      }
    }
  }

  if (statusEl) {
    if (!signedIn) {
      statusEl.textContent = 'Local Session';
    } else if (state.syncing) {
      statusEl.textContent = 'Syncing to Cloud...';
    } else if (state.lastSyncedAt) {
      statusEl.textContent = `Cloud Synced · ${state.lastSyncedAt}`;
    } else {
      statusEl.textContent = 'Firestore Connected';
    }
  }

  // Mobile header auth button
  const mobileAuthBtn = document.getElementById('kmMobileAuthBtn');
  if (mobileAuthBtn) {
    mobileAuthBtn.textContent = signedIn
      ? (user?.displayName?.split(' ')[0] || 'Account')
      : 'Sign In';
    mobileAuthBtn.setAttribute(
      'title',
      signedIn ? `Signed in as ${user?.email || ''}` : 'Sign in with Google'
    );
  }

  // Settings page account card (if currently mounted)
  const settingsStatus = document.getElementById('settingsCloudStatus');
  const settingsSignInBtn = document.getElementById('settingsGoogleSignInBtn');
  const settingsSignOutBtn = document.getElementById('settingsGoogleSignOutBtn');
  const settingsSyncNowBtn = document.getElementById('settingsSyncNowBtn');
  if (settingsStatus) {
    settingsStatus.textContent = signedIn
      ? `Signed in as ${user?.displayName || 'User'} (${user?.email || ''}) — Firestore Cloud Sync active.`
      : 'Not signed in. Sign in with Google to save your pantry, cart, meal plan, and price history to Firestore across devices.';
  }
  if (settingsSignInBtn) settingsSignInBtn.classList.toggle('hidden', signedIn);
  if (settingsSignOutBtn) settingsSignOutBtn.classList.toggle('hidden', !signedIn);
  if (settingsSyncNowBtn) settingsSyncNowBtn.classList.toggle('hidden', !signedIn);

  window.dispatchEvent(
    new CustomEvent('km:auth-changed', {
      detail: {
        signedIn,
        user: user
          ? {
              uid: user.uid,
              displayName: user.displayName,
              email: user.email,
              photoURL: user.photoURL,
            }
          : null,
        searchHistory: state.searchHistory,
      },
    })
  );
}

function clearRealtimeListeners() {
  for (const unsub of state.unsubscribers) {
    try {
      unsub();
    } catch {
      // ignore cleanup error
    }
  }
  state.unsubscribers = [];
  state.knownPantryIds.clear();
  state.knownCartIds.clear();
  state.knownPurchaseIds.clear();
  state.hasMealPlanDoc = false;
  state.hasUserDoc = false;
  state.searchHistory = [];
}

// ─────────────────────────────────────────────────────────────────────────────
// Hydrate Express Session from Firestore (On Sign-In)
// ─────────────────────────────────────────────────────────────────────────────

async function loadCloudSnapshot(uid: string) {
  const userPath = `users/${uid}`;
  let userSnap;
  try {
    userSnap = await getDoc(doc(db, 'users', uid));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  if (!userSnap.exists()) {
    state.hasUserDoc = false;
    return null;
  }
  state.hasUserDoc = true;
  const userData = userSnap.data();

  const readSubcollection = async (sub: string) => {
    const colPath = `users/${uid}/${sub}`;
    try {
      const q = query(collection(db, 'users', uid, sub), where('ownerId', '==', uid));
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, colPath);
    }
  };

  const [pantryDocs, cartDocs, mealPlanDocs, purchaseDocs, searchDocs] = await Promise.all([
    readSubcollection('pantryItems'),
    readSubcollection('cartItems'),
    readSubcollection('mealPlans'),
    readSubcollection('purchases'),
    readSubcollection('searchHistory'),
  ]);

  state.knownPantryIds = new Set(pantryDocs.map((d: any) => d._docId));
  state.knownCartIds = new Set(cartDocs.map((d: any) => d._docId));
  state.knownPurchaseIds = new Set(purchaseDocs.map((d: any) => d._docId));
  state.hasMealPlanDoc = mealPlanDocs.some((d: any) => d._docId === 'active');

  state.searchHistory = searchDocs
    .map((d: any) => ({
      id: d._docId,
      query: String(d.query || ''),
      mode: String(d.mode || 'general'),
      answerSummary: String(d.answerSummary || ''),
      sources: Array.isArray(d.sources) ? d.sources : [],
    }))
    .slice(0, 12);

  return {
    profile: userData,
    pantryItems: pantryDocs,
    cartItems: cartDocs,
    mealPlan: mealPlanDocs.find((d: any) => d._docId === 'active') || null,
    purchases: purchaseDocs,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Persist Current Express Session Snapshot -> Firestore (Strict Schema Safe)
// ─────────────────────────────────────────────────────────────────────────────

async function syncServerToFirestore(silent = true): Promise<void> {
  const user = state.user;
  if (!user || !user.emailVerified || state.isHydrating) return;

  state.syncing = true;
  updateAuthUI();

  try {
    const resp = await fetch('/api/settings/export', { credentials: 'same-origin' });
    if (!resp.ok) throw new Error(`Export failed with HTTP ${resp.status}`);
    const data = await resp.json();

    const uid = user.uid;
    const prof = data.user_profile || {};
    const health = data.health_profile || {};
    const cartCfg = data.cart_settings || {};

    // 1. Upsert Parent /users/{uid} FIRST (Master Gate requirement)
    const userDocRef = doc(db, 'users', uid);
    const userPayloadBase = {
      ownerId: uid,
      displayName: clampStr(user.displayName || 'Kitchen Member', 120, 'Kitchen Member'),
      email: clampStr(user.email || '', 254),
      photoURL: clampStr(user.photoURL || '', 500),
      theme: prof.theme === 'light' ? 'light' : 'dark',
      language: clampStr(prof.language || 'en', 16, 'en'),
      dietMode: clampStr(health.diet || prof.diet_mode || 'non-veg', 32, 'non-veg'),
      skillLevel: clampStr(prof.skill_level || 'intermediate', 32, 'intermediate'),
      allergies: clampStringList(health.allergies || prof.allergies || [], 20),
      conditions: clampStringList(health.conditions || [], 20),
      dailyCalorieTarget: clampNum(prof.daily_calorie_target, 800, 6000, 2000),
      dailyProteinTarget: clampNum(prof.daily_protein_target, 10, 400, 65),
      budgetLimit: clampNum(cartCfg.budget_limit, 0, 500000, 2500),
      budgetCurrency: clampStr(cartCfg.budget_currency || '₹', 8, '₹'),
      autoReplenishEnabled: Boolean(cartCfg.auto_replenish_enabled ?? true),
      thresholdDays: clampNum(cartCfg.threshold_days, 0, 30, 3),
      updatedAt: serverTimestamp(),
    };

    try {
      if (state.hasUserDoc) {
        const { ownerId: _omitOwner, ...updateFields } = userPayloadBase;
        await updateDoc(userDocRef, updateFields);
      } else {
        await setDoc(userDocRef, {
          ...userPayloadBase,
          createdAt: serverTimestamp(),
        });
        state.hasUserDoc = true;
      }
    } catch (err) {
      // If local flag was stale, check existence once and retry properly
      const existsSnap = await getDoc(userDocRef);
      if (existsSnap.exists()) {
        state.hasUserDoc = true;
        const { ownerId: _omitOwner, ...updateFields } = userPayloadBase;
        await updateDoc(userDocRef, updateFields).catch((e) =>
          handleFirestoreError(e, OperationType.UPDATE, `users/${uid}`)
        );
      } else {
        handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
      }
    }

    // 2. Sync Pantry Items -> /users/{uid}/pantryItems/{itemId}
    const serverPantry: any[] = Array.isArray(data.kitchen_inventory) ? data.kitchen_inventory : [];
    const activePantryDocIds = new Set<string>();
    for (const item of serverPantry.slice(0, 120)) {
      const docId = safeDocId('item', item.id ?? item.name);
      activePantryDocIds.add(docId);
      const itemRef = doc(db, 'users', uid, 'pantryItems', docId);
      const status =
        item.status === 'consumed' || item.status === 'discarded' ? item.status : 'active';
      const baseFields = {
        legacyId: clampNum(item.id, 0, 10000000, 0),
        name: clampStr(item.name || 'Pantry Item', 140, 'Pantry Item'),
        category: clampStr(item.category || 'General', 60, 'General'),
        quantity: clampNum(item.quantity, 0, 100000, 1),
        initialQuantity: clampNum(item.initial_quantity ?? item.quantity, 0, 100000, 1),
        unit: clampStr(item.unit || 'pcs', 32, 'pcs'),
        expiryDate: clampStr(item.expiry_date || '', 32),
        dateType: clampStr(item.date_type || 'best_before', 32, 'best_before'),
        status,
        cost: clampNum(item.cost, 0, 1000000, 0),
        purchaseDate: clampStr(item.purchase_date || '', 32),
        storeName: clampStr(item.store_name || '', 100),
        updatedAt: serverTimestamp(),
      };

      const itemPath = `users/${uid}/pantryItems/${docId}`;
      try {
        if (state.knownPantryIds.has(docId)) {
          // Terminal state guard: skip updating if already discarded on server
          if (status !== 'discarded') {
            await updateDoc(itemRef, baseFields);
          }
        } else {
          await setDoc(itemRef, {
            ownerId: uid,
            ...baseFields,
            createdAt: serverTimestamp(),
          });
          state.knownPantryIds.add(docId);
        }
      } catch (err) {
        // Ignore terminal-state lock if item was already discarded in Firestore
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('Missing or insufficient permissions') || status !== 'discarded') {
          handleFirestoreError(
            err,
            state.knownPantryIds.has(docId) ? OperationType.UPDATE : OperationType.CREATE,
            itemPath
          );
        }
      }
    }

    // Delete removed pantry docs
    for (const oldId of Array.from(state.knownPantryIds)) {
      if (!activePantryDocIds.has(oldId)) {
        const delPath = `users/${uid}/pantryItems/${oldId}`;
        try {
          await deleteDoc(doc(db, 'users', uid, 'pantryItems', oldId));
          state.knownPantryIds.delete(oldId);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, delPath);
        }
      }
    }

    // 3. Sync Smart Cart Items -> /users/{uid}/cartItems/{cartItemId}
    const serverCart: any[] = Array.isArray(data.shopping_cart) ? data.shopping_cart : [];
    const activeCartDocIds = new Set<string>();
    for (const c of serverCart.slice(0, 100)) {
      const docId = safeDocId('cart', c.id ?? c.name);
      activeCartDocIds.add(docId);
      const cartRef = doc(db, 'users', uid, 'cartItems', docId);
      const baseFields = {
        legacyId: clampNum(c.id, 0, 10000000, 0),
        name: clampStr(c.name || 'Grocery Item', 140, 'Grocery Item'),
        quantity: clampNum(c.quantity, 0, 100000, 1),
        unit: clampStr(c.unit || 'pcs', 32, 'pcs'),
        isChecked: Boolean(c.is_checked),
        origin: clampStr(c.origin || 'manual', 40, 'manual'),
        reason: clampStr(c.reason || '', 240),
        estimatedPrice: clampNum(c.estimated_price, 0, 1000000, 0),
        category: clampStr(c.category || 'General', 60, 'General'),
        updatedAt: serverTimestamp(),
      };

      const cartPath = `users/${uid}/cartItems/${docId}`;
      try {
        if (state.knownCartIds.has(docId)) {
          await updateDoc(cartRef, baseFields);
        } else {
          await setDoc(cartRef, {
            ownerId: uid,
            ...baseFields,
            createdAt: serverTimestamp(),
          });
          state.knownCartIds.add(docId);
        }
      } catch (err) {
        handleFirestoreError(
          err,
          state.knownCartIds.has(docId) ? OperationType.UPDATE : OperationType.CREATE,
          cartPath
        );
      }
    }

    for (const oldCartId of Array.from(state.knownCartIds)) {
      if (!activeCartDocIds.has(oldCartId)) {
        const delPath = `users/${uid}/cartItems/${oldCartId}`;
        try {
          await deleteDoc(doc(db, 'users', uid, 'cartItems', oldCartId));
          state.knownCartIds.delete(oldCartId);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, delPath);
        }
      }
    }

    // 4. Sync Meal Plan -> /users/{uid}/mealPlans/active
    if (data.meal_plan && Array.isArray(data.meal_plan.days)) {
      const mp = data.meal_plan;
      const mpRef = doc(db, 'users', uid, 'mealPlans', 'active');
      const mpFields = {
        focus: clampStr(mp.focus || 'balanced', 40, 'balanced'),
        diet: clampStr(mp.diet || 'non-veg', 40, 'non-veg'),
        engine: clampStr(mp.engine || 'pantry-smart-planner', 60, 'pantry-smart-planner'),
        pantryItemsRescued: clampStringList(mp.pantry_items_rescued || [], 30),
        days: mp.days.slice(0, 7),
        updatedAt: serverTimestamp(),
      };
      const mpPath = `users/${uid}/mealPlans/active`;
      try {
        if (state.hasMealPlanDoc) {
          await updateDoc(mpRef, mpFields);
        } else {
          await setDoc(mpRef, {
            ownerId: uid,
            ...mpFields,
            createdAt: serverTimestamp(),
          });
          state.hasMealPlanDoc = true;
        }
      } catch (err) {
        handleFirestoreError(
          err,
          state.hasMealPlanDoc ? OperationType.UPDATE : OperationType.CREATE,
          mpPath
        );
      }
    }

    // 5. Sync Purchases -> /users/{uid}/purchases/{purchaseId}
    const serverPurchases: any[] = Array.isArray(data.product_purchases)
      ? data.product_purchases
      : [];
    const activePurchaseIds = new Set<string>();
    for (const p of serverPurchases.slice(0, 100)) {
      const docId = safeDocId('purchase', p.id ?? `${p.product_name}_${p.purchase_date}`);
      activePurchaseIds.add(docId);
      const pRef = doc(db, 'users', uid, 'purchases', docId);
      const pFields = {
        legacyId: clampNum(p.id, 0, 10000000, 0),
        productName: clampStr(p.product_name || 'Grocery', 140, 'Grocery'),
        category: clampStr(p.category || 'General', 60, 'General'),
        quantity: clampNum(p.quantity, 0.01, 100000, 1),
        unit: clampStr(p.unit || 'pcs', 32, 'pcs'),
        purchasePrice: clampNum(p.purchase_price, 0, 1000000, 0),
        unitPrice: clampNum(p.unit_price, 0, 1000000, 0),
        purchaseDate: clampStr(p.purchase_date || '', 32),
        storeName: clampStr(p.store_name || '', 100),
        currency: clampStr(p.currency || '₹', 8, '₹'),
        updatedAt: serverTimestamp(),
      };
      const pPath = `users/${uid}/purchases/${docId}`;
      try {
        if (state.knownPurchaseIds.has(docId)) {
          await updateDoc(pRef, pFields);
        } else {
          await setDoc(pRef, {
            ownerId: uid,
            ...pFields,
            createdAt: serverTimestamp(),
          });
          state.knownPurchaseIds.add(docId);
        }
      } catch (err) {
        handleFirestoreError(
          err,
          state.knownPurchaseIds.has(docId) ? OperationType.UPDATE : OperationType.CREATE,
          pPath
        );
      }
    }

    for (const oldPId of Array.from(state.knownPurchaseIds)) {
      if (!activePurchaseIds.has(oldPId)) {
        const delPath = `users/${uid}/purchases/${oldPId}`;
        try {
          await deleteDoc(doc(db, 'users', uid, 'purchases', oldPId));
          state.knownPurchaseIds.delete(oldPId);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, delPath);
        }
      }
    }

    state.lastSyncedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (!silent) {
      notifyToast('Synced kitchen data to Firestore Cloud.', 'success');
    }
  } catch (err) {
    console.error('[Kitchen Mate Cloud Sync]', err);
    if (!silent) {
      notifyToast('Cloud sync failed. Check console for details.', 'error');
    }
  } finally {
    state.syncing = false;
    updateAuthUI();
  }
}

function scheduleCloudSync() {
  if (!state.user || state.isHydrating) return;
  if (state.syncTimer) clearTimeout(state.syncTimer);
  state.syncTimer = setTimeout(() => {
    void syncServerToFirestore(true);
  }, 900);
}

// ─────────────────────────────────────────────────────────────────────────────
// Save Grounded Google Search History to Firestore
// ─────────────────────────────────────────────────────────────────────────────

async function saveSearchHistory(entry: {
  query: string;
  mode: string;
  answer: string;
  sources: Array<{ title: string; uri: string }>;
}): Promise<void> {
  const user = state.user;
  if (!user || !user.emailVerified || !state.hasUserDoc) return;

  const uid = user.uid;
  const docId = safeDocId('search', Date.now());
  const validModes = ['price', 'safety', 'nutrition', 'recipe', 'general'];
  const safeMode = validModes.includes(entry.mode) ? entry.mode : 'general';
  const safeSources = (Array.isArray(entry.sources) ? entry.sources : [])
    .slice(0, 10)
    .map((s) => ({
      title: clampStr(s.title || s.uri, 140),
      uri: clampStr(s.uri || '', 500),
    }))
    .filter((s) => s.uri.length > 0);

  const searchPath = `users/${uid}/searchHistory/${docId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'searchHistory', docId), {
      ownerId: uid,
      query: clampStr(entry.query, 240, 'Kitchen search'),
      mode: safeMode,
      answerSummary: clampStr(entry.answer, 4000),
      sources: safeSources,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, searchPath);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Attach Authenticated Real-Time onSnapshot Listeners
// ─────────────────────────────────────────────────────────────────────────────

function attachRealtimeListeners(uid: string) {
  clearRealtimeListeners();

  const pantryPath = `users/${uid}/pantryItems`;
  const pantryQ = query(collection(db, 'users', uid, 'pantryItems'), where('ownerId', '==', uid));
  state.unsubscribers.push(
    onSnapshot(
      pantryQ,
      (snap) => {
        state.pantryCount = snap.size;
        state.knownPantryIds = new Set(snap.docs.map((d) => d.id));
        state.lastSyncedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        updateAuthUI();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, pantryPath);
      }
    )
  );

  const cartPath = `users/${uid}/cartItems`;
  const cartQ = query(collection(db, 'users', uid, 'cartItems'), where('ownerId', '==', uid));
  state.unsubscribers.push(
    onSnapshot(
      cartQ,
      (snap) => {
        state.cartCount = snap.size;
        state.knownCartIds = new Set(snap.docs.map((d) => d.id));
        updateAuthUI();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, cartPath);
      }
    )
  );

  const searchPath = `users/${uid}/searchHistory`;
  const searchQ = query(collection(db, 'users', uid, 'searchHistory'), where('ownerId', '==', uid));
  state.unsubscribers.push(
    onSnapshot(
      searchQ,
      (snap) => {
        state.searchHistory = snap.docs
          .map((d) => {
            const val = d.data();
            return {
              id: d.id,
              query: String(val.query || ''),
              mode: String(val.mode || 'general'),
              answerSummary: String(val.answerSummary || ''),
              sources: Array.isArray(val.sources) ? val.sources : [],
            };
          })
          .slice(0, 12);
        updateAuthUI();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, searchPath);
      }
    )
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Google Sign-In / Sign-Out & Auth Lifecycle
// ─────────────────────────────────────────────────────────────────────────────

async function signInWithGoogle(): Promise<void> {
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await signInWithPopup(auth, provider);
    if (result.user) {
      notifyToast(`Welcome back, ${result.user.displayName || result.user.email}!`, 'success');
    }
  } catch (err: any) {
    const code = err?.code || '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return;
    }
    console.error('[Firebase Auth] Google Sign-In error:', err);
    notifyToast(`Google Sign-In failed: ${err?.message || 'Please try again.'}`, 'error');
  }
}

async function signOutUser(): Promise<void> {
  try {
    clearRealtimeListeners();
    await signOut(auth);
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
    });
    state.user = null;
    state.lastSyncedAt = null;
    updateAuthUI();
    notifyToast('Signed out of Google account.', 'info');
    window.location.reload();
  } catch (err: any) {
    console.error('[Firebase Auth] Sign-Out error:', err);
    notifyToast('Sign out failed. Please try again.', 'error');
  }
}

// Intercept mutating Kitchen Mate API calls to automatically mirror state into Firestore
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const response = await nativeFetch(input, init);
  try {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const shouldSync =
      isMutation &&
      response.ok &&
      url.includes('/api/') &&
      !url.includes('/api/auth/') &&
      !url.includes('/api/cloud/') &&
      !url.includes('/api/search/grounded') &&
      !url.includes('/api/maya/tts') &&
      !url.includes('/api/maya/transcribe');

    if (shouldSync && state.user) {
      scheduleCloudSync();
    }
  } catch {
    // non-fatal observer
  }
  return response;
};

onAuthStateChanged(auth, async (user) => {
  state.authReady = true;
  state.user = user;
  updateAuthUI();

  if (!user) {
    clearRealtimeListeners();
    return;
  }

  try {
    // 1. Acquire a real signed Firebase ID token and bind server session exclusively from verified token claims
    const idToken = await user.getIdToken();
    const sessionResp = await nativeFetch('/api/auth/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
      body: JSON.stringify({
        idToken,
        displayName: user.displayName || '',
        email: user.email || '',
        photoURL: user.photoURL || '',
      }),
    });
    if (!sessionResp.ok) {
      throw new Error(`Session verification failed (${sessionResp.status})`);
    }
    const sessionData = await sessionResp.json();

    // 2. Load existing cloud snapshot from Firestore (or seed Firestore on first sign-in)
    state.isHydrating = true;
    const cloudData = await loadCloudSnapshot(user.uid);
    if (cloudData) {
      const hydrateResp = await nativeFetch('/api/cloud/hydrate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
        body: JSON.stringify(cloudData),
      });
      state.isHydrating = false;
      attachRealtimeListeners(user.uid);
      state.lastSyncedAt = hydrateResp.ok
        ? new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : 'Sync failed';
      updateAuthUI();

      // Reload view cleanly when switching from guest session to hydrated cloud user
      if (sessionData.switched && hydrateResp.ok) {
        const w = window as any;
        if (w.kmSmoothRouter && typeof w.kmSmoothRouter.navigate === 'function') {
          w.kmSmoothRouter.navigate(window.location.pathname, false);
        } else {
          window.location.reload();
        }
      }
    } else {
      state.isHydrating = false;
      await syncServerToFirestore(true);
      attachRealtimeListeners(user.uid);
    }
  } catch (err) {
    state.isHydrating = false;
    state.lastSyncedAt = navigator.onLine ? 'Auth/Sync Error' : 'Offline';
    updateAuthUI();
    console.error('[Kitchen Mate Firebase Bootstrap]', err);
  }
});

// Re-apply auth UI state after PJAX page swaps
window.addEventListener('km:page-loaded', () => {
  updateAuthUI();
});

document.addEventListener('DOMContentLoaded', () => {
  updateAuthUI();
});

// Expose clean global bridge for templates & scripts
(window as any).kmFirebase = {
  signInWithGoogle,
  signOut: signOutUser,
  syncNow: () => syncServerToFirestore(false),
  saveSearchHistory,
  getState: () => ({
    authReady: state.authReady,
    signedIn: Boolean(state.user),
    user: state.user
      ? {
          uid: state.user.uid,
          displayName: state.user.displayName,
          email: state.user.email,
          photoURL: state.user.photoURL,
        }
      : null,
    lastSyncedAt: state.lastSyncedAt,
    searchHistory: state.searchHistory,
  }),
};
