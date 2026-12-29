import React, { Component, useState } from 'react';
import { PageHeader } from '@/components/ui';
import { Boxes, ArrowLeftRight, ClipboardCheck } from 'lucide-react';
import InventoryAdjustmentPage from './InventoryAdjustmentPage';
import TransfersPage from './TransfersPage';
import AuditInventoryPage from './AuditInventoryPage';

type Tab = 'inventory' | 'transfers' | 'audit';

interface BoundaryState {
  errorMessage: string | null;
}

class TabErrorBoundary extends Component<{ children: React.ReactNode; label: string }, BoundaryState> {
  state: BoundaryState = { errorMessage: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    const message = error instanceof Error ? error.message : String(error ?? 'Error inesperado');
    return { errorMessage: message };
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <div className="font-bold">No se pudo cargar {this.props.label}</div>
          <div className="mt-1 font-mono text-xs">{this.state.errorMessage}</div>
          <button
            type="button"
            onClick={() => this.setState({ errorMessage: null })}
            className="mt-3 rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
          >
            Reintentar pestaña
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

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
            type="button"
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 rounded-t-lg px-4 py-2.5 text-sm font-medium transition ${
              tab === t.key ? 'border-b-2 border-emerald-600 text-emerald-700' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {tab === 'inventory' && (
        <TabErrorBoundary label="Inventario">
          <InventoryAdjustmentPage />
        </TabErrorBoundary>
      )}
      {tab === 'transfers' && (
        <TabErrorBoundary label="Traspasos">
          <TransfersPage />
        </TabErrorBoundary>
      )}
      {tab === 'audit' && (
        <TabErrorBoundary label="Auditoría">
          <AuditInventoryPage />
        </TabErrorBoundary>
      )}
    </div>
  );
}
