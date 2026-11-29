import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

/**
 * Full-screen step-by-step form (the Android "wizard" look): title, "n من N" counter, a segment bar, step names, the step body,
 * and a fixed footer with Next / Back / Cancel. RTL: step 1 is the right-most segment. The body scrolls; the footer never moves.
 */
export function WizardShell({
  open, onOpenChange, title, steps, step, children, onNext, onBack, onCancel, nextLabel = 'التالي', nextBusy = false, nextDisabled = false,
  headerExtra, footerExtra, canGoBack = true,
}: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; steps: readonly string[]; step: number; children: ReactNode;
  onNext: () => void; onBack: () => void; onCancel: () => void; nextLabel?: string; nextBusy?: boolean; nextDisabled?: boolean;
  headerExtra?: ReactNode; footerExtra?: ReactNode; canGoBack?: boolean;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-black/45" />
        <D.Content aria-describedby={undefined} className="fixed inset-0 z-50 flex flex-col bg-background outline-none" onOpenAutoFocus={(e) => e.preventDefault()}>
          <header className="border-b border-border bg-card px-6 pb-3 pt-4 sm:px-10">
            <div className="flex items-center justify-between gap-4">
              <D.Title className="text-xl font-bold">{title}</D.Title>
              <div className="flex items-center gap-3">
                {headerExtra}
                <span className="text-sm font-semibold text-muted" aria-live="polite" data-testid="wizard-counter">{step + 1} من {steps.length}</span>
                <D.Close aria-label="إغلاق" className="rounded-md p-1.5 text-muted hover:bg-background hover:text-foreground"><X size={20} /></D.Close>
              </div>
            </div>
            <div className="mt-3 flex gap-1.5" role="progressbar" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={step + 1} aria-label="خطوات التسجيل">
              {steps.map((n, i) => <div key={n} className={cn('h-1.5 flex-1 rounded-full', i <= step ? 'bg-primary' : 'bg-border')} />)}
            </div>
            <ol className="mt-1.5 flex gap-1.5 text-center text-[11.5px]">
              {steps.map((n, i) => (
                <li key={n} aria-current={i === step ? 'step' : undefined}
                  className={cn('flex-1 truncate', i === step ? 'font-bold text-primary' : i < step ? 'text-success' : 'text-muted')}>{i + 1}. {n}</li>
              ))}
            </ol>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8 sm:px-10">
            <div className="mx-auto w-full max-w-xl space-y-4">{children}</div>
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-card px-6 py-3 sm:px-10">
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
