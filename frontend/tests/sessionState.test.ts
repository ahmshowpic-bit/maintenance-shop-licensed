import { describe, expect, it } from 'vitest';
import { driveGrantState, sessionActionNeeded, visibleSessionProblem } from '../src/modules/settings/lib/sessionState';
import { lastRunLine } from '../src/modules/settings/lib/syncLabels';
import { shouldTouchFirebase, supervise } from '../../backend/src/core/sync/supervisor';

const warning = { at: '2026-12-19T11:52:00.000Z', kind: 'error' as const, message: 'يلزم تسجيل الدخول مجددًا. اربط حساب Google من بطاقة النسخ الاحتياطي.' };
// 19 Dec screenshot: Google/Drive linked, sync verified, last phone activity minutes ago (peer offline), token refreshing.
const shot19 = { signedIn: false, bootstrapState: 'verified', peerOnline: false, grantLinked: true, needsReauth: false };

describe('session warning truth', () => {
  it('linked grant + verified + peer offline needs no action and hides the warning', () => {
    expect(sessionActionNeeded(shot19)).toBe(false);
    expect(visibleSessionProblem(warning, shot19)).toBeNull();
  });
  it('lastRunLine never shows re-login while the grant restores itself', () => {
    const line = lastRunLine({ last: null, problem: warning, signedIn: false, grantLinked: true, needsReauth: false,
      bootstrap: { state: 'verified', peerOnline: false, lastExchangeAt: '2026-12-19T11:46:00.000Z' } as never });
    expect(line?.text ?? '').not.toContain('تسجيل الدخول');
  });
  it('stale needsReauth + recent successful exchange/peer activity needs no action (19Dec 14:17)', () => {
    const stale = { ...shot19, needsReauth: true, lastExchangeAt: '2026-12-19T12:04:00.000Z', peerLastSeenAt: '2026-12-19T12:04:00.000Z', nowMs: Date.parse('2026-12-19T12:17:00.000Z') };
    expect(sessionActionNeeded(stale)).toBe(false);
    expect(visibleSessionProblem({ ...warning, message: 'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.' }, stale)).toBeNull();
    const line = lastRunLine({ last: null, problem: { ...warning, message: 'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.' }, signedIn: false, grantLinked: true, needsReauth: true,
      bootstrap: { state: 'verified', peerOnline: false, lastExchangeAt: new Date(Date.now() - 13 * 60_000).toISOString(), peerLastSeenAt: new Date(Date.now() - 13 * 60_000).toISOString() } as never });
    expect(line?.text ?? '').not.toContain('انتهت جلسة');
  });
  it('genuine dead grant asks for exactly one re-link', () => {
    expect(sessionActionNeeded({ ...shot19, bootstrapState: 'unpaired', needsReauth: true })).toBe(true);
    expect(visibleSessionProblem(warning, { ...shot19, bootstrapState: 'unpaired', needsReauth: true })).not.toBeNull();
    expect(sessionActionNeeded({ ...shot19, bootstrapState: 'unpaired', needsReauth: true, lastExchangeAt: '2026-12-18T12:04:00.000Z', nowMs: Date.parse('2026-12-19T12:17:00.000Z') })).toBe(true);
  });
  it('no grant at all still needs action; signed-in never does', () => {
    expect(sessionActionNeeded({ signedIn: false, bootstrapState: 'unpaired', peerOnline: null })).toBe(true);
    expect(sessionActionNeeded({ signedIn: false, bootstrapState: 'verified', peerOnline: false, grantLinked: false, needsReauth: true })).toBe(false);
    expect(sessionActionNeeded({ ...shot19, signedIn: true, needsReauth: true })).toBe(false);
  });
});

describe('phone change stranded by dead Google session (19Dec 15:01)', () => {
  it('linked + verified + recent activity never warns, even with stale flag', () => {
    const exact = { signedIn: false, bootstrapState: 'verified', peerOnline: false, grantLinked: true, needsReauth: true,
      peerLastSeenAt: '2026-12-19T12:58:00.000Z', nowMs: Date.parse('2026-12-19T13:01:00.000Z') };
    expect(sessionActionNeeded(exact)).toBe(false);
    expect(visibleSessionProblem({ at: '2026-12-19T13:01:00.000Z', kind: 'error', message: 'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.' }, exact)).toBeNull();
  });
  it('peer pending wakes exchange even when listener claims live and local queue empty', () => {
    expect(shouldTouchFirebase({ verified: true, listenerLive: true, pending: 0, peerPending: 1, conflicts: 0, duplicates: 0, reconcileNeeded: false, backupDue: false, pairingOrTransfer: false })).toBe(true);
    expect(supervise({ watchRunning: true, sessionAlive: false, explicitlyDisconnected: false, pending: 0, peerPending: 1, pendingStuckMs: 0, peerOnline: true, conflicts: 0, duplicates: 0, reconcileNeeded: false }).actions).toContain('run-exchange');
  });
});
describe('reauth evidence timing', () => {
  it('renewal/exchange after flag beats it; peer activity alone does not', () => {
    const base = { signedIn:false, bootstrapState:'unpaired', grantLinked:true, needsReauth:true, needsReauthAt:'2026-12-19T12:00:00.000Z', needsReauthEvidence:'invalid_grant' };
    expect(sessionActionNeeded({ ...base, tokenRenewedAt:'2026-12-19T12:05:00.000Z' })).toBe(false);
    expect(sessionActionNeeded({ ...base, lastExchangeAt:'2026-12-19T12:05:00.000Z' })).toBe(false);
    expect(sessionActionNeeded({ ...base, peerLastSeenAt:'2026-12-19T12:05:00.000Z' })).toBe(true);
    expect(sessionActionNeeded({ ...base, needsReauthAt:'2026-12-19T12:10:00.000Z', tokenRenewedAt:'2026-12-19T12:05:00.000Z' })).toBe(true);
  });
});

describe('Drive grant truth separate from sync', () => {
  it('sync working + Drive dead stays needs_reauth', () => {
    expect(driveGrantState({ state:'needs_reauth', grantLinked:true, needsReauth:true, needsReauthAt:'2026-12-19T21:00:00.000Z', tokenRenewedAt:'2026-12-19T20:00:00.000Z', syncWorking:true })).toBe('needs_reauth');
  });
  it('stored link without Drive token success is not connected', () => {
    expect(driveGrantState({ state:'connected', grantLinked:true, syncWorking:true })).toBe('needs_reauth');
  });
  it('Drive token renewal after flag connects', () => {
    expect(driveGrantState({ state:'needs_reauth', grantLinked:true, needsReauth:true, needsReauthAt:'2026-12-19T21:00:00.000Z', tokenRenewedAt:'2026-12-19T21:05:00.000Z', syncWorking:true })).toBe('connected');
  });
});

describe('dead listener recovery', () => { it('rebuilds and catch-up exchanges', () => { expect(supervise({ watchRunning:true, listenerHealthy:false, sessionAlive:true, explicitlyDisconnected:false, pending:0, pendingStuckMs:0, peerOnline:true, conflicts:0, duplicates:0, reconcileNeeded:false }).actions).toEqual(expect.arrayContaining(['start-watch','run-exchange'])); }); });
