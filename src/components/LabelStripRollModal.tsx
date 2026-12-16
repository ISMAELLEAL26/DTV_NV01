import BulkPieceRollModal, { type StripQueueItem } from '@/components/BulkPieceRollModal';
import type { Product } from '@/lib/types';

export { buildBulkPieceQrPayload, parseScannedBulkPieceQr } from '@/components/BulkPieceRollModal';
export type { StripQueueItem, SaleKindMode, ParsedBulkPieceQr } from '@/components/BulkPieceRollModal';

interface LabelStripRollModalProps {
  open: boolean;
  onClose: () => void;
  queue: StripQueueItem[];
  products?: Product[];
  departmentNames: Record<string, string>;
  onPrintedSuccess?: (totalCount: number) => Promise<void> | void;
}

export default function LabelStripRollModal({
  open,
  onClose,
  queue,
  products,
  departmentNames,
  onPrintedSuccess,
}: LabelStripRollModalProps) {
  return (
    <BulkPieceRollModal
      open={open}
      onClose={onClose}
      queue={queue}
      products={products}
      departmentNames={departmentNames}
      onPrintedSuccess={onPrintedSuccess}
    />
  );
}
