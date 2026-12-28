import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { syncApi, type SyncCompareLists, type SyncCompareSession, type SyncCompareSelection } from '@/api/sync';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { userErrorText } from '@/lib/userError';
import { copyText } from '@/lib/clipboard';

const labels: Record<keyof SyncCompareLists, string> = {
  capital_transactions: 'حركات رأس المال', profit_transactions: 'حركات الأرباح',
  repair_payments: 'مدفوعات الإصلاح', stock_movements: 'حركات المخزون',
};
const listTables = Object.keys(labels) as Array<keyof SyncCompareLists>;
const tupleText = (tuple: Record<string, string | number | null>): string =>
  Object.entries(tuple).map(([key, value]) => `${key}: ${value ?? '—'}`).join(' | ');

export function LedgerCompareControl({ startToken = 0 }: { startToken?: number }) {
  const [sessionId, setSessionId] = useState('');
  const [view, setView] = useState<SyncCompareSession | null>(null);
  const [selected, setSelected] = useState<Record<string, SyncCompareSelection>>({});
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<SyncCompareSession>, success?: string): Promise<void> => {
    setBusy(true);
    try {
      const result = await action();
      setView(result);
      setSessionId(result.sessionId);
      setSelected({});
      if (success) toast.success(success);
    } catch (e) { toast.error(userErrorText(e, 'تعذّرت مقارنة القوائم. تحقق من اتصال الجهازين وحاول مرة أخرى.')); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (startToken > 0) void run(() => syncApi.compareResendOpen());
  }, [startToken]);
  // The session is created on the PC only, and the phone only enters it, so the id has to leave this screen easily.
  const copy = async (): Promise<void> => {
    const id = sessionId.trim();
    if (!id) { toast.error('مفيش معرّف جلسة تنسخه.'); return; }
    const done = await copyText(id);
    if (done) toast.success('تم نسخ معرّف الجلسة — الصقه على الهاتف');
    else toast.error('تعذّر النسخ. حدد المعرّف وانسخه يدويًا.');
  };
  // Both devices of one shop open the SAME session: the backend keeps the current one, so nobody copies an id.
  const open = (announce = false): void => {
    void run(() => syncApi.compareResendOpen(), announce ? 'المقارنة اتفتحت على الجهازين' : undefined);
  };
  useEffect(() => { open(); /* once, when the card appears */ }, []);
  const load = (): void => {
    const id = sessionId.trim();
    if (!id) { toast.error('أدخل معرّف جلسة المقارنة.'); return; }
    void run(() => syncApi.compareResendRead(id));
  };
  const publish = (): void => {
    const id = sessionId.trim();
    if (!id) { toast.error('أدخل معرّف جلسة المقارنة.'); return; }
    void run(() => syncApi.compareResendPublish(id), 'تم إرسال قائمة هذا الجهاز فقط. لم تُعدّل القيود.');
  };
  const own = view?.own;
  const peer = view?.peer;
  const differences = (() => {
    if (!own || !peer) return [] as Array<{ key: string; tbl: keyof SyncCompareLists; rowUid: string; local: string | null; remote: string | null; localName?: string; ownRow: boolean }>;
    const out: Array<{ key: string; tbl: keyof SyncCompareLists; rowUid: string; local: string | null; remote: string | null; localName?: string; ownRow: boolean }> = [];
    for (const tbl of listTables) {
      const local = new Map(own[tbl].map((row) => [row.rowUid, tupleText(row.tuple)]));
      const localNames = new Map(own[tbl].map((row) => [row.rowUid, row.displayName]));
      const remote = new Map(peer[tbl].map((row) => [row.rowUid, tupleText(row.tuple)]));
      for (const rowUid of new Set([...local.keys(), ...remote.keys()])) {
        const l = local.get(rowUid) ?? null;
        const r = remote.get(rowUid) ?? null;
        if (l !== r) out.push({ key: `${tbl}:${rowUid}`, tbl, rowUid, local: l, remote: r, localName: localNames.get(rowUid) ?? undefined, ownRow: l !== null });
      }
    }
    return out;
  })();
  const flip = (row: { key: string; tbl: keyof SyncCompareLists; rowUid: string }, checked: boolean): void => {
    setSelected((prev) => {
      const next = { ...prev };
      if (checked) next[row.key] = { tbl: row.tbl, rowUid: row.rowUid };
      else delete next[row.key];
      return next;
    });
  };
  const resend = async (): Promise<void> => {
    const rows = Object.values(selected);
    if (!rows.length) return;
    setBusy(true);
    try {
      const result = await syncApi.compareResendRows(rows);
      setSelected({});
      toast.success(`أُعيد تسجيل ${result.reJournaled} صف للإرسال. ستتم معالجته عبر المزامنة المعتادة.`);
      if (sessionId.trim()) setView(await syncApi.compareResendRead(sessionId.trim()));
    } catch (e) { toast.error(userErrorText(e, 'تعذّر تسجيل الصفوف المحددة للإرسال.')); }
    finally { setBusy(false); }
  };

  return (
    <section className="mt-4 rounded-xl border border-border p-3" aria-labelledby="ledger-compare-title">
      <h3 id="ledger-compare-title" className="text-sm font-bold">مقارنة قوائم الحركات</h3>
      <p className="mt-1 text-xs leading-6 text-muted">المقارنة بتفتح لوحدها على الجهازين بنفس الجلسة — مش محتاج تنسخ معرّف. تنشئ الجلسة قائمة مقارنة فقط، ولن يعاد إرسال أي قيد حتى تختاره صراحةً بعد ظهور الفروق.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => open(true)}>{busy ? 'جارٍ الفتح…' : 'افتح المقارنة'}</Button>
        <Input aria-label="معرّف جلسة المقارنة" value={sessionId} onChange={(event) => setSessionId(event.target.value)} placeholder="أدخل معرّف الجلسة من الجهاز الآخر" className="min-w-[16rem] flex-1" />
        <Button size="sm" variant="outline" disabled={!sessionId.trim()} onClick={() => void copy()}>نسخ المعرّف</Button>
        <Button size="sm" variant="outline" disabled={busy || !sessionId.trim()} onClick={load}>تحديث المقارنة</Button>
        <Button size="sm" variant="outline" disabled={busy || !sessionId.trim()} onClick={publish}>إرسال قائمة هذا الجهاز</Button>
      </div>
      {view ? (
        <div className="mt-3 space-y-2">
          <p className="break-all text-xs text-muted">جلسة: {view.sessionId} · الجيل {view.generation}</p>
          {view.excludedWithoutUid > 0 || (view.peerExcludedWithoutUid ?? 0) > 0 ? <p className="text-xs text-warning">استُبعد {view.excludedWithoutUid} صف من هذا الجهاز و{view.peerExcludedWithoutUid ?? 0} من الجهاز الآخر لعدم وجود معرّف صف يمكن مطابقته.</p> : null}
          {!view.peerReady ? <p className="text-xs text-muted">بانتظار أن يرسل الجهاز الآخر قائمته لهذه الجلسة.</p> : differences.length === 0 ? <p className="text-xs">القوائم متطابقة حسب معرّف الصف.</p> : (
            <>
              <p className="text-xs font-bold">الفروق حسب معرّف الصف. تفاصيل الحركة للعرض فقط.</p>
              <ul className="space-y-2">
                {differences.map((row) => (
                  <li key={row.key} className="rounded-lg border border-border p-2 text-xs">
                    {row.ownRow ? (
                      <label className="flex items-start gap-2">
                        <input type="checkbox" checked={!!selected[row.key]} disabled={busy} onChange={(event) => flip(row, event.target.checked)} aria-label={`اختيار ${labels[row.tbl]} ${row.rowUid}`} />
                        <span className="min-w-0"><strong>{labels[row.tbl]}</strong>{row.localName ? ` · ${row.localName}` : ''} · UID {row.rowUid}<br /><span className="text-muted">هذا الجهاز:</span> {row.local ?? 'غير موجود'}<br /><span className="text-muted">الجهاز الآخر:</span> {row.remote ?? 'غير موجود'}</span>
                      </label>
                    ) : (
                      <span><strong>{labels[row.tbl]}</strong> · UID {row.rowUid}<br /><span className="text-muted">هذا الجهاز:</span> غير موجود<br /><span className="text-muted">الجهاز الآخر:</span> {row.remote ?? 'غير موجود'}</span>
                    )}
                  </li>
                ))}
              </ul>
              <Button size="sm" disabled={busy || Object.keys(selected).length === 0} onClick={() => void resend()}>
                {busy ? 'جارٍ تسجيل الصفوف…' : `إعادة إرسال المحدد (${Object.keys(selected).length})`}
              </Button>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
