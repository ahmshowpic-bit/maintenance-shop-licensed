import { describe, expect, it } from 'vitest';
import {
  isSyncExchangeActive,
  shouldShowBootstrapBanner,
  shouldShowSyncNotification,
  type SyncActivityStatus,
} from '../src/lib/syncActivity';

const status = (boot: SyncActivityStatus['bootstrap'], pending = 0): SyncActivityStatus => ({
  signedIn: true,
  pending,
  bootstrap: boot,
});

describe('sync notification lifecycle', () => {
  it('shows only in the background during an actual exchange', () => {
    const active = status({ state: 'bootstrapping', peerOnline: true });
    expect(shouldShowSyncNotification(active, 'hidden')).toBe(true);
    expect(shouldShowSyncNotification(active, 'visible')).toBe(false);
    expect(shouldShowSyncNotification(
      status({ state: 'verified', peerOnline: true }, 2), 'hidden',
    )).toBe(true);
    expect(shouldShowSyncNotification(
      status({ state: 'verified', reconciling: true, peerOnline: true }), 'hidden',
    )).toBe(true);
  });

  it('never shows while waiting for an offline computer', () => {
    const waiting = [
      status({ state: 'bootstrapping', peerOnline: false, transferPaused: true }),
      status({ state: 'bootstrapping', peerOnline: false, reconciling: true, detail: 'owing-reconcile' }),
      status({ state: 'pairing', peerOnline: false, detail: 'awaiting-approval' }),
      status({ state: 'verified', peerOnline: false, reconciling: true }),
      status({ state: 'verified', peerOnline: false }, 3),
      status({ state: 'verified', peerOnline: null }, 3),
    ];
    for (const s of waiting) {
      expect(isSyncExchangeActive(s)).toBe(false);
      expect(shouldShowSyncNotification(s, 'hidden')).toBe(false);
    }
  });

  it('dismisses when sync finishes or the account is disconnected', () => {
    expect(shouldShowSyncNotification(status({ state: 'verified', peerOnline: true }), 'hidden')).toBe(false);
    expect(shouldShowSyncNotification(
      { signedIn: false, pending: 1, bootstrap: { state: 'verified', peerOnline: true } },
      'hidden',
    )).toBe(false);
  });

  it('local apply/verify still counts as active in the background', () => {
    expect(shouldShowSyncNotification(
      status({ state: 'verifying', peerOnline: false, detail: 'applying:10/100' }),
      'hidden',
    )).toBe(true);
  });
});

describe('home banner and green dot waiting states', () => {
  it('removes the waiting-offline banner entirely', () => {
    expect(shouldShowBootstrapBanner({
      state: 'bootstrapping', peerOnline: false, transferPaused: true,
    })).toBe(false);
    expect(shouldShowBootstrapBanner({
      state: 'bootstrapping', peerOnline: false, reconciling: true, detail: 'owing-reconcile',
    })).toBe(false);
    expect(shouldShowBootstrapBanner({
      state: 'pairing', peerOnline: false, detail: 'awaiting-approval',
    })).toBe(false);
  });

  it('keeps routine progress silent and surfaces only actionable failure', () => {
    expect(shouldShowBootstrapBanner({ state: 'bootstrapping', peerOnline: true })).toBe(false);
    expect(shouldShowBootstrapBanner({ state: 'verifying', peerOnline: false })).toBe(false);
    expect(shouldShowBootstrapBanner({ state: 'verified', reconciling: true, peerOnline: true })).toBe(false);
    expect(shouldShowBootstrapBanner({ state: 'verify-failed', peerOnline: false })).toBe(true);
    expect(shouldShowBootstrapBanner({ state: 'verified', peerOnline: false })).toBe(false);
  });
});
