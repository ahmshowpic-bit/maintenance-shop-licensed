import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';
export const Badge = ({ className, ...props }: ComponentProps<'span'>) => (
  <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold', className)} {...props} />
);
