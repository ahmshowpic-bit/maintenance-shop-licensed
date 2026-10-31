import { cn } from '@/lib/cn';

/** A key cap: shows the shortcut inside the button / label it belongs to, so the owner learns it without opening any help. */
export function Kbd({ children, className }: { children: string; className?: string }) {
  return (
    <kbd dir="ltr" aria-hidden="true" className={cn('rounded border border-current/30 bg-black/10 px-1.5 py-px font-sans text-[10px] font-bold leading-4 opacity-80', className)}>
      {children}
    </kbd>
  );
}
