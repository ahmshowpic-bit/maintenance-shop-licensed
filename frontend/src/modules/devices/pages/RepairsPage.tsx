import { REPAIR_STATUSES } from '@shared/types/enums';
import { Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/input';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import { NewRepairDialog } from '../components/NewRepairDialog';
import { RepairDetailsDialog } from '../components/RepairDetailsDialog';
import { RepairsBoard } from '../components/RepairsBoard';
import { SummaryCards } from '../components/SummaryCards';
import { useDebounced } from '../hooks/useDebounced';

/** Filters and the open repair live in the URL (?q=&status=&owing=1&open=), so Back works and a state can be bookmarked. */
export function RepairsPage() {
  const [params, setParams] = useSearchParams();
  const status = REPAIR_STATUSES.find((s) => s === params.get('status'));
  const owing = params.get('owing') === '1';
  const q = params.get('q') ?? '';
  const open = Number(params.get('open')) || null;
  const [creating, setCreating] = useState(false);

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

  const filtered = !!(status || owing || q);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">الصيانة</h1>
        <Button onClick={() => setCreating(true)}><Plus size={18} />عملية صيانة جديدة</Button>
      </div>

      <SummaryCards status={status} owing={owing} onStatus={(s) => patch({ status: s ?? null })} onOwing={(v) => patch({ owing: v ? '1' : null })} />

      <Card className="flex flex-wrap items-center gap-3 p-3">
        <div className="relative min-w-64 flex-1">
          <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted" />
          <Input aria-label="بحث في العمليات" className="ps-9" placeholder="بحث: اسم العميل، الهاتف، كود الجهاز، الموديل، العطل" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <Select aria-label="تصفية بالحالة" className="w-44" value={status ?? ''} onChange={(e) => patch({ status: e.target.value || null })}>
          <option value="">كل الحالات</option>
          {REPAIR_STATUSES.map((s) => <option key={s} value={s}>{REPAIR_STATUS_LABEL[s]}</option>)}
        </Select>
        {filtered && <Button variant="ghost" onClick={() => { setText(''); setParams({}, { replace: true }); }}>مسح الفلاتر</Button>}
      </Card>

      <RepairsBoard status={status} owing={owing} q={q} onOpen={(id) => patch({ open: String(id) })} />

      <NewRepairDialog open={creating} onOpenChange={setCreating} onCreated={(id) => patch({ open: String(id) })} />
      <RepairDetailsDialog repairId={open} onClose={() => patch({ open: null })} />
    </div>
  );
}
