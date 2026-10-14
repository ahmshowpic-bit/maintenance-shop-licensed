import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

const SIZES = { md: 'max-w-lg', lg: 'max-w-3xl', xl: 'max-w-5xl' } as const;

/** Modal with a fixed header/footer and a scrolling body (long forms never push the buttons off-screen). RTL-aware. */
export function DialogShell({ open, onOpenChange, title, description, size = 'md', footer, children, className }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; description?: string;
  size?: keyof typeof SIZES; footer?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-black/45" />
        <D.Content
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
