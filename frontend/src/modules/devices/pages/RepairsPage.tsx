import { REPAIR_STATUSES } from '@shared/types/enums';
import { Plus, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Kbd } from '@/components/Kbd';
import { SearchInput } from '@/components/SearchInput';
import { Select } from '@/components/ui/input';
import { KEYS } from '@/lib/hotkeys';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { useHotkey } from '@/lib/useHotkey';
import { cairoDay, dayStartIso, nextDayStartIso } from '@/modules/treasury/lib/range';
import { NewRepairDialog } from '../components/NewRepairDialog';
import { RepairDetailsDialog } from '../components/RepairDetailsDialog';
import { QuickRepairDialog } from '../components/QuickRepairDialog';
import { RepairsBoard } from '../components/RepairsBoard';
import { OwingFilter } from '../components/OwingFilter';
import { useDebounced } from '../hooks/useDebounced';
import { useQuickSummary } from '../hooks/useRepairs';

/** Today in Cairo as [start, start of tomorrow) UTC instants. Recomputed on every render so a screen left open overnight rolls over. */
function todayRange(): { from: string; to: string } {
  const day = cairoDay(Date.now());
  return { from: dayStartIso(day), to: nextDayStartIso(day) };
}

/** Filters and the open repair live in the URL (?q=&status=&owing=1&quick=1&today=1&open=), so Back works and a state can be bookmarked. */
export function RepairsPage() {
  const [params, setParams] = useSearchParams();
  const status = REPAIR_STATUSES.find((s) => s === params.get('status'));
  const owing = params.get('owing') === '1';
  const quick = params.get('quick') === '1';
  const today = params.get('today') === '1';
  const q = params.get('q') ?? '';
  const open = Number(params.get('open')) || null;
  const [creating, setCreating] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const patch = (changes: Record<string, string | null>) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(changes)) (v === null || v === '' ? n.delete(k) : n.set(k, v));
      return n;
    }, { replace: true });

  // typing is local; the URL (and the requests) follow 300 ms after the last keystroke
  const [text, setText] = useState(q);
  const debounced = useDebounced(text, 300);
  useEffect(() => { if (debounced.trim() !== q) patch({ q: debounced.trim() || null }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [debounced]);

  const filtered = !!(status || owing || quick || today || q);
  const day = todayRange();
  const range = useMemo(() => (today ? { from: day.from, to: day.to } : null), [today, day.from, day.to]);

  // keyboard: F2 طياري · F3 new repair · Ctrl+F or / search (single "/" never fires while typing; see useHotkey)
  useHotkey(KEYS.quick, () => setQuickOpen(true));
  useHotkey(KEYS.newRepair, () => setCreating(true));
  const focusSearch = () => { searchRef.current?.focus(); searchRef.current?.select(); };
  useHotkey(KEYS.search, focusSearch);
  useHotkey(KEYS.searchAlt, focusSearch);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">الصيانة</h1>
        <div className="flex flex-wrap items-center gap-2">
          <QuickToday from={day.from} to={day.to} active={quick && today} onToggle={() => patch(quick && today ? { quick: null, today: null } : { quick: '1', today: '1', status: null })} />
          <Button variant="outline" className="border-warning/50 text-warning hover:bg-warning-soft" title="شغل سريع على الماشي (F2)" onClick={() => setQuickOpen(true)}><Zap size={18} />طياري<Kbd>F2</Kbd></Button>
          <Button title="استلام جهاز جديد (F3)" onClick={() => setCreating(true)}><Plus size={18} />عملية صيانة جديدة<Kbd>F3</Kbd></Button>
        </div>
      </div>

      <Card className="flex flex-wrap items-center gap-3 p-3">
        <SearchInput ref={searchRef} aria-label="بحث في العمليات" placeholder="بحث: اسم العميل، الهاتف، كود الجهاز، الموديل، العطل" value={text} onChange={(e) => setText(e.target.value)} />
        <Select aria-label="تصفية بالحالة" className="w-44" value={quick ? 'quick' : status ?? ''}
          onChange={(e) => (e.target.value === 'quick' ? patch({ quick: '1', status: null }) : patch({ quick: null, status: e.target.value || null }))}>
          <option value="">كل الحالات</option>
          <option value="quick">⚡ طياري فقط</option>
          {REPAIR_STATUSES.map((s) => <option key={s} value={s}>{REPAIR_STATUS_LABEL[s]}</option>)}
        </Select>
        <OwingFilter owing={owing} onOwing={(v) => patch({ owing: v ? '1' : null })} />
        {filtered && <Button variant="ghost" onClick={() => { setText(''); setParams({}, { replace: true }); }}>مسح الفلاتر</Button>}
        {today && <span className="rounded-full bg-primary-soft px-3 py-1 text-xs font-bold text-primary">عمليات النهارده</span>}
      </Card>

      <RepairsBoard status={status} owing={owing} quick={quick} range={range} q={q} onOpen={(id) => patch({ open: String(id) })} />

      <QuickRepairDialog open={quickOpen} onOpenChange={setQuickOpen} />
      <NewRepairDialog open={creating} onOpenChange={setCreating} onCreated={(id) => patch({ open: String(id) })} />
      <RepairDetailsDialog repairId={open} onClose={() => patch({ open: null })} />
    </div>
  );
}

/** «طياري النهارده»: how many walk-in jobs and how much they sold today. Click = show just today's quick jobs. */
function QuickToday({ from, to, active, onToggle }: { from: string; to: string; active: boolean; onToggle: () => void }) {
  const { data } = useQuickSummary(from, to);
  if (!data) return null;
  return (
    <button type="button" aria-pressed={active} onClick={onToggle} title="عمليات طياري النهارده (اضغط للتصفية)"
      className={`flex h-10 items-center gap-2 rounded-lg border px-3 text-sm font-semibold transition-colors ${active ? 'border-warning bg-warning-soft text-warning ring-1 ring-warning' : 'border-border bg-card text-muted hover:border-warning/60 hover:text-warning'}`}>
      <Zap size={15} aria-hidden="true" />
      <span>طياري النهارده: {data.count}</span>
      <span className="font-extrabold text-foreground">{formatEgp(data.total)}</span>
    </button>
  );
}
