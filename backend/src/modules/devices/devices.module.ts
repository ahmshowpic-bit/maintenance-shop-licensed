import type { Router } from 'express';
import type { Db } from '../../core/database/connection';
import type { SequenceRepository } from '../../core/database/coreRepositories';
import type { TransactionManager } from '../../core/database/transaction';
import { DevicesController } from './devices.controller';
import type { CustomerPort, InventoryPort, TreasuryPort } from './devices.ports';
import {
  RepairItemRepository, RepairPaymentRepository, RepairRepository, RepairStatusHistoryRepository,
} from './devices.repository';
import { createDevicesRouter } from './devices.routes';
import { DevicesService } from './devices.service';

export interface DevicesModuleDeps {
  db: Db; tx: TransactionManager; sequences: SequenceRepository;
  inventory: InventoryPort; treasury: TreasuryPort; customers: CustomerPort;
}
export interface DevicesModule { service: DevicesService; router: Router }

/** Module entry point: the only thing the composition root needs to know about devices. */
export function createDevicesModule(deps: DevicesModuleDeps): DevicesModule {
  const service = new DevicesService({
    tx: deps.tx,
    repairs: new RepairRepository(deps.db, deps.sequences),
    repairItems: new RepairItemRepository(deps.db),
    payments: new RepairPaymentRepository(deps.db),
    history: new RepairStatusHistoryRepository(deps.db),
    inventory: deps.inventory, treasury: deps.treasury, customers: deps.customers,
  });
  return { service, router: createDevicesRouter(new DevicesController(service)) };
}
