import { useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Printer, RotateCcw, SlidersHorizontal, Square, X } from 'lucide-react';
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

function escapeRollHtml(value: string): string {
  return String(value ?? '').replace(/[&<>'"]/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
  }[ch] ?? ch));
}

function formatRollPrice(value: number): string {
  const num = Number(value) || 0;
  return Number.isInteger(num) ? `$${num}` : `$${num.toFixed(2)}`;
}

function getSingleColPriceFontSize(priceText: string, labelHeightMm: number): number {
  const heightScale = Math.max(0.65, Math.min(1.25, labelHeightMm / 26));
  const len = priceText.length;
  let base = 26;
  if (len <= 3) base = 36;
  else if (len === 4) base = 31;
  else if (len === 5) base = 26;
  else base = 22;
  return Math.round(base * heightScale);
}

function abbreviateRollProductName(rawName: string, maxLen = 26): string {
  const normalized = (rawName ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
  if (normalized.length <= maxLen) return normalized;

  const abbrMap: Record<string, string> = {
    ACEITE: 'ACT.',
    ACONDICIONADOR: 'ACOND.',
    AGUA: 'AG.',
    ALIMENTO: 'ALIM.',
    AMARILLO: 'AMAR.',
    ARROZ: 'ARR.',
    ARTICULO: 'ART.',
    ATUN: 'AT.',
    AZUCAR: 'AZUC.',
    BEBIDA: 'BEB.',
    BLANCO: 'BLCO.',
    BOLSA: 'BSA.',
    BOTELLA: 'BOT.',
    CAFE: 'CAF.',
    CAJA: 'CJA.',
    CHOCOLATE: 'CHOC.',
    CLASICO: 'CLAS.',
    CLASICA: 'CLAS.',
    CON: 'C/',
    CREMA: 'CRM.',
    CREMATIZADO: 'CREMAT.',
    CREMATIZADA: 'CREMAT.',
    CUADRADO: 'CUAD.',
    DE: 'D/',
    DESINFECTANTE: 'DESINF.',
    DETERGENTE: 'DET.',
    DULCE: 'DLC.',
    EMPAQUE: 'EMP.',
    ESPECIAL: 'ESP.',
    EXTRA: 'EXT.',
    FAMILIAR: 'FAM.',
    FRESA: 'FRS.',
    FRIJOL: 'FRJ.',
    GALLETA: 'GALL.',
    GALLETAS: 'GALL.',
    GRANDE: 'GDE.',
    HARINA: 'HAR.',
    INSTANTANEO: 'INST.',
    INSTANTANEA: 'INST.',
    JABON: 'JAB.',
    JUGO: 'JGO.',
    KILOGRAMO: 'KG',
    KILOGRAMOS: 'KG',
    LATA: 'LTA.',
    LECHE: 'LCH.',
    LIMON: 'LIM.',
    LIMPIADOR: 'LIMP.',
    LIQUIDO: 'LIQ.',
    LIQUIDA: 'LIQ.',
    LITRO: 'LT',
    LITROS: 'LT',
    MANTECA: 'MANT.',
    MANZANA: 'MANZ.',
    MAYONESA: 'MAY.',
    MEDIANO: 'MED.',
    MEDIANA: 'MED.',
    MILILITROS: 'ML',
    NATURAL: 'NAT.',
    NEGRO: 'NGO.',
    ORIGINAL: 'ORIG.',
    PAQUETE: 'PAQ.',
    PASTA: 'PST.',
    PEQUENO: 'PEQ.',
    PEQUENA: 'PEQ.',
    PIEZA: 'PZA.',
    PIEZAS: 'PZAS.',
    POLVO: 'PLV.',
    PROTECCION: 'PROT.',
    PURO: 'PRO.',
    PURA: 'PRA.',
    REFRESCO: 'REF.',
    ROLLO: 'RLL.',
    SABOR: 'SAB.',
    SALSA: 'SLS.',
    SHAMPOO: 'SHAMP.',
    SIN: 'S/',
    SUAVIZANTE: 'SUAV.',
    TRADICIONAL: 'TRAD.',
    VAINILLA: 'VAIN.',
    VEGETAL: 'VEG.',
    VERDE: 'VDE.',
  };

  const words = normalized.split(' ');
  const abbreviated = words.map((word) => {
    const plain = word.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return abbrMap[plain] ?? word;
  });

  let joined = abbreviated.join(' ');
  if (joined.length <= maxLen) return joined;

  joined = abbreviated
    .map((word) => {
      if (word.endsWith('.') || word.endsWith('/') || word.length <= 5) return word;
      return `${word.slice(0, 4)}.`;
    })
    .join(' ');

  if (joined.length <= maxLen) return joined;
  return `${joined.slice(0, maxLen - 1).trimEnd()}.`;
}

function getDepartmentAbbr4(department: string | null | undefined): string {
  const clean = (department ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();
  if (!clean) return 'GRAL';
  return clean.slice(0, 4).padEnd(4, 'X');
}

interface ExpandedLabel {
  key: string;
  displayProductName: string;
  priceText: string;
  priceFontPx: number;
  code: string;
  deptAbbr: string;
}

export default function LabelStripRollModal({
  open,
  onClose,
  queue,
  departmentNames,
  onPrintedSuccess,
}: LabelStripRollModalProps) {
  const [rollWidthMm, setRollWidthMm] = useState('58');
  const [labelWidthMm, setLabelWidthMm] = useState('46');
  const [labelHeightMm, setLabelHeightMm] = useState('24');
  const [rowGapMm, setRowGapMm] = useState('2');
  const [showCutLine, setShowCutLine] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const dims = useMemo(() => {
    const rw = Math.max(40, Number(rollWidthMm) || 58);
    const maxSafeW = Math.max(20, rw - 2);
    const lw = Math.max(20, Math.min(maxSafeW, Number(labelWidthMm) || Math.min(46, maxSafeW)));
    const lh = Math.max(14, Number(labelHeightMm) || 24);
    const rowGap = Math.max(0, Number(rowGapMm) || 0);
    const qrMm = Math.max(7, Math.min(11, lh * 0.42));
    return { rw, lw, lh, rowGap, qrMm };
  }, [rollWidthMm, labelWidthMm, labelHeightMm, rowGapMm]);

  const expandedItems = useMemo(() => {
    const out: ExpandedLabel[] = [];

    queue.forEach((item, qIdx) => {
      const copies = Math.max(1, Math.min(999, Math.round(Number(item.quantity) || 1)));
      const code = getProductCode(item.product);
      const rawDept =
        departmentNames[item.product.department ?? ''] ??
        item.product.department ??
        item.product.category?.name ??
        'GRAL';
      const deptAbbr = getDepartmentAbbr4(rawDept);
      const displayProductName = abbreviateRollProductName(item.product.name, 26);
      const priceText = formatRollPrice(Number(item.product.sale_price ?? 0));
      const priceFontPx = getSingleColPriceFontSize(priceText, dims.lh);

      for (let c = 0; c < copies; c++) {
        out.push({
          key: `${item.product.id}-${qIdx}-${c}`,
          displayProductName,
          priceText,
          priceFontPx,
          code,
          deptAbbr,
        });
      }
    });

    return out;
  }, [queue, departmentNames, dims.lh]);

  if (!open) return null;

  const resetDefaults = () => {
    setRollWidthMm('58');
    setLabelWidthMm('46');
    setLabelHeightMm('24');
    setRowGapMm('2');
    setShowCutLine(false);
    setLocalError(null);
  };

  const renderSingleLabelHtml = (item: ExpandedLabel, qrSrc: string) => {
    return `
      <div class="roll-cell" style="width:${dims.lw}mm;height:${dims.lh}mm;">
        <div class="roll-product">${escapeRollHtml(item.displayProductName)}</div>
        <div class="roll-top-row">
          ${qrSrc ? `<img src="${qrSrc}" alt="${escapeRollHtml(item.code)}" class="roll-qr" style="width:${dims.qrMm}mm;height:${dims.qrMm}mm;" />` : `<div class="roll-qr-empty" style="width:${dims.qrMm}mm;height:${dims.qrMm}mm;"></div>`}
          <div class="roll-price" style="font-size:${item.priceFontPx}px">${escapeRollHtml(item.priceText)}</div>
        </div>
        <div class="roll-bottom-row">
          <div class="roll-dept-box">${escapeRollHtml(item.deptAbbr)}</div>
          <div class="roll-code">${escapeRollHtml(item.code)}</div>
        </div>
      </div>
    `;
  };

  const handlePrintStrip = async () => {
    setLocalError(null);
    if (expandedItems.length === 0) {
      setLocalError('No hay etiquetas en la cola para imprimir.');
      return;
    }

    setPrinting(true);
    try {
      const qrCache = new Map<string, string>();
      for (const item of expandedItems) {
        if (!item.code || qrCache.has(item.code)) continue;
        const qrUrl = await QRCode.toDataURL(item.code, {
          margin: 0,
          width: 180,
          color: { dark: '#000000', light: '#ffffff' },
        });
        qrCache.set(item.code, qrUrl);
      }

      const rowsHtml = expandedItems
        .map((item) => {
          const qrSrc = qrCache.get(item.code) ?? '';
          return `
            <div class="strip-row-slot" style="margin-bottom:${dims.rowGap}mm;">
              ${renderSingleLabelHtml(item, qrSrc)}
              ${showCutLine ? `<div class="roll-cut-line"></div>` : ''}
            </div>
          `;
        })
        .join('');

      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas en Rollo (1 por fila)</title><style>
        @page { size: ${dims.rw}mm auto; margin: 0mm; }
        * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        html, body {
          width: ${dims.rw}mm;
          margin: 0;
          padding: 0;
          background: #fff;
          color: #000;
          font-family: Arial, Helvetica, sans-serif;
        }
        body { padding: 0.5mm; }
        .strip-wrap {
          width: 100%;
          display: flex;
          flex-direction: column;
          align-items: flex-start;
        }
        .strip-row-slot {
          width: 100%;
          display: block;
        }
        .roll-cell {
          padding: 0.7mm 0.9mm;
          text-align: center;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          overflow: hidden;
        }
        .roll-product {
          font-size: 7.5px;
          font-weight: 900;
          text-transform: uppercase;
          line-height: 1.05;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          margin-bottom: 0.4mm;
          text-align: center;
          width: 100%;
        }
        .roll-top-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 1.2mm;
          margin: 0.2mm 0;
        }
        .roll-qr {
          flex-shrink: 0;
          display: block;
          image-rendering: pixelated;
          image-rendering: crisp-edges;
        }
        .roll-qr-empty {
          flex-shrink: 0;
        }
        .roll-price {
          font-weight: 900;
          line-height: 0.92;
          letter-spacing: -0.8px;
          white-space: nowrap;
          text-align: center;
          flex: 1 1 auto;
        }
        .roll-bottom-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 1mm;
          margin-top: 0.3mm;
        }
        .roll-dept-box {
          border: 1.2px solid #000;
          padding: 0.2mm 1.3mm;
          font-size: 7px;
          font-weight: 900;
          letter-spacing: 0.2px;
          line-height: 1.05;
          text-transform: uppercase;
          white-space: nowrap;
          flex-shrink: 0;
        }
        .roll-code {
          font-family: 'Courier New', Courier, monospace;
          font-size: 7px;
          font-weight: 800;
          letter-spacing: 0.1px;
          line-height: 1.05;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          text-align: right;
          flex: 1 1 auto;
        }
        .roll-cut-line {
          width: 100%;
          height: 0;
          border-top: 1px dashed #000;
          margin-top: 0.4mm;
        }
        @media print { html, body { width: ${dims.rw}mm; margin: 0; } }
      </style></head><body><div class="strip-wrap">${rowsHtml}</div><script>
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
        const win = window.open(url, '_blank', 'noopener,noreferrer,width=420,height=680');
        if (win) {
          win.focus();
          win.addEventListener('load', () => URL.revokeObjectURL(url));
          window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        } else {
          URL.revokeObjectURL(url);
        }
      }

      if (onPrintedSuccess) {
        await onPrintedSuccess(expandedItems.length);
      }
      onClose();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'No se pudieron imprimir las etiquetas en tira.');
    } finally {
      setPrinting(false);
    }
  };

  const renderPreviewCard = (item: ExpandedLabel) => {
    return (
      <div
        style={{
          width: `${Math.min(240, Math.max(150, dims.lw * 4.5))}px`,
          height: `${Math.min(115, Math.max(75, dims.lh * 3.1))}px`,
        }}
        className="flex flex-col justify-between rounded border border-slate-300 bg-white px-2.5 py-1.5 text-center text-black"
      >
        <div className="truncate text-[10px] font-black uppercase tracking-tight">
          {item.displayProductName}
        </div>
        <div className="my-0.5 flex items-center justify-between gap-2">
          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center border border-slate-800 text-[8px] font-black">
            QR
          </div>
          <div className="flex-1 truncate text-center text-2xl font-black leading-none tracking-tight">
            {item.priceText}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 text-[9px] font-extrabold">
          <span className="border border-black px-1.5 leading-tight">{item.deptAbbr}</span>
          <span className="truncate font-mono">{item.code}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-[1px]">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-bold text-slate-900">Etiquetas en tira / rollo (1 etiqueta por fila)</h2>
            <p className="text-xs text-slate-500">
              Ajusta el ancho útil dentro del rollo, el alto de cada etiqueta y el espacio blanco entre etiquetas para que no se corte.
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

        <div className="grid flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-[1.05fr_0.95fr]">
          <div className="space-y-4">
            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-700">
                <SlidersHorizontal size={14} className="text-emerald-600" />
                <span>1 etiqueta por fila · medidas y espacio blanco</span>
              </div>
              <button
                type="button"
                onClick={resetDefaults}
                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                <RotateCcw size={13} /> Valores base
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-semibold text-slate-600">
                Ancho del rollo (mm)
                <input
                  type="number"
                  min="40"
                  max="120"
                  step="0.5"
                  value={rollWidthMm}
                  onChange={(e) => setRollWidthMm(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-emerald-500"
                />
              </label>

              <label className="block text-xs font-semibold text-slate-600">
                Ancho impreso de etiqueta (mm)
                <input
                  type="number"
                  min="20"
                  max="110"
                  step="0.5"
                  value={labelWidthMm}
                  onChange={(e) => setLabelWidthMm(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-emerald-500"
                />
              </label>

              <label className="block text-xs font-semibold text-slate-600">
                Alto de cada etiqueta (mm)
                <input
                  type="number"
                  min="14"
                  max="120"
                  step="0.5"
                  value={labelHeightMm}
                  onChange={(e) => setLabelHeightMm(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-emerald-500"
                />
              </label>

              <label className="block text-xs font-semibold text-slate-600">
                Espacio blanco entre etiquetas (mm)
                <input
                  type="number"
                  min="0"
                  max="40"
                  step="0.5"
                  value={rowGapMm}
                  onChange={(e) => setRowGapMm(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-emerald-500"
                />
              </label>
            </div>

            <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 p-3 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={showCutLine}
                onChange={(e) => setShowCutLine(e.target.checked)}
              />
              Imprimir línea punteada de corte en el espacio blanco entre etiquetas
            </label>

            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <b>Si ves recorte a la derecha o empalme entre etiquetas:</b> baja un poco <b>Ancho impreso de etiqueta (mm)</b> (por ejemplo a 44–46 mm en rollo de 58 mm) y ajusta <b>Alto de cada etiqueta (mm)</b> + <b>Espacio blanco entre etiquetas (mm)</b> al alto real de cada etiqueta y su separación.
            </div>

            {localError && (
              <div className="rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-700">{localError}</div>
            )}
          </div>

          <div className="flex flex-col rounded-xl border border-slate-200 bg-slate-100 p-4">
            <div className="mb-3 flex items-center justify-between text-xs font-bold uppercase tracking-wide text-slate-600">
              <span className="flex items-center gap-1.5">
                <Square size={14} className="text-emerald-600" />
                Vista previa ({expandedItems.length} etiq. · 1 por fila)
              </span>
              <span>{dims.lw} / {dims.rw} mm</span>
            </div>

            <div className="max-h-[350px] flex-1 overflow-y-auto rounded-lg border border-dashed border-slate-300 bg-slate-200/70 p-3">
              {expandedItems.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">Agrega productos a la cola primero.</div>
              ) : (
                <div className="mx-auto flex w-fit flex-col items-center bg-white px-2.5 py-2 shadow-sm">
                  {expandedItems.map((item) => (
                    <div
                      key={item.key}
                      style={{ marginBottom: `${Math.min(28, dims.rowGap * 2.5)}px` }}
                      className="flex flex-col items-center"
                    >
                      {renderPreviewCard(item)}
                      {dims.rowGap > 0 && (
                        <div className="mt-0.5 text-[9px] font-medium text-slate-400">
                          — espacio blanco ({dims.rowGap} mm) —
                        </div>
                      )}
                      {showCutLine && (
                        <div className="mt-0.5 w-full border-t border-dashed border-black" />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <Button variant="secondary" onClick={onClose} disabled={printing}>
            Cancelar
          </Button>
          <Button onClick={() => void handlePrintStrip()} disabled={printing || expandedItems.length === 0}>
            <Printer size={15} />
            {printing ? 'Imprimiendo tira...' : `Imprimir tira (${expandedItems.length})`}
          </Button>
        </div>
      </div>
    </div>
  );
}
