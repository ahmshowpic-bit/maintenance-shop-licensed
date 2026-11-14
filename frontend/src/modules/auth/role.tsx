import { createContext, useContext } from 'react';

/** manager = كل الصلاحيات (دخل بالرمز) · technician = دخول بدون رمز، بدون الصفحات والأرقام الحساسة. */
export type Role = 'manager' | 'technician';

export const RoleContext = createContext<Role>('manager');
export const useRole = (): Role => useContext(RoleContext);
export const useIsManager = (): boolean => useRole() === 'manager';

/** الصفحات المخفية عن الفني (المالية فقط). عدّل القائمة دي لو عايز تفتح أو تقفل صفحة. */
export const TECHNICIAN_BLOCKED = ['/capital', '/profits', '/reports', '/settings'] as const;

/** The person using the program now (the manager, or a technician with his own name). */
export interface Actor { role: Role; name: string; technicianId: number | null }
export const MANAGER_ACTOR: Actor = { role: 'manager', name: 'المدير', technicianId: null };
export const GUEST_TECHNICIAN: Actor = { role: 'technician', name: 'فني', technicianId: null };
export const ActorContext = createContext<Actor>(MANAGER_ACTOR);
export const useActor = (): Actor => useContext(ActorContext);

export const ROLE_LABEL: Record<Role, string> = { manager: 'وضع المدير', technician: 'وضع الفني' };

export const isBlockedFor = (role: Role, path: string): boolean =>
  role === 'technician' && TECHNICIAN_BLOCKED.some((p) => path === p || path.startsWith(`${p}/`));
