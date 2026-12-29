import { useState } from 'react';
import { PageHeader } from '@/components/ui';
import { Boxes, ArrowLeftRight, ClipboardCheck } from 'lucide-react';
import InventoryAdjustmentPage from './InventoryAdjustmentPage';
import TransfersPage from './TransfersPage';
import AuditInventoryPage from './AuditInventoryPage';

type Tab = 'inventory' | 'transfers' | 'audit';

const TABS: { key: Tab; label: string; icon: React.ReactNode }[] = [
  { key: 'inventory', label: 'Inventario', icon: <Boxes size={16} /> },
  { key: 'transfers', label: 'Traspasos', icon: <ArrowLeftRight size={16} /> },
  { key: 'audit', label: 'Auditoría', icon: <ClipboardCheck size={16} /> },
];

export default function InventoryTransfersPage() {
  const [tab, setTab] = useState<Tab>('inventory');

  return (
    <div className="device-page p-6">
      <PageHeader
        title="Inventario y Traspasos"
        subtitle="Ajustes de existencias, movimientos entre sucursales y auditoría directa"
      />

      <div className="mb-5 flex flex-wrap gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 rounded-t-lg px-4 py-2.5 text-sm font-medium transition ${
              tab === t.key ? 'border-b-2 border-emerald-600 text-emerald-700' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'inventory' && <InventoryAdjustmentPage />}
      {tab === 'transfers' && <TransfersPage />}
      {tab === 'audit' && <AuditInventoryPage />}
    </div>
  );
}
```[cite: 13]

Asegúrate de tener creado `src/pages/AuditInventoryPage.tsx` (en la misma carpeta que `InventoryTransfersPage.tsx`) antes de hacer el commit a `main` en `DTV_NV01` y esperar el deploy de Vercel[cite: 13].
