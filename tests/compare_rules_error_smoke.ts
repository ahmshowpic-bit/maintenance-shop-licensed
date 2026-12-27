import assert from 'node:assert/strict';
import { compareRulesRefusal, FirestoreError } from '../backend/src/core/sync/firestoreClient';

assert.equal(compareRulesRefusal(new FirestoreError(403, 'PERMISSION_DENIED', 'PATCH')),
  'قواعد Firestore رفضت طلب المقارنة. راجع إعدادات القواعد وإصدار firestore.rules ثم أعد المحاولة.');
assert.equal(compareRulesRefusal(new FirestoreError(401, 'UNAUTHENTICATED', 'PATCH')), null);
assert.equal(compareRulesRefusal(new Error('network timeout')), null);
console.log('PASS compare permission-denied gets the dedicated Arabic rules message; other failures stay distinct');
