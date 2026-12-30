# The rules, audited against what the sync actually writes

The owner asked whether the sync problems could come from the Firestore rules. Partly, yes — and the shape of that answer
matters more than the yes: **a refused write is silent.** The write does not land, nothing is thrown to the screen, and from
outside it looks exactly like «nothing happened». The other device then finds no digest and reports the peer offline, and the
shop sits still. That is what a rules refusal looks like from the counter.

This is the list of every write the sync expects to succeed, the rule that governs it, and what a refusal looks like to him.
It is kept beside the code so it does not go stale silently.

## The single condition behind most refusals

Almost every write carries `request.resource.data.generation == control(shopId).generation` — the write must name the shop's
current generation. When one device advances the generation (pairing, recovery, a bootstrap retry) the other device's next
write can carry the old number and be refused. On 29 Dec this happened with generation 92 against 93: the phone's digest was
refused, the computer found no digest and called the peer offline.

**Fixed in this release:** a refusal now names itself — `rules-refused <document> generation=<written> shop-generation=<live>`
— in the failed-change record the diagnostics export carries. The card keeps its Arabic sentence and never shows that text.

## Every write, and what a refusal means

| Write | Path | Rule that governs it | If it is refused |
| --- | --- | --- | --- |
| Publish a change | `changes/{docId}` (create) | generation equal, `authorUid` = caller, `acceptedAt` = server time, device + instance match the control record | the row never leaves this device; now named in the export |
| Acknowledge the peer | `acks/{device}` (create/update) | generation equal, caller is that device's identity | the peer keeps re-sending rows we already hold |
| Publish the digest | `ledgerDigest/{device}` | generation equal, protocol 1, `phoneState == verified` | the peer sees no digest and reports us offline — tonight's case |
| Publish a bucket | `ledgerDigest/{device}/buckets/{bucket}` | same as the digest | the peer cannot list the uids it is missing |
| Open a compare session | `ledgerCompare/{sessionId}` (create only) | generation equal, protocol 1, verified phone, creator/peer identity match | the pass does nothing and says nothing |
| Snapshot manifest | `bootstrap/{generation}` (create/update) | computer identity + generation | the phone waits at «بانقل البيانات» with no reason |
| Snapshot chunk | `bootstrap/{generation}/chunks/{id}` | computer identity | the phone waits for a chunk that will never appear |
| Snapshot ack / progress | `bootstrap/{generation}/meta/{doc}` | phone identity, generation, `phoneUid` = caller | the computer's progress bar never moves; the phone's ack never lands |
| Device heartbeat | `devices/{device}` | generation equal, instance match | the peer shows the other device as stale or missing |
| Pairing request | `pairingRequests/{uid}` | phone writes its own request; computer approves | pairing stalls with no message |
| Control record | `control/state` (create/update) | shop account creates once; computer updates; recovery needs the code proof | pairing or recovery cannot start |

## What is not a rules fault

The profit gap of 29 Dec was not caused by the rules. The rows were present on both devices and the digest said the two
agreed — the hashing defect in step 1 hid an in-place amount edit. The rules made the *symptom* confusing, because the
refusal was silent; they did not create the wrong numbers.

## What is being changed in this release

1. Every refusal is named in the export (done).
2. The step 5 emulator proof runs against the **deployed** rules, not a permissive fake, so a rule that would refuse a real
   write fails the release rather than the shop.
3. Any rule change travels with the release under the same gate, with the rules source guard kept.

## Open questions for the next audit pass

- Whether the digest publish should re-read the control record immediately before writing, rather than using the generation
  read at the start of the pass. That would remove the 92/93 window rather than only naming it.
- Whether `ledgerCompare` needs an update rule at all, or whether one session document per pass is the whole design (today
  `update` is false, so any second write is refused).
