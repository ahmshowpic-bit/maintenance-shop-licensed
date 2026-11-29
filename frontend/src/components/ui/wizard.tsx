import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

/**
 * Centered-dialog step-by-step form (same size as the other Windows dialogs; the Android "wizard" look): title, "n من N" counter, a segment bar, step names, the step body,
 * and a fixed footer with Next / Back / Cancel. RTL: step 1 is the right-most segment. The body scrolls; the footer never moves.
 */
export function WizardShell({
  open, onOpenChange, title, steps, step, children, onNext, onBack, onCancel, nextLabel = 'التالي', nextBusy = false, nextDisabled = false,
  headerExtra, footerExtra, canGoBack = true, infoBar, onKeyDownCapture,
}: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; steps: readonly string[]; step: number; children: ReactNode;
  onNext: () => void; onBack: () => void; onCancel: () => void; nextLabel?: string; nextBusy?: boolean; nextDisabled?: boolean;
  headerExtra?: ReactNode; footerExtra?: ReactNode; canGoBack?: boolean;
  /** a sticky note above the buttons (warnings, why Next is disabled, live profit…) */ infoBar?: ReactNode;
  /** key handling for the whole dialog (Enter / Ctrl+Enter), wherever the focus is inside it */ onKeyDownCapture?: (e: ReactKeyboardEvent) => void;
}) {
  // Focus can end up on the page body (e.g. after the focused chip or field is removed): key events then never reach the dialog's own handler.
  // While the wizard is open, the same handler also hears keys whose target is the body itself.
  const keyRef = useRef(onKeyDownCapture);
  keyRef.current = onKeyDownCapture;
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: KeyboardEvent) => {
      if (e.target !== document.body && e.target !== document.documentElement) return;
      keyRef.current?.({ nativeEvent: e, target: e.target, currentTarget: e.target, preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation() } as unknown as ReactKeyboardEvent);
    };
    document.addEventListener('keydown', onDoc);
    return () => document.removeEventListener('keydown', onDoc);
  }, [open]);
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-black/45" />
        <D.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl bg-card shadow-2xl outline-none" onOpenAutoFocus={(e) => e.preventDefault()} onKeyDownCapture={onKeyDownCapture}>
          <header className="border-b border-border px-6 pb-3 pt-4">
            <div className="flex items-center justify-between gap-4">
              <D.Title className="text-lg font-bold">{title}</D.Title>
              <div className="flex items-center gap-3">
                {headerExtra}
                <span className="text-sm font-semibold text-muted" aria-live="polite" data-testid="wizard-counter">{step + 1} من {steps.length}</span>
                <D.Close aria-label="إغلاق" className="rounded-md p-1.5 text-muted hover:bg-background hover:text-foreground"><X size={18} /></D.Close>
              </div>
            </div>
            <div className="mt-3 flex gap-1.5" role="progressbar" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={step + 1} aria-label="خطوات التسجيل">
              {steps.map((n, i) => <div key={n} className={cn('h-1.5 flex-1 rounded-full', i <= step ? 'bg-primary' : 'bg-border')} />)}
            </div>
            <ol className="mt-1.5 flex gap-1.5 text-center text-[10.5px]">
              {steps.map((n, i) => (
                <li key={n} aria-current={i === step ? 'step' : undefined}
                  className={cn('flex-1 whitespace-nowrap', i === step ? 'font-bold text-primary' : i < step ? 'text-success' : 'text-muted')}>{i + 1}. {n}</li>
              ))}
            </ol>
          </header>
          <div className="h-[25rem] max-h-[calc(92vh-11rem)] overflow-y-auto px-6 py-5">
            <div className="space-y-4">{children}</div>
          </div>
          {infoBar && <div className="space-y-1.5 border-t border-border bg-card px-6 py-2.5 text-sm" data-testid="wizard-info">{infoBar}</div>}
          <footer className="flex flex-wrap items-center justify-between gap-2 rounded-b-2xl border-t border-border bg-background/60 px-6 py-3">
            <div className="flex items-center gap-2">
              <Button onClick={onNext} disabled={nextDisabled || nextBusy} data-testid="wizard-next">{nextBusy ? 'جارٍ الحفظ…' : nextLabel}</Button>
              {canGoBack && <Button variant="outline" onClick={onBack} disabled={nextBusy} data-testid="wizard-back">السابق</Button>}
              {footerExtra}
            </div>
            <Button variant="outline" onClick={onCancel} disabled={nextBusy} data-testid="wizard-cancel">إلغاء</Button>
          </footer>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
