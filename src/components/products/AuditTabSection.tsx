import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import type { Branch, Product, ProductStock } from '@/lib/types';
import AuditModuleTab, { type AuditScanPayload } from '@/components/AuditModuleTab';
import { logProductKardex } from '@/lib/supabaseKardex';
import { Select } from '@/components/Field';

export function AuditTabSection({
  products,
  branches,
  stockMap,
  onReload,
}: {
  products: Product[];
  branches: Branch[];
  stockMap: Map<string, Record<string, ProductStock>>;
  onReload: () => Promise<void> | void;
}) {
  const { user, profile, currentBranch } = useAuth();
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    () => currentBranch?.id ?? branches[0]?.id ?? ''
  );

  useEffect(() => {
    if (!selectedBranchId && (currentBranch?.id || branches[0]?.id)) {
      setSelectedBranchId(currentBranch?.id ?? branches[0]?.id ?? '');
    }
  }, [currentBranch?.id, branches, selectedBranchId]);

  const activeBranch =
    branches.find((b) => b.id === selectedBranchId) ?? currentBranch ?? branches[0];

  const branchCode = activeBranch?.name ?? '274-TIENDA BIENESTAR MILPILLAS';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div>
          <div className="text-sm font-bold text-slate-800">Sucursal a auditar</div>
          <div className="text-xs text-slate-500">
            El conteo, los lotes y el ajuste automático se aplican exclusivamente sobre la sucursal seleccionada.
          </div>
        </div>
        <div className="w-full sm:w-80">
          <Select
            value={activeBranch?.id ?? ''}
            onChange={(e) => setSelectedBranchId(e.target.value)}
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <AuditModuleTab
        key={activeBranch?.id ?? branchCode}
        products={products}
        branchCode={branchCode}
        onCommitScanAndAdjust={async (payload: AuditScanPayload) => {
          const branch =
            branches.find((b) => b.name === payload.branchCode) ?? activeBranch;
          if (!branch) return;

          const existing = stockMap.get(payload.product.id)?.[branch.id];
          const currentQty = Number(existing?.quantity ?? 0);
          const nextQty = Math.max(0, currentQty + payload.qtyDelta);

          if (existing) {
            await supabase
              .from('product_stock')
              .update({ quantity: nextQty })
              .eq('id', existing.id);
          } else {
            await supabase.from('product_stock').insert({
              product_id: payload.product.id,
              branch_id: branch.id,
              quantity: nextQty,
              min_stock: 0,
              location_id: null,
            });
          }

          await logProductKardex({
            product_id: payload.product.id,
            product_name: payload.product.name,
            action: 'AJUSTE_STOCK',
            field_name: `stock_${branch.name}`,
            old_value: currentQty,
            new_value: nextQty,
            user_id: user?.id,
            user_name: profile?.full_name || user?.email || 'Sistema',
            notes: `Auditoría lote (${payload.zoneLabel} · ${payload.source})`,
          });

          await onReload();
          return {
            requiresAuth: Math.abs(payload.newCountedQty - payload.expectedQty) > 5,
          };
        }}
        onRequestAuthToken={(reason) => {
          console.warn('Autorización requerida en auditoría:', reason);
        }}
      />
    </div>
  );
}
