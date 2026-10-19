import { useState } from 'react';
import { Input, Select } from '@/components/ui/input';
import { brandKey, findBrand, MAJOR_BRANDS } from '../lib/brands';
import { BrandBadge } from './BrandBadge';

const OTHER = '__other__';

/**
 * Pick the company from a list: the big ones first, then any other company already used on an item, then «شركة أخرى…» to type a new one.
 * A big company typed in another spelling («Samsung», «سامسونج») is stored under its list name, so the same company is never split in two.
 */
export function BrandSelect({ id, value, onChange, stored }: { id: string; value: string; onChange: (v: string) => void; stored: string[] }) {
  const [typing, setTyping] = useState(false);
  const major = findBrand(value);
  const seen = new Set<string>();
  const extras = stored.filter((b) => {
    const k = brandKey(b);
    if (!k || findBrand(b) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const current = value.trim();
  const isListed = !current || major !== null || extras.includes(current);
  const custom = typing || !isListed;
  const selected = custom ? OTHER : major ? major.name : current;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Select id={id} value={selected} onChange={(e) => {
          const v = e.target.value;
          if (v === OTHER) { setTyping(true); onChange(''); } else { setTyping(false); onChange(v); }
        }}>
          <option value="">بدون شركة</option>
          <optgroup label="الشركات الكبرى">{MAJOR_BRANDS.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}</optgroup>
          {extras.length > 0 && <optgroup label="شركات سجّلتها قبل كده">{extras.map((b) => <option key={b} value={b}>{b}</option>)}</optgroup>}
          <option value={OTHER}>شركة أخرى…</option>
        </Select>
        <BrandBadge brand={value} />
      </div>
      {custom && (
        <Input id={`${id}-custom`} aria-label="اسم الشركة" autoFocus={typing} value={value} placeholder="اكتب اسم الشركة"
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => { const m = findBrand(value); if (m) { onChange(m.name); setTyping(false); } }} />
      )}
    </div>
  );
}
