# Kitchen Mate Firestore Security Specification

## 1. Data Invariants
1. **Strict Ownership & PII Isolation**: `/users/{userId}` contains user email and health metadata; only the authenticated, email-verified user (`request.auth.uid == userId && request.auth.token.email_verified == true`) may read, create, update, or delete their own document. Blanket `list` on `/users` is denied.
2. **Master Gate Relational Sync**: Every subcollection document (`pantryItems`, `cartItems`, `mealPlans`, `purchases`, `searchHistory`) requires the parent `/users/{userId}` document to exist via `exists()` on single-document writes (`create`, `update`, `delete`), and strictly enforces `ownerId == request.auth.uid == userId`.
3. **Anti-Update-Gap & Strict Schema Validation**: Every `create` and `update` passes a dedicated `isValid*()` helper checking exact required/allowed keys, scalar types, bounded string lengths, numeric ranges, and bounded array lengths.
4. **Immutable Ownership & Temporal Integrity**: `ownerId` and `createdAt` are immutable after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
5. **Terminal State Locking**: Once a `PantryItem` reaches `status == 'discarded'`, updates to that document are forbidden (user may only delete it).
6. **Path Variable Hardening**: Every single-document operation validates document IDs via `isValidId()` (`^[a-zA-Z0-9_\-]+$`, `size() <= 128`).
7. **Secure List Queries**: Every `allow list` rule evaluates `isVerifiedOwner(userId) && existing().ownerId == request.auth.uid` without calling `get()` or `exists()`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. **Unauthenticated Read**: Anonymous client attempts `get` on `/users/alice/pantryItems/item_1`.
2. **Cross-User PII Snooping**: Authenticated user `bob` attempts `get` on `/users/alice`.
3. **Unverified Email Write**: Authenticated user `alice` with `email_verified: false` attempts `create` on `/users/alice`.
4. **Identity Spoofing on Create**: User `alice` attempts `create` on `/users/alice/pantryItems/item_1` with `{ ownerId: "bob", ... }`.
5. **Shadow / Ghost Field Injection**: User `alice` sends valid `UserAccount` fields plus `{ isAdmin: true, role: "superadmin" }`.
6. **Orphaned Subcollection Write**: User `alice` attempts `create` on `/users/alice/pantryItems/item_1` when `/users/alice` does not exist.
7. **Path ID Poisoning**: User `alice` attempts `create` with a 200-character or punctuation-poisoned document ID (`item;DROP TABLE`).
8. **Immutable Field Tampering**: User `alice` attempts `update` on `/users/alice/pantryItems/item_1` changing `createdAt` or `ownerId`.
9. **Client Timestamp Forgery**: User `alice` supplies a past/future `Date` for `updatedAt` instead of `serverTimestamp()` (`request.time`).
10. **Terminal State Reversal**: User `alice` attempts to `update` a `PantryItem` whose existing `status` is `'discarded'` back to `'active'`.
11. **Value & Array Poisoning**: User `alice` attempts to `update` `allergies` with 50 entries (> max 20) or `name` with a 1,000-character string (> max 140).
12. **Blanket Collection Scraping**: Authenticated user `bob` attempts `list` on `/users` or `/users/alice/pantryItems`.
