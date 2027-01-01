import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Barcode, Plus, Printer, Scale, PackageCheck, Trash2, X } from 'lucide-react';
import Button from '@/components/Button';
import { getProductCode } from '@/lib/labelPrint';
import type { Product } from '@/lib/types';

export interface StripQueueItem {
  product: Product;
  quantity: number;
}

export type SaleKindMode = 'GRANEL' | 'PZ';

export interface BulkPieceLabelRow {
  id: string;
  product: Product;
  code: string;
  mode: SaleKindMode;
  weightValue: number;
  weightUnit: 'g' | 'kg';
  piecesCount: number;
  labelsToPrint: number;
}

export interface ParsedBulkPieceQr {
  isBulkPieceQr: boolean;
  mode: SaleKindMode;
  code: string;
  grams: number;
  kg: number;
  pieces: number;
  salePrice: number;
  productName: string;
  raw: string;
}

interface BulkPieceRollModalProps {
  open: boolean;
  onClose: () => void;
  queue: StripQueueItem[];
  products?: Product[];
  departmentNames?: Record<string, string>;
  onPrintedSuccess?: (totalCount: number) => Promise<void> | void;
}

const BIENESTAR_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 110 100" width="110" height="100">
  <circle cx="55" cy="50" r="42" fill="#000"/>
  <path d="M55 15 C64 26, 66 41, 58 56 C49 42, 47 27, 55 15 Z" fill="#fff"/>
  <path d="M25 31 C37 36, 43 47, 40 60 C28 54, 23 43, 25 31 Z" fill="#fff"/>
  <ellipse cx="35" cy="58" rx="10" ry="6" transform="rotate(18 35 58)" fill="#fff"/>
  <circle cx="71" cy="44" r="8" fill="#fff"/>
  <circle cx="80" cy="55" r="7" fill="#fff"/>
  <path d="M20 60 C41 58, 63 68, 86 80 C66 92, 37 90, 20 60 Z" fill="#fff"/>
</svg>`;

const BIENESTAR_MARK_DATA_URL = `data:image/svg+xml;utf8,${encodeURIComponent(BIENESTAR_MARK_SVG)}`;

function escapeHtml(value: string): string {
  return String(value ?? '').replace(/[&<>'"]/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
  }[ch] ?? ch));
}

export function buildBulkPieceQrPayload(params: {
  mode: SaleKindMode;
  code: string;
  name: string;
  grams: number;
  pieces: number;
  salePrice: number;
}): string {
  const cleanCode = String(params.code ?? '').trim();
  const cleanGrams = Math.max(0, Number(params.grams) || 0);
  const kg = Number((cleanGrams / 1000).toFixed(4));
  const cleanPieces = Math.max(1, Math.round(Number(params.pieces) || 1));
  const cleanName = String(params.name ?? '').trim().toUpperCase().replace(/\|/g, '/');
  const price = Number(params.salePrice) || 0;
  return `DTVQR|TIPO:${params.mode}|COD:${cleanCode}|GR:${cleanGrams}|KG:${kg}|PZ:${cleanPieces}|PRECIO:${price}|PROD:${cleanName}`;
}

export function parseScannedBulkPieceQr(scannedText: string): ParsedBulkPieceQr {
  const raw = String(scannedText ?? '').trim();
  const parts = raw.split('|');
  const map: Record<string, string> = {};
  for (const part of parts) {
    const idx = part.indexOf(':');
    if (idx > 0) {
      const k = part.slice(0, idx).trim().toUpperCase();
      const v = part.slice(idx + 1).trim();
      map[k] = v;
    }
  }
  const isBulkPieceQr = raw.startsWith('DTVQR|') || raw.startsWith('GRANEL|');
  const mode: SaleKindMode = map.TIPO === 'PZ' ? 'PZ' : 'GRANEL';
  const grams = Math.max(0, Number(map.GR) || 0);
  const kg = map.KG !== undefined ? Math.max(0, Number(map.KG) || 0) : Number((grams / 1000).toFixed(4));
  const pieces = Math.max(1, Math.round(Number(map.PZ) || 1));
  const salePrice = Math.max(0, Number(map.PRECIO) || 0);
  return {
    isBulkPieceQr,
    mode,
    code: map.COD ?? raw,
    grams,
    kg,
    pieces,
    salePrice,
    productName: map.PROD ?? '',
    raw,
  };
}

function detectDefaultMode(product: Product): SaleKindMode {
  const unitText = `${product.unit ?? ''} ${product.name ?? ''}`.toUpperCase();
  if (/\b(PZ|PZA|PIEZA|PIEZAS|UNIDAD|UNIDADES)\b/.test(unitText) && !/\b(GRANEL|KG|KILO|GR|GRAMO)\b/.test(unitText)) {
    return 'PZ';
  }
  return 'GRANEL';
}

function getRowGrams(row: BulkPieceLabelRow): number {
  if (row.mode === 'PZ') {
    return Math.max(0, Number(row.weightValue) || 0);
  }
  const raw = Math.max(0, Number(row.weightValue) || 0);
  return row.weightUnit === 'kg' ? Math.round(raw * 1000) : Math.round(raw);
}

const MAX_PREVIEW_CARDS_PER_ROW = 12;

export default function BulkPieceRollModal({
  open,
  onClose,
  queue,
  products = [],
  onPrintedSuccess,
}: BulkPieceRollModalProps) {
  const codeInputRef = useRef<HTMLInputElement | null>(null);

  const [codeQuery, setCodeQuery] = useState('');
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [entryMode, setEntryMode] = useState<SaleKindMode>('GRANEL');
  const [weightInput, setWeightInput] = useState('500');
  const [weightUnit, setWeightUnit] = useState<'g' | 'kg'>('g');
  const [piecesInput, setPiecesInput] = useState('1');
  const [labelsCountInput, setLabelsCountInput] = useState('1');

  const [rollWidthMm, setRollWidthMm] = useState('58');
  const [cardGapMm, setCardGapMm] = useState('3');
  const [rows, setRows] = useState<BulkPieceLabelRow[]>([]);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [printing, setPrinting] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const catalog = useMemo(() => {
    const byId = new Map<string, Product>();
    for (const q of queue) {
      if (q.product?.id) byId.set(String(q.product.id), q.product);
    }
    for (const p of products) {
      if (p?.id) byId.set(String(p.id), p);
    }
    return Array.from(byId.values());
  }, [queue, products]);

  useEffect(() => {
    if (!open) return;
    setFeedbackMsg(null);

    const initialRows: BulkPieceLabelRow[] = queue.map((item, index) => {
      const mode = detectDefaultMode(item.product);
      const copies = Math.max(1, Math.min(999, Math.round(Number(item.quantity) || 1)));
      return {
        id: `${item.product.id}-${index}-${Date.now()}`,
        product: item.product,
        code: getProductCode(item.product),
        mode,
        weightValue: mode === 'GRANEL' ? 500 : 0,
        weightUnit: 'g',
        piecesCount: 1,
        labelsToPrint: copies,
      };
    });

    setRows(initialRows);

    const firstProd = initialRows[0]?.product ?? catalog[0];
    if (firstProd) {
      setSelectedProductId(String(firstProd.id));
      const firstMode = detectDefaultMode(firstProd);
      setEntryMode(firstMode);
      setWeightInput(firstMode === 'GRANEL' ? '500' : '0');
    } else {
      setSelectedProductId('');
    }
    setCodeQuery('');
    setLabelsCountInput('1');
    setPiecesInput('1');

    const timer = window.setTimeout(() => {
      codeInputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [open, queue, catalog]);

  const matchingProducts = useMemo(() => {
    const q = codeQuery.trim().toLowerCase();
    if (!q) return catalog.slice(0, 8);
    return catalog
      .filter((p) => {
        const pCode = getProductCode(p).toLowerCase();
        const barcode = String((p as unknown as { barcode?: string }).barcode ?? '').toLowerCase();
        const sku = String((p as unknown as { sku?: string }).sku ?? '').toLowerCase();
        const name = String(p.name ?? '').toLowerCase();
        return pCode.includes(q) || barcode.includes(q) || sku.includes(q) || name.includes(q);
      })
      .slice(0, 8);
  }, [catalog, codeQuery]);

  const activeProduct = useMemo(() => {
    if (!selectedProductId) return matchingProducts[0] ?? catalog[0] ?? null;
    return catalog.find((p) => String(p.id) === String(selectedProductId)) ?? matchingProducts[0] ?? null;
  }, [catalog, matchingProducts, selectedProductId]);

  const totalLabelsToPrint = useMemo(
    () => rows.reduce((sum, r) => sum + Math.max(1, Math.min(999, Math.round(Number(r.labelsToPrint) || 1))), 0),
    [rows],
  );

  useEffect(() => {
    if (!open || rows.length === 0) {
      setQrMap({});
      return;
    }
    let cancelled = false;
    void (async () => {
      const next: Record<string, string> = {};
      for (const row of rows) {
        const grams = getRowGrams(row);
        const payload = buildBulkPieceQrPayload({
          mode: row.mode,
          code: row.code,
          name: row.product.name,
          grams,
          pieces: row.piecesCount,
          salePrice: Number(row.product.sale_price ?? 0),
        });
        try {
          next[row.id] = await QRCode.toDataURL(payload, {
            errorCorrectionLevel: 'H',
            margin: 1,
            width: 240,
            color: { dark: '#000000', light: '#ffffff' },
          });
        } catch {
          next[row.id] = '';
        }
      }
      if (!cancelled) setQrMap(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, rows]);

  if (!open) return null;

  const handleCodeInputChange = (val: string) => {
    setCodeQuery(val);
    const trimmed = val.trim().toLowerCase();
    if (!trimmed) return;
    const exactMatch = catalog.find((p) => {
      const pCode = getProductCode(p).toLowerCase();
      const barcode = String((p as unknown as { barcode?: string }).barcode ?? '').toLowerCase();
      const sku = String((p as unknown as { sku?: string }).sku ?? '').toLowerCase();
      return pCode === trimmed || barcode === trimmed || sku === trimmed;
    });
    if (exactMatch) {
      setSelectedProductId(String(exactMatch.id));
      const m = detectDefaultMode(exactMatch);
      setEntryMode(m);
      if (m === 'GRANEL' && (!Number(weightInput) || Number(weightInput) <= 0)) {
        setWeightInput('500');
      }
    }
  };

  const handleAddEntryToList = () => {
    setFeedbackMsg(null);
    if (!activeProduct) {
      setFeedbackMsg('Escribe o selecciona un código de producto válido.');
      return;
    }

    const parsedWeight = Math.max(0, Number(weightInput) || 0);
    const parsedPieces = Math.max(1, Math.min(999, Math.round(Number(piecesInput) || 1)));
    const parsedLabels = Math.max(1, Math.min(999, Math.round(Number(labelsCountInput) || 1)));
    const code = codeQuery.trim() && matchingProducts.length === 0
      ? codeQuery.trim().toUpperCase()
      : getProductCode(activeProduct);

    if (entryMode === 'GRANEL' && parsedWeight <= 0) {
      setFeedbackMsg('Indica cuánto pesa el producto a granel (en gramos o kilos).');
      return;
    }

    const newRow: BulkPieceLabelRow = {
      id: `${activeProduct.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      product: activeProduct,
      code,
      mode: entryMode,
      weightValue: parsedWeight,
      weightUnit,
      piecesCount: parsedPieces,
      labelsToPrint: parsedLabels,
    };

    setRows((prev) => [newRow, ...prev]);
    setCodeQuery('');
    window.setTimeout(() => {
      codeInputRef.current?.focus();
    }, 50);
  };

  const handleCodeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddEntryToList();
    }
  };

  const handleRemoveRow = (id: string) => {
    setRows((prev) => prev.filter((r) => r.id !== id));
  };

  const updateRowLabelsCount = (id: string, val: string) => {
    const count = Math.max(1, Math.min(999, Math.round(Number(val) || 1)));
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, labelsToPrint: count } : r)));
  };

  const updateRowWeight = (id: string, val: string) => {
    const w = Math.max(0, Number(val) || 0);
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, weightValue: w } : r)));
  };

  const formatWeightSummary = (row: BulkPieceLabelRow): string => {
    const grams = getRowGrams(row);
    if (row.mode === 'PZ') {
      return grams > 0 ? `${row.piecesCount} PZ · ${grams} g` : `${row.piecesCount} PZ`;
    }
    return grams >= 1000
      ? `${(grams / 1000).toFixed(grams % 1000 === 0 ? 0 : 3)} KG (${grams} g)`
      : `${grams} g`;
  };

  const handlePrintRoll = async () => {
    setFeedbackMsg(null);
    if (rows.length === 0 || totalLabelsToPrint === 0) {
      setFeedbackMsg('Agrega al menos un producto y cuántas etiquetas vas a imprimir.');
      return;
    }

    const rw = Math.max(44, Math.min(110, Number(rollWidthMm) || 58));
    const gapMm = Math.max(0, Math.min(30, Number(cardGapMm) || 0));

    setPrinting(true);
    try {
      const qrByRowId = new Map<string, string>();
      for (const row of rows) {
        const grams = getRowGrams(row);
        const payload = buildBulkPieceQrPayload({
          mode: row.mode,
          code: row.code,
          name: row.product.name,
          grams,
          pieces: row.piecesCount,
          salePrice: Number(row.product.sale_price ?? 0),
        });
        const qrUrl = await QRCode.toDataURL(payload, {
          errorCorrectionLevel: 'H',
          margin: 1,
          width: 320,
          color: { dark: '#000000', light: '#ffffff' },
        });
        qrByRowId.set(row.id, qrUrl);
      }

      const cardsHtml: string[] = [];
      for (const row of rows) {
        const qrSrc = qrByRowId.get(row.id) ?? '';
        const titleText = String(row.product.name ?? '').trim().toUpperCase();
        const detailLine = formatWeightSummary(row);
        const copies = Math.max(1, Math.min(999, Math.round(Number(row.labelsToPrint) || 1)));

        for (let i = 0; i < copies; i++) {
          cardsHtml.push(`
            <div class="roll-ticket-card" style="margin-bottom:${gapMm}mm;">
              <div class="roll-header">
                <img src="${BIENESTAR_MARK_DATA_URL}" alt="Tienda Bienestar" class="roll-logo" />
                <div class="roll-brand">
                  <span class="roll-brand-sub">Tienda</span>
                  <span class="roll-brand-title">Bienestar</span>
                </div>
              </div>
              <div class="roll-qr-box">
                ${qrSrc ? `<img src="${qrSrc}" alt="${escapeHtml(row.code)}" class="roll-qr-img" />` : ''}
              </div>
              <div class="roll-prod-name">${escapeHtml(titleText)}</div>
              <div class="roll-meta-line">${escapeHtml(row.mode)} · ${escapeHtml(detailLine)} · ${escapeHtml(row.code)}</div>
            </div>
          `);
        }
      }

      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas en Rollo Granel y PZ</title><style>
        @page { size: ${rw}mm auto; margin: 0mm; }
        * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        html, body {
          width: ${rw}mm;
          margin: 0;
          padding: 0;
          background: #fff;
          color: #000;
          font-family: Arial, Helvetica, sans-serif;
        }
        body { padding: 1.5mm; }
        .roll-ticket-card {
          width: 100%;
          border: 2.2px solid #000;
          padding: 2mm 1.8mm 2.2mm 1.8mm;
          background: #fff;
          text-align: center;
          display: block;
        }
        .roll-header {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 1.6mm;
          margin-bottom: 1.5mm;
        }
        .roll-logo {
          width: 10.5mm;
          height: 9.5mm;
          flex-shrink: 0;
          display: block;
          object-fit: contain;
        }
        .roll-brand {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          line-height: 0.95;
        }
        .roll-brand-sub {
          font-family: Georgia, 'Times New Roman', serif;
          font-size: 7.5px;
          font-weight: 700;
          margin-bottom: 0.2mm;
        }
        .roll-brand-title {
          font-family: Georgia, 'Times New Roman', serif;
          font-size: 13px;
          font-weight: 800;
          letter-spacing: -0.3px;
        }
        .roll-qr-box {
          width: 100%;
          display: flex;
          justify-content: center;
          align-items: center;
          margin: 1mm 0 1.8mm 0;
        }
        .roll-qr-img {
          width: 34mm;
          height: 34mm;
          max-width: 100%;
          display: block;
          image-rendering: pixelated;
          image-rendering: crisp-edges;
        }
        .roll-prod-name {
          font-size: 10.5px;
          font-weight: 900;
          text-transform: uppercase;
          line-height: 1.12;
          word-break: break-word;
        }
        .roll-meta-line {
          font-size: 7.5px;
          font-weight: 800;
          margin-top: 1mm;
          font-family: 'Courier New', Courier, monospace;
        }
        @media print { html, body { width: ${rw}mm; margin: 0; } }
      </style></head><body>${cardsHtml.join('')}<script>
        (function () {
          function goPrint() { try { window.focus(); window.print(); } catch (e) {} }
          if (document.readyState === 'complete') { setTimeout(goPrint, 200); }
          else { window.addEventListener('load', function () { setTimeout(goPrint, 200); }); }
        })();
      <\/script></body></html>`;

      const electronAPI = (window as unknown as {
        electronAPI?: { printTicket?: (html: string, options?: { printerName?: string }) => Promise<void> };
      }).electronAPI;

      if (electronAPI?.printTicket) {
        let savedTicketPrinter = '';
        try {
          savedTicketPrinter = window.localStorage.getItem('pos_printer_name') ?? '';
        } catch {
          savedTicketPrinter = '';
        }
        await electronAPI.printTicket(html, savedTicketPrinter ? { printerName: savedTicketPrinter } : undefined);
      } else {
        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const win = window.open(url, '_blank', 'noopener,noreferrer,width=420,height=720');
        if (win) {
          win.focus();
        }
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      }

      if (onPrintedSuccess) {
        await onPrintedSuccess(totalLabelsToPrint);
      }
      onClose();
    } catch (err) {
      setFeedbackMsg(err instanceof Error ? err.message : 'No se pudieron imprimir las etiquetas en rollo.');
    } finally {
      setPrinting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-[1px]">
      <div className="flex max-h-[93vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Submódulo de Etiquetas en Rollo — Granel y Por Pieza (PZ)
            </h2>
            <p className="text-xs text-slate-500">
              Ingresa el código, captura cuánto pesa o cuántas piezas son, define cuántas etiquetas imprimir e imprime como ticket en rollo con QR.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            title="Cerrar"
          >
            <X size={18} />
          </button>
        </div>

        <div className="grid flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-[1.2fr_0.8fr]">
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700">
                  <Barcode size={14} className="text-emerald-600" />
                  1. Código o producto, peso/pieza y cantidad de etiquetas
                </span>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-slate-600">
                  Ingresar o escanear código / nombre
                  <input
                    ref={codeInputRef}
                    type="text"
                    value={codeQuery}
                    onChange={(e) => handleCodeInputChange(e.target.value)}
                    onKeyDown={handleCodeKeyDown}
                    placeholder="Ej. 7501001 o AZUCAR..."
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600"
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-600">
                  Producto seleccionado
                  <select
                    value={activeProduct ? String(activeProduct.id) : ''}
                    onChange={(e) => {
                      setSelectedProductId(e.target.value);
                      const found = catalog.find((p) => String(p.id) === e.target.value);
                      if (found) {
                        const m = detectDefaultMode(found);
                        setEntryMode(m);
                        if (m === 'GRANEL' && (!Number(weightInput) || Number(weightInput) <= 0)) {
                          setWeightInput('500');
                        }
                      }
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600"
                  >
                    {catalog.map((p) => (
                      <option key={String(p.id)} value={String(p.id)}>
                        {p.name} ({getProductCode(p)})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-4">
                <label className="block text-xs font-semibold text-slate-600">
                  Tipo de venta
                  <select
                    value={entryMode}
                    onChange={(e) => setEntryMode(e.target.value as SaleKindMode)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-900 outline-none focus:border-emerald-600"
                  >
                    <option value="GRANEL">A Granel (Peso)</option>
                    <option value="PZ">Por Pieza (PZ)</option>
                  </select>
                </label>

                {entryMode === 'GRANEL' ? (
                  <>
                    <label className="block text-xs font-semibold text-slate-600">
                      Cuánto pesa
                      <input
                        type="number"
                        min="0"
                        step={weightUnit === 'kg' ? '0.05' : '10'}
                        value={weightInput}
                        onChange={(e) => setWeightInput(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-900 outline-none focus:border-emerald-600"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-slate-600">
                      Unidad de peso
                      <select
                        value={weightUnit}
                        onChange={(e) => setWeightUnit(e.target.value as 'g' | 'kg')}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-900 outline-none focus:border-emerald-600"
                      >
                        <option value="g">Gramos (g)</option>
                        <option value="kg">Kilogramos (kg)</option>
                      </select>
                    </label>
                  </>
                ) : (
                  <>
                    <label className="block text-xs font-semibold text-slate-600">
                      Cantidad (PZ)
                      <input
                        type="number"
                        min="1"
                        max="999"
                        step="1"
                        value={piecesInput}
                        onChange={(e) => setPiecesInput(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-900 outline-none focus:border-emerald-600"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-slate-600">
                      Peso ref. (g) opc.
                      <input
                        type="number"
                        min="0"
                        step="10"
                        value={weightInput}
                        onChange={(e) => setWeightInput(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-900 outline-none focus:border-emerald-600"
                      />
                    </label>
                  </>
                )}

                <label className="block text-xs font-semibold text-slate-600">
                  Etiquetas a imprimir
                  <input
                    type="number"
                    min="1"
                    max="999"
                    step="1"
                    value={labelsCountInput}
                    onChange={(e) => setLabelsCountInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-900 outline-none focus:border-emerald-600"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-[11px] text-slate-500">
                  Tip: escribe/escanea el código y presiona <b>Enter</b> para agregar a la tanda de impresión.
                </span>
                <Button type="button" onClick={handleAddEntryToList}>
                  <Plus size={14} /> Agregar a lista
                </Button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700">
                  {entryMode === 'GRANEL' ? <Scale size={14} className="text-emerald-600" /> : <PackageCheck size={14} className="text-emerald-600" />}
                  2. Lista para rollo ({rows.length} {rows.length === 1 ? 'producto' : 'productos'} · {totalLabelsToPrint} etiquetas)
                </span>
              </div>

              {rows.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-400">
                  Agrega un producto arriba para generar su etiqueta en rollo con QR.
                </p>
              ) : (
                <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                  {rows.map((row) => (
                    <div
                      key={row.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-extrabold uppercase text-slate-900">
                          {row.product.name}{' '}
                          <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                            {row.mode}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-600">
                          COD: {row.code} · {formatWeightSummary(row)}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {row.mode === 'GRANEL' && (
                          <label className="flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                            Peso ({row.weightUnit}):
                            <input
                              type="number"
                              min="0"
                              step={row.weightUnit === 'kg' ? '0.05' : '10'}
                              value={row.weightValue}
                              onChange={(e) => updateRowWeight(row.id, e.target.value)}
                              className="w-16 rounded border border-slate-300 bg-white px-1.5 py-1 text-right font-bold text-slate-800"
                            />
                          </label>
                        )}

                        <label className="flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                          Etiq.:
                          <input
                            type="number"
                            min="1"
                            max="999"
                            step="1"
                            value={row.labelsToPrint}
                            onChange={(e) => updateRowLabelsCount(row.id, e.target.value)}
                            className="w-14 rounded border border-slate-300 bg-white px-1.5 py-1 text-right font-bold text-slate-800"
                          />
                        </label>

                        <button
                          type="button"
                          onClick={() => handleRemoveRow(row.id)}
                          className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          title="Quitar"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <label className="block text-xs font-semibold text-slate-600">
                Ancho del rollo (mm)
                <input
                  type="number"
                  min="44"
                  max="110"
                  step="1"
                  value={rollWidthMm}
                  onChange={(e) => setRollWidthMm(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                />
              </label>

              <label className="block text-xs font-semibold text-slate-600">
                Espacio entre tickets (mm)
                <input
                  type="number"
                  min="0"
                  max="30"
                  step="1"
                  value={cardGapMm}
                  onChange={(e) => setCardGapMm(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                />
              </label>
            </div>

            {feedbackMsg && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                {feedbackMsg}
              </div>
            )}
          </div>

          <div className="flex flex-col rounded-xl border border-slate-200 bg-slate-100 p-4">
            <div className="mb-3 flex items-center justify-between text-xs font-bold uppercase tracking-wide text-slate-600">
              <span>Vista previa en rollo ({totalLabelsToPrint} etiq.)</span>
              <span>{rollWidthMm} mm</span>
            </div>

            <div className="max-h-[450px] flex-1 space-y-3 overflow-y-auto rounded-lg border border-dashed border-slate-300 bg-slate-200/70 p-3">
              {rows.length === 0 ? (
                <div className="py-16 text-center text-xs text-slate-500">
                  Sin etiquetas en la vista previa.
                </div>
              ) : (
                rows.flatMap((row) => {
                  const copies = Math.max(1, Math.min(999, Math.round(Number(row.labelsToPrint) || 1)));
                  const previewCount = Math.min(copies, MAX_PREVIEW_CARDS_PER_ROW);
                  const hiddenCount = copies - previewCount;

                  const cards = Array.from({ length: previewCount }, (_, i) => (
                    <div
                      key={`${row.id}-preview-${i}`}
                      style={{ marginBottom: `${Math.min(24, Math.max(4, Number(cardGapMm) * 2))}px` }}
                      className="mx-auto w-[210px] border-2 border-black bg-white p-2.5 text-center text-black shadow-xs"
                    >
                      <div className="mb-1.5 flex items-center justify-center gap-1.5">
                        <img src={BIENESTAR_MARK_DATA_URL} alt="Tienda Bienestar" className="h-7 w-7 object-contain" />
                        <div className="flex flex-col items-start leading-none">
                          <span className="font-serif text-[9px] font-bold">Tienda</span>
                          <span className="font-serif text-sm font-extrabold tracking-tight">Bienestar</span>
                        </div>
                      </div>

                      <div className="my-1.5 flex justify-center">
                        {qrMap[row.id] ? (
                          <img
                            src={qrMap[row.id]}
                            alt={row.code}
                            className="h-32 w-32 object-contain"
                          />
                        ) : (
                          <div className="flex h-32 w-32 items-center justify-center border border-slate-400 text-xs font-bold">
                            QR
                          </div>
                        )}
                      </div>

                      <div className="text-xs font-black uppercase tracking-tight">
                        {String(row.product.name ?? '').trim().toUpperCase()}
                      </div>

                      <div className="mt-1 font-mono text-[10px] font-bold text-slate-700">
                        {row.mode} · {formatWeightSummary(row)} · {i + 1}/{copies}
                      </div>
                    </div>
                  ));

                  if (hiddenCount > 0) {
                    cards.push(
                      <div
                        key={`${row.id}-more`}
                        className="mx-auto w-[210px] rounded border border-slate-400 bg-white/80 py-1.5 text-center font-mono text-[10px] font-bold text-slate-700"
                      >
                        +{hiddenCount} más de {row.code} al imprimir
                      </div>,
                    );
                  }

                  return cards;
                })
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <Button variant="secondary" onClick={onClose} disabled={printing}>
            Cancelar
          </Button>
          <Button onClick={() => void handlePrintRoll()} disabled={printing || totalLabelsToPrint === 0}>
            <Printer size={15} />
            {printing ? 'Imprimiendo...' : `Imprimir en rollo (${totalLabelsToPrint})`}
          </Button>
        </div>
      </div>
    </div>
  );
}
