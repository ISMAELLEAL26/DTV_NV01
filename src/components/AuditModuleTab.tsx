import type { Product } from '@/lib/types';
import AuditInventoryCloneTab from '@/components/AuditInventoryCloneTab';

export interface AuditScanPayload {
  branchCode: string;
  branchId?: string;
  zoneLabel: string;
  product: Product;
  qtyDelta: number;
  newCountedQty: number;
  expectedQty: number;
  source: 'MANUAL' | 'CAMERA' | 'DTVQR';
}

interface AuditModuleTabProps {
  products?: Product[];
  branchCode?: string;
  branchId?: string;
  onCommitScanAndAdjust?: (payload: AuditScanPayload) => Promise<{ requiresAuth?: boolean } | void>;
  onRequestAuthToken?: (reason: string) => void;
}

export default function AuditModuleTab({
  products,
  branchId,
}: AuditModuleTabProps) {
  const safeProducts = Array.isArray(products) ? products : [];
  return <AuditInventoryCloneTab branchId={branchId} products={safeProducts} />;
}
