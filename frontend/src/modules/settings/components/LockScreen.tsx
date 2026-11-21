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
import { LockMascotStage } from '../mascot/LockMascotStage';
import { PIN_LENGTH } from '../lib/pinForm';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
const PER_ROW = 4;                    // technicians per row of the hierarchy; more wrap to the next row
type Tech = { id: number; name: string };
type Who = 'manager' | Tech;

const TZ = 'Africa/Cairo';
const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ });
const dateFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ });   // Arabic names, Latin digits

/** Big clock in Latin digits: 11:31 with a soft blinking colon and AM/PM beside it. */
function Clock({ compact }: { compact: boolean }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = window.setInterval(() => setNow(new Date()), 1000); return () => window.clearInterval(id); }, []);
  const parts = timeFmt.formatToParts(now);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '';
  return (
    <div className="text-center" aria-hidden="true">
      <div dir="ltr" className="flex items-end justify-center gap-2 leading-none">
        <span className={cn('bg-linear-to-b from-white to-white/50 bg-clip-text font-black tabular-nums tracking-tight text-transparent', compact ? 'text-5xl' : 'text-7xl sm:text-8xl')}>
          {get('hour')}<span className="mx-0.5 animate-pulse">:</span>{get('minute')}
        </span>
        <span className={cn('rounded-lg bg-white/10 px-2 py-1 font-bold tracking-widest text-white/80', compact ? 'mb-1 text-xs' : 'mb-2 text-sm sm:mb-3')}>{get('dayPeriod')}</span>
      </div>
      <div className={cn('text-sm text-white/60', compact ? 'mt-1.5' : 'mt-3')}>{dateFmt.format(now)}</div>
    </div>
  );
}

/** One person in the hierarchy: the manager (big, indigo) or a technician (round, amber). */
function PersonNode({ kind, name, on, dim, compact, onClick }: { kind: 'manager' | 'technician'; name: string; on: boolean; dim: boolean; compact: boolean; onClick: () => void }) {
  const manager = kind === 'manager';
  const size = manager ? (compact ? 'h-14 w-14' : 'h-24 w-24') : (compact ? 'h-12 w-12' : 'h-16 w-16');
  return (
    <button type="button" onClick={onClick} aria-pressed={on} aria-label={manager ? 'المدير' : `الفني ${name}`}
      className={cn('group flex flex-col items-center outline-none transition-opacity duration-300', dim && 'opacity-40 hover:opacity-80')}>
      <span className={cn('flex items-center justify-center rounded-full transition-all duration-300 group-focus-visible:ring-2 group-focus-visible:ring-white', size,
        manager ? 'bg-linear-to-br from-indigo-400 to-primary text-white shadow-[0_0_0_5px_rgba(99,102,241,0.2),0_0_34px_rgba(99,102,241,0.5)] group-hover:scale-105'
          : 'border-2 border-amber-400/60 bg-slate-800 text-amber-300 shadow-lg group-hover:scale-105 group-hover:border-amber-300',
        on && !manager && 'border-amber-300 bg-amber-400/20 shadow-[0_0_0_4px_rgba(251,191,36,0.2),0_0_26px_rgba(251,191,36,0.45)]')}>
        {manager ? <ShieldCheck size={compact ? 22 : 36} /> : <UserRound size={compact ? 20 : 26} />}
      </span>
      <span dir="auto" className={cn('mt-2 max-w-24 truncate font-bold', compact ? 'text-xs' : manager ? 'text-base' : 'text-sm', on && !manager && 'text-amber-200')}>{name}</span>
      {!compact && <span className="text-[10px] text-white/50">{manager ? 'صلاحيات كاملة' : 'فني'}</span>}
    </button>
  );
}

const chunk = <T,>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/** The hierarchy: the manager on top (fixed), the technicians hanging below him on connector lines. After a choice it shrinks and dims the others. */
function Hierarchy({ technicians, who, onPick }: { technicians: Tech[]; who: Who | null; onPick: (w: Who) => void }) {
  const compact = who !== null;
  const isOn = (w: Who): boolean => who !== null && (w === 'manager' ? who === 'manager' : who !== 'manager' && who.id === w.id);
  return (
    <div className="flex flex-col items-center">
      <PersonNode kind="manager" name="المدير" on={isOn('manager')} dim={compact && !isOn('manager')} compact={compact} onClick={() => onPick('manager')} />
      {chunk(technicians, PER_ROW).map((row, ri) => (
        <div key={ri} className="flex flex-col items-center">
          <span className={cn('w-0.5 bg-linear-to-b from-primary to-amber-400/60', compact ? 'mt-1 h-4' : 'mt-1.5 h-6')} aria-hidden="true" />
          <div className="flex justify-center">
            {row.map((t) => (
              <div key={t.id} className={cn('relative flex flex-col items-center', compact ? 'px-3 pt-4' : 'px-4 pt-7',
                'before:absolute before:inset-x-0 before:top-0 before:border-t-2 before:border-amber-400/40 first:before:start-1/2 last:before:end-1/2 only:before:hidden',
                'after:absolute after:left-1/2 after:top-0 after:-ml-px after:border-l-2 after:border-amber-400/40', compact ? 'after:h-4' : 'after:h-7')}>
                <PersonNode kind="technician" name={t.name} on={isOn(t)} dim={compact && !isOn(t)} compact={compact} onClick={() => onPick(t)} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Full-screen lock. With no technicians registered it is the old screen (manager PIN, plus «دخول كفني» without a PIN).
 * Once technicians exist, the screen shows a hierarchy: the manager on top, the technicians below; everyone taps their own node
 * and types their OWN 4-digit PIN, so the program knows who is working. Before the PIN it shows only counts of ready / late
 * devices (never money), if the manager left that on.
 */
/** The program's brand (not the shop's name): a small glass banner in the top-left corner. It hides on narrow windows, where it would run into the clock. */
const BRAND_GRADIENT = { backgroundImage: 'linear-gradient(90deg,#818cf8,#22d3ee)', WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' } as const;
function BrandBanner() {
  return (
    <div className="pointer-events-none absolute left-4 top-4 z-10 hidden min-[760px]:block" dir="ltr" aria-label="FinxManager">
      <div className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/[0.05] py-1.5 pe-4 ps-2 shadow-[0_8px_28px_rgba(0,0,0,0.4)] backdrop-blur-md">
        <span
          className="flex h-8 w-8 items-center justify-center rounded-lg text-base font-black text-white shadow-[0_0_16px_rgba(99,102,241,0.6)]"
          style={{ backgroundImage: 'linear-gradient(135deg,#6366f1,#22d3ee)' }}
        >F</span>
        <span className="flex flex-col leading-none">
          <span className="text-base font-black tracking-wide"><span style={BRAND_GRADIENT}>Finx</span><span className="font-light text-white/90">Manager</span></span>
          <span className="mt-1 text-[8px] font-semibold uppercase tracking-[0.28em] text-white/40">Repair · Stock · Profit</span>
        </span>
      </div>
    </div>
  );
}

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

  const choose = (w: Who): void => { reset(); setError(''); setForgot(false); setPicked(w); };
  const compact = who !== undefined && who !== null;      // a person is chosen: the screen tightens so the keypad fits without scrolling
  const name = who && who !== 'manager' ? who.name : 'المدير';
  const showTeaser = !!info.data?.teaser && (info.data.ready > 0 || info.data.late > 0);
  const subtitle = forgot ? 'اكتب مفتاح الاسترجاع المحفوظ لإلغاء القفل'
    : who === null ? 'من يستخدم البرنامج الآن؟'
    : who === undefined ? ''
    : hasTechs ? `أهلاً ${name}، أدخل رمزك المكوّن من 4 أرقام` : 'أدخل الرمز المكوّن من 4 أرقام';

  return (
    <div className="relative flex h-full overflow-y-auto bg-sidebar bg-[radial-gradient(120%_70%_at_50%_0%,rgba(99,102,241,0.25),transparent_60%)] bg-no-repeat text-white" role="dialog" aria-label="قفل البرنامج">
      <BrandBanner />
      <LockMascotStage counts={info.data ? { ready: info.data.ready, late: info.data.late } : null} />
      <div className={cn('relative z-10 m-auto flex w-full max-w-md flex-col items-center p-4', compact ? 'gap-2.5' : 'gap-4')}>
        <Clock compact={compact} />
        <div className="mt-1 flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-white"><Lock size={18} /></span>
          <h1 className="text-xl font-extrabold" dir="auto">{shopName}</h1>
        </div>

        {showTeaser && (
          <div className="flex flex-wrap justify-center gap-2 text-xs font-bold" aria-label="ملخص سريع">
            {info.data!.ready > 0 && <span className="rounded-full bg-emerald-400/15 px-3 py-1 text-emerald-200">{info.data!.ready} جاهزة للتسليم</span>}
            {info.data!.late > 0 && <span className="rounded-full bg-amber-400/15 px-3 py-1 text-amber-200">{info.data!.late} متأخرة</span>}
          </div>
        )}

        <p className="min-h-5 text-sm text-white/70">{subtitle}</p>

        {who !== undefined && <Hierarchy technicians={technicians} who={who} onPick={choose} />}
        {who === null && <p className="text-xs text-white/50">اضغط على اسمك لإدخال الرمز</p>}

        {who && forgot && (
          <div className="w-full max-w-xs space-y-3">
            <Input dir="ltr" className="text-center tracking-widest text-foreground" placeholder="XXXX-XXXX-XXXX-XXXX" aria-label="مفتاح الاسترجاع" autoFocus
              value={recoveryKey} onChange={(e) => setRecoveryKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && recoveryKey.trim()) void recover(); }} />
            <Button className="w-full" disabled={busy || !recoveryKey.trim()} onClick={() => void recover()}>{busy ? 'جارٍ التحقق…' : 'إلغاء القفل'}</Button>
            <button type="button" className="w-full text-sm text-white/70 hover:text-white" onClick={() => { setForgot(false); setError(''); }}>رجوع</button>
          </div>
        )}

        {who && !forgot && (
          <>
            <div className={cn('flex flex-col items-center gap-3', shake && 'lock-shake')}>
              <div className="flex gap-3" aria-hidden="true" dir="ltr">
                {Array.from({ length: PIN_LENGTH }, (_, i) => <span key={i} className={cn('h-3.5 w-3.5 rounded-full border-2 border-white/60 transition-colors', i < pin.length && 'border-white bg-white')} />)}
              </div>
              <div className="grid grid-cols-3 gap-2.5" dir="ltr">
                {KEYS.map((k) => <button key={k} type="button" disabled={busy} onClick={() => push(k)} className="h-12 w-16 rounded-xl bg-white/10 text-xl font-bold transition-colors hover:bg-white/20 active:bg-primary/60 disabled:opacity-50">{k}</button>)}
                <span />
                <button type="button" disabled={busy} onClick={() => push('0')} className="h-12 w-16 rounded-xl bg-white/10 text-xl font-bold transition-colors hover:bg-white/20 active:bg-primary/60 disabled:opacity-50">0</button>
                <button type="button" aria-label="مسح" disabled={busy} onClick={back} className="flex h-12 w-16 items-center justify-center rounded-xl bg-white/10 transition-colors hover:bg-white/20 disabled:opacity-50"><Delete size={20} /></button>
              </div>
            </div>
            {who === 'manager'
              ? <button type="button" className="text-sm text-white/70 underline-offset-4 hover:text-white hover:underline" onClick={() => { reset(); setForgot(true); setError(''); }}>نسيت الرمز؟</button>
              : <p className="text-xs text-white/50">نسيت رمزك؟ اطلب من المدير تغييره.</p>}
            {!hasTechs && allowGuest && (
              <>
                <div className="h-px w-full max-w-xs bg-white/15" />
                <button type="button" disabled={busy} onClick={() => void enterAsGuest()} className="w-full max-w-xs rounded-xl bg-white/10 py-3 text-sm font-bold transition-colors hover:bg-white/20">دخول كفني (بدون رمز)</button>
              </>
            )}
          </>
        )}
        <p role="alert" className="min-h-5 text-center text-sm font-semibold text-red-300">{error}</p>
      </div>
    </div>
  );
}
