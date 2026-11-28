import { Router } from 'express';
import type { Db, DbCapabilities } from './core/database/connection';
import { SequenceRepository } from './core/database/coreRepositories';
import { TransactionManager } from './core/database/transaction';
import { createDevicesModule } from './modules/devices/devices.module';
import { InventoryController } from './modules/inventory/inventory.controller';
import { CategoryRepository, DeviceModelRepository, ItemRepository, StockMovementRepository } from './modules/inventory/inventory.repository';
import { createInventoryRouter } from './modules/inventory/inventory.routes';
import { InventoryService } from './modules/inventory/inventory.service';
import { createCustomersRouter } from './modules/parties/customers.routes';
import { CustomerRepository } from './modules/parties/parties.repository';
import { CustomerService } from './modules/parties/parties.service';
import { createSuppliersModule } from './modules/parties/suppliers.module';
import { SettingsRepository } from './core/database/coreRepositories';
import { CapitalRepository, ProfitRepository } from './modules/treasury/treasury.repository';
import { createSettingsModule } from './modules/settings/settings.module';
import type { BackupOptions } from './modules/settings/backup.service';
import { createReportsModule } from './modules/reports/reports.module';
import { createCloudBackupRouter } from './modules/settings/cloudBackup.routes';
import type { CloudBackupService } from './modules/settings/cloudBackup.service';
import { createTreasuryRouter } from './modules/treasury/treasury.routes';
import { TreasuryService } from './modules/treasury/treasury.service';

/**
 * Composition root: the ONLY place that knows how modules are wired together. server.ts will call buildContainer()
 * once after the database is opened and migrated, then mount `routers` under /api (behind the session-token middleware).
 * Later sections (inventory, parties, treasury, backup) add their module here the same way devices did.
 */
export function buildContainer(args: {
  db: Db; capabilities: Pick<DbCapabilities, 'fts5Trigram'>; backup?: BackupOptions;
  /** The real program turns this on: stock and supplier money may only leave a drawer that covers it (see TreasuryService.ensureDrawerCovers). */
  strictDrawer?: boolean;
  /** Automatic Google Drive backup (optional; the program works without it). */
  cloud?: CloudBackupService;
}) {
  const { db, capabilities } = args;
  const tx = new TransactionManager(db);
  const sequences = new SequenceRepository(db);

  const treasury = new TreasuryService(new CapitalRepository(db), new ProfitRepository(db), tx, { strictDrawer: args.strictDrawer ?? false, settings: new SettingsRepository(db) });
  const inventory = new InventoryService(new ItemRepository(db, capabilities), new StockMovementRepository(db), new CategoryRepository(db), tx, treasury, new DeviceModelRepository(db));
  const customers = new CustomerService(new CustomerRepository(db), tx);
  const devices = createDevicesModule({ db, tx, sequences, inventory, treasury, customers });

  const suppliers = createSuppliersModule({ db, tx, inventory, treasury });
  const reports = createReportsModule({ db });
  const settings = createSettingsModule({ db, ...(args.backup ? { backup: args.backup } : {}) });
  // Every router sits behind the staff guard: session check while the lock is on, technician limits, and the who-did-what log.
  const guarded = (r: Router): Router => { const w = Router(); w.use(settings.staff.guard); w.use(r); return w; };

  // FROZEN FILE: every section's router is already mounted here. Sections change only their own module files.
  const routers: Record<string, Router> = {
    // must come BEFORE '/settings' so it is matched first; same staff guard
    ...(args.cloud ? { '/settings/cloud-backup': guarded(createCloudBackupRouter(args.cloud)) } : {}),
    '/repairs': guarded(devices.router),
    '/inventory': guarded(createInventoryRouter(new InventoryController(inventory))),
    '/customers': guarded(createCustomersRouter(customers)),
    '/suppliers': guarded(suppliers.router),
    '/treasury': guarded(createTreasuryRouter(treasury)),
    '/dashboard': guarded(reports.dashboardRouter),
    '/reports': guarded(reports.reportsRouter),
    '/settings': guarded(settings.router),
  };

  return { tx, services: { inventory, treasury, customers, suppliers: suppliers.service, devices: devices.service }, routers };
}
export type Container = ReturnType<typeof buildContainer>;
