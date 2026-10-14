import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useCategories, useInventoryWrite } from '../hooks/useInventory';

/** Manage categories: add (optionally a "screen" category with type/frame fields), rename, remove (system and non-empty ones are protected by the server). */
export function CategoriesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const cats = useCategories();
  const [name, setName] = useState('');
  const [isScreen, setIsScreen] = useState(false);
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);

  const add = useInventoryWrite((v: { name: string; isScreen: boolean }) => inventoryApi.createCategory(v.name, v.isScreen), (c) => { toast.success(`تمت إضافة التصنيف «${c.name}»`); setName(''); setIsScreen(false); });
  const rename = useInventoryWrite((v: { id: number; name: string }) => inventoryApi.renameCategory(v.id, v.name), () => { toast.success('تم تغيير الاسم'); setEditing(null); });
  const remove = useInventoryWrite((id: number) => inventoryApi.removeCategory(id), () => toast.success('تم حذف التصنيف'));

  return (
    <DialogShell open={open} onOpenChange={onOpenChange} size="md" title="التصنيفات" description="التصنيفات الأساسية لا تُحذف، والتصنيف الذي يحتوي أصنافاً لا يُحذف.">
      <ul className="divide-y divide-border rounded-lg border border-border">
        {(cats.data ?? []).map((c) => (
          <li key={c.id} className="flex items-center gap-2 px-3 py-2">
            {editing?.id === c.id ? (
              <>
                <Input aria-label="اسم التصنيف" autoFocus value={editing.name} onChange={(e) => setEditing({ id: c.id, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && editing.name.trim() && rename.mutate(editing)} />
                <Button size="icon" variant="soft" aria-label="حفظ" disabled={!editing.name.trim() || rename.isPending} onClick={() => rename.mutate(editing)}><Check size={16} /></Button>
                <Button size="icon" variant="ghost" aria-label="إلغاء" onClick={() => setEditing(null)}><X size={16} /></Button>
              </>
            ) : (
              <>
                <span className="flex-1 font-semibold">{c.name}{c.isScreen && <span className="ms-2 text-xs font-normal text-muted">(شاشات)</span>}{c.isSystem && <span className="ms-2 text-xs font-normal text-muted">أساسي</span>}</span>
                <Button size="icon" variant="ghost" aria-label={`تعديل ${c.name}`} onClick={() => setEditing({ id: c.id, name: c.name })}><Pencil size={15} /></Button>
                {!c.isSystem && <Button size="icon" variant="ghost" className="text-danger" aria-label={`حذف ${c.name}`} disabled={remove.isPending} onClick={() => remove.mutate(c.id)}><Trash2 size={15} /></Button>}
              </>
            )}
          </li>
        ))}
      </ul>
      <form className="mt-4 space-y-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate({ name: name.trim(), isScreen }); }}>
        <div className="flex gap-2">
          <Input aria-label="اسم تصنيف جديد" placeholder="تصنيف جديد…" value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" disabled={!name.trim() || add.isPending}><Plus size={16} />إضافة</Button>
        </div>
        <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" className="size-4 accent-primary" checked={isScreen} onChange={(e) => setIsScreen(e.target.checked)} />تصنيف شاشات (يظهر فيه نوع الشاشة والإطار)</label>
      </form>
    </DialogShell>
  );
}
