import { MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

export interface MenuEntry { label: string; icon: ReactNode; onSelect: () => void; danger?: boolean }

const WIDTH = 188;
const ROW = 40;

/**
 * A «⋯» button that opens a short list of actions. The list is drawn on top of the page (not inside the table), so a scrolling
 * table never clips it. Dangerous entries sit last, apart from the rest. Esc, a click outside or scrolling closes it.
 */
export function ActionMenu({ label, entries, triggerClassName }: { label: string; entries: MenuEntry[]; triggerClassName?: string }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const open = pos !== null;
  const close = () => setPos(null);

  const toggle = () => {
    if (open) return close();
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const height = entries.length * ROW + 16;
    const top = r.bottom + 4 + height > window.innerHeight ? Math.max(8, r.top - height - 4) : r.bottom + 4;
    setPos({ top, left: Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8)) });
  };

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!list.current?.contains(t) && !trigger.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(); trigger.current?.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const items = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  return (
    <>
      <Button ref={trigger} size="icon" variant="ghost" className={triggerClassName} title="المزيد" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}><MoreHorizontal size={16} /></Button>
      {pos && createPortal(
        <div ref={list} role="menu" aria-label={label} style={{ top: pos.top, left: pos.left, width: WIDTH }}
          className="fixed z-[60] rounded-xl border border-border bg-card p-1.5 shadow-[0_8px_24px_rgba(16,24,40,0.16)]">
          {entries.map((e, i) => (
            <div key={e.label}>
              {e.danger && i > 0 && !entries[i - 1]?.danger && <div role="separator" className="my-1 border-t border-border" />}
              <button type="button" role="menuitem" onClick={() => { close(); e.onSelect(); }}
                className={cn('flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-start text-sm font-semibold hover:bg-background focus-visible:bg-background focus-visible:outline-none', e.danger ? 'text-danger hover:bg-danger/10' : 'text-foreground')}>
                {e.icon}{e.label}
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
