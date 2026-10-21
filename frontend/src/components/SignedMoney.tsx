import { formatEgp, signedParts, type Piastres } from '@/lib/money';

/**
 * "+225 ج.م" that always reads in that order. Put as one string inside Arabic text the sign drifts to the far end ("ج.م 225+"), because
 * the bidi algorithm orders it; here the sign and the amount are two separate boxes laid out left-to-right by flexbox, which no text ordering can reorder.
 */
export function SignedMoney({ amount, className }: { amount: Piastres; className?: string }) {
  const { sign, abs } = signedParts(amount);
  return (
    <span dir="ltr" className={`inline-flex items-baseline gap-0.5 whitespace-nowrap ${className ?? ''}`}>
      {sign && <span aria-hidden="true">{sign}</span>}
      <span>{formatEgp(abs)}</span>
      {sign && <span className="sr-only">{sign === '+' ? 'زيادة' : 'نقص'}</span>}
    </span>
  );
}
