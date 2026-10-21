import { Info } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/** A small ⓘ that explains a figure on click (not hover: it must work on touch screens too). Closes on Escape or a click elsewhere. */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <span ref={ref} className="relative inline-flex">
      <button type="button" aria-label={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}
        className="rounded-full text-muted transition-colors hover:text-primary focus-visible:text-primary"><Info size={15} /></button>
      {open && (
        <span id={id} role="note" className="absolute start-0 top-full z-30 mt-2 block w-72 rounded-xl border border-border bg-card p-3 text-start text-xs font-normal leading-relaxed text-foreground shadow-lg">
          {children}
        </span>
      )}
    </span>
  );
}
