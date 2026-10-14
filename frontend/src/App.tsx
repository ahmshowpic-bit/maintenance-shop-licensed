import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './layouts/AppLayout';
import { HomePage } from './modules/home/pages/HomePage';
import { SettingsPage } from './modules/settings/pages/SettingsPage';
import { ReportsPage } from './modules/reports/pages/ReportsPage';
import { CustomersPage } from './modules/customers/pages/CustomersPage';
import { RepairsPage } from './modules/devices/pages/RepairsPage';
import { InventoryPage } from './modules/inventory/pages/InventoryPage';
import { SuppliersPage } from './modules/suppliers/pages/SuppliersPage';
import { CapitalPage } from './modules/treasury/pages/CapitalPage';
import { ProfitsPage } from './modules/treasury/pages/ProfitsPage';

// FROZEN FILE (routes for all sections are pre-registered; sections only replace their own page files).
// HashRouter: works when Electron loads the built app from file:// (no server-side routing needed)
export function App() {
  return (
    <HashRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<HomePage />} />
          <Route path="repairs" element={<RepairsPage />} />
          <Route path="inventory" element={<InventoryPage />} />
          <Route path="customers" element={<CustomersPage />} />
          <Route path="suppliers" element={<SuppliersPage />} />
          <Route path="capital" element={<CapitalPage />} />
          <Route path="profits" element={<ProfitsPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}
