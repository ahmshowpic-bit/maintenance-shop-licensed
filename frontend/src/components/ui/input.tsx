import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/cn';

const field = 'h-10 w-full rounded-lg border border-border bg-card px-3 text-sm placeholder:text-muted/70 disabled:bg-background disabled:text-muted aria-[invalid=true]:border-danger';
export const Input = ({ className, ...props }: ComponentProps<'input'>) => <input className={cn(field, className)} {...props} />;
export const Textarea = ({ className, ...props }: ComponentProps<'textarea'>) => (
  <textarea className={cn(field, 'h-auto min-h-20 py-2 leading-6', className)} {...props} />
);
export const Select = ({ className, ...props }: ComponentProps<'select'>) => <select className={cn(field, 'pe-8', className)} {...props} />;

/** Label + control + optional hint/error, wired with htmlFor so labels are clickable and testable. */
export function Field({ label, htmlFor, required, error, hint, className, children }: {
  label: string; htmlFor?: string; required?: boolean; error?: string | undefined; hint?: string; className?: string; children: ReactNode;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-sm font-semibold text-foreground">
        {label}{required && <span className="ms-1 text-danger">*</span>}
      </label>
      {children}
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : hint ? <p className="text-xs text-muted">{hint}</p> : null}
    </div>
  );
}
