import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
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
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerIds?: string[];
  };
}

function redactPii(input: string): string {
  return input.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[redacted-email]');
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const rawMsg = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: redactPii(rawMsg),
    authInfo: {
      userId: auth.currentUser?.uid ? auth.currentUser.uid.slice(0, 8) + '...' : null,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerIds:
        auth.currentUser?.providerData?.map((provider) => String(provider.providerId || 'unknown')) || [],
    },
    operationType,
    path: path ? redactPii(path) : null,
  };
  console.error('[Kitchen Mate Firestore Error]', JSON.stringify(errInfo));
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
  const raw = String(val ?? '').trim();
  const s = raw || fallback;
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
  sessionEstablished: boolean;
  sessionId: string | null;
  signingIn: boolean;
  user: User | null;
  idToken: string | null;
  syncing: boolean;
  lastSyncedAt: string | null;
  authError: string | null;
  syncError: string | null;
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
  retryTimer: ReturnType<typeof setTimeout> | null;
  remoteHydrateTimer: ReturnType<typeof setTimeout> | null;
  isHydrating: boolean;
  syncDirty: boolean;
  retryAttempts: number;
  lastLocalWriteAtMs: number;
  knownPantryIds: Set<string>;
  knownCartIds: Set<string>;
  knownPurchaseIds: Set<string>;
  hasMealPlanDoc: boolean;
  hasUserDoc: boolean;
}

const state: CloudSyncState = {
  authReady: false,
  sessionEstablished: false,
  sessionId: null,
  signingIn: false,
  user: null,
  idToken: null,
  syncing: false,
  lastSyncedAt: null,
  authError: null,
  syncError: null,
  pantryCount: 0,
  cartCount: 0,
  searchHistory: [],
  unsubscribers: [],
  syncTimer: null,
  retryTimer: null,
  remoteHydrateTimer: null,
  isHydrating: false,
  syncDirty: false,
  retryAttempts: 0,
  lastLocalWriteAtMs: 0,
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
  if (w.csrfToken) return String(w.csrfToken);
  const meta = document.querySelector('meta[name="csrf-token"]');
  return meta?.getAttribute('content') || '';
}

function setCsrfToken(token: unknown) {
  const clean = typeof token === 'string' ? token.trim() : '';
  if (!clean) return;
  (window as any).csrfToken = clean;
  const meta = document.querySelector('meta[name="csrf-token"]');
  if (meta) meta.setAttribute('content', clean);
}

async function getFreshIdToken(forceRefresh = false): Promise<string | null> {
  if (!state.user) {
    state.idToken = null;
    return null;
  }
  try {
    const token = await state.user.getIdToken(forceRefresh);
    state.idToken = token;
    return token;
  } catch {
    return state.idToken;
  }
}

function updateAuthUI() {
  const signedIn = Boolean(state.user);
  const user = state.user;

  // Sidebar account block
  const signedOutBox = document.getElementById('kmAuthSignedOut');
  const signedInBox = document.getElementById('kmAuthSignedIn');
  const sidebarSignInBtn = document.getElementById('kmSidebarSignInBtn') as HTMLButtonElement | null;
  const sidebarSignInText = document.getElementById('kmSidebarSignInText');
  const avatarEl = document.getElementById('kmAuthAvatar') as HTMLImageElement | null;
  const nameEl = document.getElementById('kmAuthName');
  const emailEl = document.getElementById('kmAuthEmail');
  const statusEl = document.getElementById('kmCloudSyncStatus');

  if (signedOutBox) signedOutBox.classList.toggle('hidden', signedIn);
  if (signedInBox) signedInBox.classList.toggle('hidden', !signedIn);
  if (sidebarSignInBtn) sidebarSignInBtn.disabled = state.signingIn;
  if (sidebarSignInText) {
    sidebarSignInText.textContent = state.signingIn ? 'Opening Google Sign-In...' : 'Sign in with Google';
  }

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
      statusEl.textContent = state.signingIn
        ? 'Signing in...'
        : state.authError
        ? 'Sign-in issue'
        : 'Local Session';
    } else if (state.syncing || state.isHydrating) {
      statusEl.textContent = 'Syncing to Cloud...';
    } else if (state.syncError) {
      statusEl.textContent = 'Cloud Sync Error';
    } else if (state.lastSyncedAt) {
      statusEl.textContent = `Cloud Synced · ${state.lastSyncedAt}`;
    } else {
      statusEl.textContent = 'Firestore Connected';
    }
  }

  // Mobile header auth button
  const mobileAuthBtn = document.getElementById('kmMobileAuthBtn') as HTMLButtonElement | null;
  if (mobileAuthBtn) {
    mobileAuthBtn.disabled = state.signingIn;
    if (state.signingIn) {
      mobileAuthBtn.textContent = 'Signing in...';
    } else if (signedIn) {
      const firstName = (user?.displayName || '').trim().split(' ')[0] || 'Account';
      const dotColor = state.syncError ? '#f43f5e' : state.syncing || state.isHydrating ? '#f59e0b' : '#10b981';
      mobileAuthBtn.innerHTML = '';
      const wrap = document.createElement('span');
      wrap.className = 'inline-flex items-center gap-1.5 max-w-[100px]';
      const dot = document.createElement('span');
      dot.style.cssText = `width:6px;height:6px;border-radius:9999px;background:${dotColor};flex-shrink:0;`;
      const label = document.createElement('span');
      label.className = 'truncate';
      label.textContent = firstName;
      wrap.appendChild(dot);
      wrap.appendChild(label);
      mobileAuthBtn.appendChild(wrap);
    } else {
      mobileAuthBtn.textContent = 'Sign In';
    }
    mobileAuthBtn.setAttribute(
      'title',
      signedIn ? `Signed in as ${user?.email || ''}` : 'Sign in with Google'
    );
  }

  // Settings page account card (if currently mounted)
  const settingsStatus = document.getElementById('settingsCloudStatus');
  const settingsHint = document.getElementById('settingsCloudHint');
  const settingsSignInBtn = document.getElementById('settingsGoogleSignInBtn') as HTMLButtonElement | null;
  const settingsSignOutBtn = document.getElementById('settingsGoogleSignOutBtn');
  const settingsSyncNowBtn = document.getElementById('settingsSyncNowBtn');
  if (settingsStatus) {
    if (signedIn) {
      const syncDetail = state.syncError
        ? `Sync warning: ${state.syncError}`
        : state.syncing || state.isHydrating
        ? 'Syncing with Firestore Cloud...'
        : state.lastSyncedAt
        ? `Last synced at ${state.lastSyncedAt}.`
        : 'Firestore Cloud Sync active.';
      settingsStatus.textContent = `Signed in as ${user?.displayName || 'User'} (${user?.email || ''}) — ${syncDetail}`;
    } else if (state.signingIn) {
      settingsStatus.textContent = 'Opening Google Sign-In popup... Complete sign-in in the popup window.';
    } else {
      settingsStatus.textContent =
        state.authError ||
        'Not signed in. Sign in with Google to save your pantry, cart, meal plan, and price history to Firestore across devices.';
    }
  }
  if (settingsHint) {
    settingsHint.classList.toggle('hidden', !state.authError || signedIn);
  }
  if (settingsSignInBtn) {
    settingsSignInBtn.classList.toggle('hidden', signedIn);
    settingsSignInBtn.disabled = state.signingIn;
    settingsSignInBtn.textContent = state.signingIn ? 'Opening Google...' : 'Sign in with Google';
  }
  if (settingsSignOutBtn) settingsSignOutBtn.classList.toggle('hidden', !signedIn);
  if (settingsSyncNowBtn) settingsSyncNowBtn.classList.toggle('hidden', !signedIn);

  window.dispatchEvent(
    new CustomEvent('km:auth-changed', {
      detail: {
        signedIn,
        sessionEstablished: state.sessionEstablished,
        sessionId: state.sessionId,
        user: user
          ? {
              uid: user.uid,
              displayName: user.displayName,
              email: user.email,
              photoURL: user.photoURL,
            }
          : null,
        lastSyncedAt: state.lastSyncedAt,
        syncError: state.syncError,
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
  if (state.remoteHydrateTimer) {
    clearTimeout(state.remoteHydrateTimer);
    state.remoteHydrateTimer = null;
  }
  if (state.retryTimer) {
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
  }
  state.syncDirty = false;
  state.retryAttempts = 0;
  state.knownPantryIds.clear();
  state.knownCartIds.clear();
  state.knownPurchaseIds.clear();
  state.hasMealPlanDoc = false;
  state.hasUserDoc = false;
  state.searchHistory = [];
}

// ─────────────────────────────────────────────────────────────────────────────
// Hydrate Express Session from Firestore (On Sign-In & Remote Cloud Changes)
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

// Idempotent create-or-update helper that respects immutable createdAt & ownerId rules
async function upsertDocSafely(params: {
  docRef: any;
  isKnown: boolean;
  knownSet?: Set<string>;
  docId?: string;
  createData: Record<string, any>;
  updateData: Record<string, any>;
  path: string;
  skipUpdateWhenDiscarded?: boolean;
}) {
  const { docRef, isKnown, knownSet, docId, createData, updateData, path, skipUpdateWhenDiscarded } = params;
  if (isKnown) {
    try {
      await updateDoc(docRef, updateData);
      return;
    } catch (err: any) {
      const code = err?.code || '';
      const msg = err instanceof Error ? err.message : String(err);
      if (skipUpdateWhenDiscarded && msg.includes('Missing or insufficient permissions')) {
        return;
      }
      if (code === 'not-found') {
        await setDoc(docRef, createData).catch((e) =>
          handleFirestoreError(e, OperationType.CREATE, path)
        );
        if (knownSet && docId) knownSet.add(docId);
        return;
      }
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  try {
    await setDoc(docRef, createData);
    if (knownSet && docId) knownSet.add(docId);
  } catch (err) {
    // If document already existed remotely (e.g. local cache stale), createdAt rule rejects setDoc -> updateDoc cleanly
    try {
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        if (knownSet && docId) knownSet.add(docId);
        const existingData = snap.data() as Record<string, any> | undefined;
        if (skipUpdateWhenDiscarded && existingData?.status === 'discarded') {
          return;
        }
        await updateDoc(docRef, updateData).catch((e) =>
          handleFirestoreError(e, OperationType.UPDATE, path)
        );
        return;
      }
    } catch {
      // fall through to structured error
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Persist Current Express Session Snapshot -> Firestore (Strict Schema Safe)
// ─────────────────────────────────────────────────────────────────────────────

async function syncServerToFirestore(silent = true): Promise<void> {
  const user = state.user;
  if (!user || state.isHydrating) return;
  if (!user.emailVerified) {
    state.syncError = 'Google email verification is required for cloud sync.';
    updateAuthUI();
    if (!silent) notifyToast(state.syncError, 'warning');
    return;
  }

  state.syncing = true;
  state.syncError = null;
  updateAuthUI();

  try {
    const token = await getFreshIdToken();
    const exportHeaders: Record<string, string> = {};
    if (token) exportHeaders['Authorization'] = `Bearer ${token}`;

    const resp = await nativeFetch('/api/settings/export', {
      credentials: 'same-origin',
      headers: exportHeaders,
    });
    if (!resp.ok) throw new Error(`Export failed with HTTP ${resp.status}`);
    const data = await resp.json();

    const uid = user.uid;
    const prof = data.user_profile || {};
    const health = data.health_profile || {};
    const cartCfg = data.cart_settings || {};

    // 1. Upsert Parent /users/{uid} FIRST (Master Gate requirement)
    const userDocRef = doc(db, 'users', uid);
    const userUpdateFields = {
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

    await upsertDocSafely({
      docRef: userDocRef,
      isKnown: state.hasUserDoc,
      createData: {
        ownerId: uid,
        ...userUpdateFields,
        createdAt: serverTimestamp(),
      },
      updateData: userUpdateFields,
      path: `users/${uid}`,
    });
    state.hasUserDoc = true;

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
        name: clampStr(item.name, 140, 'Pantry Item'),
        category: clampStr(item.category, 60, 'General'),
        quantity: clampNum(item.quantity, 0, 100000, 1),
        initialQuantity: clampNum(item.initial_quantity ?? item.quantity, 0, 100000, 1),
        unit: clampStr(item.unit, 32, 'pcs'),
        expiryDate: clampStr(item.expiry_date, 32),
        dateType: clampStr(item.date_type, 32, 'best_before'),
        status,
        cost: clampNum(item.cost, 0, 1000000, 0),
        purchaseDate: clampStr(item.purchase_date, 32),
        storeName: clampStr(item.store_name, 100),
        updatedAt: serverTimestamp(),
      };

      if (state.knownPantryIds.has(docId) && status === 'discarded') {
        continue;
      }

      await upsertDocSafely({
        docRef: itemRef,
        isKnown: state.knownPantryIds.has(docId),
        knownSet: state.knownPantryIds,
        docId,
        createData: {
          ownerId: uid,
          ...baseFields,
          createdAt: serverTimestamp(),
        },
        updateData: baseFields,
        path: `users/${uid}/pantryItems/${docId}`,
        skipUpdateWhenDiscarded: status === 'discarded',
      });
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
        name: clampStr(c.name, 140, 'Grocery Item'),
        quantity: clampNum(c.quantity, 0, 100000, 1),
        unit: clampStr(c.unit, 32, 'pcs'),
        isChecked: Boolean(c.is_checked),
        origin: clampStr(c.origin, 40, 'manual'),
        reason: clampStr(c.reason, 240),
        estimatedPrice: clampNum(c.estimated_price, 0, 1000000, 0),
        category: clampStr(c.category, 60, 'General'),
        updatedAt: serverTimestamp(),
      };

      await upsertDocSafely({
        docRef: cartRef,
        isKnown: state.knownCartIds.has(docId),
        knownSet: state.knownCartIds,
        docId,
        createData: {
          ownerId: uid,
          ...baseFields,
          createdAt: serverTimestamp(),
        },
        updateData: baseFields,
        path: `users/${uid}/cartItems/${docId}`,
      });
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
        focus: clampStr(mp.focus, 40, 'balanced'),
        diet: clampStr(mp.diet, 40, 'non-veg'),
        engine: clampStr(mp.engine, 60, 'pantry-smart-planner'),
        pantryItemsRescued: clampStringList(mp.pantry_items_rescued || [], 30),
        days: mp.days.slice(0, 7),
        updatedAt: serverTimestamp(),
      };

      await upsertDocSafely({
        docRef: mpRef,
        isKnown: state.hasMealPlanDoc,
        createData: {
          ownerId: uid,
          ...mpFields,
          createdAt: serverTimestamp(),
        },
        updateData: mpFields,
        path: `users/${uid}/mealPlans/active`,
      });
      state.hasMealPlanDoc = true;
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
        productName: clampStr(p.product_name, 140, 'Grocery'),
        category: clampStr(p.category, 60, 'General'),
        quantity: clampNum(p.quantity, 0.01, 100000, 1),
        unit: clampStr(p.unit, 32, 'pcs'),
        purchasePrice: clampNum(p.purchase_price, 0, 1000000, 0),
        unitPrice: clampNum(p.unit_price, 0, 1000000, 0),
        purchaseDate: clampStr(p.purchase_date, 32),
        storeName: clampStr(p.store_name, 100),
        currency: clampStr(p.currency, 8, '₹'),
        updatedAt: serverTimestamp(),
      };

      await upsertDocSafely({
        docRef: pRef,
        isKnown: state.knownPurchaseIds.has(docId),
        knownSet: state.knownPurchaseIds,
        docId,
        createData: {
          ownerId: uid,
          ...pFields,
          createdAt: serverTimestamp(),
        },
        updateData: pFields,
        path: `users/${uid}/purchases/${docId}`,
      });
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
    state.syncError = null;
    state.syncDirty = false;
    state.retryAttempts = 0;
    if (state.retryTimer) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }
    if (!silent) {
      notifyToast('Synced kitchen data to Firestore Cloud.', 'success');
    }
  } catch (err: any) {
    const safeMsg = redactPii(String(err?.message || 'Cloud sync failed'));
    console.error('[Kitchen Mate Cloud Sync]', safeMsg);
    state.syncError = safeMsg;
    state.syncDirty = true;
    scheduleRetrySync();
    if (!silent) {
      notifyToast(`Cloud sync pending (local data saved): ${state.syncError}`, 'warning');
    }
  } finally {
    state.syncing = false;
    updateAuthUI();
  }
}

function scheduleRetrySync() {
  if (!state.user || state.isHydrating || state.retryAttempts >= 3) return;
  if (state.retryTimer) clearTimeout(state.retryTimer);
  const delayMs = 2000 * Math.pow(3, state.retryAttempts);
  state.retryAttempts += 1;
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    if (state.user && state.syncDirty && navigator.onLine !== false) {
      void syncServerToFirestore(true);
    }
  }, delayMs);
}

function scheduleCloudSync() {
  if (!state.user || state.isHydrating) return;
  state.syncDirty = true;
  state.lastLocalWriteAtMs = Date.now();
  if (state.syncTimer) clearTimeout(state.syncTimer);
  state.syncTimer = setTimeout(() => {
    void syncServerToFirestore(true);
  }, 900);
}

window.addEventListener('online', () => {
  if (state.user && state.syncDirty && !state.syncing) {
    state.retryAttempts = 0;
    void syncServerToFirestore(true);
  }
});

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
// Attach Authenticated Real-Time onSnapshot Listeners (Two-Way Cloud Sync)
// ─────────────────────────────────────────────────────────────────────────────

async function hydrateFromRemoteSnapshot(uid: string) {
  if (
    !state.user ||
    state.user.uid !== uid ||
    state.syncing ||
    state.isHydrating ||
    state.syncDirty ||
    Date.now() - state.lastLocalWriteAtMs < 2500
  ) {
    return;
  }
  state.isHydrating = true;
  try {
    const cloudData = await loadCloudSnapshot(uid);
    if (!cloudData) return;
    const token = await getFreshIdToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-CSRFToken': getCsrfToken(),
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const resp = await nativeFetch('/api/cloud/hydrate', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ ...cloudData, mode: 'merge' }),
    });
    if (resp.ok) {
      state.lastSyncedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      state.syncError = null;
      window.dispatchEvent(new CustomEvent('kitchen:inventory_updated', { detail: { source: 'cloud' } }));
      window.dispatchEvent(new CustomEvent('cart:updated', { detail: { source: 'cloud' } }));
      const w = window as any;
      if (typeof w.updateNavCartBadge === 'function') w.updateNavCartBadge();
      if (typeof w.loadInventory === 'function') w.loadInventory();
    }
  } catch (err) {
    console.warn('[Kitchen Mate Remote Hydrate]', redactPii(String((err as any)?.message || err)));
  } finally {
    state.isHydrating = false;
    updateAuthUI();
  }
}

function scheduleRemoteHydrate(uid: string) {
  if (state.syncing || state.isHydrating || state.syncDirty) return;
  if (state.remoteHydrateTimer) clearTimeout(state.remoteHydrateTimer);
  state.remoteHydrateTimer = setTimeout(() => {
    void hydrateFromRemoteSnapshot(uid);
  }, 600);
}

function attachRealtimeListeners(uid: string) {
  clearRealtimeListeners();

  let pantryInitialized = false;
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
        if (pantryInitialized && !snap.metadata.hasPendingWrites) {
          scheduleRemoteHydrate(uid);
        }
        pantryInitialized = true;
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, pantryPath);
      }
    )
  );

  let cartInitialized = false;
  const cartPath = `users/${uid}/cartItems`;
  const cartQ = query(collection(db, 'users', uid, 'cartItems'), where('ownerId', '==', uid));
  state.unsubscribers.push(
    onSnapshot(
      cartQ,
      (snap) => {
        state.cartCount = snap.size;
        state.knownCartIds = new Set(snap.docs.map((d) => d.id));
        updateAuthUI();
        if (cartInitialized && !snap.metadata.hasPendingWrites) {
          scheduleRemoteHydrate(uid);
        }
        cartInitialized = true;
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

function formatGoogleAuthError(err: any): { silent?: boolean; message: string } {
  const code = String(err?.code || '');
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return { silent: true, message: '' };
  }
  if (code === 'auth/popup-blocked') {
    return {
      message:
        'Google Sign-In popup was blocked by your browser. Allow popups for this site or click "Open in New Tab" below to sign in.',
    };
  }
  if (code === 'auth/unauthorized-domain') {
    if (window.location.hostname === '127.0.0.1' || window.location.hostname === '0.0.0.0') {
      const targetUrl = `http://localhost${window.location.port ? `:${window.location.port}` : ''}${window.location.pathname}`;
      return {
        message: `Use ${targetUrl} instead of ${window.location.hostname} for Google Sign-In (Firebase authorizes "localhost" by default).`,
      };
    }
    return {
      message: `Domain "${window.location.hostname}" is not authorized in Firebase Auth. Add it under Firebase Console -> Authentication -> Authorized domains, or use http://localhost${window.location.port ? `:${window.location.port}` : ''}.`,
    };
  }
  if (code === 'auth/operation-not-supported-in-this-environment' || code === 'auth/web-storage-unsupported') {
    return {
      message:
        'Browser storage/third-party cookies are restricted in this embedded frame. Enable cookies or open Kitchen Mate in a new tab to sign in with Google.',
    };
  }
  if (code === 'auth/network-request-failed') {
    return {
      message: 'Network request failed while contacting Google Sign-In. Check your connection and try again.',
    };
  }
  return {
    message: `Google Sign-In failed (${code || 'error'}): ${err?.message || 'Please try again.'}`,
  };
}

function isMobileOrStandaloneBrowser(): boolean {
  try {
    const standalone =
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      Boolean((window.navigator as any)?.standalone);
    const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    return Boolean(standalone || mobileUa);
  } catch {
    return false;
  }
}

async function signInWithGoogle(): Promise<void> {
  if (window.location.hostname === '127.0.0.1' || window.location.hostname === '0.0.0.0') {
    try {
      const nextUrl = new URL(window.location.href);
      nextUrl.hostname = 'localhost';
      nextUrl.searchParams.set('km_signin', '1');
      notifyToast('Switching to localhost for Google Sign-In...', 'info');
      window.location.replace(nextUrl.toString());
      return;
    } catch {}
  }
  if (state.signingIn) return;
  state.signingIn = true;
  state.authError = null;
  updateAuthUI();

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    const result = await signInWithPopup(auth, provider);
    if (result.user) {
      state.authError = null;
      notifyToast(`Welcome back, ${result.user.displayName || result.user.email}!`, 'success');
    }
  } catch (err: any) {
    const code = String(err?.code || '');
    const canFallbackToRedirect =
      isMobileOrStandaloneBrowser() &&
      [
        'auth/popup-blocked',
        'auth/operation-not-supported-in-this-environment',
        'auth/internal-error',
        'auth/cancelled-popup-request',
      ].includes(code);
    if (canFallbackToRedirect) {
      notifyToast('Redirecting to Google Sign-In...', 'info');
      await signInWithRedirect(auth, provider);
      return;
    }
    const formatted = formatGoogleAuthError(err);
    if (!formatted.silent) {
      state.authError = formatted.message;
      console.error('[Firebase Auth] Google Sign-In error:', err);
      notifyToast(formatted.message, 'error');
    }
  } finally {
    state.signingIn = false;
    updateAuthUI();
  }
}

async function signOutUser(): Promise<void> {
  try {
    clearRealtimeListeners();
    state.idToken = null;
    state.sessionEstablished = false;
    state.sessionId = null;
    await signOut(auth);
    const resp = await nativeFetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRFToken': getCsrfToken() },
    });
    if (resp.ok) {
      const data = await resp.json().catch(() => ({}));
      if (data?.csrfToken) setCsrfToken(data.csrfToken);
      if (data?.sessionId && (window as any).currentUser) {
        (window as any).currentUser.session_id = data.sessionId;
      }
    }
    state.user = null;
    state.lastSyncedAt = null;
    state.syncError = null;
    state.authError = null;
    (window as any).kmSmoothRouter?.cache?.clear?.();
    updateAuthUI();
    notifyToast('Signed out of Google account.', 'info');
    window.location.reload();
  } catch (err: any) {
    console.error('[Firebase Auth] Sign-Out error:', err);
    notifyToast('Sign out failed. Please try again.', 'error');
  }
}

// Intercept mutating & authenticated Kitchen Mate API calls to keep CSRF/Bearer auth & Firestore mirror in sync
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const isSameOriginApi =
    url.startsWith('/api/') || url.startsWith(`${window.location.origin}/api/`);

  const patchedInit: RequestInit | undefined = init ? { ...init } : undefined;
  if (isSameOriginApi && state.user && state.idToken) {
    const reqInit = patchedInit || {};
    const headers = new Headers(reqInit.headers || {});
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${state.idToken}`);
    }
    reqInit.headers = headers;
    const response = await nativeFetch(input, reqInit);
    try {
      const method = (reqInit.method || 'GET').toUpperCase();
      const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
      const shouldSync =
        isMutation &&
        response.ok &&
        !url.includes('/api/auth/') &&
        !url.includes('/api/cloud/') &&
        !url.includes('/api/search/grounded');
      if (shouldSync) scheduleCloudSync();
    } catch {
      // non-fatal observer
    }
    return response;
  }

  const response = await nativeFetch(input, init);
  try {
    const method = (init?.method || 'GET').toUpperCase();
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const shouldSync =
      isMutation &&
      response.ok &&
      isSameOriginApi &&
      !url.includes('/api/auth/') &&
      !url.includes('/api/cloud/') &&
      !url.includes('/api/search/grounded');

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
  state.authError = null;
  state.syncError = null;

  if (!user) {
    state.idToken = null;
    state.sessionEstablished = false;
    state.sessionId = null;
    clearRealtimeListeners();
    updateAuthUI();
    return;
  }

  state.sessionEstablished = false;
  updateAuthUI();

  try {
    // 1. Acquire a real signed Firebase ID token and bind server session + fresh CSRF token
    const idToken = await user.getIdToken();
    state.idToken = idToken;

    const sessionResp = await nativeFetch('/api/auth/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': getCsrfToken(),
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        idToken,
        displayName: user.displayName || '',
        email: user.email || '',
        photoURL: user.photoURL || '',
      }),
    });
    if (!sessionResp.ok) {
      const errData = await sessionResp.json().catch(() => ({}));
      throw new Error(errData?.error || `Session verification failed (${sessionResp.status})`);
    }
    const sessionData = await sessionResp.json();
    if (sessionData?.csrfToken) {
      setCsrfToken(sessionData.csrfToken);
    }
    state.sessionId = sessionData?.sessionId || `user_${user.uid}`;
    state.sessionEstablished = true;
    const w = window as any;
    if (w.currentUser) {
      w.currentUser.session_id = state.sessionId;
      w.currentUser.email = user.email || w.currentUser.email;
      w.currentUser.display_name = user.displayName || w.currentUser.display_name;
    }
    updateAuthUI();

    w.kmSmoothRouter?.cache?.clear?.();

    // 2. Load existing cloud snapshot from Firestore (or seed Firestore on first sign-in)
    state.isHydrating = true;
    updateAuthUI();

    const cloudData = await loadCloudSnapshot(user.uid);
    if (cloudData) {
      let hydrateResp: Response | null = null;
      const maxHydrateAttempts = 3;
      for (let attempt = 1; attempt <= maxHydrateAttempts; attempt++) {
        hydrateResp = await nativeFetch('/api/cloud/hydrate', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRFToken': getCsrfToken(),
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ ...cloudData, mode: 'merge' }),
        });
        if (hydrateResp.status !== 429 || attempt === maxHydrateAttempts) {
          break;
        }
        const retryAfterSec = Number(hydrateResp.headers.get('Retry-After') || 0);
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(10000, retryAfterSec * 1000)
            : 1500 * attempt;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      state.isHydrating = false;

      if (!hydrateResp || !hydrateResp.ok) {
        const status = hydrateResp?.status || 0;
        const hErr = hydrateResp ? await hydrateResp.json().catch(() => ({})) : {};
        state.syncError = hErr?.error || `Cloud hydrate failed (${status})`;
        state.lastSyncedAt = 'Sync failed';
        notifyToast(`Cloud restore error: ${state.syncError}`, 'error');
      } else {
        state.syncError = null;
        state.lastSyncedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
      attachRealtimeListeners(user.uid);
      updateAuthUI();
    } else {
      state.isHydrating = false;
      await syncServerToFirestore(true);
      attachRealtimeListeners(user.uid);
    }

    // Reconnect SSE onto the authenticated user session
    w.sseClient?.disconnect?.();
    w.sseClient?.connect?.();
    w.kmBrowserPopup?.checkExpiryAlerts?.();

    // Refresh current view when switching from guest session to authenticated Google account
    if (sessionData.switched) {
      if (w.kmSmoothRouter && typeof w.kmSmoothRouter.navigate === 'function') {
        w.kmSmoothRouter.navigate(window.location.pathname + window.location.search, false);
      } else {
        window.location.reload();
      }
    }
  } catch (err: any) {
    state.isHydrating = false;
    state.syncError = navigator.onLine ? (err?.message || 'Auth/Sync Error') : 'Offline';
    state.lastSyncedAt = navigator.onLine ? 'Sync Error' : 'Offline';
    updateAuthUI();
    console.error('[Kitchen Mate Firebase Bootstrap]', err);
    notifyToast(`Account sync issue: ${state.syncError}`, 'error');
  }
});

// Re-apply auth UI state after PJAX page swaps
document.addEventListener('km:pageloaded', () => {
  updateAuthUI();
});
window.addEventListener('km:page-loaded', () => {
  updateAuthUI();
});

document.addEventListener('DOMContentLoaded', () => {
  updateAuthUI();
  // Complete mobile redirect sign-in seamlessly when returning from Google OAuth
  void getRedirectResult(auth)
    .then((result) => {
      if (result?.user) {
        state.authError = null;
        notifyToast(`Welcome back, ${result.user.displayName || result.user.email}!`, 'success');
      }
    })
    .catch((err) => {
      const formatted = formatGoogleAuthError(err);
      if (!formatted.silent) {
        state.authError = formatted.message;
        notifyToast(formatted.message, 'error');
        updateAuthUI();
      }
    });
  let autoSignInFromLocalhostSwitch = false;
  try {
    const curUrl = new URL(window.location.href);
    if (curUrl.searchParams.get('km_signin') === '1') {
      curUrl.searchParams.delete('km_signin');
      window.history.replaceState({}, document.title, curUrl.pathname + curUrl.search + curUrl.hash);
      autoSignInFromLocalhostSwitch = true;
    }
  } catch {}
  if ((window as any).__kmPendingGoogleSignIn || autoSignInFromLocalhostSwitch) {
    (window as any).__kmPendingGoogleSignIn = false;
    void signInWithGoogle();
  }
});

// Expose clean global bridge for templates & scripts
(window as any).kmFirebase = {
  signInWithGoogle,
  signOut: signOutUser,
  syncNow: () => syncServerToFirestore(false),
  saveSearchHistory,
  getState: () => ({
    authReady: state.authReady,
    signingIn: state.signingIn,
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
    syncError: state.syncError,
    authError: state.authError,
    searchHistory: state.searchHistory,
  }),
};
