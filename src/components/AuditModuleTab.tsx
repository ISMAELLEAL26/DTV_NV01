import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Product } from '@/lib/types';
import { Card, Badge, EmptyState } from '@/components/ui';
import Button from '@/components/Button';
import BarcodeScanner from '@/components/BarcodeScanner';
import { formatCurrency } from '@/lib/format';
import {
  fetchAuditBranches,
  startLiveAuditSession,
  closeLiveAuditSessions,
  getExpectedStock,
  type AuditBranchOption,
} from '@/lib/liveAuditStock';
import {
  ClipboardCheck,
  ScanLine,
  AlertTriangle,
  CheckCircle2,
  RotateCcw,
  CheckSquare,
  Printer,
  History,
  X,
  Camera,
  Keyboard,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  XCircle,
  Package,
  RefreshCw,
} from 'lucide-react';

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

interface AuditEntry {
  product: Product;
  expectedQty: number;
  countedQty: number;
  adjustedQty: number;
  scanCount: number;
  batchClosed?: boolean;
}

interface AuditBatchRecord {
  id: string;
  branchId: string;
  branchName: string;
  closedAt: string;
  itemsCount: number;
  totalDelta: number;
  lossAmount: number;
  surplusAmount: number;
}

interface ProgressGroupRow {
  key: string;
  label: string;
  total: number;
  counted: number;
  pending: number;
  pct: number;
  done: boolean;
  loss: number;
  surplus: number;
  costValue: number;
  saleValue: number;
}

type ScanInputMethod = 'camera' | 'reader';
type CountFilter = 'all' | 'positive' | 'negative' | 'matched' | 'pending';
type GroupBy = 'DEPARTMENT' | 'CATEGORY';

const COUNT_FILTERS: Array<{ id: CountFilter; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'positive', label: 'Diferencia positiva' },
  { id: 'negative', label: 'Diferencia negativa' },
  { id: 'matched', label: 'Cuadrados' },
  { id: 'pending', label: 'Pendientes' },
];

function getCostPrice(p: Product): number {
  const row = p as Product & { cost_price?: number; cost?: number };
  const val = Number(row.cost_price ?? row.cost ?? 0);
  return Number.isFinite(val) ? val : 0;
}

function getSalePrice(p: Product): number {
  const row = p as Product & { sale_price?: number; price?: number };
  const val = Number(row.sale_price ?? row.price ?? 0);
  return Number.isFinite(val) ? val : 0;
}

function getDepartmentLabel(p: Product): string {
  const row = p as Product & { department?: string | null };
  return (row.department && row.department.trim()) || 'Sin departamento';
}

function getCategoryLabel(p: Product): string {
  const row = p as Product & { category?: { name?: string | null } | null };
  return (row.category?.name && row.category.name.trim()) || 'Sin categoría';
}

function ProductThumb({ product, size = 'md' }: { product: Product; size?: 'sm' | 'md' }) {
  const [imgError, setImgError] = useState(false);
  const src =
    (product as Product & { image_url?: string | null; photo_url?: string | null; image?: string | null })
      .image_url ??
    (product as Product & { photo_url?: string | null }).photo_url ??
    (product as Product & { image?: string | null }).image ??
    null;
  const dims = size === 'sm' ? 'h-9 w-9 rounded-lg' : 'h-12 w-12 rounded-xl';

  useEffect(() => {
    setImgError(false);
  }, [src]);

  if (src && !imgError) {
    return (
      <img
        src={src}
        alt={product.name}
        onError={() => setImgError(true)}
        className={`${dims} flex-shrink-0 border border-slate-200 bg-white object-cover`}
      />
    );
  }

  return (
    <div
      className={`${dims} flex flex-shrink-0 items-center justify-center border border-slate-200 bg-slate-100 text-slate-400`}
    >
      <Package size={size === 'sm' ? 16 : 20} />
    </div>
  );
}

export default function AuditModuleTab({
  products,
  branchCode,
  branchId,
  onCommitScanAndAdjust,
  onRequestAuthToken,
}: {
  products: Product[];
  branchCode: string;
  branchId?: string;
  onCommitScanAndAdjust: (payload: AuditScanPayload) => Promise<{ requiresAuth?: boolean } | void>;
  onRequestAuthToken?: (reason: string) => void;
}) {
  const [branches, setBranches] = useState<AuditBranchOption[]>([]);
  const [activeBranchId, setActiveBranchId] = useState<string>(branchId ?? '');
  const [pickerBranchId, setPickerBranchId] = useState<string>(branchId ?? '');
  const [liveStockModalOpen, setLiveStockModalOpen] = useState(false);
  const [loadingLiveStock, setLoadingLiveStock] = useState(false);
  const [liveStockMap, setLiveStockMap] = useState<Record<string, number>>({});
  const [auditSessionId, setAuditSessionId] = useState<string | null>(null);

  const effectiveBranchKey = activeBranchId || branchCode;
  const storageKey = `drisred_audit_live_v1_${effectiveBranchKey}`;
  const batchesKey = `drisred_audit_batches_live_v1_${effectiveBranchKey}`;

  const [scanSessionActive, setScanSessionActive] = useState(false);
  const [scanInputMethod, setScanInputMethod] = useState<ScanInputMethod | null>(null);
  const [scannedProduct, setScannedProduct] = useState<Product | null>(null);
  const [scanInput, setScanInput] = useState('');
  const [scanOrder, setScanOrder] = useState<string[]>([]);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [countFilter, setCountFilter] = useState<CountFilter>('all');
  const [scannerOpen, setScannerOpen] = useState(false);

  const [groupBy, setGroupBy] = useState<GroupBy>('DEPARTMENT');
  const [activeGroupFilter, setActiveGroupFilter] = useState<{
    type: GroupBy;
    label: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [closingScan, setClosingScan] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [snapshotMap, setSnapshotMap] = useState<Record<string, AuditEntry>>({});
  const [batches, setBatches] = useState<AuditBatchRecord[]>([]);
  const [auditClosedAt, setAuditClosedAt] = useState<string | null>(null);

  const scanRef = useRef<HTMLInputElement | null>(null);
  const qtyInputRef = useRef<HTMLInputElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const topAnchorRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3800);
  }, []);

  const activeBranchName = useMemo(() => {
    const found = branches.find((b) => b.id === activeBranchId);
    return found?.name ?? branchCode;
  }, [branches, activeBranchId, branchCode]);

  useEffect(() => {
    let cancelled = false;
    void fetchAuditBranches()
      .then((list) => {
        if (cancelled) return;
        setBranches(list);
        const initialId =
          branchId ||
          list.find((b) => b.code?.toLowerCase() === branchCode.toLowerCase())?.id ||
          list[0]?.id ||
          '';
        setActiveBranchId((prev) => prev || initialId);
        setPickerBranchId((prev) => prev || initialId);
      })
      .catch(() => {
        // Fallback silencioso a branchCode
      });
    return () => {
      cancelled = true;
    };
  }, [branchId, branchCode]);

  const startLiveStockAudit = useCallback(
    async (targetBranchId: string) => {
      setLoadingLiveStock(true);
      setError(null);
      try {
        let liveMap: Record<string, number> = {};
        let sessionId: string | null = null;
        let usedFallback = false;

        if (targetBranchId) {
          try {
            const sessionData = await startLiveAuditSession(targetBranchId);
            liveMap = sessionData.stockMap;
            sessionId = sessionData.sessionId;
          } catch (err) {
            usedFallback = true;
            setError(
              err instanceof Error
                ? err.message
                : 'No se pudo consultar la sesión en vivo; se usará el respaldo.'
            );
          }
        } else {
          usedFallback = true;
        }

        const targetBranch = branches.find((b) => b.id === targetBranchId);
        const nextStorageKey = `drisred_audit_live_v1_${targetBranchId || branchCode}`;

        const next: Record<string, AuditEntry> = {};
        for (const p of products) {
          next[p.id] = {
            product: p,
            expectedQty: getExpectedStock(p, liveMap),
            countedQty: 0,
            adjustedQty: 0,
            scanCount: 0,
            batchClosed: false,
          };
        }

        setAuditSessionId(sessionId);
        setActiveBranchId(targetBranchId);
        setLiveStockMap(liveMap);
        setSnapshotMap(next);
        setCounts({});
        setScanOrder([]);
        setAuditClosedAt(null);
        setActiveGroupFilter(null);
        setScannedProduct(null);
        setScanInput('');
        setLiveStockModalOpen(false);

        try {
          localStorage.setItem(nextStorageKey, JSON.stringify(next));
        } catch {
          // ignore
        }

        showToast(
          usedFallback
            ? `Conteo iniciado en ${targetBranch?.name ?? branchCode} con respaldo.`
            : `Nuevo conteo en vivo: ${targetBranch?.name ?? targetBranchId} (${Object.keys(liveMap).length} existencias).`
        );
      } finally {
        setLoadingLiveStock(false);
      }
    },
    [branchCode, branches, products, showToast]
  );

  useEffect(() => {
    if (products.length === 0) return;
    try {
      const savedBatches = localStorage.getItem(batchesKey);
      if (savedBatches) setBatches(JSON.parse(savedBatches) as AuditBatchRecord[]);
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, AuditEntry>;
        if (parsed && Object.keys(parsed).length > 0) {
          setSnapshotMap(parsed);
          const restoredCounts: Record<string, string> = {};
          const restoredOrder: string[] = [];
          for (const [id, entry] of Object.entries(parsed)) {
            if (entry.scanCount > 0) {
              restoredCounts[id] = String(entry.countedQty);
              restoredOrder.push(id);
            }
          }
          setCounts(restoredCounts);
          setScanOrder(restoredOrder);
          return;
        }
      }
    } catch {
      // fallback
    }

    const next: Record<string, AuditEntry> = {};
    for (const p of products) {
      next[p.id] = {
        product: p,
        expectedQty: getExpectedStock(p, liveStockMap),
        countedQty: 0,
        adjustedQty: 0,
        scanCount: 0,
        batchClosed: false,
      };
    }
    setSnapshotMap(next);
  }, [products, storageKey, batchesKey, liveStockMap]);

  useEffect(() => {
    if (Object.keys(snapshotMap).length === 0) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(snapshotMap));
    } catch {
      // ignore
    }
  }, [snapshotMap, storageKey]);

  useEffect(() => {
    try {
      localStorage.setItem(batchesKey, JSON.stringify(batches));
    } catch {
      // ignore
    }
  }, [batches, batchesKey]);

  const startNewScanMode = useCallback(() => {
    setError(null);
    setScannedProduct(null);
    setScanInput('');
    setScanInputMethod(null);
    setScanSessionActive(true);
  }, []);

  const chooseScanMethod = useCallback((method: ScanInputMethod) => {
    setScanInputMethod(method);
    setScannedProduct(null);
    setScanInput('');
    setError(null);
    if (method === 'camera') {
      setScannerOpen(true);
    } else {
      window.setTimeout(() => scanRef.current?.focus(), 60);
    }
  }, []);

  const getTheoretical = useCallback(
    (id: string) => {
      const live = liveStockMap[id];
      if (typeof live === 'number' && Number.isFinite(live)) return live;
      return snapshotMap[id]?.expectedQty ?? 0;
    },
    [liveStockMap, snapshotMap]
  );

  const handleScan = useCallback(
    (codeArg?: string) => {
      const code = (codeArg ?? scanInput).trim().toLowerCase();
      if (!code) return;
      const found = products.find(
        (product) =>
          (product.barcode ?? '').toLowerCase() === code ||
          (product.barcode_2 ?? '').toLowerCase() === code ||
          (product.sku ?? '').toLowerCase() === code
      );
      if (found) {
        const realExpected = getExpectedStock(found, liveStockMap);
        setSnapshotMap((prev) => {
          const existing = prev[found.id];
          if (!existing) {
            return {
              ...prev,
              [found.id]: {
                product: found,
                expectedQty: realExpected,
                countedQty: 0,
                adjustedQty: 0,
                scanCount: 0,
                batchClosed: false,
              },
            };
          }
          if (existing.scanCount === 0 && existing.expectedQty !== realExpected) {
            return {
              ...prev,
              [found.id]: { ...existing, product: found, expectedQty: realExpected },
            };
          }
          return prev;
        });

        setScannedProduct(found);
        setScanOrder((prev) => [found.id, ...prev.filter((id) => id !== found.id)]);
        setCounts((prev) => {
          if (prev[found.id] != null && prev[found.id].trim() !== '') return prev;
          const existing = snapshotMap[found.id];
          return {
            ...prev,
            [found.id]: existing && existing.scanCount > 0 ? String(existing.countedQty) : '',
          };
        });
        setScanInput('');
        setError(null);
        window.setTimeout(() => qtyInputRef.current?.focus(), 80);
      } else {
        setScannedProduct(null);
        setScanInput('');
        setError('Este producto no existe');
        showToast('Este producto no existe');
        if (scanInputMethod === 'camera') {
          setScannerOpen(true);
        } else {
          window.setTimeout(() => scanRef.current?.focus(), 60);
        }
      }
    },
    [liveStockMap, products, scanInput, scanInputMethod, showToast, snapshotMap]
  );

  const handleSingleNext = useCallback(async () => {
    if (!scannedProduct || saving) return;
    const rawVal = (counts[scannedProduct.id] ?? '').trim();
    if (rawVal === '') {
      setError('Escribe la cantidad física antes de pasar a Siguiente.');
      qtyInputRef.current?.focus();
      return;
    }
    const parsed = Number(rawVal);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError('La cantidad física debe ser un número válido.');
      qtyInputRef.current?.focus();
      return;
    }

    setSaving(true);
    setError(null);
    const prod = scannedProduct;
    const realExpected = getExpectedStock(prod, liveStockMap);

    try {
      setSnapshotMap((prev) => {
        const cur = prev[prod.id] ?? {
          product: prod,
          expectedQty: realExpected,
          countedQty: 0,
          adjustedQty: 0,
          scanCount: 0,
          batchClosed: false,
        };
        return {
          ...prev,
          [prod.id]: {
            ...cur,
            product: prod,
            expectedQty: cur.scanCount === 0 ? realExpected : cur.expectedQty,
            countedQty: parsed,
            scanCount: cur.scanCount + 1,
            batchClosed: false,
          },
        };
      });
      setScanOrder((prev) => [prod.id, ...prev.filter((id) => id !== prod.id)]);
      showToast('Conteo guardado');
      setScannedProduct(null);
      setScanInput('');
      if (scanInputMethod === 'camera') {
        setScannerOpen(true);
      } else {
        window.setTimeout(() => scanRef.current?.focus(), 60);
      }
    } finally {
      setSaving(false);
    }
  }, [counts, liveStockMap, scanInputMethod, scannedProduct, saving, showToast]);

  const commitScannedCountsAndClose = useCallback(async () => {
    const openEntries = Object.values(snapshotMap).filter(
      (e) => e.scanCount > 0 && !e.batchClosed
    );
    if (openEntries.length === 0) {
      setScanSessionActive(false);
      showToast('No había escaneos pendientes por ajustar.');
      return;
    }

    setClosingScan(true);
    setError(null);
    let lossAmount = 0;
    let surplusAmount = 0;
    let totalDelta = 0;

    try {
      for (const item of openEntries) {
        const delta = item.countedQty - item.adjustedQty;
        const cost = getCostPrice(item.product);
        const diffVsExpected = item.countedQty - getTheoretical(item.product.id);
        if (diffVsExpected < 0) lossAmount += Math.abs(diffVsExpected) * cost;
        if (diffVsExpected > 0) surplusAmount += diffVsExpected * cost;
        totalDelta += delta;

        if (delta !== 0) {
          const res = await onCommitScanAndAdjust({
            branchCode,
            branchId: activeBranchId || undefined,
            zoneLabel: activeBranchName,
            product: item.product,
            qtyDelta: delta,
            newCountedQty: item.countedQty,
            expectedQty: getTheoretical(item.product.id),
            source: scanInputMethod === 'camera' ? 'CAMERA' : 'MANUAL',
          });
          if (res?.requiresAuth) {
            onRequestAuthToken?.(`Ajuste en auditoría (${activeBranchName}): ${item.product.name}`);
          }
        }
      }

      setSnapshotMap((prev) => {
        const next = { ...prev };
        for (const item of openEntries) {
          const cur = next[item.id];
          if (cur) next[item.id] = { ...cur, adjustedQty: cur.countedQty, batchClosed: true };
        }
        return next;
      });

      setBatches((prev) => [
        {
          id: `${Date.now()}`,
          branchId: activeBranchId || branchCode,
          branchName: activeBranchName,
          closedAt: new Date().toLocaleString('es-MX'),
          itemsCount: openEntries.length,
          totalDelta,
          lossAmount,
          surplusAmount,
        },
        ...prev,
      ]);

      if (activeBranchId) {
        const refreshed = await startLiveAuditSession(activeBranchId).catch(() => null);
        if (refreshed) {
          setLiveStockMap(refreshed.stockMap);
          setAuditSessionId(refreshed.sessionId);
        }
      }

      setScanSessionActive(false);
      setScannedProduct(null);
      showToast(`Escaneo cerrado y ajustado en ${activeBranchName}.`);
    } finally {
      setClosingScan(false);
    }
  }, [
    activeBranchId,
    activeBranchName,
    branchCode,
    getTheoretical,
    onCommitScanAndAdjust,
    onRequestAuthToken,
    scanInputMethod,
    showToast,
    snapshotMap,
  ]);

  const releaseAuditSession = useCallback(async () => {
    try {
      await closeLiveAuditSessions();
      setAuditSessionId(null);
      showToast('Sesión de inventario liberada.');
    } catch {
      setError('No se pudo liberar la sesión abierta.');
    }
  }, [showToast]);

  const entries = useMemo(() => Object.values(snapshotMap), [snapshotMap]);
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const scannedListProducts = useMemo(() => {
    const seen = new Set<string>();
    const out: Product[] = [];
    for (const id of scanOrder) {
      if (seen.has(id)) continue;
      const e = snapshotMap[id];
      if (e && e.scanCount > 0) {
        const p = productById.get(id) ?? e.product;
        seen.add(id);
        out.push(p);
      }
    }
    for (const e of entries) {
      if (!seen.has(e.product.id) && e.scanCount > 0) {
        seen.add(e.product.id);
        out.push(e.product);
      }
    }
    return out;
  }, [entries, productById, scanOrder, snapshotMap]);

  const isCounted = (id: string) => (snapshotMap[id]?.scanCount ?? 0) > 0;
  const getPhysical = (id: string) =>
    counts[id] != null && counts[id].trim() !== ''
      ? Number(counts[id])
      : snapshotMap[id]?.countedQty ?? 0;
  const getDifference = (id: string) => getPhysical(id) - getTheoretical(id);

  const matchedCount = useMemo(
    () => scannedListProducts.filter((p) => getDifference(p.id) === 0).length,
    [scannedListProducts, getDifference]
  );
  const mismatchCount = useMemo(
    () => scannedListProducts.filter((p) => getDifference(p.id) !== 0).length,
    [scannedListProducts, getDifference]
  );
  const pendingCatalogCount = useMemo(
    () => entries.filter((e) => e.scanCount === 0).length,
    [entries]
  );

  const filteredScannedList = useMemo(() => {
    return scannedListProducts.filter((p) => {
      if (countFilter === 'all') return true;
      if (countFilter === 'pending') return !isCounted(p.id);
      const diff = getDifference(p.id);
      if (countFilter === 'positive') return diff > 0;
      if (countFilter === 'negative') return diff < 0;
      return diff === 0;
    });
  }, [scannedListProducts, countFilter, getDifference]);

  const dashboard = useMemo(() => {
    let lossTotal = 0;
    let surplusTotal = 0;
    let stockCostTotal = 0;
    let stockSaleTotal = 0;

    const buildMap = (selector: (p: Product) => string) => {
      const map: Record<string, ProgressGroupRow> = {};
      for (const e of entries) {
        const label = selector(e.product);
        const cost = getCostPrice(e.product);
        const sale = getSalePrice(e.product);
        const expected = getTheoretical(e.product.id);
        const qtyForValue = e.scanCount > 0 ? e.countedQty : expected;

        if (!map[label]) {
          map[label] = {
            key: label,
            label,
            total: 0,
            counted: 0,
            pending: 0,
            pct: 0,
            done: false,
            loss: 0,
            surplus: 0,
            costValue: 0,
            saleValue: 0,
          };
        }
        const row = map[label];
        row.total += 1;
        if (e.scanCount > 0) row.counted += 1;
        else row.pending += 1;
        row.costValue += qtyForValue * cost;
        row.saleValue += qtyForValue * sale;

        const diff = e.countedQty - expected;
        if (e.scanCount > 0 && diff !== 0) {
          if (diff < 0) row.loss += Math.abs(diff) * cost;
          else row.surplus += diff * cost;
        }
      }
      return Object.values(map)
        .map((r) => {
          const pct = r.total > 0 ? Math.round((r.counted / r.total) * 100) : 100;
          return { ...r, pct, done: r.pending === 0 && r.total > 0 };
        })
        .sort((a, b) => Number(a.done) - Number(b.done) || a.pct - b.pct || b.pending - a.pending);
    };

    for (const e of entries) {
      const cost = getCostPrice(e.product);
      const sale = getSalePrice(e.product);
      const expected = getTheoretical(e.product.id);
      const qtyForValue = e.scanCount > 0 ? e.countedQty : expected;
      stockCostTotal += qtyForValue * cost;
      stockSaleTotal += qtyForValue * sale;
      const diff = e.countedQty - expected;
      if (e.scanCount > 0 && diff !== 0) {
        if (diff < 0) lossTotal += Math.abs(diff) * cost;
        else surplusTotal += diff * cost;
      }
    }

    return {
      lossTotal,
      surplusTotal,
      stockCostTotal,
      stockSaleTotal,
      departmentRows: buildMap(getDepartmentLabel),
      categoryRows: buildMap(getCategoryLabel),
    };
  }, [entries, getTheoretical]);

  const activeProgressRows =
    groupBy === 'CATEGORY' ? dashboard.categoryRows : dashboard.departmentRows;

  const openPendingForGroup = useCallback((type: GroupBy, label: string) => {
    setGroupBy(type);
    setActiveGroupFilter({ type, label });
    setCountFilter('pending');
    setScanSessionActive(true);
    setScanInputMethod('reader');
    setScannedProduct(null);
    window.setTimeout(() => listContainerRef.current?.scrollIntoView({ behavior: 'smooth' }), 80);
  }, []);

  const printPdfReport = useCallback(() => {
    const groupRows = activeProgressRows
      .slice(0, 40)
      .map(
        (g) => `<tr>
          <td>${g.done ? '✓ ' : '• '}${g.label}</td>
          <td style="text-align:right">${g.counted}/${g.total} (${g.pct}%)</td>
          <td style="text-align:right">${g.pending}</td>
          <td style="text-align:right">${formatCurrency(g.loss)}</td>
          <td style="text-align:right">${formatCurrency(g.surplus)}</td>
          <td style="text-align:right">${formatCurrency(g.costValue)}</td>
          <td style="text-align:right">${formatCurrency(g.saleValue)}</td>
        </tr>`
      )
      .join('');
    const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Auditoría ${activeBranchName}</title>
      <style>body{font-family:Arial,sans-serif;margin:24px;color:#0f172a}table{width:100%;border-collapse:collapse;font-size:11px}th,td{border-bottom:1px solid #e2e8f0;padding:6px;text-align:left}</style></head><body>
      <h2>Reporte de Auditoría · ${activeBranchName}</h2>
      <p>Pérdida: ${formatCurrency(dashboard.lossTotal)} · Sobrante: ${formatCurrency(dashboard.surplusTotal)} · Costo: ${formatCurrency(dashboard.stockCostTotal)} · Venta: ${formatCurrency(dashboard.stockSaleTotal)}</p>
      <table><thead><tr><th>Grupo</th><th style="text-align:right">Avance</th><th style="text-align:right">Faltan</th><th style="text-align:right">Pérdida</th><th style="text-align:right">Sobrante</th><th style="text-align:right">Costo</th><th style="text-align:right">Venta</th></tr></thead><tbody>${groupRows}</tbody></table>
      <script>setTimeout(()=>window.print(),200);</script></body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }, [activeBranchName, activeProgressRows, dashboard]);

  const liveStockModal = liveStockModalOpen && (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="text-base font-bold text-slate-900">
            Nuevo conteo de existencias en vivo
          </div>
          <button
            type="button"
            onClick={() => setLiveStockModalOpen(false)}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-slate-700">
            ¿A qué sucursal le vas a consultar el stock real?
          </label>
          <select
            value={pickerBranchId}
            onChange={(e) => setPickerBranchId(e.target.value)}
            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium text-slate-900"
          >
            {branches.length === 0 ? (
              <option value={activeBranchId || branchCode}>{activeBranchName}</option>
            ) : (
              branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button
            variant="secondary"
            onClick={() => setLiveStockModalOpen(false)}
            disabled={loadingLiveStock}
          >
            Cancelar
          </Button>
          <Button
            onClick={() => void startLiveStockAudit(pickerBranchId || activeBranchId)}
            disabled={loadingLiveStock}
          >
            <RefreshCw size={15} className={loadingLiveStock ? 'animate-spin' : ''} />
            {loadingLiveStock ? 'Consultando stock...' : 'Cargar y empezar'}
          </Button>
        </div>
      </div>
    </div>
  );

  if (scanSessionActive) {
    return (
      <div ref={topAnchorRef} className="device-page p-2 sm:p-4 pb-32 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/90 px-3 py-2">
          <div className="text-xs sm:text-sm font-bold text-blue-900">
            Modo Escaneo · {activeBranchName}
            {auditSessionId && (
              <span className="ml-2 font-mono text-[11px] font-normal text-blue-700">
                #{auditSessionId.slice(0, 8)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              onClick={() => void commitScannedCountsAndClose()}
              disabled={closingScan}
              className="text-xs px-2.5 py-1.5"
            >
              <CheckSquare size={14} />
              {closingScan ? 'Ajustando...' : 'Cerrar y ajustar'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => setScanSessionActive(false)}
              className="text-xs px-2.5 py-1.5"
            >
              <X size={14} /> Salir al tablero
            </Button>
          </div>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            <AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
        )}

        {!scanInputMethod ? (
          <Card className="p-4">
            <div className="text-sm font-bold text-slate-800">¿Cómo vas a escanear este conteo?</div>
            <p className="mt-1 text-xs text-slate-500">
              Elige tu forma de escaneo para que <strong>Siguiente</strong> regrese directo a la cámara o al cursor del lector.
            </p>
            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => chooseScanMethod('camera')}
                className="flex items-center justify-center gap-2 rounded-xl border-2 border-blue-200 bg-blue-50/70 px-4 py-3 text-sm font-bold text-blue-800 transition hover:border-blue-500 hover:bg-blue-100"
              >
                <Camera size={18} />
                Usar Cámara
              </button>
              <button
                type="button"
                onClick={() => chooseScanMethod('reader')}
                className="flex items-center justify-center gap-2 rounded-xl border-2 border-emerald-200 bg-emerald-50/70 px-4 py-3 text-sm font-bold text-emerald-800 transition hover:border-emerald-500 hover:bg-emerald-100"
              >
                <Keyboard size={18} />
                Usar Lector
              </button>
            </div>
          </Card>
        ) : (
          <div className="sticky top-1 z-20 space-y-2">
            <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-[11px] shadow-xs">
              <span className="font-semibold text-slate-700">
                Modo: <span className="text-blue-700">{scanInputMethod === 'camera' ? 'Cámara' : 'Lector'}</span>
                {activeGroupFilter && ` · ${activeGroupFilter.label}`}
              </span>
              <button
                type="button"
                onClick={() => {
                  setScanInputMethod(null);
                  setScannedProduct(null);
                  setActiveGroupFilter(null);
                }}
                className="font-semibold text-blue-600 underline"
              >
                Cambiar Cámara / Lector
              </button>
            </div>

            {!scannedProduct ? (
              <Card className="p-2 shadow-sm">
                <div className="flex items-center gap-2">
                  <input
                    ref={scanRef}
                    type="text"
                    inputMode="numeric"
                    value={scanInput}
                    onChange={(e) => setScanInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleScan();
                      }
                    }}
                    placeholder={
                      scanInputMethod === 'camera'
                        ? 'Código detectado o escribe...'
                        : 'Escanear o escribir código...'
                    }
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    autoFocus={scanInputMethod === 'reader'}
                    disabled={saving}
                  />
                  {scanInputMethod === 'camera' ? (
                    <button
                      type="button"
                      onClick={() => setScannerOpen(true)}
                      disabled={saving}
                      className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      <Camera size={16} />
                      Cámara
                    </button>
                  ) : (
                    <Button onClick={() => handleScan()} disabled={saving} className="px-3 py-2 text-xs">
                      Buscar
                    </Button>
                  )}
                </div>
              </Card>
            ) : (
              <Card className="border-2 border-blue-400 bg-white p-2.5 shadow-md">
                <div className="flex items-center gap-2.5">
                  <ProductThumb product={scannedProduct} size="md" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-bold text-slate-800">{scannedProduct.name}</div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                      <span className="font-mono font-semibold text-blue-700">
                        {scannedProduct.barcode ?? scannedProduct.barcode_2 ?? scannedProduct.sku ?? 'Sin código'}
                      </span>
                      <span>·</span>
                      <span>Teórica: <strong>{getTheoretical(scannedProduct.id)}</strong></span>
                      <span>·</span>
                      <span>
                        Dif:{' '}
                        <strong
                          className={
                            !isCounted(scannedProduct.id)
                              ? 'text-amber-600'
                              : getDifference(scannedProduct.id) < 0
                                ? 'text-red-600'
                                : getDifference(scannedProduct.id) > 0
                                  ? 'text-emerald-600'
                                  : 'text-slate-700'
                          }
                        >
                          {isCounted(scannedProduct.id)
                            ? getDifference(scannedProduct.id) > 0
                              ? `+${getDifference(scannedProduct.id)}`
                              : getDifference(scannedProduct.id)
                            : '—'}
                        </strong>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-2 flex items-center gap-2">
                  <input
                    ref={qtyInputRef}
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step={scannedProduct.bulk ? '0.001' : '1'}
                    value={counts[scannedProduct.id] ?? ''}
                    onChange={(e) => setCounts({ ...counts, [scannedProduct.id]: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleSingleNext();
                      }
                    }}
                    placeholder="Cantidad"
                    disabled={saving}
                    className="h-10 w-28 rounded-lg border-2 border-slate-300 px-2.5 text-center text-base font-bold text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSingleNext()}
                    className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <span>{saving ? 'Guardando...' : 'Siguiente'}</span>
                    <ArrowRight size={16} />
                  </button>
                </div>
              </Card>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          <div className="flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 text-xs">
            <CheckCircle2 size={13} className="text-emerald-600" />
            <span className="font-semibold text-emerald-700">{matchedCount}</span>
            <span className="text-slate-500">cuadrados</span>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-red-50 px-2 py-1 text-xs">
            <XCircle size={13} className="text-red-600" />
            <span className="font-semibold text-red-700">{mismatchCount}</span>
            <span className="text-slate-500">discrepancias</span>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-1 text-xs">
            <AlertTriangle size={13} className="text-amber-600" />
            <span className="font-semibold text-amber-700">{pendingCatalogCount}</span>
            <span className="text-slate-500">pendientes</span>
          </div>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {COUNT_FILTERS.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setCountFilter(option.id)}
              className={`flex-shrink-0 rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
                countFilter === option.id
                  ? 'border-blue-600 bg-blue-600 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div ref={listContainerRef}>
          {filteredScannedList.length > 0 && (
            <Card className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-bold uppercase tracking-wide text-slate-600">
                <span>Últimos escaneados ({filteredScannedList.length})</span>
                <span className="text-[10px] font-semibold text-blue-600">Más reciente arriba</span>
              </div>
              <div className="max-h-[55vh] overflow-y-auto divide-y divide-slate-100 overscroll-contain">
                {filteredScannedList.map((item, idx) => {
                  const filled = isCounted(item.id);
                  const diff = getDifference(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setScannedProduct(item);
                        topAnchorRef.current?.scrollIntoView({ behavior: 'smooth' });
                        window.setTimeout(() => qtyInputRef.current?.focus(), 120);
                      }}
                      className={`flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-slate-50 ${
                        idx === 0 ? 'bg-blue-50/40' : ''
                      }`}
                    >
                      <ProductThumb product={item} size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {idx === 0 && (
                            <span className="flex-shrink-0 rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                              ÚLTIMO
                            </span>
                          )}
                          <span className="truncate text-xs font-semibold text-slate-800">{item.name}</span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {item.barcode ?? item.barcode_2 ?? item.sku ?? 'Sin código'} · Teórica: {getTheoretical(item.id)}
                        </div>
                      </div>
                      <div className="flex-shrink-0 text-right text-xs">
                        <div className="font-bold text-slate-900">
                          Física: {filled ? snapshotMap[item.id]?.countedQty ?? counts[item.id] : '—'}
                        </div>
                        <div
                          className={`text-[11px] font-semibold ${
                            !filled
                              ? 'text-amber-600'
                              : diff < 0
                                ? 'text-red-600'
                                : diff > 0
                                  ? 'text-emerald-600'
                                  : 'text-emerald-700'
                          }`}
                        >
                          {filled ? (diff > 0 ? `+${diff}` : diff) : 'Pendiente'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </Card>
          )}
        </div>

        {filteredScannedList.length >= 4 && (
          <div className="fixed bottom-20 right-3 z-40 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => topAnchorRef.current?.scrollIntoView({ behavior: 'smooth' })}
              aria-label="Ir arriba"
              className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-300 bg-white/95 text-slate-700 shadow-md"
            >
              <ArrowUp size={18} />
            </button>
            <button
              type="button"
              onClick={() => listContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })}
              aria-label="Ir abajo"
              className="flex h-10 w-10 items-center justify-center rounded-full border border-blue-300 bg-blue-600 text-white shadow-md"
            >
              <ArrowDown size={18} />
            </button>
          </div>
        )}

        <BarcodeScanner
          open={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onDetect={(code) => {
            setScannerOpen(false);
            setScanInput(code);
            handleScan(code);
          }}
          title="Escanear producto"
        />

        {liveStockModal}

        {toast && (
          <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white shadow-lg">
            <CheckCircle2 size={18} />
            <span>{toast}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
            <ClipboardCheck size={18} className="text-emerald-700" />
            Dashboard de Auditoría · {activeBranchName}
            {auditClosedAt && <Badge variant="success">Cerrada {auditClosedAt}</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setPickerBranchId(activeBranchId || branchId || '');
                setLiveStockModalOpen(true);
              }}
            >
              <RefreshCw size={14} /> Nuevo conteo de existencias en vivo
            </Button>
            <Button onClick={startNewScanMode}>
              <ScanLine size={15} /> Nuevo escaneo
            </Button>
            <Button variant="secondary" onClick={printPdfReport}>
              <Printer size={14} /> Reporte PDF
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                void commitScannedCountsAndClose();
                setAuditClosedAt(new Date().toLocaleString('es-MX'));
              }}
            >
              Cerrar auditoría
            </Button>
            <Button
              variant="secondary"
              onClick={() => void releaseAuditSession()}
            >
              Liberar sesión
            </Button>
            <Button
              variant="secondary"
              onClick={() => void startLiveStockAudit(activeBranchId || branchId || '')}
            >
              <RotateCcw size={14} /> Reiniciar sesión
            </Button>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-3">
            <div className="text-xs text-rose-700">Pérdida (faltante)</div>
            <div className="text-base font-bold text-rose-800">{formatCurrency(dashboard.lossTotal)}</div>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
            <div className="text-xs text-emerald-700">Sobrante (de más)</div>
            <div className="text-base font-bold text-emerald-800">{formatCurrency(dashboard.surplusTotal)}</div>
          </div>
          <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3">
            <div className="text-xs text-blue-700">Inventario sin ganancia (costo)</div>
            <div className="text-base font-bold text-blue-900">{formatCurrency(dashboard.stockCostTotal)}</div>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
            <div className="text-xs text-amber-700">Inventario con ganancia (venta)</div>
            <div className="text-base font-bold text-amber-900">{formatCurrency(dashboard.stockSaleTotal)}</div>
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-bold text-slate-800">
              Pendientes por {groupBy === 'CATEGORY' ? 'Categoría' : 'Departamento'}
            </div>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setGroupBy('DEPARTMENT')}
                className={`rounded px-2.5 py-1 text-xs font-semibold ${
                  groupBy === 'DEPARTMENT' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                Departamento
              </button>
              <button
                type="button"
                onClick={() => setGroupBy('CATEGORY')}
                className={`rounded px-2.5 py-1 text-xs font-semibold ${
                  groupBy === 'CATEGORY' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                Categoría
              </button>
            </div>
          </div>

          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {activeProgressRows.map((g) => (
              <div
                key={g.label}
                className={`rounded-lg border p-2.5 text-xs ${
                  g.done ? 'border-emerald-200 bg-emerald-50/60' : 'border-rose-200 bg-rose-50/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800">
                    {g.done ? (
                      <CheckCircle2 size={15} className="flex-shrink-0 text-emerald-600" />
                    ) : (
                      <AlertTriangle size={15} className="flex-shrink-0 text-rose-600" />
                    )}
                    <span>{g.label}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 font-bold ${
                        g.done ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'
                      }`}
                    >
                      {g.pct}%
                    </span>
                    {!g.done && (
                      <button
                        type="button"
                        onClick={() => openPendingForGroup(groupBy, g.label)}
                        className="rounded border border-rose-300 bg-white px-2 py-0.5 font-semibold text-rose-700 hover:bg-rose-100"
                      >
                        Ver pendientes
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-white/80">
                  <div
                    className={`h-full ${g.done ? 'bg-emerald-500' : 'bg-rose-500'}`}
                    style={{ width: `${g.pct}%` }}
                  />
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-600">
                  <span>
                    {g.done
                      ? `Completo (${g.counted}/${g.total})`
                      : `Faltan ${g.pending} de ${g.total} (${g.counted} contados)`}
                  </span>
                  <span>
                    Costo: {formatCurrency(g.costValue)} · Venta: {formatCurrency(g.saleValue)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-bold text-slate-800">
            <History size={16} className="text-blue-600" />
            Historial de cierres ({batches.length})
          </div>
          {batches.length === 0 ? (
            <EmptyState
              title="Sin cierres aún"
              description="Pulsa Nuevo conteo de existencias en vivo para elegir sucursal y empezar."
              icon={<ScanLine size={36} />}
            />
          ) : (
            <div className="max-h-72 space-y-2 overflow-y-auto">
              {batches.map((b) => (
                <div
                  key={b.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-bold text-slate-800">{b.branchName}</div>
                    <div className="text-slate-500">
                      {b.closedAt} · {b.itemsCount} productos ajustados
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-rose-700">Pérdida: {formatCurrency(b.lossAmount)}</div>
                    <div className="text-emerald-700">Sobrante: {formatCurrency(b.surplusAmount)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {liveStockModal}

      {toast && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white shadow-lg">
          <CheckCircle2 size={18} />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
```[cite: 5, 8]

### Cambios aplicados
* Se reemplazó `fetchLiveBranchStock` por `startLiveAuditSession` y `closeLiveAuditSessions` para conservar el `sessionId` abierto de `authorize-inventory` y permitir liberar sesiones colgadas con el botón **Liberar sesión**[cite: 5, 8].
* Se centralizó `getTheoretical` usando primero `liveStockMap[id]` (del conteo en vivo) y luego `snapshotMap[id]?.expectedQty`, tanto al escanear como al cerrar y calcular el tablero[cite: 5, 8].
* Se muestra el prefijo de la sesión activa (`#...`) en la barra superior de **Modo Escaneo** para confirmar que sí está ligada a la sucursal[cite: 5, 8].

¿Al probar en **drisred.com** con **Nuevo conteo de existencias en vivo** ya te toma la `Teórica` correcta o te aparece algún mensaje en el banner rojo?
