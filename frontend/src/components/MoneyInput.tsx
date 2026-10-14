import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { parseEgpInput, piastresToInput, type Piastres } from '@/lib/money';
import { Input } from './ui/input';

/**
 * Amount in EGP typed by the owner, exposed as integer piastres (null = empty). Accepts Arabic digits and "," / "٫".
 * While the text is not a valid amount it shows a red border and keeps the last valid value in the parent.
 */
export function MoneyInput({ value, onChange, className, onEnter, ...rest }: {
  value: Piastres | null; onChange: (v: Piastres | null) => void; className?: string;
  id?: string; placeholder?: string; disabled?: boolean; 'aria-label'?: string; autoFocus?: boolean;
  /** Enter pressed inside the field (fast keyboard entry of long lists). */
  onEnter?: () => void;
  [dataAttr: `data-${string}`]: string | number | undefined;
}) {
  const [text, setText] = useState(piastresToInput(value));
  const [bad, setBad] = useState(false);

  // the parent changed the value (reset, "pay remaining" button…) → refresh the text unless it already means the same thing
  useEffect(() => {
    const parsed = parseEgpInput(text);
    if (parsed === 'invalid' ? false : parsed === value) return;
    setText(piastresToInput(value));
    setBad(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return (
    <Input
      {...rest}
      inputMode="decimal" dir="ltr" autoComplete="off"
      aria-invalid={bad}
      className={cn('text-right', className)}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const p = parseEgpInput(e.target.value);
        if (p === 'invalid') { setBad(true); return; }
        setBad(false);
        onChange(p);
      }}
      onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); } }}
      onBlur={() => { if (!bad) setText(piastresToInput(value)); }}
    />
  );
}
