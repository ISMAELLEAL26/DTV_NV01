import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Product } from '@/lib/types';
import { Card, Badge, EmptyState, SearchInput } from '@/components/ui';
import Button from '@/components/Button';
import BarcodeScanner from '@/components/BarcodeScanner';
import { matchesQuery } from '@/lib/search';
import { formatCurrency } from '@/lib/format';
import {
  ClipboardCheck,
  ScanLine,
  AlertTriangle,
  CheckCircle2,
  Save,
  RotateCcw,
  CheckSquare,
  Printer,
  History,
  ListFilter,
  X,
  PlusCircle,
  Camera,
} from 'lucide-react';

export interface AuditScanPayload {
  branchCode: string;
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
  lastZone?: string;
  batchClosed?: boolean;
}

interface AuditBatchRecord {
  id: string;
  zoneLabel: string;
  furnitureCode?: string;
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

type ViewFilter =
  | 'ALL'
  | 'PENDING_SCAN'
  | 'WITH_STOCK'
  | 'ZERO_STOCK'
  | 'DIFF'
  | 'MATCHED';

type GroupBy = 'DEPARTMENT' | 'CATEGORY';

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

export default function AuditModuleTab({
  products,
  branchCode,
  onCommitScanAndAdjust,
  onRequestAuthToken,
}: {
  products: Product[];
  branchCode: string;
  onCommitScanAndAdjust: (payload: AuditScanPayload) => Promise<{ requiresAuth?: boolean } | void>;
  onRequestAuthToken?: (reason: string) => void;
}) {
  const storageKey = `drisred_audit_v2_${branchCode}`;
  const batchesKey = `drisred_audit_batches_${branchCode}`;
  const furnitureMapKey = `drisred_audit_furniture_map_${branchCode}`;

  const [countName, setCountName] = useState('');
  const [activeFurnitureCode, setActiveFurnitureCode] = useState<string | undefined>(undefined);
  const [countWindowOpen, setCountWindowOpen] = useState(false);
  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [scanTarget, setScanTarget] = useState<'PRODUCT' | 'FURNITURE'>('PRODUCT');

  const [scanInput, setScanInput] = useState('');
  const [qtyStep, setQtyStep] = useState<number>(1);
  const [viewFilter, setViewFilter] = useState<ViewFilter>('ALL');
  const [groupBy, setGroupBy] = useState<GroupBy>('DEPARTMENT');
  const [activeGroupFilter, setActiveGroupFilter] = useState<{
    type: GroupBy;
    label: string;
  } | null>(null);
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [closingCount, setClosingCount] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [snapshotMap, setSnapshotMap] = useState<Record<string, AuditEntry>>({});
  const [batches, setBatches] = useState<AuditBatchRecord[]>([]);
  const [furnitureMap, setFurnitureMap] = useState<Record<string, string>>({});
  const [auditClosedAt, setAuditClosedAt] = useState<string | null>(null);

  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const tableCardRef = useRef<HTMLDivElement | null>(null);

  const initSnapshot = useCallback(() => {
    const next: Record<string, AuditEntry> = {};
    for (const p of products) {
      const expected = Number((p as { stock?: number }).stock ?? 0);
      next[p.id] = {
        product: p,
        expectedQty: Number.isFinite(expected) ? expected : 0,
        countedQty: 0,
        adjustedQty: 0,
        scanCount: 0,
        batchClosed: false,
      };
    }
    setSnapshotMap(next);
    setBatches([]);
    setAuditClosedAt(null);
    setActiveGroupFilter(null);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      localStorage.removeItem(batchesKey);
    } catch {
      // ignore storage quota errors
    }
    setStatusMessage(`Nueva auditoría iniciada (${products.length} productos) · ${branchCode}.`);
  }, [products, branchCode, storageKey, batchesKey]);

  useEffect(() => {
    if (products.length === 0) return;
    try {
      const saved = localStorage.getItem(storageKey);
      const savedBatches = localStorage.getItem(batchesKey);
      const savedFurniture = localStorage.getItem(furnitureMapKey);
      if (savedBatches) {
        setBatches(JSON.parse(savedBatches) as AuditBatchRecord[]);
      }
      if (savedFurniture) {
        setFurnitureMap(JSON.parse(savedFurniture) as Record<string, string>);
      }
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, AuditEntry>;
        if (parsed && Object.keys(parsed).length > 0) {
          setSnapshotMap(parsed);
          return;
        }
      }
    } catch {
      // fallback to fresh snapshot
    }
    initSnapshot();
  }, [products, storageKey, batchesKey, furnitureMapKey, initSnapshot]);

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

  useEffect(() => {
    try {
      localStorage.setItem(furnitureMapKey, JSON.stringify(furnitureMap));
    } catch {
      // ignore
    }
  }, [furnitureMap, furnitureMapKey]);

  const findProductByCode = useCallback(
    (code: string): Product | undefined => {
      const clean = code.trim().toLowerCase();
      if (!clean) return undefined;
      const normalized = clean.startsWith('dtvqr:') ? clean.split(':')[1] ?? clean : clean;
      return (
        products.find(
          (p) =>
            p.barcode?.toLowerCase() === clean ||
            p.barcode?.toLowerCase() === normalized ||
            p.barcode_2?.toLowerCase() === clean ||
            p.sku?.toLowerCase() === clean
        ) ??
        products.find((p) => p.name.toLowerCase().includes(clean))
      );
    },
    [products]
  );

  // Misma mecánica de escaneo manual: suma directo al conteo activo del mueble/conteo
  const applyManualScan = useCallback(
    (rawCode: string, source: 'MANUAL' | 'CAMERA' | 'DTVQR') => {
      const match = findProductByCode(rawCode);
      if (!match) {
        setStatusMessage(`No se encontró producto para "${rawCode.trim()}".`);
        return;
      }

      const current = snapshotMap[match.id] ?? {
        product: match,
        expectedQty: Number((match as { stock?: number }).stock ?? 0),
        countedQty: 0,
        adjustedQty: 0,
        scanCount: 0,
        batchClosed: false,
      };

      const delta = Number.isFinite(qtyStep) && qtyStep > 0 ? qtyStep : 1;
      const nextCounted = current.countedQty + delta;
      const activeName = countName.trim() || 'Conteo general';

      setSavingId(match.id);
      try {
        setSnapshotMap((prev) => ({
          ...prev,
          [match.id]: {
            ...current,
            countedQty: nextCounted,
            scanCount: current.scanCount + 1,
            lastZone: activeName,
            batchClosed: false,
          },
        }));
        setStatusMessage(
          `Contado (${source}): ${match.name} · Total: ${nextCounted} en "${activeName}".`
        );
      } finally {
        setSavingId(null);
        setScanInput('');
        manualInputRef.current?.focus();
      }
    },
    [countName, findProductByCode, qtyStep, snapshotMap]
  );

  const handleFurnitureCodeDetected = useCallback(
    (code: string) => {
      const clean = code.trim();
      if (!clean) return;
      const mappedName = furnitureMap[clean] ?? clean;
      setActiveFurnitureCode(clean);
      setCountName(mappedName);
      setStatusMessage(
        furnitureMap[clean]
          ? `Código de mueble reconocido: ${clean} → "${mappedName}".`
          : `Código de mueble capturado: ${clean}. Puedes confirmar o editar su nombre.`
      );
    },
    [furnitureMap]
  );

  const startNewCountWindow = useCallback(() => {
    const finalName = countName.trim() || `Mueble ${batches.length + 1}`;
    setCountName(finalName);
    if (activeFurnitureCode) {
      setFurnitureMap((prev) => ({ ...prev, [activeFurnitureCode]: finalName }));
    }
    setSetupModalOpen(false);
    setCountWindowOpen(true);
    setScanInput('');
    setStatusMessage(`Conteo "${finalName}" abierto en ventana independiente.`);
    window.setTimeout(() => manualInputRef.current?.focus(), 80);
  }, [activeFurnitureCode, batches.length, countName]);

  const closeAndAdjustCount = useCallback(async () => {
    const activeName = countName.trim() || 'Conteo general';
    const openItems = Object.values(snapshotMap).filter(
      (e) => e.scanCount > 0 && !e.batchClosed && (e.lastZone ?? activeName) === activeName
    );

    if (openItems.length === 0) {
      setCountWindowOpen(false);
      setStatusMessage(`No había productos abiertos por ajustar en "${activeName}".`);
      return;
    }

    setClosingCount(true);
    let lossAmount = 0;
    let surplusAmount = 0;
    let totalDelta = 0;

    try {
      for (const item of openItems) {
        const delta = item.countedQty - item.adjustedQty;
        const cost = getCostPrice(item.product);
        const diffVsExpected = item.countedQty - item.expectedQty;
        if (diffVsExpected < 0) lossAmount += Math.abs(diffVsExpected) * cost;
        if (diffVsExpected > 0) surplusAmount += diffVsExpected * cost;
        totalDelta += delta;

        if (delta !== 0) {
          const res = await onCommitScanAndAdjust({
            branchCode,
            zoneLabel: activeName,
            product: item.product,
            qtyDelta: delta,
            newCountedQty: item.countedQty,
            expectedQty: item.expectedQty,
            source: 'MANUAL',
          });
          if (res?.requiresAuth) {
            onRequestAuthToken?.(`Ajuste en conteo ${activeName}: ${item.product.name}`);
          }
        }
      }

      setSnapshotMap((prev) => {
        const next = { ...prev };
        for (const item of openItems) {
          const cur = next[item.id];
          if (cur) {
            next[item.id] = {
              ...cur,
              adjustedQty: cur.countedQty,
              batchClosed: true,
            };
          }
        }
        return next;
      });

      const record: AuditBatchRecord = {
        id: `${Date.now()}`,
        zoneLabel: activeName,
        furnitureCode: activeFurnitureCode,
        closedAt: new Date().toLocaleString('es-MX'),
        itemsCount: openItems.length,
        totalDelta,
        lossAmount,
        surplusAmount,
      };
      setBatches((prev) => [record, ...prev]);
      setCountWindowOpen(false);
      setCountName('');
      setActiveFurnitureCode(undefined);
      setStatusMessage(
        `Conteo "${activeName}" cerrado y ajustado (${openItems.length} productos).`
      );
    } finally {
      setClosingCount(false);
    }
  }, [
    activeFurnitureCode,
    branchCode,
    countName,
    onCommitScanAndAdjust,
    onRequestAuthToken,
    snapshotMap,
  ]);

  const closeFullAudit = useCallback(async () => {
    const hasOpen = Object.values(snapshotMap).some((e) => e.scanCount > 0 && !e.batchClosed);
    if (hasOpen) {
      await closeAndAdjustCount();
    }
    setAuditClosedAt(new Date().toLocaleString('es-MX'));
    setStatusMessage('Auditoría cerrada. El resumen general y el reporte PDF están listos.');
  }, [closeAndAdjustCount, snapshotMap]);

  const entries = useMemo(() => Object.values(snapshotMap), [snapshotMap]);

  const activeCountEntries = useMemo(() => {
    const activeName = countName.trim() || 'Conteo general';
    return entries.filter((e) => e.scanCount > 0 && (e.lastZone ?? activeName) === activeName);
  }, [countName, entries]);

  const dashboard = useMemo(() => {
    let pendingCount = 0;
    let withStock = 0;
    let zeroStock = 0;
    let diffs = 0;
    let matched = 0;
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
        const qtyForValue = e.scanCount > 0 ? e.countedQty : e.expectedQty;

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

        const diff = e.countedQty - e.expectedQty;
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
      const qtyForValue = e.scanCount > 0 ? e.countedQty : e.expectedQty;

      stockCostTotal += qtyForValue * cost;
      stockSaleTotal += qtyForValue * sale;

      if (e.expectedQty > 0) withStock++;
      if (e.expectedQty === 0) zeroStock++;
      if (e.scanCount === 0) pendingCount++;

      const diff = e.countedQty - e.expectedQty;
      if (e.scanCount > 0) {
        if (diff === 0) matched++;
        else {
          diffs++;
          if (diff < 0) lossTotal += Math.abs(diff) * cost;
          else surplusTotal += diff * cost;
        }
      }
    }

    return {
      total: entries.length,
      pendingCount,
      withStock,
      zeroStock,
      diffs,
      matched,
      lossTotal,
      surplusTotal,
      stockCostTotal,
      stockSaleTotal,
      departmentRows: buildMap(getDepartmentLabel),
      categoryRows: buildMap(getCategoryLabel),
    };
  }, [entries]);

  const activeProgressRows =
    groupBy === 'CATEGORY' ? dashboard.categoryRows : dashboard.departmentRows;

  const openPendingForGroup = useCallback((type: GroupBy, label: string) => {
    setGroupBy(type);
    setActiveGroupFilter({ type, label });
    setViewFilter('PENDING_SCAN');
    setShowGroupModal(false);
    setStatusMessage(
      `Mostrando pendientes de ${type === 'CATEGORY' ? 'categoría' : 'departamento'}: "${label}".`
    );
    window.setTimeout(() => {
      tableCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  }, []);

  const filteredEntries = useMemo(() => {
    const q = scanInput.trim().toLowerCase();
    return entries
      .filter((e) => {
        if (activeGroupFilter) {
          const label =
            activeGroupFilter.type === 'CATEGORY'
              ? getCategoryLabel(e.product)
              : getDepartmentLabel(e.product);
          if (label !== activeGroupFilter.label) return false;
        }
        const diff = e.countedQty - e.expectedQty;
        if (viewFilter === 'PENDING_SCAN' && e.scanCount > 0) return false;
        if (viewFilter === 'WITH_STOCK' && e.expectedQty <= 0) return false;
        if (viewFilter === 'ZERO_STOCK' && e.expectedQty !== 0) return false;
        if (viewFilter === 'DIFF' && !(e.scanCount > 0 && diff !== 0)) return false;
        if (viewFilter === 'MATCHED' && !(e.scanCount > 0 && diff === 0)) return false;
        if (!q) return true;
        return matchesQuery(
          q,
          e.product.name,
          e.product.sku,
          e.product.barcode,
          e.product.barcode_2,
          getDepartmentLabel(e.product),
          getCategoryLabel(e.product)
        );
      })
      .slice(0, 150);
  }, [entries, scanInput, viewFilter, activeGroupFilter]);

  const printPdfReport = useCallback(() => {
    const rowsHtml = entries
      .filter((e) => e.scanCount > 0 || e.countedQty !== e.expectedQty)
      .slice(0, 400)
      .map((e) => {
        const diff = e.countedQty - e.expectedQty;
        const cost = getCostPrice(e.product);
        const amount = diff * cost;
        return `<tr>
          <td>${e.product.name}</td>
          <td>${getDepartmentLabel(e.product)}</td>
          <td>${e.lastZone ?? '—'}</td>
          <td style="text-align:right">${e.expectedQty}</td>
          <td style="text-align:right">${e.countedQty}</td>
          <td style="text-align:right">${diff > 0 ? `+${diff}` : diff}</td>
          <td style="text-align:right">${formatCurrency(amount)}</td>
        </tr>`;
      })
      .join('');

    const groupRows = activeProgressRows
      .slice(0, 30)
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

    const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Reporte General de Auditoría</title>
      <style>
        body { font-family: Arial, sans-serif; color: #0f172a; margin: 24px; }
        h1 { margin: 0 0 6px; font-size: 20px; }
        .meta { color: #475569; font-size: 12px; margin-bottom: 16px; }
        .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 18px; }
        .box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; }
        .box .k { font-size: 11px; color: #64748b; }
        .box .v { font-size: 16px; font-weight: 700; margin-top: 2px; }
        table { width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 18px; }
        th, td { border-bottom: 1px solid #e2e8f0; padding: 6px; text-align: left; }
        th { background: #f8fafc; }
      </style></head><body>
      <h1>Reporte General de Auditoría · ${branchCode}</h1>
      <div class="meta">Generado: ${new Date().toLocaleString('es-MX')} · Conteos cerrados: ${batches.length}${auditClosedAt ? ` · Cerrada: ${auditClosedAt}` : ''}</div>
      <div class="grid">
        <div class="box"><div class="k">Pérdida (faltante)</div><div class="v">${formatCurrency(dashboard.lossTotal)}</div></div>
        <div class="box"><div class="k">Sobrante (de más)</div><div class="v">${formatCurrency(dashboard.surplusTotal)}</div></div>
        <div class="box"><div class="k">Inventario sin ganancia (costo)</div><div class="v">${formatCurrency(dashboard.stockCostTotal)}</div></div>
        <div class="box"><div class="k">Inventario con ganancia (venta)</div><div class="v">${formatCurrency(dashboard.stockSaleTotal)}</div></div>
      </div>
      <h3>Avance y totales por ${groupBy === 'CATEGORY' ? 'Categoría' : 'Departamento'}</h3>
      <table><thead><tr><th>Grupo</th><th style="text-align:right">Avance</th><th style="text-align:right">Faltan</th><th style="text-align:right">Pérdida</th><th style="text-align:right">Sobrante</th><th style="text-align:right">Costo</th><th style="text-align:right">Venta</th></tr></thead><tbody>${groupRows}</tbody></table>
      <h3>Detalle de conteos</h3>
      <table><thead><tr><th>Producto</th><th>Depto.</th><th>Conteo</th><th style="text-align:right">Esperado</th><th style="text-align:right">Contado</th><th style="text-align:right">Dif.</th><th style="text-align:right">Monto</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      <script>setTimeout(() => window.print(), 250);</script>
    </body></html>`;

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (win) win.focus();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }, [activeProgressRows, auditClosedAt, batches.length, branchCode, dashboard, entries, groupBy]);

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
            <ClipboardCheck size={18} className="text-emerald-700" />
            Dashboard de Auditoría · {branchCode}
            {auditClosedAt && <Badge variant="success">Cerrada {auditClosedAt}</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => {
                setCountName('');
                setActiveFurnitureCode(undefined);
                setSetupModalOpen(true);
              }}
            >
              <PlusCircle size={15} /> Iniciar nuevo conteo
            </Button>
            <Button variant="secondary" onClick={() => setShowGroupModal((prev) => !prev)}>
              <ListFilter size={14} /> Pendientes por depto/cat
            </Button>
            <Button variant="secondary" onClick={printPdfReport}>
              <Printer size={14} /> Reporte PDF
            </Button>
            <Button variant="secondary" onClick={() => void closeFullAudit()}>
              Cerrar auditoría
            </Button>
            <Button variant="secondary" onClick={initSnapshot}>
              <RotateCcw size={14} /> Reiniciar sesión
            </Button>
          </div>
        </div>

        {activeGroupFilter && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <span>
              Filtro activo:{' '}
              <strong>{activeGroupFilter.type === 'CATEGORY' ? 'Categoría' : 'Departamento'}</strong> ·{' '}
              <strong>{activeGroupFilter.label}</strong> (
              {viewFilter === 'PENDING_SCAN' ? 'Solo pendientes' : viewFilter})
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveGroupFilter(null);
                setViewFilter('ALL');
              }}
              className="inline-flex items-center gap-1 font-semibold underline"
            >
              <X size={13} /> Quitar filtro
            </button>
          </div>
        )}

        {statusMessage && (
          <div className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            {statusMessage}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
          <button
            type="button"
            onClick={() => setViewFilter('PENDING_SCAN')}
            className={`rounded-lg border p-2.5 text-left ${viewFilter === 'PENDING_SCAN' ? 'border-amber-500 bg-amber-50' : 'border-slate-200 bg-white'}`}
          >
            <div className="text-[11px] text-slate-500">Pendientes</div>
            <div className="text-lg font-bold text-amber-700">{dashboard.pendingCount}</div>
          </button>
          <button
            type="button"
            onClick={() => setViewFilter('WITH_STOCK')}
            className={`rounded-lg border p-2.5 text-left ${viewFilter === 'WITH_STOCK' ? 'border-blue-500 bg-blue-50' : 'border-slate-200 bg-white'}`}
          >
            <div className="text-[11px] text-slate-500">Con existencia</div>
            <div className="text-lg font-bold text-blue-700">{dashboard.withStock}</div>
          </button>
          <button
            type="button"
            onClick={() => setViewFilter('ZERO_STOCK')}
            className={`rounded-lg border p-2.5 text-left ${viewFilter === 'ZERO_STOCK' ? 'border-slate-500 bg-slate-100' : 'border-slate-200 bg-white'}`}
          >
            <div className="text-[11px] text-slate-500">En cero</div>
            <div className="text-lg font-bold text-slate-700">{dashboard.zeroStock}</div>
          </button>
          <button
            type="button"
            onClick={() => setViewFilter('DIFF')}
            className={`rounded-lg border p-2.5 text-left ${viewFilter === 'DIFF' ? 'border-rose-500 bg-rose-50' : 'border-slate-200 bg-white'}`}
          >
            <div className="text-[11px] text-slate-500">Con diferencia</div>
            <div className="text-lg font-bold text-rose-700">{dashboard.diffs}</div>
          </button>
          <button
            type="button"
            onClick={() => setViewFilter('MATCHED')}
            className={`rounded-lg border p-2.5 text-left ${viewFilter === 'MATCHED' ? 'border-emerald-500 bg-emerald-50' : 'border-slate-200 bg-white'}`}
          >
            <div className="text-[11px] text-slate-500">Cuadrados</div>
            <div className="text-lg font-bold text-emerald-700">{dashboard.matched}</div>
          </button>
          <button
            type="button"
            onClick={() => setViewFilter('ALL')}
            className={`rounded-lg border p-2.5 text-left ${viewFilter === 'ALL' ? 'border-slate-800 bg-slate-100' : 'border-slate-200 bg-white'}`}
          >
            <div className="text-[11px] text-slate-500">Total catálogo</div>
            <div className="text-lg font-bold text-slate-900">{dashboard.total}</div>
          </button>
        </div>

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
        <Card className={`p-4 ${showGroupModal ? 'ring-2 ring-emerald-500' : ''}`}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-bold text-slate-800">
              Avance y pendientes por {groupBy === 'CATEGORY' ? 'Categoría' : 'Departamento'}
            </div>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setGroupBy('DEPARTMENT')}
                className={`rounded px-2.5 py-1 text-xs font-semibold ${groupBy === 'DEPARTMENT' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}
              >
                Departamento
              </button>
              <button
                type="button"
                onClick={() => setGroupBy('CATEGORY')}
                className={`rounded px-2.5 py-1 text-xs font-semibold ${groupBy === 'CATEGORY' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}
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
                  g.done
                    ? 'border-emerald-200 bg-emerald-50/60'
                    : 'border-rose-200 bg-rose-50/50'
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
                    className={`h-full transition-all ${g.done ? 'bg-emerald-500' : 'bg-rose-500'}`}
                    style={{ width: `${g.pct}%` }}
                  />
                </div>

                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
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
            Historial de conteos cerrados ({batches.length})
          </div>
          {batches.length === 0 ? (
            <p className="text-xs text-slate-500">Aún no has cerrado ningún conteo en esta auditoría.</p>
          ) : (
            <div className="max-h-72 space-y-2 overflow-y-auto">
              {batches.map((b) => (
                <div
                  key={b.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-bold text-slate-800">
                      {b.zoneLabel}
                      {b.furnitureCode ? ` · #${b.furnitureCode}` : ''}
                    </div>
                    <div className="text-slate-500">
                      {b.closedAt} · {b.itemsCount} productos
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

      <div ref={tableCardRef}>
        <Card className="overflow-hidden">
          {filteredEntries.length === 0 ? (
            <EmptyState
              title="Sin productos en este filtro"
              description="Cambia el filtro o inicia un nuevo conteo."
              icon={<CheckCircle2 size={44} />}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Producto</th>
                    <th className="px-4 py-3">Depto. / Categoría</th>
                    <th className="px-4 py-3">Esperado</th>
                    <th className="px-4 py-3">Contado</th>
                    <th className="px-4 py-3">Diferencia</th>
                    <th className="px-4 py-3">Conteo</th>
                    <th className="px-4 py-3">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredEntries.map((e) => {
                    const diff = e.countedQty - e.expectedQty;
                    const isPending = e.scanCount === 0;
                    return (
                      <tr key={e.product.id} className="hover:bg-slate-50/60">
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-800">{e.product.name}</div>
                          <div className="text-xs text-slate-400">
                            {e.product.barcode ?? e.product.sku ?? 'Sin código'}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {getDepartmentLabel(e.product)} · {getCategoryLabel(e.product)}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{e.expectedQty}</td>
                        <td className="px-4 py-3 font-semibold text-slate-800">{e.countedQty}</td>
                        <td className="px-4 py-3">
                          <span className={diff === 0 ? 'text-emerald-700' : 'font-semibold text-rose-700'}>
                            {diff > 0 ? `+${diff}` : diff}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500">{e.lastZone ?? '—'}</td>
                        <td className="px-4 py-3">
                          {isPending ? (
                            <Badge variant="warning">
                              <AlertTriangle size={12} className="mr-1 inline" /> Pendiente
                            </Badge>
                          ) : e.batchClosed ? (
                            <Badge variant="success">Ajustado</Badge>
                          ) : diff === 0 ? (
                            <Badge variant="success">Cuadrado</Badge>
                          ) : (
                            <Badge variant="danger">Por ajustar</Badge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {/* Modal 1: Nombrar conteo o escanear código del mueble */}
      {setupModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-base font-bold text-slate-900">Iniciar nuevo conteo</div>
              <button
                type="button"
                onClick={() => setSetupModalOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                Nombre del mueble o conteo (ej. Mueble 1)
              </label>
              <div className="flex gap-2">
                <input
                  value={countName}
                  onChange={(e) => setCountName(e.target.value)}
                  placeholder="Escribe el nombre o escanea el código del mueble..."
                  className="flex-1 rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
                  autoFocus
                />
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setScanTarget('FURNITURE');
                    setScannerOpen(true);
                  }}
                  title="Escanear código de mueble"
                >
                  <Camera size={18} />
                </Button>
              </div>
              {activeFurnitureCode && (
                <div className="text-xs text-emerald-700">
                  Código vinculado: <strong>{activeFurnitureCode}</strong> (se guardará para futuros conteos).
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setSetupModalOpen(false)}>
                Cancelar
              </Button>
              <Button type="button" onClick={startNewCountWindow}>
                Abrir ventana de conteo
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Ventana independiente de conteo (misma lógica de escaneo manual, optimizada para celular) */}
      {countWindowOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-slate-950/75 sm:p-4">
          <div className="flex h-full w-full flex-col bg-white sm:mx-auto sm:max-w-3xl sm:rounded-2xl sm:shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b bg-slate-900 px-4 py-3 text-white">
              <div>
                <div className="text-sm font-bold">
                  Conteo activo: {countName || 'Mueble 1'}
                </div>
                <div className="text-[11px] text-slate-300">
                  Escaneo manual · {activeCountEntries.length} productos en este conteo
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  onClick={() => void closeAndAdjustCount()}
                  disabled={closingCount}
                >
                  <CheckSquare size={15} />
                  {closingCount ? 'Ajustando...' : 'Cerrar y ajustar'}
                </Button>
                <button
                  type="button"
                  onClick={() => setCountWindowOpen(false)}
                  className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700"
                  title="Minimizar ventana"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="border-b bg-slate-50 p-3 space-y-2">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (scanInput.trim()) applyManualScan(scanInput, 'MANUAL');
                }}
                className="flex flex-col gap-2 sm:flex-row"
              >
                <SearchInput
                  ref={manualInputRef}
                  value={scanInput}
                  onChange={setScanInput}
                  placeholder="Escaneo manual: código de barras, SKU o nombre..."
                  className="flex-1"
                />
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={0.001}
                    step="any"
                    value={qtyStep}
                    onChange={(e) => setQtyStep(Number(e.target.value) || 1)}
                    className="w-24 rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    title="Cantidad a sumar"
                  />
                  <Button type="submit" disabled={savingId !== null}>
                    <Save size={16} /> Sumar
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setScanTarget('PRODUCT');
                      setScannerOpen(true);
                    }}
                  >
                    <ScanLine size={16} /> Cámara
                  </Button>
                </div>
              </form>
              {statusMessage && (
                <div className="rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800">
                  {statusMessage}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {activeCountEntries.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  Empieza a escanear o escribir en el campo de escaneo manual.
                </div>
              ) : (
                activeCountEntries.map((item) => (
                  <div
                    key={item.product.id}
                    className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-slate-900">
                        {item.product.name}
                      </div>
                      <div className="text-xs text-slate-500">
                        Esperado: {item.expectedQty} · Escaneos: {item.scanCount}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-base font-bold text-emerald-700">
                        {item.countedQty}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {item.batchClosed ? 'Ajustado' : 'Pendiente de cerrar'}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      <BarcodeScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetect={(code) => {
          setScannerOpen(false);
          if (scanTarget === 'FURNITURE') {
            handleFurnitureCodeDetected(code);
          } else {
            applyManualScan(code, 'CAMERA');
          }
        }}
        title={
          scanTarget === 'FURNITURE'
            ? 'Escanear código de mueble'
            : 'Escanear producto (conteo manual)'
        }
      />
    </div>
  );
}
