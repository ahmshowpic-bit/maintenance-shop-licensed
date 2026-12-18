import { Kbd } from '@/components/Kbd';
import { DialogShell } from '@/components/ui/dialog';
import { SHORTCUT_GROUPS } from '@/lib/hotkeys';

/** Every keyboard shortcut in one place (F1 or the «الاختصارات» item in the sidebar). The list lives in lib/hotkeys.ts, next to the keys themselves. */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <DialogShell open={open} onOpenChange={onOpenChange} size="lg" title="اختصارات لوحة المفاتيح" description="تعمل بحسب موضع المفتاح، وتبقى كما هي مع لوحة المفاتيح العربية.">
      <div className="grid gap-6 md:grid-cols-2">
        {SHORTCUT_GROUPS.map((g) => (
          <section key={g.title} aria-label={g.title} className="space-y-2">
            <h3 className="text-sm font-bold text-primary">{g.title}</h3>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {g.items.map((it) => (
                <li key={it.label} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span>{it.label}</span>
                  <span className="flex shrink-0 items-center gap-1" dir="ltr">
                    {it.keys.map((k, i) => <Kbd key={`${k}-${i}`} className="text-xs">{k}</Kbd>)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </DialogShell>
  );
}
