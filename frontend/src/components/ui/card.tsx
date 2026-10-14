import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';
export const Card = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className={cn('rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(16,24,40,0.04)]', className)} {...props} />
);
