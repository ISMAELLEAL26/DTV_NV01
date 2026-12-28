import { supabase } from '@/lib/supabase';
import type { Product } from '@/lib/types';

export interface AuditBranchOption {
  id: string;
  name: string;
  code?: string | null;
}

interface AuthorizeCountRow {
  product_id?: string | null;
  productId?: string | null;
  theoretical?: number | null;
  stock?: number | null;
  quantity?: number | null;
  expected?: number | null;
}

interface AuthorizeInventoryResponse {
  counts?: AuthorizeCountRow[];
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toFiniteNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function fetchAuditBranches(): Promise<AuditBranchOption[]> {
  const { data, error } = await supabase
    .from('branches')
    .select('id, name, code')
    .order('name');
  if (error) throw error;
  return (data ?? []) as AuditBranchOption[];
}

export async function resolveBranchUuid(branchIdOrCode: string): Promise<string> {
  const raw = (branchIdOrCode ?? '').trim();
  if (!raw) return '';
  if (UUID_RE.test(raw)) return raw;

  const { data } = await supabase.from('branches').select('id, name, code');
  const needle = raw.toLowerCase();
  const match = (data ?? []).find((b) => {
    const row = b as { id: string; name?: string | null; code?: string | null };
    return (
      row.id.toLowerCase() === needle ||
      (row.code ?? '').toLowerCase() === needle ||
      (row.name ?? '').toLowerCase().includes(needle)
    );
  }) as { id: string } | undefined;

  return match?.id ?? '';
}

export async function fetchLiveBranchStock(
  branchIdOrCode: string
): Promise<Record<string, number>> {
  const map: Record<string, number> = {};
  const branchId = await resolveBranchUuid(branchIdOrCode);
  if (!branchId) return map;

  // 1. Intenta con authorize-inventory (igual que el inventario manual)
  try {
    const { data, error } = await supabase.functions.invoke('authorize-inventory', {
      body: { action: 'start', branchId },
    });
    if (!error) {
      const res = data as AuthorizeInventoryResponse | null;
      for (const row of res?.counts ?? []) {
        const pid = String(row?.product_id ?? row?.productId ?? '').trim();
        if (!pid) continue;
        const qty =
          toFiniteNumber(row.theoretical) ??
          toFiniteNumber(row.stock) ??
          toFiniteNumber(row.quantity) ??
          toFiniteNumber(row.expected);
        if (qty !== null) map[pid] = qty;
      }
      if (Object.keys(map).length > 0) return map;
    }
  } catch {
    // Continúa al respaldo
  }

  // 2. Respaldo directo a product_stock si existe en tu BD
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
        const pid = String(r.product_id ?? '').trim();
        if (!pid) continue;
        const qty =
          toFiniteNumber(r.theoretical) ??
          toFiniteNumber(r.stock) ??
          toFiniteNumber(r.quantity) ??
          toFiniteNumber(r.current_stock) ??
          toFiniteNumber(r.available);
        if (qty !== null) map[pid] = qty;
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
    current_stock?: number | null;
    quantity?: number | null;
  };

  return (
    toFiniteNumber(row.branch_stock) ??
    toFiniteNumber(row.current_stock) ??
    toFiniteNumber(row.stock) ??
    toFiniteNumber(row.quantity) ??
    0
  );
}
