import type { ComponentProps } from 'react';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/cn';

type Props = Omit<ComponentProps<'a'>, 'href'> & { to: string };

/**
 * Drop-in replacement for react-router's <Link> inside the desktop app.
 * It navigates the same way, but renders no href, so the browser engine does not pop up the
 * "app://shop/index.html#/…" address bubble when you hover a menu item (it looks like a website, not a program).
 * Still keyboard-accessible: focusable, announced as a link, activates with Enter.
 */
export function AppLink({ to, onClick, onKeyDown, className, children, ...rest }: Props) {
  const navigate = useNavigate();
  return (
    <a
      role="link"
      tabIndex={0}
      className={cn('cursor-pointer', className)}
      {...rest}
      onClick={(e) => { onClick?.(e); if (!e.defaultPrevented) navigate(to); }}
      onKeyDown={(e) => { onKeyDown?.(e); if (!e.defaultPrevented && e.key === 'Enter') { e.preventDefault(); navigate(to); } }}
    >
      {children}
    </a>
  );
}
