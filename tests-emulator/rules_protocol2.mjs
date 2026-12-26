// Firestore rules proof for protocol 2 fencing, on the Emulator (trial data only, demo project).
// Run via the harness in ~/workspace/tools/firebase-emulator (see its README):
//   cp <repo>/firestore.rules ~/workspace/tools/firebase-emulator/firestore.rules
//   cp <repo>/tests-emulator/rules_protocol2.mjs ~/workspace/tools/firebase-emulator/
//   cd ~/workspace/tools/firebase-emulator
//   export JAVA_HOME=$HOME/workspace/tools/jdk-21 PATH=$JAVA_HOME/bin:$PATH
//   export JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true
//   timeout 180 ./node_modules/.bin/firebase emulators:exec --only firestore \
//     --project demo-fixmanager-sync \
//     "FIRESTORE_EMULATOR_HOST=127.0.0.1:18080 node rules_protocol2.mjs" > exec-run.log 2>&1
// Rules load at emulator startup. preferIPv4Stack is REQUIRED on this VM: without it the
// emulator JVM dials its internal gRPC channel over ::1 while listening IPv4-only, every
// data request fails ("http2 exception" / SDK "Protocol error") and the script hangs.
// Judge the run by the final `passed, 0 failed` line in the log; Firebase CLI may report an unrelated shutdown/update-check error.
import crypto from 'node:crypto';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, updateDoc, deleteDoc, collection, getDocs, serverTimestamp, Timestamp } from 'firebase/firestore';

const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:18080').split(':');
const env = await initializeTestEnvironment({
  projectId: 'demo-fixmanager-sync',
  firestore: { host, port: Number(port) },
});
// No clearFirestore(): that endpoint returns 500 on this VM; each emulators:exec run starts empty.

let pass = 0, fail = 0;
async function check(name, promise, shouldSucceed) {
  try {
    await (shouldSucceed ? assertSucceeds(promise) : assertFails(promise));
    pass++; console.log(`PASS ${name}`);
  } catch (e) {
    fail++; console.log(`FAIL ${name}: ${e.message}`);
  }
}

const SHOP = 'shop-uid-1';
const shop = env.authenticatedContext(SHOP).firestore();
const pc = env.authenticatedContext('pc-uid-1').firestore();
const phone = env.authenticatedContext('phone-uid-1').firestore();
const oldPhone = env.authenticatedContext('phone-uid-old').firestore();
const stranger = env.authenticatedContext('someone-else').firestore();
const anon = env.unauthenticatedContext().firestore();

const recoveryCode = 'ABCD2345EFGH6789';
const recoveryHash = crypto.createHash('sha256').update(recoveryCode).digest('hex');
const control = (over = {}) => ({
  protocol: 2, generation: 1, pcUid: 'pc-uid-1', pcInstance: 'pc-inst-1',
  phoneUid: '', phoneInstance: '', phoneState: 'none',
  pairingCodeHash: '', pairingExpiresAt: '', recoveryHash, recoveryProof: '',
  updatedAt: new Date().toISOString(), ...over,
});
const change = (over = {}) => ({
  protocol: 2, generation: 1, authorUid: 'pc-uid-1', instance: 'pc-inst-1', seq: 1, device: 'pc',
  tbl: 'customers', rowId: 1, op: 'insert', at: new Date().toISOString(), row: '{}', uid: 'u1',
  agreed: false, parents: '[]', base: '{}', changed: '[]', tombstone: false,
  acceptedAt: serverTimestamp(), ...over,
});

// claim
await check('stranger cannot claim the shop',
  setDoc(doc(stranger, `shops/${SHOP}/control/state`), control()), false);
await check('shop account claims the shop (control create)',
  setDoc(doc(shop, `shops/${SHOP}/control/state`), control()), true);
await check('control cannot be created twice / overwritten by shop without recovery proof',
  setDoc(doc(shop, `shops/${SHOP}/control/state`), control({ pcUid: 'pc-uid-2' })), false);

// data plane before pairing
await check('computer writes a change document',
  setDoc(doc(pc, `shops/${SHOP}/changes/pc_pc-inst-1_000000000001`), change()), true);
await check('shop account cannot write shop data',
  setDoc(doc(shop, `shops/${SHOP}/changes/pc_pc-inst-1_000000000002`), change({ seq: 2 })), false);
await check('unauthorised phone cannot write changes',
  setDoc(doc(phone, `shops/${SHOP}/changes/android_phone-inst-1_000000000001`),
    change({ authorUid: 'phone-uid-1', device: 'android', instance: 'phone-inst-1' })), false);
await check('wrong generation is rejected',
  setDoc(doc(pc, `shops/${SHOP}/changes/pc_pc-inst-1_000000000003`), change({ seq: 3, generation: 99 })), false);
await check('wrong journal instance is rejected',
  setDoc(doc(pc, `shops/${SHOP}/changes/pc_old-inst_000000000001`), change({ instance: 'old-inst' })), false);
await check('author mismatch is rejected',
  setDoc(doc(pc, `shops/${SHOP}/changes/pc_pc-inst-1_000000000004`), change({ seq: 4, authorUid: 'phone-uid-1' })), false);
await check('client-stamped acceptance time is rejected',
  setDoc(doc(pc, `shops/${SHOP}/changes/pc_pc-inst-1_000000000005`),
    change({ seq: 5, acceptedAt: Timestamp.fromDate(new Date()) })), false);
await check('change documents are immutable',
  updateDoc(doc(pc, `shops/${SHOP}/changes/pc_pc-inst-1_000000000001`), { row: '{"name":"forged"}' }), false);

// pairing: phone presents code, cannot approve itself
await check('phone writes its own pairing request',
  setDoc(doc(phone, `shops/${SHOP}/pairingRequests/phone-uid-1`),
    { code: '123456', instance: 'phone-inst-1', device: 'android', state: 'pending', approvedGeneration: 0 }), true);
await check('phone cannot write another identity\'s pairing request',
  setDoc(doc(phone, `shops/${SHOP}/pairingRequests/phone-uid-old`),
    { code: '123456', instance: 'x', device: 'android', state: 'pending', approvedGeneration: 0 }), false);
await check('phone cannot self-approve in the control record',
  updateDoc(doc(phone, `shops/${SHOP}/control/state`), { phoneUid: 'phone-uid-1', phoneState: 'verified' }), false);
await check('old phone cannot read the control record',
  getDoc(doc(oldPhone, `shops/${SHOP}/control/state`)), false);
await check('computer lists pairing requests',
  getDocs(collection(pc, `shops/${SHOP}/pairingRequests`)), true);
await check('phone cannot list pairing requests',
  getDocs(collection(phone, `shops/${SHOP}/pairingRequests`)), false);

// computer approves: generation 2, bootstrapping
await check('computer cannot change the recovery hash',
  updateDoc(doc(pc, `shops/${SHOP}/control/state`), { recoveryHash: 'forged' }), false);
await check('computer cannot change its own identity in control',
  updateDoc(doc(pc, `shops/${SHOP}/control/state`), { pcUid: 'pc-uid-2' }), false);
await check('computer authorises the phone (bootstrapping)',
  setDoc(doc(pc, `shops/${SHOP}/control/state`), control({
    generation: 2, phoneUid: 'phone-uid-1', phoneInstance: 'phone-inst-1', phoneState: 'bootstrapping',
  })), true);

// phone write gate: before ack denied, ack allowed, after ack allowed
await check('phone cannot write changes before bootstrap verification',
  setDoc(doc(phone, `shops/${SHOP}/changes/android_phone-inst-1_000000000001`),
    change({ generation: 2, authorUid: 'phone-uid-1', device: 'android', instance: 'phone-inst-1' })), false);
await check('old phone cannot write a bootstrap ack',
  setDoc(doc(oldPhone, `shops/${SHOP}/bootstrap/2/meta/ack`), { generation: 2, phoneUid: 'phone-uid-old' }), false);
await check('authorised phone writes its bootstrap ack',
  setDoc(doc(phone, `shops/${SHOP}/bootstrap/2/meta/ack`), { generation: 2, phoneUid: 'phone-uid-1', digest: 'x' }), true);
await check('phone writes changes after verification ack',
  setDoc(doc(phone, `shops/${SHOP}/changes/android_phone-inst-1_000000000001`),
    change({ generation: 2, authorUid: 'phone-uid-1', device: 'android', instance: 'phone-inst-1' })), true);
await check('old phone still cannot write changes',
  setDoc(doc(oldPhone, `shops/${SHOP}/changes/android_old-inst_000000000001`),
    change({ generation: 2, authorUid: 'phone-uid-old', device: 'android', instance: 'old-inst' })), false);
await check('old phone cannot write an ack',
  setDoc(doc(oldPhone, `shops/${SHOP}/acks/android`), { device: 'android', generation: 2, throughSeq: 1, rows: '[]' }), false);
await check('phone writes its ack document',
  setDoc(doc(phone, `shops/${SHOP}/acks/android`), { device: 'android', generation: 2, throughSeq: 1, rows: '[]' }), true);
await check('phone cannot delete change documents (pruning is the computer\'s)',
  deleteDoc(doc(phone, `shops/${SHOP}/changes/pc_pc-inst-1_000000000001`)), false);
await check('computer prunes an acked change document',
  deleteDoc(doc(pc, `shops/${SHOP}/changes/pc_pc-inst-1_000000000001`)), true);
await check('stranger cannot read shop data',
  getDoc(doc(stranger, `shops/${SHOP}/control/state`)), false);
await check('anonymous cannot read shop data',
  getDoc(doc(anon, `shops/${SHOP}/control/state`)), false);

// Compare-session rule boundary: current-generation manifest, responses bound to their own identity/instance.
await check('computer marks phone verified before compare is enabled',
  updateDoc(doc(pc, `shops/${SHOP}/control/state`), { phoneState: 'verified' }), true);
const comparePath = `shops/${SHOP}/ledgerCompare/session-proof`;
const compareManifest = {
  protocol: 1, generation: 2, createdByDevice: 'pc', createdByUid: 'pc-uid-1', createdByInstance: 'pc-inst-1',
  peerDevice: 'android', peerUid: 'phone-uid-1', peerInstance: 'phone-inst-1', at: new Date().toISOString(),
};
const compareResponse = (device, deviceUid, instance) => ({
  protocol: 1, generation: 2, device, deviceUid, instance, at: new Date().toISOString(),
  capital_transactions: '[]', profit_transactions: '[]', repair_payments: '[]', stock_movements: '[]',
});
await check('computer creates a generation-bound compare manifest', setDoc(doc(pc, comparePath), compareManifest), true);
const phoneCompareManifest = {
  ...compareManifest, createdByDevice: 'android', createdByUid: 'phone-uid-1', createdByInstance: 'phone-inst-1',
  peerDevice: 'pc', peerUid: 'pc-uid-1', peerInstance: 'pc-inst-1',
};
await check('phone can also create a generation-bound compare manifest', setDoc(doc(phone, `shops/${SHOP}/ledgerCompare/phone-session-proof`), phoneCompareManifest), true);
await check('phone can read a compare manifest', getDoc(doc(phone, comparePath)), true);
await check('stranger cannot read a compare manifest', getDoc(doc(stranger, comparePath)), false);
await check('an old generation cannot create a compare manifest', setDoc(doc(pc, `shops/${SHOP}/ledgerCompare/old-generation`), { ...compareManifest, generation: 1 }), false);
await check('computer writes only its own compare response', setDoc(doc(pc, `${comparePath}/responses/pc`), compareResponse('pc', 'pc-uid-1', 'pc-inst-1')), true);
await check('phone reads the computer response', getDoc(doc(phone, `${comparePath}/responses/pc`)), true);
await check('phone can read its missing compare response before it is published', getDoc(doc(phone, `${comparePath}/responses/android`)), true);
await check('phone creates its own compare response after bootstrap ack', setDoc(doc(phone, `${comparePath}/responses/android`), compareResponse('android', 'phone-uid-1', 'phone-inst-1')), true);
await check('old phone cannot create a compare response', setDoc(doc(oldPhone, `${comparePath}/responses/android`), compareResponse('android', 'phone-uid-old', 'phone-inst-1')), false);
await check('computer cannot claim the phone response path', setDoc(doc(pc, `${comparePath}/responses/android`), compareResponse('android', 'pc-uid-1', 'phone-inst-1')), false);
await check('compare responses reject wrong instance', updateDoc(doc(pc, `${comparePath}/responses/pc`), compareResponse('pc', 'pc-uid-1', 'old-instance')), false);
await check('compare manifest is immutable', setDoc(doc(pc, comparePath), { ...compareManifest, generation: 99 }), false);

// recovery rotation
const newCode = 'WXYZ2345ABCD6789';
const newHash = crypto.createHash('sha256').update(newCode).digest('hex');
await check('wrong recovery code is rejected by the rules',
  setDoc(doc(shop, `shops/${SHOP}/control/state`), control({
    generation: 3, pcUid: 'pc-uid-2', pcInstance: 'pc-inst-2', recoveryHash: newHash, recoveryProof: 'WRONGWRONGWRONG1',
  })), false);
await check('recovery with the offline code rotates authority',
  setDoc(doc(shop, `shops/${SHOP}/control/state`), control({
    generation: 3, pcUid: 'pc-uid-2', pcInstance: 'pc-inst-2', recoveryHash: newHash, recoveryProof: recoveryCode,
  })), true);
await check('old computer identity is fenced after recovery',
  updateDoc(doc(pc, `shops/${SHOP}/control/state`), { phoneState: 'pairing' }), false);
await check('old phone is fenced after recovery',
  setDoc(doc(phone, `shops/${SHOP}/changes/android_phone-inst-1_000000000002`),
    change({ generation: 3, seq: 2, authorUid: 'phone-uid-1', device: 'android', instance: 'phone-inst-1' })), false);
await check('burnt recovery code cannot be replayed',
  setDoc(doc(shop, `shops/${SHOP}/control/state`), control({
    generation: 4, pcUid: 'pc-uid-3', pcInstance: 'pc-inst-3',
    recoveryHash: crypto.createHash('sha256').update('ZZZZ2345ZZZZ6789').digest('hex'),
    recoveryProof: recoveryCode,
  })), false);

await env.cleanup();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
