import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { syncApi } from '@/api/sync';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { userErrorText } from '@/lib/userError';
import { useFeature } from '@/modules/license/hooks/useLicense';
import { driveGrantState } from '../lib/sessionState';

/**
 * «اربط حساب Google» — the same card, in the same place, as the phone's.
 *
 * One consent does both things he needs: who he is (which turns the queue on) and the Drive folder the backup goes to. It is
 * the same Google screen the backup card already opens; this card exists so the sign-in has a name and a place, and so the
 * code the backup files are protected with is asked for once, here, instead of being hidden behind a button about backups.
 * Nothing here is required: the program works fully on this computer without it.
 */
export function SignInCard() {
  const qc = useQueryClient();
  const syncAllowed = useFeature('sync');
  const status = useQuery({ queryKey: ['sync', 'status'] as const, queryFn: syncApi.status, enabled: syncAllowed === true });
  const cloud = useQuery({ queryKey: ['settings', 'cloud-backup'] as const, queryFn: settingsApi.cloudStatus });
  const [busy, setBusy] = useState(false);

  const linked = driveGrantState({ state: cloud.data?.state, grantLinked: cloud.data?.state === 'connected' || cloud.data?.state === 'needs_reauth', needsReauth: cloud.data?.state === 'needs_reauth', needsReauthAt: cloud.data?.needsReauthAt, tokenRenewedAt: cloud.data?.tokenRenewedAt }) === 'connected';
  // The stored Google link and the live sync session are one truth: if the session died, this card must not
  // keep saying «الحساب مربوط» while the sync card and pairing ask him to link. Offer the re-link here.
  const sessionDead = linked && status.data?.sessionActionNeeded === true;
  // Linked, but the 4-digit backup code was never chosen: Drive backup cannot start until he picks it on the backup card.
  const needsCode = linked && cloud.data?.hasBackupPassword === false;

  const connect = async (): Promise<void> => {
    setBusy(true);
    try {
      // the consent, and nothing else: the four-digit code belongs to the backup card, asked when a backup is written
      await settingsApi.cloudLink();
      toast.success('أكمل الموافقة في المتصفح لإتمام الربط.');
      await qc.invalidateQueries({ queryKey: ['settings', 'cloud-backup'] });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر الربط بحساب Google. حاول مرة أخرى.'));
    } finally { setBusy(false); }
  };

  return (
    <Card className="p-4">
      <h2 className="text-lg font-bold">ربط حساب Google</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
      </p>
      {sessionDead ? (
        <div className="mt-3">
          <p className="text-xs leading-6 text-warning">انتهت جلسة حساب Google.</p>
          <Button size="sm" className="mt-2" disabled={busy} onClick={() => void connect()}>{busy ? 'جارٍ الربط…' : 'إعادة ربط حساب Google'}</Button>
        </div>
      ) : linked ? (
        <p className="mt-3 text-xs leading-6">الحساب مربوط.{needsCode ? ' اختر رمز النسخة.' : ''}</p>
      ) : (
        <div className="mt-3">
          <Button size="sm" disabled={busy} onClick={() => void connect()}>{busy ? 'جارٍ الربط…' : 'ربط حساب Google'}</Button>
        </div>
      )}
      <p className="mt-2 text-[11px] leading-6 text-muted">
      </p>
    </Card>
  );
}
