import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './layouts/AppLayout';
import { HomePage } from './modules/home/pages/HomePage';
import { SettingsPage } from './modules/settings/pages/SettingsPage';
import { ReportsPage } from './modules/reports/pages/ReportsPage';
import { CustomersPage } from './modules/customers/pages/CustomersPage';
import { RepairsPage } from './modules/devices/pages/RepairsPage';
import { InventoryPage } from './modules/inventory/pages/InventoryPage';
import { ToolsPage } from './modules/tools/pages/ToolsPage';
import { SuppliersPage } from './modules/suppliers/pages/SuppliersPage';
import { CapitalPage } from './modules/treasury/pages/CapitalPage';
import { ProfitsPage } from './modules/treasury/pages/ProfitsPage';
import { FeatureGate } from './modules/license/components/FeatureGate';

// FROZEN FILE (routes for all sections are pre-registered; sections only replace their own page files).
// HashRouter: works when Electron loads the built app from file:// (no server-side routing needed)
export function App() {
  return (
    <HashRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<HomePage />} />
          <Route path="repairs" element={<FeatureGate feature="maintenance"><RepairsPage /></FeatureGate>} />
          <Route path="inventory" element={<FeatureGate feature="inventory"><InventoryPage /></FeatureGate>} />
          <Route path="tools" element={<FeatureGate feature="inventory"><ToolsPage /></FeatureGate>} />
          <Route path="customers" element={<FeatureGate feature="customers"><CustomersPage /></FeatureGate>} />
          <Route path="suppliers" element={<FeatureGate feature="suppliers"><SuppliersPage /></FeatureGate>} />
          <Route path="capital" element={<FeatureGate feature="treasury"><CapitalPage /></FeatureGate>} />
          <Route path="profits" element={<FeatureGate feature="profits"><ProfitsPage /></FeatureGate>} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}
