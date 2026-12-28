import { supabase } from '@/lib/supabase';
import type { Product } from '@/lib/types';

export interface AuditBranchOption {
  id: string;
  name: string;
  code?: string | null;
}

interface AuthorizeInventoryCountRow {
  product_id: string;
  theoretical?: number | null;
}

interface AuthorizeInventoryResponse {
  counts?: AuthorizeInventoryCountRow[];
}

export async function fetchAuditBranches(): Promise<AuditBranchOption[]> {
  const { data, error } = await supabase
    .from('branches')
    .select('id, name, code')
    .order('name');

  if (error) throw error;
  return (data ?? []) as AuditBranchOption[];
}

export async function fetchLiveBranchStock(
  branchId: string
): Promise<Record<string, number>> {
  const map: Record<string, number> = {};
  if (!branchId) return map;

  // 1. Fuente principal: misma Edge Function que usa InventoryAdjustmentPage.tsx
  try {
    const { data, error } = await supabase.functions.invoke('authorize-inventory', {
      body: { action: 'start', branchId },
    });
    const response = data as AuthorizeInventoryResponse | null;
    if (!error && Array.isArray(response?.counts) && response.counts.length > 0) {
      for (const row of response.counts) {
        if (!row?.product_id) continue;
        const qty = Number(row.theoretical ?? 0);
        map[row.product_id] = Number.isFinite(qty) ? qty : 0;
      }
      return map;
    }
  } catch {
    // Continúa al respaldo si la función no responde en este entorno
  }

  // 2. Respaldo: product_stock (por si en alguna sucursal existe fila)
  try {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from('product_stock')
        .select('*')
        .eq('branch_id', branchId)
        .range(from, from + 999);

      if (error) break;
      for (const row of data ?? []) {
        const r = row as Record<string, unknown>;
        const productId = String(r.product_id ?? '');
        if (!productId) continue;
        const rawQty = r.theoretical ?? r.stock ?? r.quantity ?? r.qty ?? r.available ?? 0;
        const qty = Number(rawQty);
        map[productId] = Number.isFinite(qty) ? qty : 0;
      }
      if ((data ?? []).length < 1000) break;
    }
  } catch {
    // ignore
  }

  return map;
}

export function getExpectedStock(
  product: Product,
  liveStockMap?: Record<string, number>
): number {
  const live = liveStockMap?.[product.id];
  if (typeof live === 'number' && Number.isFinite(live)) {
    return live;
  }
  const row = product as Product & {
    stock?: number | null;
    branch_stock?: number | null;
    quantity?: number | null;
  };
  const fallback = Number(row.branch_stock ?? row.stock ?? row.quantity ?? 0);
  return Number.isFinite(fallback) ? fallback : 0;
}
