import type { LoginResult } from '@shared/types/staff';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Delete, Lock, ShieldCheck, UserRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { MANAGER_ACTOR, type Actor } from '@/modules/auth/role';
import { setKeys } from '../hooks/useSettings';
import { PIN_LENGTH } from '../lib/pinForm';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
type Who = 'manager' | { id: number; name: string };

const clockFmt = new Intl.DateTimeFormat('ar-EG', { hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Cairo' });
const dateFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Cairo' });

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = window.setInterval(() => setNow(new Date()), 15_000); return () => window.clearInterval(id); }, []);
  return (
    <div className="text-center" aria-hidden="true">
      <div className="text-3xl font-extrabold tabular-nums">{clockFmt.format(now)}</div>
      <div className="mt-0.5 text-xs text-white/60">{dateFmt.format(now)}</div>
    </div>
  );
}

/**
 * Full-screen lock. With no technicians registered it is the old screen (manager PIN, plus «دخول كفني» without a PIN).
 * Once technicians exist, everyone picks their name first and types their OWN 4-digit PIN, so the program knows who is working.
 * Before the PIN it shows only counts of ready / late devices (never money), if the manager left that on.
 */
export function LockScreen({ shopName, onUnlock, allowGuest }: { shopName: string; onUnlock: (actor: Actor, alert: LoginResult['alert']) => void; allowGuest?: boolean }) {
  const qc = useQueryClient();
  const people = useQuery({ queryKey: ['lock', 'people'], queryFn: settingsApi.people, staleTime: 0, refetchOnMount: 'always' });
  const info = useQuery({ queryKey: ['lock', 'info'], queryFn: settingsApi.lockInfo, staleTime: 0, refetchOnMount: 'always', refetchInterval: 30_000 });

  const [picked, setPicked] = useState<Who | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState('');
  const busyRef = useRef(false);
  const pinRef = useRef('');            // the source of truth while typing fast (state updates lag behind key repeats)

  const technicians = people.data?.technicians ?? [];
  const hasTechs = technicians.length > 0;
  const who: Who | null | undefined = picked ?? (people.data ? (hasTechs ? null : 'manager') : people.isError ? 'manager' : undefined);   // undefined = still loading
  const whoRef = useRef<Who | null | undefined>(who);
  useEffect(() => { whoRef.current = who; }, [who]);

  const reset = (): void => { pinRef.current = ''; setPin(''); };

  const submit = useCallback(async (value: string) => {
    const w = whoRef.current;
    if (busyRef.current || !w) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const r = await settingsApi.login(w === 'manager' ? 'manager' : w.id, value);
      onUnlock({ role: r.role, name: r.name, technicianId: r.technicianId }, r.alert);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذّر التحقق من الرمز');
      pinRef.current = ''; setPin(''); setShake(true); window.setTimeout(() => setShake(false), 450);
    } finally { busyRef.current = false; setBusy(false); }
  }, [onUnlock]);

  const push = useCallback((d: string) => {
    if (busyRef.current || !whoRef.current || pinRef.current.length >= PIN_LENGTH) return;
    const next = pinRef.current + d;
    pinRef.current = next; setPin(next);
    if (next.length === PIN_LENGTH) void submit(next);
  }, [submit]);
  const back = useCallback(() => {
    if (busyRef.current) return;
    setError(''); pinRef.current = pinRef.current.slice(0, -1); setPin(pinRef.current);
  }, []);

  useEffect(() => {
    if (forgot || !who) return;
    const onKey = (e: KeyboardEvent): void => {
      if (/^\d$/.test(e.key)) push(e.key);
      else if (e.key === 'Backspace') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [forgot, who, push, back]);

  const recover = async (): Promise<void> => {
    setBusy(true); setError('');
    try {
      await settingsApi.pinRecover(recoveryKey);
      await qc.invalidateQueries({ queryKey: setKeys.settings });       // pinEnabled turns false, the layout opens by itself
      onUnlock(MANAGER_ACTOR, null);
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذّر الاسترجاع'); }
    finally { setBusy(false); }
  };

  const enterAsGuest = async (): Promise<void> => {
    setBusy(true); setError('');
    try { const r = await settingsApi.guest(); onUnlock({ role: r.role, name: r.name, technicianId: null }, null); }
    catch (e) { setError(e instanceof Error ? e.message : 'تعذّر الدخول'); }
    finally { setBusy(false); }
  };
  const choose = (w: Who | null): void => { reset(); setError(''); setForgot(false); setPicked(w); };
  const name = who && who !== 'manager' ? who.name : 'المدير';
  const showTeaser = !!info.data?.teaser && (info.data.ready > 0 || info.data.late > 0);
  const subtitle = forgot ? 'اكتب مفتاح الاسترجاع المحفوظ لإلغاء القفل'
    : who === null ? 'من يستخدم البرنامج الآن؟'
    : who === undefined ? ''
    : hasTechs ? `أهلاً ${name}، أدخل رمزك المكوّن من 4 أرقام` : 'أدخل الرمز المكوّن من 4 أرقام';

  return (
    <div className="flex h-full items-center justify-center overflow-y-auto bg-sidebar p-6 text-white" role="dialog" aria-label="قفل البرنامج">
      <div className="flex w-full max-w-xs flex-col items-center gap-4">
        <Clock />
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/30 text-white"><Lock size={26} /></div>
        <div className="text-center">
          <h1 className="text-xl font-extrabold" dir="auto">{shopName}</h1>
          <p className="mt-1 min-h-5 text-sm text-white/70">{subtitle}</p>
        </div>

        {showTeaser && (
          <div className="flex flex-wrap justify-center gap-2 text-xs font-bold" aria-label="ملخص سريع">
            {info.data!.ready > 0 && <span className="rounded-full bg-emerald-400/15 px-3 py-1 text-emerald-200">{info.data!.ready} جاهزة للتسليم</span>}
            {info.data!.late > 0 && <span className="rounded-full bg-amber-400/15 px-3 py-1 text-amber-200">{info.data!.late} متأخرة</span>}
          </div>
        )}

        {who === null && (
          <div className="grid w-full grid-cols-2 gap-3">
            <button type="button" onClick={() => choose('manager')} className="flex flex-col items-center gap-1.5 rounded-xl bg-white/10 py-4 text-sm font-bold transition-colors hover:bg-white/20">
              <ShieldCheck size={22} className="text-white" />المدير
            </button>
            {technicians.map((t) => (
              <button key={t.id} type="button" onClick={() => choose(t)} className="flex flex-col items-center gap-1.5 rounded-xl bg-white/10 px-2 py-4 text-sm font-bold transition-colors hover:bg-white/20">
                <UserRound size={22} className="text-amber-300" /><span className="max-w-full truncate" dir="auto">{t.name}</span>
              </button>
            ))}
          </div>
        )}

        {who && forgot && (
          <div className="w-full space-y-3">
            <Input dir="ltr" className="text-center tracking-widest text-foreground" placeholder="XXXX-XXXX-XXXX-XXXX" aria-label="مفتاح الاسترجاع" autoFocus
              value={recoveryKey} onChange={(e) => setRecoveryKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && recoveryKey.trim()) void recover(); }} />
            <Button className="w-full" disabled={busy || !recoveryKey.trim()} onClick={() => void recover()}>{busy ? 'جارٍ التحقق…' : 'إلغاء القفل'}</Button>
            <button type="button" className="w-full text-sm text-white/70 hover:text-white" onClick={() => { setForgot(false); setError(''); }}>رجوع</button>
          </div>
        )}

        {who && !forgot && (
          <>
            <div className={cn('flex flex-col items-center gap-4', shake && 'lock-shake')}>
              <div className="flex gap-3" aria-hidden="true" dir="ltr">
                {Array.from({ length: PIN_LENGTH }, (_, i) => <span key={i} className={cn('h-3.5 w-3.5 rounded-full border-2 border-white/60 transition-colors', i < pin.length && 'border-white bg-white')} />)}
              </div>
              <div className="grid grid-cols-3 gap-3" dir="ltr">
                {KEYS.map((k) => <button key={k} type="button" disabled={busy} onClick={() => push(k)} className="h-14 w-16 rounded-xl bg-white/10 text-xl font-bold transition-colors hover:bg-white/20 active:bg-primary/60 disabled:opacity-50">{k}</button>)}
                <span />
                <button type="button" disabled={busy} onClick={() => push('0')} className="h-14 w-16 rounded-xl bg-white/10 text-xl font-bold transition-colors hover:bg-white/20 active:bg-primary/60 disabled:opacity-50">0</button>
                <button type="button" aria-label="مسح" disabled={busy} onClick={back} className="flex h-14 w-16 items-center justify-center rounded-xl bg-white/10 transition-colors hover:bg-white/20 disabled:opacity-50"><Delete size={20} /></button>
              </div>
            </div>
            {who === 'manager'
              ? <button type="button" className="text-sm text-white/70 underline-offset-4 hover:text-white hover:underline" onClick={() => { reset(); setForgot(true); setError(''); }}>نسيت الرمز؟</button>
              : <p className="text-xs text-white/50">نسيت رمزك؟ اطلب من المدير تغييره.</p>}
            {hasTechs && <button type="button" className="text-sm font-semibold text-white/80 hover:text-white" onClick={() => choose(null)}>تغيير الشخص</button>}
            {!hasTechs && allowGuest && (
              <>
                <div className="h-px w-full bg-white/15" />
                <button type="button" disabled={busy} onClick={() => void enterAsGuest()} className="w-full rounded-xl bg-white/10 py-3 text-sm font-bold transition-colors hover:bg-white/20">دخول كفني (بدون رمز)</button>
              </>
            )}
          </>
        )}
        <p role="alert" className="min-h-5 text-center text-sm font-semibold text-red-300">{error}</p>
      </div>
    </div>
  );
}
