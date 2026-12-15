import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Printer, Scale, SlidersHorizontal, X } from 'lucide-react';
import Button from '@/components/Button';
import { getProductCode } from '@/lib/labelPrint';
import type { Product } from '@/lib/types';

export interface StripQueueItem {
  product: Product;
  quantity: number;
}

interface LabelStripRollModalProps {
  open: boolean;
  onClose: () => void;
  queue: StripQueueItem[];
  departmentNames: Record<string, string>;
  onPrintedSuccess?: (totalCount: number) => Promise<void> | void;
}

interface BulkPackageEntry {
  uid: string;
  product: Product;
  code: string;
  copies: number;
  gramsPerPack: number;
  unitMode: 'g' | 'kg';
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

export function buildBulkQrPayload(params: {
  code: string;
  name: string;
  grams: number;
  salePrice: number;
}): string {
  const cleanCode = String(params.code ?? '').trim();
  const cleanGrams = Math.max(0, Number(params.grams) || 0);
  const kg = Number((cleanGrams / 1000).toFixed(4));
  const cleanName = String(params.name ?? '').trim().toUpperCase();
  const price = Number(params.salePrice) || 0;
  return `GRANEL|COD:${cleanCode}|GR:${cleanGrams}|KG:${kg}|PRECIO:${price}|PROD:${cleanName}`;
}

function getDefaultGramsFromProduct(product: Product): number {
  const text = `${product.name ?? ''} ${product.description ?? ''} ${product.unit ?? ''}`.toUpperCase();
  const kgMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:KG|KILO|KILOGRAMO|KILOGRAMOS)\b/);
  if (kgMatch) {
    const val = parseFloat(kgMatch[1]);
    if (Number.isFinite(val) && val > 0) return Math.round(val * 1000);
  }
  const grMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:GR|GRS|GRAMO|GRAMOS|G)\b/);
  if (grMatch) {
    const val = parseFloat(grMatch[1]);
    if (Number.isFinite(val) && val > 0) return Math.round(val);
  }
  return 500;
}

export default function LabelStripRollModal({
  open,
  onClose,
  queue,
  onPrintedSuccess,
}: LabelStripRollModalProps) {
  const [rollWidthMm, setRollWidthMm] = useState('58');
  const [cardGapMm, setCardGapMm] = useState('3');
  const [showGramsSubtitle, setShowGramsSubtitle] = useState(false);
  const [entries, setEntries] = useState<BulkPackageEntry[]>([]);
  const [previewQrMap, setPreviewQrMap] = useState<Record<string, string>>({});
  const [printing, setPrinting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLocalError(null);
    setEntries(
      queue.map((item, idx) => ({
        uid: `${item.product.id}-${idx}`,
        product: item.product,
        code: getProductCode(item.product),
        copies: Math.max(1, Math.min(999, Math.round(Number(item.quantity) || 1))),
        gramsPerPack: getDefaultGramsFromProduct(item.product),
        unitMode: 'g',
      })),
    );
  }, [open, queue]);

  const totalLabelsCount = useMemo(
    () => entries.reduce((acc, row) => acc + Math.max(1, row.copies || 1), 0),
    [entries],
  );

  useEffect(() => {
    if (!open || entries.length === 0) {
      setPreviewQrMap({});
      return;
    }
    let cancelled = false;
    void (async () => {
      const nextMap: Record<string, string> = {};
      for (const row of entries) {
        const payload = buildBulkQrPayload({
          code: row.code,
          name: row.product.name,
          grams: row.gramsPerPack,
          salePrice: Number(row.product.sale_price ?? 0),
        });
        try {
          nextMap[row.uid] = await QRCode.toDataURL(payload, {
            errorCorrectionLevel: 'H',
            margin: 1,
            width: 240,
            color: { dark: '#000000', light: '#ffffff' },
          });
        } catch {
          nextMap[row.uid] = '';
        }
      }
      if (!cancelled) {
        setPreviewQrMap(nextMap);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, entries]);

  if (!open) return null;

  const updateEntryGrams = (uid: string, rawVal: string, unitMode: 'g' | 'kg') => {
    const parsed = parseFloat(rawVal);
    const grams = !Number.isFinite(parsed) || parsed < 0
      ? 0
      : unitMode === 'kg'
        ? Math.round(parsed * 1000)
        : Math.round(parsed);
    setEntries((prev) =>
      prev.map((row) => (row.uid === uid ? { ...row, gramsPerPack: Math.max(0, grams) } : row)),
    );
  };

  const updateEntryCopies = (uid: string, rawVal: string) => {
    const parsed = parseInt(rawVal || '1', 10);
    const copies = Math.max(1, Math.min(999, Number.isFinite(parsed) ? parsed : 1));
    setEntries((prev) => prev.map((row) => (row.uid === uid ? { ...row, copies } : row)));
  };

  const updateEntryUnitMode = (uid: string, unitMode: 'g' | 'kg') => {
    setEntries((prev) => prev.map((row) => (row.uid === uid ? { ...row, unitMode } : row)));
  };

  const handlePrintBulkTickets = async () => {
    setLocalError(null);
    if (entries.length === 0 || totalLabelsCount === 0) {
      setLocalError('No hay productos a granel en la cola para imprimir.');
      return;
    }

    const rw = Math.max(44, Math.min(110, Number(rollWidthMm) || 58));
    const gapMm = Math.max(0, Math.min(30, Number(cardGapMm) || 0));

    setPrinting(true);
    try {
      const qrByUid = new Map<string, string>();
      for (const row of entries) {
        const payload = buildBulkQrPayload({
          code: row.code,
          name: row.product.name,
          grams: row.gramsPerPack,
          salePrice: Number(row.product.sale_price ?? 0),
        });
        const qrUrl = await QRCode.toDataURL(payload, {
          errorCorrectionLevel: 'H',
          margin: 1,
          width: 320,
          color: { dark: '#000000', light: '#ffffff' },
        });
        qrByUid.set(row.uid, qrUrl);
      }

      const cardsHtml: string[] = [];
      for (const row of entries) {
        const qrSrc = qrByUid.get(row.uid) ?? '';
        const productTitle = String(row.product.name ?? '').trim().toUpperCase();
        const gramsLabel =
          row.gramsPerPack >= 1000
            ? `${(row.gramsPerPack / 1000).toFixed(row.gramsPerPack % 1000 === 0 ? 0 : 2)} KG (${row.gramsPerPack} g)`
            : `${row.gramsPerPack} g`;

        for (let c = 0; c < row.copies; c++) {
          cardsHtml.push(`
            <div class="bulk-ticket-card" style="margin-bottom:${gapMm}mm;">
              <div class="bulk-header">
                <img src="${BIENESTAR_MARK_DATA_URL}" alt="Tienda Bienestar" class="bulk-logo-img" />
                <div class="bulk-brand-stack">
                  <span class="bulk-brand-top">Tienda</span>
                  <span class="bulk-brand-main">Bienestar</span>
                </div>
              </div>
              <div class="bulk-qr-wrap">
                ${qrSrc ? `<img src="${qrSrc}" alt="${escapeHtml(row.code)}" class="bulk-qr-img" />` : ''}
              </div>
              <div class="bulk-title">${escapeHtml(productTitle)}</div>
              ${showGramsSubtitle ? `<div class="bulk-grams-sub">${escapeHtml(gramsLabel)} · ${escapeHtml(row.code)}</div>` : ''}
            </div>
          `);
        }
      }

      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas a Granel</title><style>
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
        body {
          padding: 1.5mm;
        }
        .bulk-ticket-card {
          width: 100%;
          border: 2.2px solid #000;
          padding: 2.2mm 2mm 2.4mm 2mm;
          background: #fff;
          text-align: center;
          display: block;
        }
        .bulk-header {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 1.8mm;
          margin-bottom: 1.8mm;
        }
        .bulk-logo-img {
          width: 11mm;
          height: 10mm;
          flex-shrink: 0;
          display: block;
          object-fit: contain;
        }
        .bulk-brand-stack {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          line-height: 0.95;
        }
        .bulk-brand-top {
          font-family: Georgia, 'Times New Roman', serif;
          font-size: 7.5px;
          font-weight: 700;
          margin-bottom: 0.3mm;
        }
        .bulk-brand-main {
          font-family: Georgia, 'Times New Roman', serif;
          font-size: 13.5px;
          font-weight: 800;
          letter-spacing: -0.3px;
        }
        .bulk-qr-wrap {
          width: 100%;
          display: flex;
          justify-content: center;
          align-items: center;
          margin: 1mm 0 2mm 0;
        }
        .bulk-qr-img {
          width: 34mm;
          height: 34mm;
          max-width: 100%;
          display: block;
          image-rendering: pixelated;
          image-rendering: crisp-edges;
        }
        .bulk-title {
          font-size: 10.5px;
          font-weight: 900;
          text-transform: uppercase;
          line-height: 1.12;
          letter-spacing: 0.2px;
          word-break: break-word;
          margin-top: 0.5mm;
        }
        .bulk-grams-sub {
          font-size: 7.5px;
          font-weight: 700;
          margin-top: 1mm;
          font-family: 'Courier New', Courier, monospace;
        }
        @media print {
          html, body { width: ${rw}mm; margin: 0; }
        }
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
          win.addEventListener('load', () => URL.revokeObjectURL(url));
          window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        } else {
          URL.revokeObjectURL(url);
        }
      }

      if (onPrintedSuccess) {
        await onPrintedSuccess(totalLabelsCount);
      }
      onClose();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'No se pudieron imprimir las etiquetas a granel.');
    } finally {
      setPrinting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-[1px]">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-bold text-slate-900">Etiquetas a granel con QR y gramaje (formato ticket)</h2>
            <p className="text-xs text-slate-500">
              Cada QR codifica el código del producto y el gramaje envasado para lectura en caja, impreso como ticket en rollo.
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

        <div className="grid flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-[1.15fr_0.85fr]">
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="mb-2.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-700">
                <Scale size={14} className="text-emerald-600" />
                <span>Gramaje envasado y copias por producto</span>
              </div>

              {entries.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">Agrega productos a granel a la cola primero.</p>
              ) : (
                <div className="max-h-60 space-y-2.5 overflow-y-auto pr-1">
                  {entries.map((row) => {
                    const displayGramInput =
                      row.unitMode === 'kg'
                        ? String(Number((row.gramsPerPack / 1000).toFixed(3)))
                        : String(row.gramsPerPack);

                    return (
                      <div
                        key={row.uid}
                        className="rounded-lg border border-slate-200 bg-white p-2.5 shadow-2xs"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-extrabold uppercase text-slate-800">
                            {row.product.name}
                          </span>
                          <span className="flex-shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-600">
                            {row.code}
                          </span>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <label className="block text-[11px] font-semibold text-slate-600">
                            Gramaje envasado
                            <input
                              type="number"
                              min="0"
                              step={row.unitMode === 'kg' ? '0.05' : '10'}
                              value={displayGramInput}
                              onChange={(e) => updateEntryGrams(row.uid, e.target.value, row.unitMode)}
                              className="mt-1 w-full rounded border border-slate-200 px-2 py-1 text-xs font-bold text-slate-800 outline-none focus:border-emerald-500"
                            />
                          </label>

                          <label className="block text-[11px] font-semibold text-slate-600">
                            Unidad
                            <select
                              value={row.unitMode}
                              onChange={(e) => updateEntryUnitMode(row.uid, e.target.value as 'g' | 'kg')}
                              className="mt-1 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs font-bold text-slate-800 outline-none focus:border-emerald-500"
                            >
                              <option value="g">Gramos (g)</option>
                              <option value="kg">Kilogramos (kg)</option>
                            </select>
                          </label>

                          <label className="block text-[11px] font-semibold text-slate-600">
                            Etiquetas (copias)
                            <input
                              type="number"
                              min="1"
                              max="999"
                              step="1"
                              value={row.copies}
                              onChange={(e) => updateEntryCopies(row.uid, e.target.value)}
                              className="mt-1 w-full rounded border border-slate-200 px-2 py-1 text-xs font-bold text-slate-800 outline-none focus:border-emerald-500"
                            />
                          </label>
                        </div>

                        <div className="mt-1.5 truncate font-mono text-[10px] text-slate-400">
                          QR: {buildBulkQrPayload({ code: row.code, name: row.product.name, grams: row.gramsPerPack, salePrice: Number(row.product.sale_price ?? 0) })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="mb-2.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-700">
                <SlidersHorizontal size={14} className="text-emerald-600" />
                <span>Ajuste de rollo / ticket</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-semibold text-slate-600">
                  Ancho del rollo (mm)
                  <input
                    type="number"
                    min="44"
                    max="110"
                    step="1"
                    value={rollWidthMm}
                    onChange={(e) => setRollWidthMm(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:border-emerald-500"
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-600">
                  Separación entre tickets (mm)
                  <input
                    type="number"
                    min="0"
                    max="30"
                    step="1"
                    value={cardGapMm}
                    onChange={(e) => setCardGapMm(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:border-emerald-500"
                  />
                </label>
              </div>

              <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={showGramsSubtitle}
                  onChange={(e) => setShowGramsSubtitle(e.target.checked)}
                />
                Mostrar línea pequeña con gramaje y código debajo del nombre (desactivado = igual a la imagen)
              </label>
            </div>

            {localError && (
              <div className="rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-700">{localError}</div>
            )}
          </div>

          <div className="flex flex-col rounded-xl border border-slate-200 bg-slate-100 p-4">
            <div className="mb-3 flex items-center justify-between text-xs font-bold uppercase tracking-wide text-slate-600">
              <span>Vista previa ticket ({totalLabelsCount} etiq.)</span>
              <span>{rollWidthMm} mm</span>
            </div>

            <div className="max-h-[420px] flex-1 space-y-3 overflow-y-auto rounded-lg border border-dashed border-slate-300 bg-slate-200/70 p-3">
              {entries.length === 0 ? (
                <div className="py-14 text-center text-xs text-slate-500">Agrega productos a la cola primero.</div>
              ) : (
                entries.map((row) => (
                  <div
                    key={row.uid}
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
                      {previewQrMap[row.uid] ? (
                        <img
                          src={previewQrMap[row.uid]}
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

                    {showGramsSubtitle && (
                      <div className="mt-1 font-mono text-[10px] font-bold text-slate-700">
                        {row.gramsPerPack} g · {row.code}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <Button variant="secondary" onClick={onClose} disabled={printing}>
            Cancelar
          </Button>
          <Button onClick={() => void handlePrintBulkTickets()} disabled={printing || totalLabelsCount === 0}>
            <Printer size={15} />
            {printing ? 'Imprimiendo...' : `Imprimir ticket granel (${totalLabelsCount})`}
          </Button>
        </div>
      </div>
    </div>
  );
}
