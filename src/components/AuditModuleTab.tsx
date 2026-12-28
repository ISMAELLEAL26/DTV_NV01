import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Product } from '@/lib/types';
import { Card, Badge, EmptyState, SearchInput } from '@/components/ui';
import Button from '@/components/Button';
import BarcodeScanner from '@/components/BarcodeScanner';
import { matchesQuery } from '@/lib/search';
import {
  ClipboardCheck,
  ScanLine,
  AlertTriangle,
  CheckCircle2,
  Layers,
  Save,
  RotateCcw,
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
}

type ViewFilter = 'ALL' | 'PENDING_SCAN' | 'DIFF' | 'MATCHED';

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
  const storageKey = `drisred_audit_${branchCode}`;
  const [zoneLabel, setZoneLabel] = useState('Mueble 1');
  const [scanInput, setScanInput] = useState('');
  const [qtyStep, setQtyStep] = useState<number>(1);
  const [viewFilter, setViewFilter] = useState<ViewFilter>('PENDING_SCAN');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [snapshotMap, setSnapshotMap] = useState<Record<string, AuditEntry>>({});

  const inputRef = useRef<HTMLInputElement | null>(null);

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
      };
    }
    setSnapshotMap(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Ignorar errores de cuota del navegador
    }
    setStatusMessage(`Foto de stock cargada (${products.length} productos) para ${branchCode}.`);
  }, [products, branchCode, storageKey]);

  useEffect(() => {
    if (products.length === 0) return;
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, AuditEntry>;
        if (parsed && Object.keys(parsed).length > 0) {
          setSnapshotMap(parsed);
          return;
        }
      }
    } catch {
      // Si el JSON está corrupto, inicializar desde cero
    }
    initSnapshot();
  }, [products, storageKey, initSnapshot]);

  useEffect(() => {
    if (Object.keys(snapshotMap).length === 0) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(snapshotMap));
    } catch {
      // Ignorar errores de cuota
    }
  }, [snapshotMap, storageKey]);

  const findProductByCode = useCallback(
    (code: string): Product | undefined => {
      const clean = code.trim().toLowerCase();
      if (!clean) return undefined;
      const normalized = clean.startsWith('dtvqr:') ? clean.split(':')[1] ?? clean : clean;
      return products.find(
        (p) =>
          p.barcode?.toLowerCase() === clean ||
          p.barcode?.toLowerCase() === normalized ||
          p.barcode_2?.toLowerCase() === clean ||
          p.sku?.toLowerCase() === clean ||
          p.name.toLowerCase() === clean
      );
    },
    [products]
  );

  const applyScan = useCallback(
    async (rawCode: string, source: 'MANUAL' | 'CAMERA' | 'DTVQR') => {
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
      };

      const delta = Number.isFinite(qtyStep) && qtyStep > 0 ? qtyStep : 1;
      const nextCounted = current.countedQty + delta;

      setSavingId(match.id);
      setStatusMessage(null);

      try {
        const res = await onCommitScanAndAdjust({
          branchCode,
          zoneLabel: zoneLabel.trim() || 'General',
          product: match,
          qtyDelta: delta,
          newCountedQty: nextCounted,
          expectedQty: current.expectedQty,
          source,
        });

        setSnapshotMap((prev) => ({
          ...prev,
          [match.id]: {
            ...current,
            countedQty: nextCounted,
            adjustedQty: nextCounted,
            scanCount: current.scanCount + 1,
            lastZone: zoneLabel.trim() || 'General',
          },
        }));

        if (res?.requiresAuth) {
          onRequestAuthToken?.(`Diferencia detectada en ${match.name} (${zoneLabel})`);
          setStatusMessage(`Escaneado ${match.name} (+${delta}). Requiere token de autorización.`);
        } else {
          setStatusMessage(`Guardado y ajustado: ${match.name} (+${delta} en ${zoneLabel}).`);
        }
      } finally {
        setSavingId(null);
        setScanInput('');
        inputRef.current?.focus();
      }
    },
    [branchCode, findProductByCode, onCommitScanAndAdjust, onRequestAuthToken, qtyStep, snapshotMap, zoneLabel]
  );

  const entries = useMemo(() => Object.values(snapshotMap), [snapshotMap]);

  const stats = useMemo(() => {
    let pendingScan = 0;
    let scanned = 0;
    let diffs = 0;
    for (const e of entries) {
      if (e.scanCount === 0 && e.expectedQty > 0) pendingScan++;
      if (e.scanCount > 0) scanned++;
      if (e.countedQty !== e.expectedQty) diffs++;
    }
    return { pendingScan, scanned, diffs, total: entries.length };
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const q = scanInput.trim().toLowerCase();
    return entries
      .filter((e) => {
        if (viewFilter === 'PENDING_SCAN' && !(e.scanCount === 0 && e.expectedQty > 0)) return false;
        if (viewFilter === 'DIFF' && e.countedQty === e.expectedQty) return false;
        if (viewFilter === 'MATCHED' && e.countedQty !== e.expectedQty) return false;
        if (!q) return true;
        return matchesQuery(q, e.product.name, e.product.sku, e.product.barcode, e.product.barcode_2);
      })
      .slice(0, 120);
  }, [entries, scanInput, viewFilter]);

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
            <ClipboardCheck size={18} className="text-emerald-700" />
            Auditoría de mercancía · {branchCode}
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <Layers size={14} /> Mueble/Zona:
              <input
                value={zoneLabel}
                onChange={(e) => setZoneLabel(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1 text-xs"
              />
            </label>
            <Button variant="secondary" onClick={initSnapshot}>
              <RotateCcw size={14} /> Reiniciar foto de stock
            </Button>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (scanInput.trim()) void applyScan(scanInput, 'MANUAL');
          }}
          className="flex flex-col gap-2 sm:flex-row"
        >
          <SearchInput
            ref={inputRef}
            value={scanInput}
            onChange={setScanInput}
            placeholder="Escanea pistola/código o busca producto y presiona Enter..."
            className="flex-1"
          />
          <input
            type="number"
            min={0.001}
            step="any"
            value={qtyStep}
            onChange={(e) => setQtyStep(Number(e.target.value) || 1)}
            className="w-24 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            title="Cantidad por escaneo (o peso DTVQR)"
          />
          <Button type="submit" disabled={savingId !== null}>
            <Save size={16} /> Guardar y ajustar
          </Button>
          <Button type="button" variant="secondary" onClick={() => setScannerOpen(true)}>
            <ScanLine size={16} /> Cámara
          </Button>
        </form>

        {statusMessage && (
          <div className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            {statusMessage}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <button
            type="button"
            onClick={() => setViewFilter('PENDING_SCAN')}
            className={`rounded-lg border p-2.5 text-left ${
              viewFilter === 'PENDING_SCAN' ? 'border-amber-500 bg-amber-50' : 'border-slate-200 bg-white'
            }`}
          >
            <div className="text-xs text-slate-500">Faltan por escanear</div>
            <div className="text-lg font-bold text-amber-700">{stats.pendingScan}</div>
          </button>
          <button
            type="button"
            onClick={() => setViewFilter('DIFF')}
            className={`rounded-lg border p-2.5 text-left ${
              viewFilter === 'DIFF' ? 'border-rose-500 bg-rose-50' : 'border-slate-200 bg-white'
            }`}
          >
            <div className="text-xs text-slate-500">Con diferencia</div>
            <div className="text-lg font-bold text-rose-700">{stats.diffs}</div>
          </button>
          <button
            type="button"
            onClick={() => setViewFilter('MATCHED')}
            className={`rounded-lg border p-2.5 text-left ${
              viewFilter === 'MATCHED' ? 'border-emerald-500 bg-emerald-50' : 'border-slate-200 bg-white'
            }`}
          >
            <div className="text-xs text-slate-500">Cuadrados</div>
            <div className="text-lg font-bold text-emerald-700">{stats.scanned}</div>
          </button>
          <button
            type="button"
            onClick={() => setViewFilter('ALL')}
            className={`rounded-lg border p-2.5 text-left ${
              viewFilter === 'ALL' ? 'border-slate-700 bg-slate-100' : 'border-slate-200 bg-white'
            }`}
          >
            <div className="text-xs text-slate-500">Total catálogo</div>
            <div className="text-lg font-bold text-slate-800">{stats.total}</div>
          </button>
        </div>
      </Card>

      <Card className="overflow-hidden">
        {filteredEntries.length === 0 ? (
          <EmptyState
            title="Sin productos en este filtro"
            description="Cambia el filtro o escanea un código para registrar conteos."
            icon={<CheckCircle2 size={44} />}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Producto</th>
                  <th className="px-4 py-3">Stock esperado</th>
                  <th className="px-4 py-3">Contado</th>
                  <th className="px-4 py-3">Diferencia</th>
                  <th className="px-4 py-3">Mueble</th>
                  <th className="px-4 py-3">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredEntries.map((e) => {
                  const diff = e.countedQty - e.expectedQty;
                  const isPending = e.scanCount === 0 && e.expectedQty > 0;
                  return (
                    <tr key={e.product.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-800">{e.product.name}</div>
                        <div className="text-xs text-slate-400">{e.product.barcode ?? e.product.sku ?? 'Sin código'}</div>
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
                        ) : diff === 0 ? (
                          <Badge variant="success">Cuadrado</Badge>
                        ) : (
                          <Badge variant="danger">Ajustar</Badge>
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

      <BarcodeScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetect={(code) => {
          setScannerOpen(false);
          void applyScan(code, 'CAMERA');
        }}
        title="Escanear para Auditoría"
      />
    </div>
  );
}
