import type { Router } from 'express';
import type { Db } from '../../core/database/connection';
import type { DeviceCodePrefix } from '../../../../shared/deviceCode';
import type { SequenceRepository } from '../../core/database/coreRepositories';
import type { TransactionManager } from '../../core/database/transaction';
import { DevicesController } from './devices.controller';
import type { CustomerPort, InventoryPort, TreasuryPort } from './devices.ports';
import {
  QuickRequestRepository, RepairItemRepository, RepairPaymentRepository, RepairRepository, RepairStatusHistoryRepository,
} from './devices.repository';
import { createDevicesRouter } from './devices.routes';
import { DevicesService } from './devices.service';
import { DuplicateRepository } from './duplicate.repository';

export interface DevicesModuleDeps {
  db: Db; tx: TransactionManager; sequences: SequenceRepository;
  /** Which platform stamps the code of a new repair: PC- on this program, MB- on the phone. */
  codePrefix?: DeviceCodePrefix;
  inventory: InventoryPort; treasury: TreasuryPort; customers: CustomerPort;
}
export interface DevicesModule { service: DevicesService; router: Router }

/** Module entry point: the only thing the composition root needs to know about devices. */
export function createDevicesModule(deps: DevicesModuleDeps): DevicesModule {
  const service = new DevicesService({
    tx: deps.tx,
    duplicates: new DuplicateRepository(deps.db),
    repairs: new RepairRepository(deps.db, deps.sequences, deps.codePrefix),
    repairItems: new RepairItemRepository(deps.db),
    payments: new RepairPaymentRepository(deps.db),
    history: new RepairStatusHistoryRepository(deps.db),
    quickRequests: new QuickRequestRepository(deps.db),
    inventory: deps.inventory, treasury: deps.treasury, customers: deps.customers,
  });
  return { service, router: createDevicesRouter(new DevicesController(service)) };
}
