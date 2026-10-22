import { Delete, Lock } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { useQueryClient } from '@tanstack/react-query';
import { PIN_LENGTH } from '../lib/pinForm';
import { setKeys } from '../hooks/useSettings';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

/** Full-screen 4-digit lock. Keyboard digits work as well as the on-screen keypad. */
export function LockScreen({ shopName, onUnlock, onGuest }: { shopName: string; onUnlock: () => void; onGuest?: () => void }) {
  const qc = useQueryClient();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState('');
  const busyRef = useRef(false);

  const pinRef = useRef('');          // the source of truth while typing fast (state updates lag behind key repeats)
  const clear = () => { pinRef.current = ''; setPin(''); };

  const submit = useCallback(async (value: string) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try { await settingsApi.pinVerify(value); onUnlock(); }
    catch (e) { setError(e instanceof Error ? e.message : 'تعذّر التحقق من الرمز'); pinRef.current = ''; setPin(''); }
    finally { busyRef.current = false; setBusy(false); }
  }, [onUnlock]);

  const push = useCallback((d: string) => {
    if (busyRef.current || pinRef.current.length >= PIN_LENGTH) return;
    const next = pinRef.current + d;
    pinRef.current = next; setPin(next);
    if (next.length === PIN_LENGTH) void submit(next);
  }, [submit]);
  const back = useCallback(() => {
    if (busyRef.current) return;
    setError(''); pinRef.current = pinRef.current.slice(0, -1); setPin(pinRef.current);
  }, []);

  useEffect(() => {
    if (forgot) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) push(e.key);
      else if (e.key === 'Backspace') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [forgot, push, back]);

  const recover = async () => {
    setBusy(true); setError('');
    try {
      await settingsApi.pinRecover(recoveryKey);
      await qc.invalidateQueries({ queryKey: setKeys.settings });       // pinEnabled turns false, the layout opens by itself
      onUnlock();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذّر الاسترجاع'); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex h-full items-center justify-center bg-sidebar p-6 text-white" role="dialog" aria-label="قفل البرنامج">
      <div className="flex w-full max-w-xs flex-col items-center gap-5">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/10"><Lock size={26} /></div>
        <div className="text-center">
          <h1 className="text-xl font-extrabold" dir="auto">{shopName}</h1>
          <p className="mt-1 text-sm text-white/70">{forgot ? 'اكتب مفتاح الاسترجاع المحفوظ لإلغاء القفل' : 'أدخل الرمز المكوّن من 4 أرقام'}</p>
        </div>

        {forgot ? (
          <div className="w-full space-y-3">
            <Input dir="ltr" className="text-center tracking-widest text-foreground" placeholder="XXXX-XXXX-XXXX-XXXX" aria-label="مفتاح الاسترجاع" autoFocus
              value={recoveryKey} onChange={(e) => setRecoveryKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && recoveryKey.trim()) void recover(); }} />
            <Button className="w-full" disabled={busy || !recoveryKey.trim()} onClick={() => void recover()}>{busy ? 'جارٍ التحقق…' : 'إلغاء القفل'}</Button>
            <button type="button" className="w-full text-sm text-white/70 hover:text-white" onClick={() => { setForgot(false); setError(''); }}>رجوع</button>
          </div>
        ) : (
          <>
            <div className="flex gap-3" aria-hidden="true" dir="ltr">
              {Array.from({ length: PIN_LENGTH }, (_, i) => <span key={i} className={cn('h-3.5 w-3.5 rounded-full border-2 border-white/70 transition-colors', i < pin.length && 'bg-white')} />)}
            </div>
            <div className="grid grid-cols-3 gap-3" dir="ltr">
              {KEYS.map((k) => <button key={k} type="button" disabled={busy} onClick={() => push(k)} className="h-14 w-16 rounded-xl bg-white/10 text-xl font-bold transition-colors hover:bg-white/20 disabled:opacity-50">{k}</button>)}
              <span />
              <button type="button" disabled={busy} onClick={() => push('0')} className="h-14 w-16 rounded-xl bg-white/10 text-xl font-bold transition-colors hover:bg-white/20 disabled:opacity-50">0</button>
              <button type="button" aria-label="مسح" disabled={busy} onClick={back} className="flex h-14 w-16 items-center justify-center rounded-xl bg-white/10 transition-colors hover:bg-white/20 disabled:opacity-50"><Delete size={20} /></button>
            </div>
            <button type="button" className="text-sm text-white/70 underline-offset-4 hover:text-white hover:underline" onClick={() => { clear(); setForgot(true); setError(''); }}>نسيت الرمز؟</button>
            {onGuest && (
              <>
                <div className="h-px w-full bg-white/15" />
                <button type="button" onClick={onGuest} className="w-full rounded-xl bg-white/10 py-3 text-sm font-bold transition-colors hover:bg-white/20">دخول كفني (بدون رمز)</button>
              </>
            )}
          </>
        )}
        <p role="alert" className="min-h-5 text-center text-sm font-semibold text-red-300">{error}</p>
      </div>
    </div>
  );
}
