import { Search } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';
import { Input } from '@/components/ui/input';

/** A search box that stands out from the page: tinted fill, clear blue border, blue icon, strong focus ring. */
export function SearchInput({ className, ...props }: ComponentProps<'input'>) {
  return (
    <div className="relative min-w-64 flex-1">
      <Search size={18} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-primary" aria-hidden="true" />
      <Input
        className={cn('h-11 search-field border-2 border-primary bg-search ps-10 font-medium text-search-text placeholder:text-search-text/70 focus:bg-card focus:outline-none', className)}
        {...props}
      />
    </div>
  );
}
