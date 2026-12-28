import { supabase } from '@/lib/supabase';
import type { Product } from '@/lib/types';

export interface AuditBranchOption {
  id: string;
  name: string;
  code?: string | null;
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

  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('product_stock')
      .select('product_id, stock')
      .eq('branch_id', branchId)
      .range(from, from + 999);

    if (error) throw error;
    for (const row of data ?? []) {
      const r = row as { product_id: string; stock?: number | null };
      const qty = Number(r.stock ?? 0);
      map[r.product_id] = Number.isFinite(qty) ? qty : 0;
    }
    if ((data ?? []).length < 1000) break;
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
