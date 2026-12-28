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

interface AuthorizeSessionPayload {
  id: string;
  branch_id: string;
  status: string;
}

interface AuthorizeInventoryResponse {
  session?: AuthorizeSessionPayload;
  counts?: AuthorizeCountRow[];
  error?: string;
}

export interface LiveAuditSessionData {
  sessionId: string | null;
  stockMap: Record<string, number>;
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

export async function resolveAuditBranchId(branchIdOrCode: string): Promise<string> {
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

export async function startLiveAuditSession(
  branchIdOrCode: string
): Promise<LiveAuditSessionData> {
  const branchId = await resolveAuditBranchId(branchIdOrCode);
  if (!branchId) return { sessionId: null, stockMap: {} };

  const { data, error } = await supabase.functions.invoke('authorize-inventory', {
    body: { action: 'start', branchId },
  });
  const res = data as AuthorizeInventoryResponse | null;
  if (error || res?.error) {
    throw new Error(res?.error ?? error?.message ?? 'No se pudo iniciar la sesión de conteo.');
  }

  const stockMap: Record<string, number> = {};
  for (const row of res?.counts ?? []) {
    if (!row?.product_id) continue;
    const qty = Number(row.theoretical ?? 0);
    stockMap[row.product_id] = Number.isFinite(qty) ? qty : 0;
  }

  return {
    sessionId: res?.session?.id ?? null,
    stockMap,
  };
}

export async function fetchLiveBranchStock(
  branchIdOrCode: string
): Promise<Record<string, number>> {
  const { stockMap } = await startLiveAuditSession(branchIdOrCode);
  return stockMap;
}

export async function closeLiveAuditSessions(): Promise<void> {
  await supabase.functions.invoke('authorize-inventory', {
    body: { action: 'close_all_sessions' },
  });
}

export function getExpectedStock(
  product: Product,
  liveStockMap?: Record<string, number>
): number {
  const qty = liveStockMap?.[product.id];
  return typeof qty === 'number' && Number.isFinite(qty) ? qty : 0;
}
