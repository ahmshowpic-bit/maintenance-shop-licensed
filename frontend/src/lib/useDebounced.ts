import { useEffect, useState } from 'react';
/** Returns `value` only after it stopped changing for `ms` (search-as-you-type without a request per keystroke). */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
