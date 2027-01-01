/**
 * Why did the server refuse this change document?
 *
 * A Firestore rules refusal says only `PERMISSION_DENIED`. On 1 Jan that cost hours: the app could read everything and
 * write nothing, and the sentence it produced named the wrong cause twice before the code named the right one. The rule
 * that decides a change document is one block (`firestore.rules`, `match /changes/{docId}`), and it evaluates a short
 * list of conditions in a fixed order. Given the document we actually sent and the control record we actually hold, we
 * can say which of those conditions fails - all of them, in the rule's own order, never a guess.
 *
 * This module is pure on purpose: the whole decision can be proven without a server, which is what makes it trustworthy
 * at three in the morning.
 */
export type RuleCondition =
  /** `request.resource.data.protocol == 2` */
  | 'protocol'
  /** `request.resource.data.generation == control.generation` */
  | 'generation'
  /** `request.resource.data.authorUid == request.auth.uid` */
  | 'authorUid'
  /** `isPc()` / `isPhone()`: the token's uid is not the identity the control record names for this side */
  | 'identity'
  /** the phone only: `phoneWriteOk()` - the control is not in the verified state */
  | 'phoneState'
  /** the phone only: the bootstrap ack for this generation, naming this phone, is missing */
  | 'ack'
  /** `request.resource.data.instance == control.pcInstance` (or `phoneInstance`) */
  | 'instance';

/** The fields of the change document that the rule reads. */
export interface SentDocFacts {
  protocol: number;
  generation: number;
  authorUid: string;
  device: 'pc' | 'android';
  instance: string;
}

/** The fields of the control record that the rule reads, plus the ack the phone's write needs. */
export interface ControlFacts {
  protocol: number;
  generation: number;
  pcUid: string;
  phoneUid: string;
  pcInstance: string;
  phoneInstance: string;
  phoneState: string;
  /** generation stamped on `bootstrap/<generation>/meta/ack`, or null when that document does not exist */
  ackGeneration: number | null;
  /** uid stamped on that same ack document, or null */
  ackPhoneUid?: string | null;
}

/**
 * Every condition that fails, in the order the rule evaluates them. Empty means nothing in this list explains a
 * refusal, and the caller must say so rather than pick one.
 */
export function refusalConditions(doc: SentDocFacts, control: ControlFacts, authUid: string): RuleCondition[] {
  const out: RuleCondition[] = [];
  if (doc.protocol !== 2) out.push('protocol');
  if (doc.generation !== control.generation) out.push('generation');
  if (doc.authorUid !== authUid) out.push('authorUid');
  if (doc.device === 'pc') {
    if (authUid !== control.pcUid) out.push('identity');
    if (doc.instance !== control.pcInstance) out.push('instance');
  } else {
    if (!control.phoneUid || authUid !== control.phoneUid) out.push('identity');
    // phoneWriteOk(): verified, or bootstrapping with an ack that names this phone and this generation
    const verified = control.phoneState === 'verified';
    const ackOk = control.phoneState === 'bootstrapping'
      && control.ackGeneration === control.generation
      && (control.ackPhoneUid ?? '') === authUid;
    if (!verified && !ackOk) {
      if (control.phoneState !== 'bootstrapping') out.push('phoneState');
      else out.push('ack');
    }
    if (doc.instance !== control.phoneInstance) out.push('instance');
  }
  return out;
}

/** The one line the log carries. Table, row, and the conditions in the rule's order - never a sentence about uids. */
export function refusalLine(tbl: string, rowId: number, conditions: RuleCondition[]): string {
  const list = conditions.length ? conditions.join(', ') : 'no condition in this list explains it';
  return `refused ${tbl}#${rowId} — ${list}`;
}

/**
 * A uid in a log line is a liability and a full one is never needed: the question is only ever "is this the same one
 * the control record names", and six characters answer it.
 */
export function shortId(id: string | null | undefined): string {
  const s = (id ?? '').trim();
  return s ? s.slice(0, 6) : '—';
}

/** The pass line, formatted once here so the log and the screen cannot drift apart. */
export interface IdentityFacts {
  branch: string;
  controlGeneration: number | null;
  controlInstance: string;
  deviceGeneration: number;
  deviceInstance: string;
  controlUid: string;
  deviceUid: string;
  phoneState: string;
  failing: string[];
}

export function identityLogLine(i: IdentityFacts): string {
  const fails = i.failing.length ? i.failing.join(',') : 'none';
  return `identity ${i.branch} | control gen=${i.controlGeneration ?? '?'} inst=${i.controlInstance} uid=${i.controlUid} | this gen=${i.deviceGeneration} inst=${i.deviceInstance} uid=${i.deviceUid} | phone=${i.phoneState} | fails=${fails}`;
}
