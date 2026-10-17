import { DEVELOPER } from '../lib/pinForm';

/** Deliberately tiny: developer credit + contact number, out of the way of the settings. */
export function DeveloperBadge() {
  return (
    <div className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-[10px] leading-none text-muted" title="المطوّر">
      <span>المطوّر:</span><span className="font-bold text-foreground/80" dir="ltr">{DEVELOPER.name}</span>
      <span aria-hidden="true">·</span><span dir="ltr">{DEVELOPER.phone}</span>
    </div>
  );
}
