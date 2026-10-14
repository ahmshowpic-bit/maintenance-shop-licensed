import type { IsoDateTime } from './common';

export interface SettingsData {
  shopName: string; shopPhone: string; shopAddress: string;
  backup: { available: boolean; canRestore: boolean; dir: string | null; lastBackupAt: IsoDateTime | null };
}
export interface ShopInfoBody { shopName?: string; shopPhone?: string; shopAddress?: string }
export interface BackupInfo { name: string; size: number; createdAt: IsoDateTime }
