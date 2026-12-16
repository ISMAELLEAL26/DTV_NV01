import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Barcode, PackageCheck, Plus, Printer, Scale, Trash2 } from 'lucide-react';
import Button from './Button';
import { getProductCode } from '../lib/labelPrint';
import type { Product } from '../lib/types';

export type GranelSaleMode = 'GRANEL' | 'PZ';

export interface GranelLabelJob {
  id: string;
  product: Product | null;
  code: string;
  productName: string;
  salePrice: number;
  mode: GranelSaleMode;
  weightValue: number;
  weightUnit: 'g' | 'kg';
  piecesCount: number;
  labelsToPrint: number;
}

export interface ParsedGranelQrData {
  isValidQr: boolean;
  mode: GranelSaleMode;
  code: string;
  grams: number;
  kg: number;
  pieces: number;
  salePrice: number;
  productName: string;
  raw: string;
}

interface GranelLabelsTabProps {
  products?: Product[];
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

export function buildGranelQrPayload(params: {
  mode: GranelSaleMode;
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

export function parseGranelQrPayload(scannedText: string): ParsedGranelQrData {
  const raw = String(scannedText ?? '').trim();
  const map: Record<string, string> = {};
  for (const part of raw.split('|')) {
    const idx = part.indexOf(':');
    if (idx > 0) {
      map[part.slice(0, idx).trim().toUpperCase()] = part.slice(idx + 1).trim();
    }
  }
  const isValidQr = raw.startsWith('DTVQR|') || raw.startsWith('GRANEL|');
  const mode: GranelSaleMode = map.TIPO === 'PZ' ? 'PZ' : 'GRANEL';
  const grams = Math.max(0, Number(map.GR) || 0);
  const kg = map.KG !== undefined ? Math.max(0, Number(map.KG) || 0) : Number((grams / 1000).toFixed(4));
  const pieces = Math.max(1, Math.round(Number(map.PZ) || 1));
  const salePrice = Math.max(0, Number(map.PRECIO) || 0);
  return {
    isValidQr,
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

function getJobGrams(job: GranelLabelJob): number {
  const raw = Math.max(0, Number(job.weightValue) || 0);
  if (job.mode === 'PZ') return Math.round(raw);
  return job.weightUnit === 'kg' ? Math.round(raw * 1000) : Math.round(raw);
}

function formatJobMeasure(job: GranelLabelJob): string {
  const grams = getJobGrams(job);
  if (job.mode === 'PZ') {
    return grams > 0 ? `${job.piecesCount} PZ · ${grams} g` : `${job.piecesCount} PZ`;
  }
  return grams >= 1000
    ? `${(grams / 1000).toFixed(grams % 1000 === 0 ? 0 : 3)} KG (${grams} g)`
    : `${grams} g`;
}

export default function GranelLabelsTab({
  products = [],
  onPrintedSuccess,
}: GranelLabelsTabProps) {
  const scanInputRef = useRef<HTMLInputElement | null>(null);

  const [scanInput, setScanInput] = useState('');
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [customName, setCustomName] = useState('');
  const [mode, setMode] = useState<GranelSaleMode>('GRANEL');
  const [weightValue, setWeightValue] = useState('500');
  const [weightUnit, setWeightUnit] = useState<'g' | 'kg'>('g');
  const [piecesCount, setPiecesCount] = useState('1');
  const [labelsToPrint, setLabelsToPrint] = useState('1');

  const [rollWidthMm, setRollWidthMm] = useState('58');
  const [gapMm, setGapMm] = useState('3');
  const [jobs, setJobs] = useState<GranelLabelJob[]>([]);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [printing, setPrinting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedProductId && products.length > 0) {
      setSelectedProductId(String(products[0].id));
    }
  }, [products, selectedProductId]);

  const matchedProduct = useMemo(() => {
    const q = scanInput.trim().toLowerCase();
    if (q) {
      const found = products.find((p) => {
        const pCode = getProductCode(p).toLowerCase();
        const barcode = String((p as unknown as { barcode?: string }).barcode ?? '').toLowerCase();
        const sku = String((p as unknown as { sku?: string }).sku ?? '').toLowerCase();
        const name = String(p.name ?? '').toLowerCase();
        return pCode === q || barcode === q || sku === q || pCode.includes(q) || name.includes(q);
      });
      if (found) return found;
    }
    return products.find((p) => String(p.id) === String(selectedProductId)) ?? null;
  }, [products, scanInput, selectedProductId]);

  const totalLabels = useMemo(
    () => jobs.reduce((acc, item) => acc + Math.max(1, Math.min(999, Math.round(Number(item.labelsToPrint) || 1))), 0),
    [jobs],
  );

  useEffect(() => {
    if (jobs.length === 0) {
      setQrMap({});
      return;
    }
    let cancelled = false;
    void (async () => {
      const next: Record<string, string> = {};
      for (const item of jobs) {
        const payload = buildGranelQrPayload({
          mode: item.mode,
          code: item.code,
          name: item.productName,
          grams: getJobGrams(item),
          pieces: item.piecesCount,
          salePrice: item.salePrice,
        });
        try {
          next[item.id] = await QRCode.toDataURL(payload, {
            errorCorrectionLevel: 'H',
            margin: 1,
            width: 240,
            color: { dark: '#000000', light: '#ffffff' },
          });
        } catch {
          next[item.id] = '';
        }
      }
      if (!cancelled) setQrMap(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [jobs]);

  const handleScanChange = (val: string) => {
    setScanInput(val);
    const q = val.trim().toLowerCase();
    if (!q) return;
    const exact = products.find((p) => {
      const pCode = getProductCode(p).toLowerCase();
      const barcode = String((p as unknown as { barcode?: string }).barcode ?? '').toLowerCase();
      const sku = String((p as unknown as { sku?: string }).sku ?? '').toLowerCase();
      return pCode === q || barcode === q || sku === q;
    });
    if (exact) {
      setSelectedProductId(String(exact.id));
      setCustomName('');
    }
  };

  const handleAddJob = () => {
    setStatusMsg(null);
    const typedCode = scanInput.trim().toUpperCase();
    const resolvedCode = matchedProduct ? getProductCode(matchedProduct) : typedCode;
    const resolvedName = (
      customName.trim() ||
      matchedProduct?.name ||
      typedCode
    ).trim().toUpperCase();

    if (!resolvedCode && !resolvedName) {
      setStatusMsg('Escanea o escribe el código del producto.');
      return;
    }

    const parsedWeight = Math.max(0, Number(weightValue) || 0);
    const parsedPieces = Math.max(1, Math.min(999, Math.round(Number(piecesCount) || 1)));
    const parsedLabels = Math.max(1, Math.min(999, Math.round(Number(labelsToPrint) || 1)));

    if (mode === 'GRANEL' && parsedWeight <= 0) {
      setStatusMsg('Captura cuánto pesa el producto a granel.');
      return;
    }

    const newJob: GranelLabelJob = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      product: matchedProduct,
      code: resolvedCode || 'SIN-COD',
      productName: resolvedName,
      salePrice: Number(matchedProduct?.sale_price ?? 0),
      mode,
      weightValue: parsedWeight,
      weightUnit,
      piecesCount: parsedPieces,
      labelsToPrint: parsedLabels,
    };

    setJobs((prev) => [newJob, ...prev]);
    setScanInput('');
    setCustomName('');
    window.setTimeout(() => scanInputRef.current?.focus(), 40);
  };

  const handleRemoveJob = (id: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== id));
  };

  const handlePrintRoll = async () => {
    setStatusMsg(null);
    if (jobs.length === 0 || totalLabels === 0) {
      setStatusMsg('Agrega al menos un producto con peso/cantidad para imprimir.');
      return;
    }

    const rw = Math.max(44, Math.min(110, Number(rollWidthMm) || 58));
    const spaceMm = Math.max(0, Math.min(30, Number(gapMm) || 0));

    setPrinting(true);
    try {
      const qrById = new Map<string, string>();
      for (const item of jobs) {
        const payload = buildGranelQrPayload({
          mode: item.mode,
          code: item.code,
          name: item.productName,
          grams: getJobGrams(item),
          pieces: item.piecesCount,
          salePrice: item.salePrice,
        });
        const qrUrl = await QRCode.toDataURL(payload, {
          errorCorrectionLevel: 'H',
          margin: 1,
          width: 320,
          color: { dark: '#000000', light: '#ffffff' },
        });
        qrById.set(item.id, qrUrl);
      }

      const ticketCards: string[] = [];
      for (const item of jobs) {
        const qrSrc = qrById.get(item.id) ?? '';
        const measureText = formatJobMeasure(item);
        const count = Math.max(1, Math.min(999, Math.round(Number(item.labelsToPrint) || 1)));

        for (let i = 0; i < count; i++) {
          ticketCards.push(`
            <div class="granel-ticket" style="margin-bottom:${spaceMm}mm;">
              <div class="granel-head">
                <img src="${BIENESTAR_MARK_DATA_URL}" alt="Tienda Bienestar" class="granel-logo" />
                <div class="granel-brand">
                  <span class="granel-brand-top">Tienda</span>
                  <span class="granel-brand-main">Bienestar</span>
                </div>
              </div>
              <div class="granel-qr-wrap">
                ${qrSrc ? `<img src="${qrSrc}" alt="${escapeHtml(item.code)}" class="granel-qr" />` : ''}
              </div>
              <div class="granel-name">${escapeHtml(item.productName)}</div>
              <div class="granel-info">${escapeHtml(item.mode)} · ${escapeHtml(measureText)} · ${escapeHtml(item.code)}</div>
            </div>
          `);
        }
      }

      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas Granel en Rollo</title><style>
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
        .granel-ticket {
          width: 100%;
          border: 2.2px solid #000;
          padding: 2mm 1.8mm 2.2mm 1.8mm;
          background: #fff;
          text-align: center;
          display: block;
        }
        .granel-head {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 1.6mm;
          margin-bottom: 1.5mm;
        }
        .granel-logo {
          width: 10.5mm;
          height: 9.5mm;
          flex-shrink: 0;
          display: block;
          object-fit: contain;
        }
        .granel-brand {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          line-height: 0.95;
        }
        .granel-brand-top {
          font-family: Georgia, 'Times New Roman', serif;
          font-size: 7.5px;
          font-weight: 700;
          margin-bottom: 0.2mm;
        }
        .granel-brand-main {
          font-family: Georgia, 'Times New Roman', serif;
          font-size: 13px;
          font-weight: 800;
          letter-spacing: -0.3px;
        }
        .granel-qr-wrap {
          width: 100%;
          display: flex;
          justify-content: center;
          align-items: center;
          margin: 1mm 0 1.8mm 0;
        }
        .granel-qr {
          width: 34mm;
          height: 34mm;
          max-width: 100%;
          display: block;
          image-rendering: pixelated;
          image-rendering: crisp-edges;
        }
        .granel-name {
          font-size: 10.5px;
          font-weight: 900;
          text-transform: uppercase;
          line-height: 1.12;
          word-break: break-word;
        }
        .granel-info {
          font-size: 7.5px;
          font-weight: 800;
          margin-top: 1mm;
          font-family: 'Courier New', Courier, monospace;
        }
        @media print { html, body { width: ${rw}mm; margin: 0; } }
      </style></head><body>${ticketCards.join('')}<script>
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
          win.addEventListener('load', () => URL.revokeObjectURL(url));
          window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        } else {
          URL.revokeObjectURL(url);
        }
      }

      if (onPrintedSuccess) {
        await onPrintedSuccess(totalLabels);
      }
      setJobs([]);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Error al imprimir etiquetas a granel.');
    } finally {
      setPrinting(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Barcode size={16} className="text-emerald-600" />
              Escanear o ingresar código, pesar / cantidad y cuántas etiquetas imprimir
            </h3>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-slate-600">
              Código o escaneo directo
              <input
                ref={scanInputRef}
                type="text"
                value={scanInput}
                onChange={(e) => handleScanChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddJob();
                  }
                }}
                placeholder="Escanea o escribe código..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-600">
              Catálogo (opcional si ya escribiste código)
              <select
                value={matchedProduct ? String(matchedProduct.id) : selectedProductId}
                onChange={(e) => setSelectedProductId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600"
              >
                {products.length === 0 ? (
                  <option value="">Código manual</option>
                ) : (
                  products.map((p) => (
                    <option key={String(p.id)} value={String(p.id)}>
                      {p.name} ({getProductCode(p)})
                    </option>
                  ))
                )}
              </select>
            </label>
          </div>

          <label className="block text-xs font-semibold text-slate-600">
            Nombre en la etiqueta (si es código nuevo o quieres cambiarlo)
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder={matchedProduct ? matchedProduct.name.toUpperCase() : 'EJ. AZUCAR A GRANEL'}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold uppercase text-slate-900 outline-none focus:border-emerald-600"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-4">
            <label className="block text-xs font-semibold text-slate-600">
              Tipo
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as GranelSaleMode)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-900"
              >
                <option value="GRANEL">A Granel (Peso)</option>
                <option value="PZ">Por Pieza (PZ)</option>
              </select>
            </label>

            {mode === 'GRANEL' ? (
              <>
                <label className="block text-xs font-semibold text-slate-600">
                  Peso
                  <input
                    type="number"
                    min="0"
                    step={weightUnit === 'kg' ? '0.05' : '10'}
                    value={weightValue}
                    onChange={(e) => setWeightValue(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-bold text-slate-900"
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-600">
                  Unidad
                  <select
                    value={weightUnit}
                    onChange={(e) => setWeightUnit(e.target.value as 'g' | 'kg')}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-900"
                  >
                    <option value="g">Gramos (g)</option>
                    <option value="kg">Kilogramos (kg)</option>
                  </select>
                </label>
              </>
            ) : (
              <>
                <label className="block text-xs font-semibold text-slate-600">
                  Piezas (PZ)
                  <input
                    type="number"
                    min="1"
                    max="999"
                    step="1"
                    value={piecesCount}
                    onChange={(e) => setPiecesCount(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-bold text-slate-900"
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-600">
                  Peso ref. (g)
                  <input
                    type="number"
                    min="0"
                    step="10"
                    value={weightValue}
                    onChange={(e) => setWeightValue(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-bold text-slate-900"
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
                value={labelsToPrint}
                onChange={(e) => setLabelsToPrint(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-bold text-slate-900"
              />
            </label>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-slate-500">
              Presiona <b>Enter</b> en el código para agregar directo sin elegir lote.
            </span>
            <Button type="button" onClick={handleAddJob}>
              <Plus size={14} /> Agregar etiqueta
            </Button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700">
              {mode === 'GRANEL' ? <Scale size={14} className="text-emerald-600" /> : <PackageCheck size={14} className="text-emerald-600" />}
              Etiquetas listas para rollo ({totalLabels} en total)
            </span>
          </div>

          {jobs.length === 0 ? (
            <p className="py-5 text-center text-xs text-slate-400">
              Aún no agregas productos. Escribe un código y pon el peso o piezas.
            </p>
          ) : (
            <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
              {jobs.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-extrabold uppercase text-slate-900">
                      {item.productName}{' '}
                      <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                        {item.mode}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-600">
                      COD: {item.code} · {formatJobMeasure(item)} · ×{item.labelsToPrint}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveJob(item.id)}
                    className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    title="Eliminar"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 pt-1">
            <label className="block text-xs font-semibold text-slate-600">
              Ancho del rollo (mm)
              <input
                type="number"
                min="44"
                max="110"
                step="1"
                value={rollWidthMm}
                onChange={(e) => setRollWidthMm(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-600">
              Espacio entre tickets (mm)
              <input
                type="number"
                min="0"
                max="30"
                step="1"
                value={gapMm}
                onChange={(e) => setGapMm(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900"
              />
            </label>
          </div>

          {statusMsg && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
              {statusMsg}
            </div>
          )}

          <div className="flex justify-end pt-1">
            <Button onClick={() => void handlePrintRoll()} disabled={printing || totalLabels === 0}>
              <Printer size={15} />
              {printing ? 'Imprimiendo...' : `Imprimir en rollo (${totalLabels})`}
            </Button>
          </div>
        </div>
      </div>

      <div className="flex flex-col rounded-xl border border-slate-200 bg-slate-100 p-4">
        <div className="mb-3 flex items-center justify-between text-xs font-bold uppercase tracking-wide text-slate-600">
          <span>Vista previa ticket rollo ({totalLabels} etiq.)</span>
          <span>{rollWidthMm} mm</span>
        </div>

        <div className="max-h-[460px] flex-1 space-y-3 overflow-y-auto rounded-lg border border-dashed border-slate-300 bg-slate-200/70 p-3">
          {jobs.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500">
              Aquí verás la etiqueta con el QR del código y el peso/pieza.
            </div>
          ) : (
            jobs.map((item) => (
              <div
                key={item.id}
                style={{ marginBottom: `${Math.min(24, Math.max(4, Number(gapMm) * 2))}px` }}
                className="mx-auto w-[210px] border-2 border-black bg-white p-2.5 text-center text-black shadow-2xs"
              >
                <div className="mb-1.5 flex items-center justify-center gap-1.5">
                  <img src={BIENESTAR_MARK_DATA_URL} alt="Tienda Bienestar" className="h-7 w-7 object-contain" />
                  <div className="flex flex-col items-start leading-none">
                    <span className="font-serif text-[9px] font-bold">Tienda</span>
                    <span className="font-serif text-sm font-extrabold tracking-tight">Bienestar</span>
                  </div>
                </div>

                <div className="my-1.5 flex justify-center">
                  {qrMap[item.id] ? (
                    <img src={qrMap[item.id]} alt={item.code} className="h-32 w-32 object-contain" />
                  ) : (
                    <div className="flex h-32 w-32 items-center justify-center border border-slate-400 text-xs font-bold">
                      QR
                    </div>
                  )}
                </div>

                <div className="text-xs font-black uppercase tracking-tight">{item.productName}</div>
                <div className="mt-1 font-mono text-[10px] font-bold text-slate-700">
                  {item.mode} · {formatJobMeasure(item)} · ×{item.labelsToPrint}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
