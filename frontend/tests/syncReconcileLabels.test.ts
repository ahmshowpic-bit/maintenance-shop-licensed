import { describe, expect, it } from 'vitest';
import { bootstrapLine, lastRunLine } from '../src/modules/settings/lib/syncLabels';
import type { BootstrapStatus } from '../src/api/sync';

const boot = (patch: Partial<BootstrapStatus>): BootstrapStatus => ({
  state: 'verified', generation: 3, detail: null, chunksDone: 0, chunksTotal: 0,
  pairingCode: null, pairingExpiresAt: null, recoveryCodeOnce: null,
  peerOnline: true, peerLastSeenAt: new Date().toISOString(), ...patch,
});

describe('owing reconcile + session warning', () => {
  it('shows concise sync status while reconciling', () => {
    expect(bootstrapLine(boot({ reconciling: true, reconcileState: 'waiting' }))?.title)
      .toBe('جارٍ المزامنة');
  });
  it('suppresses re-login warning when linked + verified + peer connected', () => {
    const line = lastRunLine({
      signedIn: true, bootstrap: boot({}),
      last: { at: '2026-12-18T19:00:00.000Z', sent: 0, received: 0, updated: 0, questions: 0, pending: 0 },
      problem: { at: '2026-12-18T19:01:00.000Z', kind: 'error', message: 'يلزم تسجيل الدخول مجددًا. اربط حساب Google من بطاقة النسخ الاحتياطي.' },
    });
    expect(line).toBeNull();
  });
  it('suppresses dead-Google warning while linked, syncing and phone connected', () => {
    const line = lastRunLine({
      signedIn: false, grantLinked: true, needsReauth: true,
      bootstrap: boot({ state: 'bootstrapping', reconciling: true }),
      last: null,
      problem: { at: '2026-12-19T13:22:00.000Z', kind: 'error', message: 'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.' },
    });
    expect(line).toBeNull();
  });
  it('does not warn while linked and verified, even if peer is offline', () => {
    const line = lastRunLine({
      signedIn: true, bootstrap: boot({ peerOnline: false }),
      last: null,
      problem: { at: '2026-12-18T19:01:00.000Z', kind: 'error', message: 'يلزم تسجيل الدخول مجددًا.' },
    });
    expect(line).toBeNull();
  });
});
