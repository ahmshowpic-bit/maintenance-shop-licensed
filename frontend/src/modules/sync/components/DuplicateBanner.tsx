import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CopyX, Layers } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { syncApi, type SyncDuplicate } from '@/api/sync';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

/**
 * «فيه عمليتين متشابهين»: the same repair entered on both devices, so it exists twice with two codes and the money
 * recorded against it is split between them. Nothing is folded behind his back — the banner names both codes, and he
 * either merges them or leaves them. A pair he leaves is never raised again.
 */
/** The list has one line per pair, so the count is the number of pairs on screen — not the number of repairs behind
 * them, which reads as four rows when he can see two. One pair is still the two operations he recognises. */
const heading = (pairs: number): string =>
  pairs === 1 ? 'فيه عمليتين متشابهين' : pairs === 2 ? 'فيه زوجين متشابهين' : `فيه ${pairs} أزواج متشابهة`;

function MergeConfirm({ busy, onYes, onNo }: { busy: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="mt-2 rounded-xl bg-warning-soft px-3 py-2 text-xs leading-6 text-warning">
      <p>
        القطع والدفعات ورقم التليفون هيتحولوا للنسخة اللي هتفضل، وهي أول نسخة اتسجلت.
        والقطعة أو الدفعة اللي موجودة في الاتنين هتتحسب مرة واحدة، والنسخة الزيادة هتتشال مع عكس فلوسها من الدرج والأرباح.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={onYes}>أيوه، ادمجهم</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onNo}>لأ، سيبهم</Button>
      </div>
    </div>
  );
}

export function DuplicateBanner() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sync', 'duplicates'] as const, queryFn: syncApi.duplicates });
  const [confirming, setConfirming] = useState<number | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const refresh = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: ['sync', 'duplicates'] });
    await qc.invalidateQueries({ queryKey: ['devices'] });
    await qc.invalidateQueries({ queryKey: ['customers'] });
  };

  const merge = async (pair: SyncDuplicate): Promise<void> => {
    setBusy(pair.id);
    try {
      const r = await syncApi.mergeDuplicate(pair.id);
      toast.success(`تم الدمج: «${r.survivorCode}» فضل، و«${r.removedCode}» اتشال`);
      setConfirming(null);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر دمج العمليتين');
    } finally {
      setBusy(null);
    }
  };

  const leave = useMutation({
    mutationFn: (id: number) => syncApi.leaveDuplicate(id),
    onSuccess: async () => { toast.success('تمام، مش هنسألك عنهم تاني'); await refresh(); },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل الاختيار'),
  });

  const pairs = q.data ?? [];
  if (!pairs.length) return null;

  return (
    <Card className="border-warning/40 p-4">
      <h2 className="flex items-center gap-2 text-sm font-bold">
        <Layers size={16} aria-hidden="true" />{heading(pairs.length)}
      </h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        نفس العملية اتسجلت مرتين، مرة من الموبايل ومرة من الكومبيوتر. راجعهم وقرر: تدمجهم في عملية واحدة، أو تسيبهم زي ما هما.
      </p>
      <ul className="mt-2 space-y-3">
        {pairs.map((p) => (
          <li key={p.id} className="rounded-xl border border-border px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold">{p.aLabel} و {p.bLabel}</p>
                {p.customer ? <p className="text-xs text-muted">{p.customer}</p> : null}
              </div>
              {confirming === p.id ? null : (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy === p.id} onClick={() => setConfirming(p.id)}>ادمجهم</Button>
                  <Button size="sm" variant="outline" disabled={leave.isPending} onClick={() => leave.mutate(p.id)}>سيبهم</Button>
                </div>
              )}
            </div>
            {confirming === p.id ? (
              <MergeConfirm busy={busy === p.id} onYes={() => void merge(p)} onNo={() => setConfirming(null)} />
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** A compact one-line version for the sync card: the same pairs, the same two answers. */
export function DuplicateNotice() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sync', 'duplicates'] as const, queryFn: syncApi.duplicates });
  const [busy, setBusy] = useState<number | null>(null);
  const pairs = q.data ?? [];
  if (!pairs.length) return null;

  const act = async (id: number, what: 'merge' | 'leave'): Promise<void> => {
    setBusy(id);
    try {
      if (what === 'merge') {
        const r = await syncApi.mergeDuplicate(id);
        toast.success(`تم الدمج: «${r.survivorCode}» فضل، و«${r.removedCode}» اتشال`);
      } else {
        await syncApi.leaveDuplicate(id);
        toast.success('تمام، مش هنسألك عنهم تاني');
      }
      await qc.invalidateQueries({ queryKey: ['sync', 'duplicates'] });
      await qc.invalidateQueries({ queryKey: ['devices'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تنفيذ الاختيار');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-4 rounded-xl bg-warning-soft px-3 py-2">
      <h3 className="flex items-center gap-2 text-sm font-bold text-warning"><CopyX size={16} aria-hidden="true" />{heading(pairs.length)}</h3>
      <ul className="mt-1 space-y-2">
        {pairs.map((p) => (
          <li key={p.id} className="text-xs leading-6">
            <span className="block font-bold">{p.aLabel} و {p.bLabel}{p.customer ? ` — ${p.customer}` : ''}</span>
            <span className="mt-1 flex flex-wrap gap-2">
              <Button size="sm" disabled={busy === p.id} onClick={() => void act(p.id, 'merge')}>ادمجهم</Button>
              <Button size="sm" variant="outline" disabled={busy === p.id} onClick={() => void act(p.id, 'leave')}>سيبهم</Button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
