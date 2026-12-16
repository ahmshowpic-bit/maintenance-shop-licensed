import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { syncApi } from '@/api/sync';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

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
  const status = useQuery({ queryKey: ['sync', 'status'] as const, queryFn: syncApi.status });
  const cloud = useQuery({ queryKey: ['settings', 'cloud'] as const, queryFn: settingsApi.cloudStatus });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const linked = cloud.data?.state === 'connected';
  const queueOn = !status.data?.problem && (status.data?.last?.received ?? 0) >= 0 && linked;

  const connect = async (): Promise<void> => {
    if (!/^\d{4}$/.test(code)) { toast.error('اكتب الرمز: ٤ أرقام تحمي بيه النسخة على Drive'); return; }
    setBusy(true);
    try {
      await settingsApi.cloudConnect(code);
      toast.success('تم الربط. كمّل الموافقة في المتصفح.');
      await qc.invalidateQueries({ queryKey: ['settings', 'cloud'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر الربط بحساب Google');
    } finally { setBusy(false); setCode(''); }
  };

  return (
    <Card className="p-4">
      <h2 className="text-lg font-bold">اربط حساب Google</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        لما تربط حسابك، التغييرات بتمشي بين الكومبيوتر والموبايل لوحدها، والنسخة الاحتياطية بتتحفظ على Drive.
        لو ما ربطتش، البرنامج شغال عادي على الجهاز ده لوحده، ومفيش حاجة بتضيع.
      </p>
      {linked ? (
        <p className="mt-3 text-xs leading-6">الحساب مربوط. {queueOn ? 'المزامنة شغالة.' : 'المزامنة هتبدأ أول ما تحتاج تنقل حاجة.'}</p>
      ) : (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-xs">
            <span className="block text-muted">رمز النسخة الاحتياطية (٤ أرقام)</span>
            <input
              value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric"
              className="mt-1 w-24 rounded-md border border-border bg-background px-2 py-1 text-sm" aria-label="رمز النسخة الاحتياطية"
            />
          </label>
          <Button size="sm" disabled={busy} onClick={() => void connect()}>{busy ? 'جارٍ الربط…' : 'اربط بحساب Google'}</Button>
        </div>
      )}
      <p className="mt-2 text-[11px] leading-6 text-muted">
        موافقة واحدة من جوجل بتغطي الاتنين: مين حضرتك، وفولدر النسخة الاحتياطية. مش بنشوف كلمة سر ولا بنخزّنها.
      </p>
    </Card>
  );
}
