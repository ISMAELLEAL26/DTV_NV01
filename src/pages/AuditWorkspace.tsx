import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import type { Product, Location } from '@/lib/types';
import Button from '@/components/Button';
import Modal from '@/components/Modal';
import { Card, SearchInput } from '@/components/ui';
import BarcodeScanner from '@/components/BarcodeScanner';
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Keyboard,
  Layers,
  Package,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';

export interface AuditSessionLike {
  id: string;
  branch_id: string;
  status: string;
  started_at: string;
}

export interface AuditCountLike {
  product_id: string;
  theoretical: number;
  physical: number | null;
  difference: number | null;
  counted_at: string | null;
}

interface AuditWorkspaceProps {
  session: AuditSessionLike;
  branchId: string;
  branchName: string;
  products: Product[];
  locations: Location[];
  stockLocationByProduct: Map<string, string>;
  inventoryCounts: AuditCountLike[];
  counts: Record<string, string>;
  setCounts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  scanOrder: string[];
  setScanOrder: React.Dispatch<React.SetStateAction<string[]>>;
  elapsedFormatted: string;
  saving: boolean;
  onSavePhysical: (productId: string, rawValue?: string) => Promise<boolean>;
  onValidate: () => Promise<void>;
  onAuthorize: () => void;
  onExit: () => void;
  onRestart: () => Promise<void>;
  onToast: (msg: string) => void;
}

type AuditTab = 'pending_stock' | 'scanned' | 'discrepancies' | 'zero_stock';
type ScanMethod = 'camera' | 'reader';

const STORAGE_PREFIX = 'dtv_audit_v1_';

interface PersistedAuditState {
  furnitureLabel: string;
  selectedLocationId: string;
  scanMethod: ScanMethod | null;
  recountDoneIds: string[];
  updatedAt: string;
}

function ProductThumb({ product }: { product: Product }) {
  const [imgError, setImgError] = useState(false);
  const src =
    (product as Product & { image_url?: string | null; photo_url?: string | null }).image_url ??
    (product as Product & { photo_url?: string | null }).photo_url ??
    null;

  if (src && !imgError) {
    return (
      <img
        src={src}
        alt={product.name}
        onError={() => setImgError(true)}
        className="h-11 w-11 flex-shrink-0 rounded-xl border border-slate-200 bg-white object-cover"
      />
    );
  }
  return (
    <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-100 text-slate-400">
      <Package size={18} />
    </div>
  );
}

export default function AuditWorkspace({
  session,
  branchId,
  branchName,
  products,
  locations,
  stockLocationByProduct,
  inventoryCounts,
  counts,
  setCounts,
  scanOrder,
  setScanOrder,
  elapsedFormatted,
  saving,
  onSavePhysical,
  onValidate,
  onAuthorize,
  onExit,
  onRestart,
  onToast,
}: AuditWorkspaceProps) {
  const storageKey = `${STORAGE_PREFIX}${session.id}`;

  const [furnitureLabel, setFurnitureLabel] = useState('Mueble 1');
  const [selectedLocationId, setSelectedLocationId] = useState('');
  const [scanMethod, setScanMethod] = useState<ScanMethod | null>(null);
  const [activeTab, setActiveTab] = useState<AuditTab>('pending_stock');
  const [search, setSearch] = useState('');

  const [scanInput, setScanInput] = useState('');
  const [scannedProduct, setScannedProduct] = useState<Product | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  // Reconteo inteligente de discrepancias (se pide al final o bajo demanda)
  const [recountQueue, setRecountQueue] = useState<string[]>([]);
  const [recountDoneIds, setRecountDoneIds] = useState<string[]>([]);
  const [recountModalOpen, setRecountModalOpen] = useState(false);

  // Confirmación de cierre / guardado automático
  const [autoAdjustOnScan, setAutoAdjustOnScan] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [localSaving, setLocalSaving] = useState(false);

  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const qtyInputRef = useRef<HTMLInputElement | null>(null);

  // Restaurar estado local de mueble/método/reconteo
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as PersistedAuditState;
      if (parsed.furnitureLabel) setFurnitureLabel(parsed.furnitureLabel);
      if (parsed.selectedLocationId) setSelectedLocationId(parsed.selectedLocationId);
      if (parsed.scanMethod) setScanMethod(parsed.scanMethod);
      if (Array.isArray(parsed.recountDoneIds)) setRecountDoneIds(parsed.recountDoneIds);
    } catch {
      // ignore
    }
  }, [storageKey]);

  useEffect(() => {
    try {
      const payload: PersistedAuditState = {
        furnitureLabel,
        selectedLocationId,
        scanMethod,
        recountDoneIds,
        updatedAt: new Date().toISOString(),
      };
      window.localStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      // ignore
    }
  }, [storageKey, furnitureLabel, selectedLocationId, scanMethod, recountDoneIds]);

  const branchLocations = useMemo(
    () => locations.filter((l) => l.branch_id === branchId),
    [locations, branchId],
  );

  const countMap = useMemo(
    () => new Map(inventoryCounts.map((row) => [row.product_id, row])),
    [inventoryCounts],
  );

  const getTheoretical = useCallback(
    (productId: string) => Number(countMap.get(productId)?.theoretical ?? 0),
    [countMap],
  );

  const isCounted = useCallback(
    (productId: string) => {
      const raw = counts[productId];
      if (raw != null && raw.trim() !== '') return true;
      return countMap.get(productId)?.physical != null;
    },
    [counts, countMap],
  );

  const getPhysical = useCallback(
    (productId: string) => {
      const raw = counts[productId];
      if (raw != null && raw.trim() !== '') return Number(raw);
      return Number(countMap.get(productId)?.physical ?? 0);
    },
    [counts, countMap],
  );

  const scopedProducts = useMemo(() => {
    if (!selectedLocationId) return products;
    return products.filter((p) => stockLocationByProduct.get(p.id) === selectedLocationId);
  }, [products, selectedLocationId, stockLocationByProduct]);

  const stockProducts = useMemo(
    () => scopedProducts.filter((p) => getTheoretical(p.id) > 0),
    [scopedProducts, getTheoretical],
  );

  const zeroStockProducts = useMemo(
    () => scopedProducts.filter((p) => getTheoretical(p.id) <= 0),
    [scopedProducts, getTheoretical],
  );

  const pendingStockProducts = useMemo(
    () => stockProducts.filter((p) => !isCounted(p.id)),
    [stockProducts, isCounted],
  );

  const scannedProducts = useMemo(() => {
    const ids = new Set<string>();
    const result: Product[] = [];
    const byId = new Map(products.map((p) => [p.id, p]));
    for (const id of scanOrder) {
      if (!ids.has(id) && isCounted(id)) {
        const prod = byId.get(id);
        if (prod) {
          ids.add(id);
          result.push(prod);
        }
      }
    }
    for (const prod of products) {
      if (!ids.has(prod.id) && isCounted(prod.id)) {
        ids.add(prod.id);
        result.push(prod);
      }
    }
    return result;
  }, [products, scanOrder, isCounted]);

  const discrepancyProducts = useMemo(() => {
    return scannedProducts.filter((p) => getPhysical(p.id) - getTheoretical(p.id) !== 0);
  }, [scannedProducts, getPhysical, getTheoretical]);

  const metrics = useMemo(() => {
    const totalStock = stockProducts.length;
    const countedStock = stockProducts.filter((p) => isCounted(p.id)).length;
    const pendingStock = pendingStockProducts.length;
    const totalScanned = scannedProducts.length;
    const diffs = discrepancyProducts.length;
    const lossCost = discrepancyProducts.reduce((acc, p) => {
      const diff = getPhysical(p.id) - getTheoretical(p.id);
      const cost = Number(p.cost_price ?? 0);
      return diff < 0 ? acc + Math.abs(diff) * cost : acc;
    }, 0);
    const surplusCost = discrepancyProducts.reduce((acc, p) => {
      const diff = getPhysical(p.id) - getTheoretical(p.id);
      const cost = Number(p.cost_price ?? 0);
      return diff > 0 ? acc + diff * cost : acc;
    }, 0);
    const coveragePct = totalStock > 0 ? Math.min(100, Math.round((countedStock / totalStock) * 100)) : 100;

    return {
      totalStock,
      countedStock,
      pendingStock,
      totalScanned,
      diffs,
      lossCost,
      surplusCost,
      coveragePct,
    };
  }, [stockProducts, pendingStockProducts, scannedProducts, discrepancyProducts, isCounted, getPhysical, getTheoretical]);

  const tabList = useMemo(() => {
    let base: Product[] = [];
    if (activeTab === 'pending_stock') base = pendingStockProducts;
    else if (activeTab === 'scanned') base = scannedProducts;
    else if (activeTab === 'discrepancies') base = discrepancyProducts;
    else base = zeroStockProducts;

    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.barcode ?? '').toLowerCase().includes(q) ||
        (p.barcode_2 ?? '').toLowerCase().includes(q) ||
        (p.sku ?? '').toLowerCase().includes(q),
    );
  }, [activeTab, pendingStockProducts, scannedProducts, discrepancyProducts, zeroStockProducts, search]);

  const chooseMethod = (method: ScanMethod) => {
    setScanMethod(method);
    setScannedProduct(null);
    setScanInput('');
    setFeedback(null);
    if (method === 'camera') {
      setScannerOpen(true);
    } else {
      window.setTimeout(() => scanInputRef.current?.focus(), 70);
    }
  };

  const handleScanCode = useCallback(
    (codeArg?: string) => {
      const raw = (codeArg ?? scanInput).trim().toLowerCase();
      if (!raw) return;
      const found = products.find(
        (p) =>
          (p.barcode ?? '').toLowerCase() === raw ||
          (p.barcode_2 ?? '').toLowerCase() === raw ||
          (p.sku ?? '').toLowerCase() === raw,
      );
      if (!found) {
        setScannedProduct(null);
        setScanInput('');
        setFeedback({ type: 'err', text: `Código "${raw}" no encontrado en productos activos.` });
        if (scanMethod === 'camera') setScannerOpen(true);
        else window.setTimeout(() => scanInputRef.current?.focus(), 70);
        return;
      }

      setScannedProduct(found);
      setScanInput('');
      setFeedback(null);
      setScanOrder((prev) => [found.id, ...prev.filter((id) => id !== found.id)]);
      setCounts((prev) => {
        if (prev[found.id] != null && prev[found.id].trim() !== '') return prev;
        const existing = countMap.get(found.id)?.physical;
        return { ...prev, [found.id]: existing != null ? String(existing) : '' };
      });
      window.setTimeout(() => qtyInputRef.current?.focus(), 90);
    },
    [scanInput, products, scanMethod, setScanOrder, setCounts, countMap],
  );

  const handleSaveAndNext = async () => {
    if (!scannedProduct || localSaving || saving) return;
    const rawVal = (counts[scannedProduct.id] ?? '').trim();
    if (rawVal === '') {
      setFeedback({ type: 'warn', text: 'Escribe la existencia física antes de guardar.' });
      qtyInputRef.current?.focus();
      return;
    }
    const parsed = Number(rawVal);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setFeedback({ type: 'err', text: 'Cantidad inválida.' });
      qtyInputRef.current?.focus();
      return;
    }

    setLocalSaving(true);
    try {
      const ok = autoAdjustOnScan ? await onSavePhysical(scannedProduct.id, rawVal) : true;
      if (!ok) {
        setFeedback({ type: 'err', text: 'No se pudo sincronizar con el servidor; quedó respaldado localmente.' });
      } else {
        const diff = parsed - getTheoretical(scannedProduct.id);
        setLastSyncedAt(new Date().toLocaleTimeString('es-MX'));
        setFeedback({
          type: diff === 0 ? 'ok' : 'warn',
          text:
            diff === 0
              ? `${scannedProduct.name}: cuadrado (${parsed}).`
              : `${scannedProduct.name}: diferencia ${diff > 0 ? `+${diff}` : diff} (${furnitureLabel}).`,
        });
      }

      // Si estaba en cola de reconteo, marcarlo como recontado
      if (recountQueue.includes(scannedProduct.id)) {
        setRecountDoneIds((prev) => Array.from(new Set([...prev, scannedProduct.id])));
        setRecountQueue((prev) => prev.filter((id) => id !== scannedProduct.id));
      }

      setScannedProduct(null);
      setScanInput('');
      if (scanMethod === 'camera') setScannerOpen(true);
      else window.setTimeout(() => scanInputRef.current?.focus(), 70);
    } finally {
      setLocalSaving(false);
    }
  };

  const openEndAuditRecountFlow = () => {
    const remainingStock = pendingStockProducts.map((p) => p.id);
    const diffIds = discrepancyProducts
      .filter((p) => !recountDoneIds.includes(p.id))
      .map((p) => p.id);
    const queue = Array.from(new Set([...diffIds, ...remainingStock]));
    setRecountQueue(queue);
    setRecountModalOpen(true);
  };

  const startRecountProduct = (productId: string) => {
    const prod = products.find((p) => p.id === productId);
    if (!prod) return;
    setRecountModalOpen(false);
    setScannedProduct(prod);
    setCounts((prev) => ({ ...prev, [prod.id]: '' }));
    window.setTimeout(() => qtyInputRef.current?.focus(), 80);
  };

  const exportAuditCsv = () => {
    const headers = [
      'Estado',
      'Mueble',
      'Producto',
      'SKU',
      'Codigo',
      'Teorica',
      'Fisica',
      'Diferencia',
      'Costo',
      'ImpactoCosto',
    ];
    const rows = scopedProducts.map((p) => {
      const theo = getTheoretical(p.id);
      const counted = isCounted(p.id);
      const phys = counted ? getPhysical(p.id) : '';
      const diff = counted ? Number(phys) - theo : '';
      const impact = counted ? Number(diff) * Number(p.cost_price ?? 0) : '';
      const estado = !counted ? (theo > 0 ? 'PENDIENTE_STOCK' : 'SIN_STOCK') : Number(diff) === 0 ? 'CUADRADO' : 'DIFERENCIA';
      return [
        estado,
        furnitureLabel,
        p.name,
        p.sku ?? '',
        p.barcode ?? p.barcode_2 ?? '',
        theo,
        phys,
        diff,
        Number(p.cost_price ?? 0),
        impact,
      ];
    });
    const csv = [headers, ...rows]
      .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('
');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Auditoria_${branchName.replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('CSV de auditoría descargado');
  };

  const markRemainingZeroStockAsOk = async () => {
    if (!window.confirm(`¿Marcar ${zeroStockProducts.length} producto(s) con existencia 0 como auditados en 0?`)) return;
    setLocalSaving(true);
    try {
      let saved = 0;
      for (const p of zeroStockProducts) {
        if (isCounted(p.id)) continue;
        setCounts((prev) => ({ ...prev, [p.id]: '0' }));
        if (autoAdjustOnScan) {
          const ok = await onSavePhysical(p.id, '0');
          if (ok) saved += 1;
        }
      }
      onToast(`Sin stock auditados (${saved} sincronizados)`);
    } finally {
      setLocalSaving(false);
    }
  };

  return (
    <div className="device-page space-y-4 p-3 sm:p-6 pb-28">
      {/* Encabezado Dashboard de Auditoría */}
      <div className="rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50 via-white to-blue-50 p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-xs font-bold text-white">
                <ClipboardCheck size={13} /> Auditoría de Mercancía
              </span>
              <span className="font-mono text-sm font-bold text-slate-800">{elapsedFormatted}</span>
              {lastSyncedAt && (
                <span className="text-[11px] font-medium text-emerald-700">· Auto-ajuste ok ({lastSyncedAt})</span>
              )}
            </div>
            <h2 className="mt-1 text-lg font-bold text-slate-900">
              {branchName} · Cobertura de Stock: {metrics.coveragePct}%
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={() => chooseMethod(scanMethod ?? 'reader')}
              className="border-emerald-300 bg-white text-emerald-900 hover:bg-emerald-50"
            >
              <ScanLine size={15} /> Nuevo escaneo
            </Button>
            <Button variant="secondary" onClick={exportAuditCsv}>
              <Download size={15} /> Exportar CSV
            </Button>
            <Button variant="secondary" onClick={onExit}>
              Salir y pausar
            </Button>
            <Button
              variant="secondary"
              onClick={() => void onRestart()}
              disabled={saving || localSaving}
              className="border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
            >
              <RotateCcw size={15} /> Reiniciar
            </Button>
          </div>
        </div>

        {/* Barra de cobertura */}
        <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
          <div
            className="h-full rounded-full bg-emerald-600 transition-all duration-300"
            style={{ width: `${metrics.coveragePct}%` }}
          />
        </div>

        {/* Control por mueble / ubicación + auto-ajuste */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <label className="flex flex-col text-xs font-semibold text-slate-700">
            Mueble / pasillo actual
            <input
              type="text"
              value={furnitureLabel}
              onChange={(e) => setFurnitureLabel(e.target.value)}
              placeholder="Ej. Mueble 1, Anaquel A, Vitrinas..."
              className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-normal text-slate-900"
            />
          </label>
          <label className="flex flex-col text-xs font-semibold text-slate-700">
            Filtrar por ubicación registrada
            <select
              value={selectedLocationId}
              onChange={(e) => setSelectedLocationId(e.target.value)}
              className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-normal text-slate-900"
            >
              <option value="">Toda la sucursal</option>
              {branchLocations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 self-end">
            <input
              type="checkbox"
              checked={autoAdjustOnScan}
              onChange={(e) => setAutoAdjustOnScan(e.target.checked)}
              className="h-4 w-4 rounded accent-emerald-600"
            />
            Ajustar existencia en automático al guardar cada escaneo
          </label>
        </div>
      </div>

      {/* KPIs del Dashboard */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        <Card className="p-3">
          <div className="text-[11px] font-semibold uppercase text-slate-500">En stock (teórico &gt; 0)</div>
          <div className="mt-1 text-xl font-bold text-slate-900">{metrics.totalStock}</div>
        </Card>
        <Card className="border-amber-200 bg-amber-50/60 p-3">
          <div className="text-[11px] font-semibold uppercase text-amber-800">Faltan por escanear</div>
          <div className="mt-1 text-xl font-bold text-amber-900">{metrics.pendingStock}</div>
        </Card>
        <Card className="border-blue-200 bg-blue-50/60 p-3">
          <div className="text-[11px] font-semibold uppercase text-blue-800">Escaneados</div>
          <div className="mt-1 text-xl font-bold text-blue-900">{metrics.totalScanned}</div>
        </Card>
        <Card className="border-red-200 bg-red-50/60 p-3">
          <div className="text-[11px] font-semibold uppercase text-red-800">Pérdida (faltante)</div>
          <div className="mt-1 text-xl font-bold text-red-700">${metrics.lossCost.toFixed(2)}</div>
        </Card>
        <Card className="border-emerald-200 bg-emerald-50/60 p-3">
          <div className="text-[11px] font-semibold uppercase text-emerald-800">Sobrante (costo)</div>
          <div className="mt-1 text-xl font-bold text-emerald-700">${metrics.surplusCost.toFixed(2)}</div>
        </Card>
      </div>

      {/* Selector Cámara / Lector (igual a Escaneo manual) */}
      {!scanMethod ? (
        <Card className="p-4">
          <div className="text-sm font-bold text-slate-800">Elige cómo escanear el {furnitureLabel}</div>
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => chooseMethod('camera')}
              className="flex items-center justify-center gap-2 rounded-xl border-2 border-blue-200 bg-blue-50/70 px-4 py-3 text-sm font-bold text-blue-800 hover:border-blue-500"
            >
              <Camera size={18} /> Usar Cámara
            </button>
            <button
              type="button"
              onClick={() => chooseMethod('reader')}
              className="flex items-center justify-center gap-2 rounded-xl border-2 border-emerald-200 bg-emerald-50/70 px-4 py-3 text-sm font-bold text-emerald-800 hover:border-emerald-500"
            >
              <Keyboard size={18} /> Usar Lector
            </button>
          </div>
        </Card>
      ) : (
        <Card className="border-2 border-emerald-300 p-3 shadow-xs">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700">
              Método activo: <strong className="text-emerald-700">{scanMethod === 'camera' ? 'Cámara' : 'Lector'}</strong> · {furnitureLabel}
            </span>
            <button
              type="button"
              onClick={() => setScanMethod(null)}
              className="font-semibold text-blue-600 underline"
            >
              Cambiar método
            </button>
          </div>

          {!scannedProduct ? (
            <div className="flex items-center gap-2">
              <input
                ref={scanInputRef}
                type="text"
                inputMode="numeric"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleScanCode();
                  }
                }}
                placeholder="Escanea o escribe código de barras / SKU..."
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                disabled={saving || localSaving || session.status === 'closed'}
              />
              {scanMethod === 'camera' ? (
                <Button onClick={() => setScannerOpen(true)} disabled={saving || localSaving}>
                  <Camera size={16} /> Cámara
                </Button>
              ) : (
                <Button onClick={() => handleScanCode()} disabled={saving || localSaving}>
                  Buscar
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center gap-3">
                <ProductThumb product={scannedProduct} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold text-slate-900">{scannedProduct.name}</div>
                  <div className="text-xs text-slate-500">
                    Teórica: <strong>{getTheoretical(scannedProduct.id)}</strong> · Costo: ${Number(scannedProduct.cost_price ?? 0).toFixed(2)}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={qtyInputRef}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step={scannedProduct.bulk ? '0.001' : '1'}
                  value={counts[scannedProduct.id] ?? ''}
                  onChange={(e) => setCounts((prev) => ({ ...prev, [scannedProduct.id]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveAndNext();
                    }
                  }}
                  placeholder="Cantidad física"
                  className="h-10 w-28 rounded-lg border-2 border-slate-300 px-2.5 text-center text-base font-bold"
                />
                <Button
                  onClick={() => void handleSaveAndNext()}
                  disabled={saving || localSaving}
                  className="h-10 flex-1 bg-emerald-600 hover:bg-emerald-700"
                >
                  {localSaving ? 'Guardando...' : 'Guardar y ajustar'} <ArrowRight size={16} />
                </Button>
                <Button variant="secondary" onClick={() => setScannedProduct(null)} className="h-10">
                  Cancelar
                </Button>
              </div>
            </div>
          )}

          {feedback && (
            <div
              className={`mt-2.5 flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 text-emerald-800'
                  : feedback.type === 'warn'
                    ? 'bg-amber-50 text-amber-800'
                    : 'bg-red-50 text-red-800'
              }`}
            >
              {feedback.type === 'ok' ? <CheckCircle2 size={15} /> : feedback.type === 'warn' ? <AlertTriangle size={15} /> : <XCircle size={15} />}
              <span>{feedback.text}</span>
            </div>
          )}
        </Card>
      )}

      {/* Pestañas de control de auditoría */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('pending_stock')}
            className={`rounded-full border px-3 py-1 text-xs font-bold ${
              activeTab === 'pending_stock'
                ? 'border-amber-600 bg-amber-600 text-white'
                : 'border-slate-200 bg-white text-slate-700'
            }`}
          >
            Faltan en stock ({pendingStockProducts.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('scanned')}
            className={`rounded-full border px-3 py-1 text-xs font-bold ${
              activeTab === 'scanned'
                ? 'border-blue-600 bg-blue-600 text-white'
                : 'border-slate-200 bg-white text-slate-700'
            }`}
          >
            Escaneados ({scannedProducts.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('discrepancies')}
            className={`rounded-full border px-3 py-1 text-xs font-bold ${
              activeTab === 'discrepancies'
                ? 'border-red-600 bg-red-600 text-white'
                : 'border-slate-200 bg-white text-slate-700'
            }`}
          >
            Diferencias ({discrepancyProducts.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('zero_stock')}
            className={`rounded-full border px-3 py-1 text-xs font-bold ${
              activeTab === 'zero_stock'
                ? 'border-slate-800 bg-slate-800 text-white'
                : 'border-slate-200 bg-white text-slate-700'
            }`}
          >
            Stock 0 ({zeroStockProducts.length})
          </button>
        </div>

        {activeTab === 'zero_stock' && zeroStockProducts.length > 0 && (
          <Button variant="secondary" onClick={() => void markRemainingZeroStockAsOk()} disabled={localSaving}>
            <Layers size={14} /> Marcar stock 0 como auditados
          </Button>
        )}
      </div>

      <SearchInput value={search} onChange={setSearch} placeholder="Filtrar lista por nombre, SKU o código..." />

      {/* Lista de productos según pestaña */}
      <Card className="overflow-hidden">
        <div className="max-h-[48vh] overflow-y-auto divide-y divide-slate-100">
          {tabList.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              No hay productos en esta vista.
            </div>
          ) : (
            tabList.map((prod) => {
              const theo = getTheoretical(prod.id);
              const counted = isCounted(prod.id);
              const phys = counted ? getPhysical(prod.id) : null;
              const diff = phys != null ? phys - theo : null;
              return (
                <button
                  key={prod.id}
                  type="button"
                  onClick={() => {
                    setScannedProduct(prod);
                    window.setTimeout(() => qtyInputRef.current?.focus(), 70);
                  }}
                  className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-slate-50"
                >
                  <ProductThumb product={prod} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-slate-800">{prod.name}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {prod.barcode ?? prod.barcode_2 ?? prod.sku ?? 'Sin código'} · Teórica: {theo}
                    </div>
                  </div>
                  <div className="text-right text-xs">
                    <div className="font-bold text-slate-900">Física: {phys ?? '—'}</div>
                    <div
                      className={`font-semibold ${
                        diff == null
                          ? 'text-amber-600'
                          : diff < 0
                            ? 'text-red-600'
                            : diff > 0
                              ? 'text-emerald-600'
                              : 'text-slate-600'
                      }`}
                    >
                      {diff == null ? 'Pendiente' : diff > 0 ? `+${diff}` : diff}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </Card>

      {/* Barra inferior de cierre: Reconteo al final + Validar + Autorizar */}
      <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 px-3 py-2.5 backdrop-blur-xs">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-600">
            Faltan en stock: <strong className="text-amber-700">{metrics.pendingStock}</strong> · Diferencias:{' '}
            <strong className="text-red-700">{metrics.diffs}</strong>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={openEndAuditRecountFlow}>
              <Sparkles size={15} /> Reconteo final ({metrics.diffs + metrics.pendingStock})
            </Button>
            <Button variant="secondary" onClick={() => void onValidate()} disabled={saving || localSaving}>
              <CheckCircle2 size={15} /> Validar
            </Button>
            <Button onClick={onAuthorize} disabled={saving || localSaving} className="bg-emerald-600 hover:bg-emerald-700">
              <ShieldCheck size={15} /> Autorizar cierre
            </Button>
          </div>
        </div>
      </div>

      {/* Modal de reconteo inteligente al final */}
      <Modal
        open={recountModalOpen}
        onClose={() => setRecountModalOpen(false)}
        title="Reconteo inteligente al cerrar auditoría"
        size="md"
      >
        <div className="space-y-3 text-sm">
          <p className="text-slate-600">
            Para evitar errores de captura, te recomendamos recontar al final los productos con diferencia o pendientes en stock:
          </p>
          {recountQueue.length === 0 ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 font-semibold text-emerald-800">
              ¡Todo revisado! Ya puedes validar y autorizar el cierre.
            </div>
          ) : (
            <ul className="max-h-64 space-y-1.5 overflow-y-auto">
              {recountQueue.map((id) => {
                const prod = products.find((p) => p.id === id);
                if (!prod) return null;
                return (
                  <li key={id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
                    <div className="min-w-0 pr-2">
                      <div className="truncate font-semibold text-slate-800">{prod.name}</div>
                      <div className="text-xs text-slate-500">Teórica: {getTheoretical(id)}</div>
                    </div>
                    <Button onClick={() => startRecountProduct(id)} className="px-2.5 py-1 text-xs">
                      Recontar
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setRecountModalOpen(false)}>
              Cerrar
            </Button>
          </div>
        </div>
      </Modal>

      <BarcodeScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetect={(code) => {
          setScanInput(code);
          handleScanCode(code);
        }}
        title={`Auditar (${furnitureLabel})`}
      />
    </div>
  );
}
