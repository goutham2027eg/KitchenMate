/**
 * Kitchen Mate Firestore Security Rules — Dirty Dozen Verification Suite
 *
 * Verifies all 12 adversarial payloads from security_spec.md against firestore.rules.
 * Run with Firebase Emulator Suite & @firebase/rules-unit-testing when emulators are available.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Read of Pantry Item',
    operation: 'get',
    path: '/users/alice/pantryItems/item_1',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-User PII Read on User Profile',
    operation: 'get',
    path: '/users/alice',
    auth: { uid: 'bob', email: 'bob@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Account Creation',
    operation: 'create',
    path: '/users/alice',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: false },
    payload: { ownerId: 'alice', displayName: 'Alice', email: 'alice@example.com' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Identity Spoofing on Pantry Create',
    operation: 'create',
    path: '/users/alice/pantryItems/item_1',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: { ownerId: 'bob', legacyId: 1, name: 'Milk', category: 'Dairy', quantity: 1, initialQuantity: 1, unit: 'L', expiryDate: '', dateType: 'best_before', status: 'active', cost: 60, purchaseDate: '', storeName: '' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow Ghost Field Injection (isAdmin)',
    operation: 'create',
    path: '/users/alice',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: { ownerId: 'alice', displayName: 'Alice', email: 'alice@example.com', isAdmin: true, role: 'superadmin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Orphaned Subcollection Create Without Parent User Doc',
    operation: 'create',
    path: '/users/orphanUser/pantryItems/item_1',
    auth: { uid: 'orphanUser', email: 'orphan@example.com', email_verified: true },
    payload: { ownerId: 'orphanUser', legacyId: 1, name: 'Bread' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Path ID Poisoning (>128 chars or invalid chars)',
    operation: 'create',
    path: `/users/alice/pantryItems/${'a'.repeat(160)}`,
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: { ownerId: 'alice', name: 'Poison' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Immutable Field Tampering (ownerId/createdAt)',
    operation: 'update',
    path: '/users/alice/pantryItems/item_1',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: { ownerId: 'bob' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Client Timestamp Forgery (Non-Server Timestamp)',
    operation: 'update',
    path: '/users/alice/pantryItems/item_1',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: { quantity: 2, updatedAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Terminal State Reversal (discarded -> active)',
    operation: 'update',
    path: '/users/alice/pantryItems/discarded_1',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: { status: 'active' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Value & Array Poisoning (Oversized String/Array)',
    operation: 'update',
    path: '/users/alice',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: { allergies: Array.from({ length: 30 }, (_, i) => `allergy_${i}`) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Blanket Collection Scraping (Cross-User List)',
    operation: 'list',
    path: '/users/alice/pantryItems',
    auth: { uid: 'bob', email: 'bob@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
];
