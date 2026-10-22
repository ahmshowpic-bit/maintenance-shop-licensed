import type { LucideIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';

type Tone = 'primary' | 'success' | 'neutral' | 'danger';

const tones: Record<Tone, string> = {
  primary: 'bg-primary-soft text-primary hover:bg-primary hover:text-white',
  success: 'bg-success-soft text-success hover:bg-success hover:text-white',
  neutral: 'bg-background text-foreground ring-1 ring-inset ring-border hover:bg-foreground hover:text-white',
  danger: 'bg-danger-soft text-danger hover:bg-danger hover:text-white',
};

type Props = Omit<ComponentProps<'button'>, 'title'> & {
  icon: LucideIcon;
  /** Short visible text. Omit for an icon-only (square) button; `label` is still used as tooltip/aria-label. */
  text?: string;
  /** Full description, used for the tooltip and screen readers. */
  label: string;
  tone?: Tone;
};

/** Clear, comfortably-sized table action: tinted rounded button, 20px icon, optional visible text. */
export function RowAction({ icon: Icon, text, label, tone = 'neutral', className, type = 'button', ...props }: Props) {
  return (
    <button
      type={type}
      title={label}
      aria-label={label}
      className={cn(
        'inline-flex h-10 items-center justify-center gap-1.5 rounded-xl text-[13px] font-bold whitespace-nowrap transition-colors',
        'disabled:pointer-events-none disabled:opacity-40',
        text ? 'px-3' : 'w-10',
        tones[tone],
        className,
      )}
      {...props}
    >
      <Icon size={20} strokeWidth={2} aria-hidden />
      {text && <span>{text}</span>}
    </button>
  );
}
