import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

/** A closed-by-default section: a native <details>, so it is keyboard/screen-reader friendly and keeps its content (and any half-typed form) mounted while closed. */
export function Collapsible({ title, hint, defaultOpen = false, children }: { title: ReactNode; hint?: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
  return (
    <details open={defaultOpen} className="group border-b border-border last:border-b-0">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2.5 text-sm font-semibold hover:bg-background [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <span className="flex items-center gap-2 text-xs font-normal text-muted">{hint}<ChevronDown size={16} className="transition-transform group-open:rotate-180" /></span>
      </summary>
      <div className="space-y-3 px-3 pb-3 pt-1">{children}</div>
    </details>
  );
}
