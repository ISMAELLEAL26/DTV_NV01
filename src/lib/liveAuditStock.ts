import { supabase } from '@/lib/supabase';
import type { Product } from '@/lib/types';

export interface AuditBranchOption {
  id: string;
  name: string;
  code?: string | null;
}

interface AuthorizeCountRow {
  product_id: string;
  theoretical?: number | null;
}

interface AuthorizeInventoryResponse {
  counts?: AuthorizeCountRow[];
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

  const { data, error } = await supabase.functions.invoke('authorize-inventory', {
    body: { action: 'start', branchId },
  });
  if (error) throw error;

  const res = data as AuthorizeInventoryResponse | null;
  for (const row of res?.counts ?? []) {
    if (!row?.product_id) continue;
    const qty = Number(row.theoretical ?? 0);
    map[row.product_id] = Number.isFinite(qty) ? qty : 0;
  }
  return map;
}

export function getExpectedStock(
  product: Product,
  liveStockMap?: Record<string, number>
): number {
  const live = liveStockMap?.[product.id];
  return typeof live === 'number' && Number.isFinite(live) ? live : 0;
}
