import { describe, expect, it } from 'vitest';
import { sessionActionNeeded, visibleSessionProblem } from '../src/modules/settings/lib/sessionState';
import { lastRunLine } from '../src/modules/settings/lib/syncLabels';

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
  it('genuine dead grant asks for exactly one re-link', () => {
    expect(sessionActionNeeded({ ...shot19, needsReauth: true })).toBe(true);
    expect(visibleSessionProblem(warning, { ...shot19, needsReauth: true })).not.toBeNull();
  });
  it('no grant at all still needs action; signed-in never does', () => {
    expect(sessionActionNeeded({ signedIn: false, bootstrapState: 'unpaired', peerOnline: null })).toBe(true);
    expect(sessionActionNeeded({ ...shot19, signedIn: true, needsReauth: true })).toBe(false);
  });
});
