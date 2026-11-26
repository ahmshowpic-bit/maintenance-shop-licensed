import type { SettingsData } from '@shared/types/settings';
import { useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { useSettingsWrite } from '../hooks/useSettings';
import { DeveloperBadge } from './DeveloperBadge';
import { WebsiteButton } from './WebsiteButton';

export function ShopInfoCard({ settings }: { settings: SettingsData }) {
  const [name, setName] = useState(settings.shopName);
  const [phone, setPhone] = useState(settings.shopPhone);
  const [address, setAddress] = useState(settings.shopAddress);
  const [error, setError] = useState('');
  const dirty = name.trim() !== settings.shopName || phone.trim() !== settings.shopPhone || address.trim() !== settings.shopAddress;

  const save = useSettingsWrite(() => settingsApi.update({ shopName: name.trim(), shopPhone: phone.trim(), shopAddress: address.trim() }), () => toast.success('تم حفظ بيانات المحل'));
  const EMPTY_NAME_MSG = 'اكتب اسم محلك هنا';
  const submit = () => { if (!name.trim()) return setError(EMPTY_NAME_MSG); setError(''); save.mutate(undefined); };

  return (
    <Card className="space-y-3 p-4">
      <h2 className="text-lg font-bold">بيانات المحل</h2>
      <div className="grid grid-cols-2 gap-3">
        <Field label="اسم المحل (يظهر أعلى القائمة وفي عنوان النافذة)" htmlFor="st-name" required error={error || (name.trim() ? undefined : EMPTY_NAME_MSG)} className="col-span-2"><Input id="st-name" placeholder={EMPTY_NAME_MSG} aria-invalid={!name.trim()} value={name} onChange={(e) => { setName(e.target.value); setError(''); }} /></Field>
        <Field label="رقم الهاتف" htmlFor="st-phone"><Input id="st-phone" dir="ltr" className="text-right" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label="العنوان" htmlFor="st-address"><Input id="st-address" value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button disabled={!dirty || save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : 'حفظ'}</Button>
        <div className="flex flex-wrap items-center gap-2">
          <WebsiteButton />
          <DeveloperBadge />
        </div>
      </div>
    </Card>
  );
}
