import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { isCtrlS, targetInfo, wizardKeyAction } from '@/lib/wizardKeys';
import { cn } from '@/lib/cn';

const SIZES = { md: 'max-w-lg', lg: 'max-w-3xl', xl: 'max-w-5xl' } as const;

/** Modal with a fixed header/footer and a scrolling body (long forms never push the buttons off-screen). RTL-aware. */
/** On open, focus the first usable field of the body (not the close button). A field that already took focus (autoFocus) is left alone; a dialog with no fields keeps Radix's default. */
function focusFirstField(e: Event) {
  const box = (e.currentTarget ?? e.target) as HTMLElement | null;
  if (!box) return;
  if (box.contains(document.activeElement) && document.activeElement !== box) { e.preventDefault(); return; }
  const f = box.querySelector<HTMLElement>('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), select:not([disabled])');
  if (f) { e.preventDefault(); f.focus(); }
}

export function DialogShell({ open, onOpenChange, title, description, size = 'md', footer, children, className, enterSubmits = false, saveKey = enterSubmits }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; description?: string;
  size?: keyof typeof SIZES; footer?: ReactNode; children: ReactNode; className?: string;
  /**
   * Enter (in a text field, not in a note box / on a button / during IME composition) presses the footer's FIRST button (the dialog's OK), if it is enabled.
   * Opt-in, and never for a danger-styled first button (delete / withdraw): those keep Enter for an explicit click. Esc closes any dialog (Radix, topmost only).
   */
  enterSubmits?: boolean;
  /** Ctrl+S presses the same first footer button (same safety rules). Defaults to enterSubmits; a form dialog that already handles Enter natively can opt in alone. */
  saveKey?: boolean;
}) {
  const lastFire = useRef(0);
  const onKeyDownCapture = (enterSubmits || saveKey) ? (e: ReactKeyboardEvent) => {
    const ctrlS = isCtrlS(e.nativeEvent);
    if (ctrlS) { if (!saveKey) return; }
    else if (!enterSubmits || wizardKeyAction(e.nativeEvent, targetInfo(e.target), true) !== 'save') return;
    if (ctrlS && e.nativeEvent.repeat) { e.preventDefault(); return; }
    const btn = (e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>('footer button');
    if (!btn || btn.disabled || btn.className.includes('bg-danger')) return;
    e.preventDefault(); e.stopPropagation();
    const now = Date.now();
    if (now - lastFire.current < 250) return;      // two Enter events in the same instant fire the OK once (after that the button is disabled while saving)
    lastFire.current = now;
    btn.click();
  } : undefined;
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-black/45" />
        <D.Content
          onKeyDownCapture={onKeyDownCapture}
          onOpenAutoFocus={focusFirstField}
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={cn(
            'fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl bg-card shadow-2xl outline-none',
            SIZES[size], className,
          )}
        >
          <header className="flex items-start justify-between gap-4 border-b border-border px-6 py-4">
            <div>
              <D.Title className="text-lg font-bold">{title}</D.Title>
              {description && <D.Description className="mt-0.5 text-sm text-muted">{description}</D.Description>}
            </div>
            <D.Close aria-label="إغلاق" className="rounded-md p-1.5 text-muted hover:bg-background hover:text-foreground"><X size={18} /></D.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
          {footer && <footer className="flex flex-wrap items-center justify-start gap-2 border-t border-border bg-background/60 px-6 py-3 rounded-b-2xl">{footer}</footer>}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
