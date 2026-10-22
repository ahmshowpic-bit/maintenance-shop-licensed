import { createContext, useContext } from 'react';

/** manager = كل الصلاحيات (دخل بالرمز) · technician = دخول بدون رمز، بدون الصفحات والأرقام الحساسة. */
export type Role = 'manager' | 'technician';

export const RoleContext = createContext<Role>('manager');
export const useRole = (): Role => useContext(RoleContext);
export const useIsManager = (): boolean => useRole() === 'manager';

/**
 * الصفحات المخفية عن الفني. عدّل القائمة دي لو عايز تفتح أو تقفل صفحة.
 * (الموردين مقفولة افتراضيًا لأنها بتعرض أسعار الشراء والمستحقات.)
 */
export const TECHNICIAN_BLOCKED = ['/capital', '/profits', '/reports', '/settings', '/suppliers'] as const;

export const isBlockedFor = (role: Role, path: string): boolean =>
  role === 'technician' && TECHNICIAN_BLOCKED.some((p) => path === p || path.startsWith(`${p}/`));
