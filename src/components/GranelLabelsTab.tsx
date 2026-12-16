import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Barcode, PackageCheck, Plus, Printer, Scale, Search, Trash2 } from 'lucide-react';
import Button from './Button';
import { getProductCode } from '../lib/labelPrint';
import { matchesQuery } from '../lib/search';
import type { Product } from '../lib/types';

export type GranelSaleMode = 'GRANEL' | 'PZ';

export interface GranelLabelJob {
  id: string;
  product: Product | null;
  code: string;
  productName: string;
  unitPrice: number;
  amountMoney: number;
  mode: GranelSaleMode;
  grams: number;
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

const BIENESTAR_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 110 100" width="110" height="110">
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

function isBulkProduct(product: Product | null): boolean {
  if (!product) return false;
  if (Boolean((product as unknown as { bulk?: boolean }).bulk)) return true;
  const unitText = `${product.unit ?? ''} ${product.name ?? ''}`.toUpperCase();
  if (/\b(PZ|PZA|PIEZA|PIEZAS|UNIDAD|UNIDADES)\b/.test(unitText) && !/\b(GRANEL|KG|KILO|GR|GRAMO)\b/.test(unitText)) {
    return false;
  }
  return /\b(GRANEL|KG|KILO|KILOS|GR|GRAMO|GRAMOS)\b/.test(unitText);
}

/**
 * Calcula el precio en pesos de una cantidad en gramos a partir del precio registrado en el producto.
 * Si el producto se mide en KG/KILOGRAMO/KILO/GRANEL (sin "GR"), sale_price suele ser por KG (1000 g);
 * si el unit indica GR/GRAMO, sale_price es por gramo.
 */
function calculateMoneyFromGrams(product: Product | null, grams: number, fallbackPrice = 0): number {
  const g = Math.max(0, Number(grams) || 0);
  const basePrice = Number(product?.sale_price ?? fallbackPrice) || 0;
  if (g <= 0 || basePrice <= 0) return 0;

  const unitUpper = String(product?.unit ?? '').toUpperCase();
  if (/\b(G|GR|GRAMO|GRAMOS)\b/.test(unitUpper) && !/\b(KG|KILO|KILOS|KILOGRAMO|KILOGRAMOS)\b/.test(unitUpper)) {
    return Number((g * basePrice).toFixed(2));
  }
  return Number(((g / 1000) * basePrice).toFixed(2));
}

/**
 * Calcula los gramos correspondientes a un importe en pesos ($) según el precio del producto.
 */
function calculateGramsFromMoney(product: Product | null, money: number, fallbackPrice = 0): number {
  const cash = Math.max(0, Number(money) || 0);
  const basePrice = Number(product?.sale_price ?? fallbackPrice) || 0;
  if (cash <= 0 || basePrice <= 0) return 0;

  const unitUpper = String(product?.unit ?? '').toUpperCase();
  if (/\b(G|GR|GRAMO|GRAMOS)\b/.test(unitUpper) && !/\b(KG|KILO|KILOS|KILOGRAMO|KILOGRAMOS)\b/.test(unitUpper)) {
    return Math.round(cash / basePrice);
  }
  return Math.round((cash / basePrice) * 1000);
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
  if (params.mode === 'PZ') {
    return cleanCode;
  }
  const cleanGrams = Math.max(0, Math.round(Number(params.grams) || 0));
  const kg = Number((cleanGrams / 1000).toFixed(4));
  const cleanPieces = Math.max(1, Math.round(Number(params.pieces) || 1));
  const cleanName = String(params.name ?? '').trim().toUpperCase().replace(/\|/g, '/');
  const price = Number(Number(params.salePrice) || 0).toFixed(2);
  return `DTVQR|TIPO:GRANEL|COD:${cleanCode}|GR:${cleanGrams}|KG:${kg}|PZ:${cleanPieces}|PRECIO:${price}|PROD:${cleanName}`;
}

export function parseGranelQrPayload(scannedText: string): ParsedGranelQrData {
  const raw = String(scannedText ?? '').trim();
  const isValidQr = raw.startsWith('DTVQR|') || raw.startsWith('GRANEL|');
  if (!isValidQr) {
    return {
      isValidQr: false,
      mode: 'PZ',
      code: raw,
      grams: 0,
      kg: 0,
      pieces: 1,
      salePrice: 0,
      productName: '',
      raw,
    };
  }
  const map: Record<string, string> = {};
  for (const part of raw.split('|')) {
    const idx = part.indexOf(':');
    if (idx > 0) {
      map[part.slice(0, idx).trim().toUpperCase()] = part.slice(idx + 1).trim();
    }
  }
  const mode: GranelSaleMode = map.TIPO === 'PZ' ? 'PZ' : 'GRANEL';
  const grams = Math.max(0, Number(map.GR) || 0);
  const kg = map.KG !== undefined ? Math.max(0, Number(map.KG) || 0) : Number((grams / 1000).toFixed(4));
  const pieces = Math.max(1, Math.round(Number(map.PZ) || 1));
  const salePrice = Math.max(0, Number(map.PRECIO) || 0);
  return {
    isValidQr: true,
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

function formatMoneyShort(value: number): string {
  const n = Number(value) || 0;
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

export default function GranelLabelsTab({
  products = [],
  onPrintedSuccess,
}: GranelLabelsTabProps) {
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualUnitPrice, setManualUnitPrice] = useState('0');

  const [mode, setMode] = useState<GranelSaleMode>('GRANEL');
  const [gramsInput, setGramsInput] = useState('60');
  const [moneyInput, setMoneyInput] = useState('10');
  const [piecesInput, setPiecesInput] = useState('1');
  const [labelsToPrint, setLabelsToPrint] = useState('1');

  const [rollWidthMm, setRollWidthMm] = useState('58');
  const [gapMm, setGapMm] = useState('3');
  const [jobs, setJobs] = useState<GranelLabelJob[]>([]);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [printing, setPrinting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const matchingProducts = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return [];
    return products
      .filter((p) => p.active !== false && matchesQuery(q, p.name, p.sku ?? '', p.barcode ?? '', p.barcode_2 ?? ''))
      .slice(0, 10);
  }, [products, searchQuery]);

  const applyProductSelection = (product: Product) => {
    setSelectedProduct(product);
    setManualCode(getProductCode(product));
    setManualName(String(product.name ?? '').toUpperCase());
    const prodPrice = Number(product.sale_price ?? 0);
    setManualUnitPrice(String(prodPrice));
    setSearchQuery('');
    setDropdownOpen(false);
    setStatusMsg(null);

    const detectedGranel = isBulkProduct(product);
    if (detectedGranel) {
      setMode('GRANEL');
      const defaultGrams = 100;
      const calcMoney = calculateMoneyFromGrams(product, defaultGrams, prodPrice);
      setGramsInput(String(defaultGrams));
      setMoneyInput(calcMoney > 0 ? String(calcMoney) : '');
    } else {
      setMode('PZ');
      setPiecesInput('1');
      setMoneyInput(prodPrice > 0 ? String(prodPrice) : '0');
      setGramsInput('0');
    }
  };

  const handleGramsChange = (val: string) => {
    setGramsInput(val);
    if (mode !== 'GRANEL') return;
    const g = Math.max(0, Number(val) || 0);
    const computedMoney = calculateMoneyFromGrams(selectedProduct, g, Number(manualUnitPrice) || 0);
    if (computedMoney > 0) {
      setMoneyInput(String(computedMoney));
    }
  };

  const handleMoneyChange = (val: string) => {
    setMoneyInput(val);
    if (mode !== 'GRANEL') return;
    const cash = Math.max(0, Number(val) || 0);
    const computedGrams = calculateGramsFromMoney(selectedProduct, cash, Number(manualUnitPrice) || 0);
    if (computedGrams > 0) {
      setGramsInput(String(computedGrams));
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = searchQuery.trim().toLowerCase();
      if (!q) return;
      const exact = products.find((p) => {
        const code = getProductCode(p).toLowerCase();
        const b1 = String(p.barcode ?? '').toLowerCase();
        const b2 = String(p.barcode_2 ?? '').toLowerCase();
        const sku = String(p.sku ?? '').toLowerCase();
        return code === q || b1 === q || b2 === q || sku === q;
      });
      if (exact) {
        applyProductSelection(exact);
        return;
      }
      if (matchingProducts.length === 1) {
        applyProductSelection(matchingProducts[0]);
      }
    }
  };

  const handleAddJob = () => {
    setStatusMsg(null);
    const code = (selectedProduct ? getProductCode(selectedProduct) : manualCode).trim().toUpperCase();
    const name = (selectedProduct ? selectedProduct.name : manualName).trim().toUpperCase();
    const basePrice = Number(selectedProduct?.sale_price ?? manualUnitPrice) || 0;
    const copies = Math.max(1, Math.min(999, Math.round(Number(labelsToPrint) || 1)));

    if (!code && !name) {
      setStatusMsg('Escanea o busca un producto primero.');
      return;
    }

    if (mode === 'PZ') {
      const pcs = Math.max(1, Math.min(999, Math.round(Number(piecesInput) || 1)));
      const finalPrice = Number((basePrice * pcs).toFixed(2));
      const newJob: GranelLabelJob = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        product: selectedProduct,
        code: code || 'SIN-COD',
        productName: name || code,
        unitPrice: basePrice,
        amountMoney: finalPrice,
        mode: 'PZ',
        grams: 0,
        piecesCount: pcs,
        labelsToPrint: copies,
      };
      setJobs((prev) => [newJob, ...prev]);
    } else {
      const g = Math.max(0, Math.round(Number(gramsInput) || 0));
      const cash = Math.max(0, Number(moneyInput) || 0);
      const finalGrams = g > 0 ? g : calculateGramsFromMoney(selectedProduct, cash, basePrice);
      const finalMoney = cash > 0 ? cash : calculateMoneyFromGrams(selectedProduct, finalGrams, basePrice);

      if (finalGrams <= 0 && finalMoney <= 0) {
        setStatusMsg('Captura el peso en gramos o el importe en pesos ($).');
        return;
      }

      const newJob: GranelLabelJob = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        product: selectedProduct,
        code: code || 'SIN-COD',
        productName: name || code,
        unitPrice: basePrice,
        amountMoney: Number(finalMoney.toFixed(2)),
        mode: 'GRANEL',
        grams: finalGrams,
        piecesCount: 1,
        labelsToPrint: copies,
      };
      setJobs((prev) => [newJob, ...prev]);
    }

    window.setTimeout(() => searchInputRef.current?.focus(), 40);
  };

  const totalLabels = useMemo(
    () => jobs.reduce((sum, j) => sum + Math.max(1, Math.min(999, Math.round(Number(j.labelsToPrint) || 1))), 0),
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
          grams: item.grams,
          pieces: item.piecesCount,
          salePrice: item.amountMoney,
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

  const handlePrintRoll = async () => {
    setStatusMsg(null);
    if (jobs.length === 0 || totalLabels === 0) {
      setStatusMsg('Agrega al menos una etiqueta antes de imprimir.');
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
          grams: item.grams,
          pieces: item.piecesCount,
          salePrice: item.amountMoney,
        });
        const qrUrl = await QRCode.toDataURL(payload, {
          errorCorrectionLevel: 'H',
          margin: 1,
          width: 320,
          color: { dark: '#000000', light: '#ffffff' },
        });
        qrById.set(item.id, qrUrl);
      }

      const cards: string[] = [];
      for (const item of jobs) {
        const qrSrc = qrById.get(item.id) ?? '';
        const count = Math.max(1, Math.min(999, Math.round(Number(item.labelsToPrint) || 1)));
        const priceLabel = formatMoneyShort(item.amountMoney);
        const detailText =
          item.mode === 'GRANEL'
            ? `${priceLabel} · ${item.grams} g · ${item.code}`
            : `${priceLabel} · ${item.code}`;

        for (let i = 0; i < count; i++) {
          cards.push(`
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
              <div class="granel-info">${escapeHtml(detailText)}</div>
            </div>
          `);
        }
      }

      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas Granel</title><style>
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
          font-size: 8px;
          font-weight: 800;
          margin-top: 1mm;
          font-family: 'Courier New', Courier, monospace;
        }
        @media print { html, body { width: ${rw}mm; margin: 0; } }
      </style></head><body>${cards.join('')}<script>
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
      setStatusMsg(err instanceof Error ? err.message : 'No se pudo imprimir en rollo.');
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
              Buscar o escanear producto, calcular peso / importe y generar etiqueta
            </h3>
          </div>

          <div className="relative">
            <label className="block text-xs font-semibold text-slate-600">
              Buscar por nombre o escanear código (igual que en venta)
              <div className="relative mt-1">
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onFocus={() => setDropdownOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setDropdownOpen(true);
                  }}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Escribe nombre o escanea código y presiona Enter..."
                  className="w-full rounded-lg border border-slate-300 py-2 pl-3 pr-9 text-sm text-slate-900 outline-none focus:border-emerald-600"
                />
                <Search size={15} className="pointer-events-none absolute right-3 top-2.5 text-slate-400" />
              </div>
            </label>

            {dropdownOpen && matchingProducts.length > 0 && (
              <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
                {matchingProducts.map((p) => (
                  <button
                    key={String(p.id)}
                    type="button"
                    onClick={() => applyProductSelection(p)}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-emerald-50"
                  >
                    <span className="font-bold text-slate-800">{p.name}</span>
                    <span className="ml-2 font-mono text-[11px] text-slate-500">
                      {getProductCode(p)} · ${Number(p.sale_price ?? 0).toFixed(2)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            {selectedProduct ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-extrabold uppercase text-slate-900">{selectedProduct.name}</span>
                  <span className="ml-2 font-mono text-[11px] text-slate-600">
                    COD: {getProductCode(selectedProduct)} · Precio sistema: ${Number(selectedProduct.sale_price ?? 0).toFixed(2)}
                  </span>
                </div>
                <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                  {mode === 'GRANEL' ? 'A GRANEL' : 'POR PIEZA (PZ)'}
                </span>
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-3">
                <input
                  type="text"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  placeholder="Código del producto"
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                />
                <input
                  type="text"
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="Nombre del producto"
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                />
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={manualUnitPrice}
                  onChange={(e) => setManualUnitPrice(e.target.value)}
                  placeholder="Precio en sistema ($)"
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                />
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <label className="block text-xs font-semibold text-slate-600">
              Tipo
              <select
                value={mode}
                onChange={(e) => {
                  const nextMode = e.target.value as GranelSaleMode;
                  setMode(nextMode);
                  if (nextMode === 'PZ') {
                    const base = Number(selectedProduct?.sale_price ?? manualUnitPrice) || 0;
                    const pcs = Math.max(1, Math.round(Number(piecesInput) || 1));
                    setMoneyInput(String(Number((base * pcs).toFixed(2))));
                  } else {
                    const g = Math.max(0, Number(gramsInput) || 0);
                    if (g > 0) {
                      setMoneyInput(String(calculateMoneyFromGrams(selectedProduct, g, Number(manualUnitPrice) || 0)));
                    }
                  }
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-900"
              >
                <option value="GRANEL">A Granel (Peso ↔ $)</option>
                <option value="PZ">Por Pieza (PZ)</option>
              </select>
            </label>

            {mode === 'GRANEL' ? (
              <>
                <label className="block text-xs font-semibold text-slate-600">
                  Peso (gramos)
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={gramsInput}
                    onChange={(e) => handleGramsChange(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-bold text-slate-900"
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-600">
                  A vender en ($)
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={moneyInput}
                    onChange={(e) => handleMoneyChange(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-bold text-slate-900"
                  />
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
                    value={piecesInput}
                    onChange={(e) => {
                      setPiecesInput(e.target.value);
                      const pcs = Math.max(1, Math.round(Number(e.target.value) || 1));
                      const base = Number(selectedProduct?.sale_price ?? manualUnitPrice) || 0;
                      setMoneyInput(String(Number((base * pcs).toFixed(2))));
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-bold text-slate-900"
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-600">
                  Precio pieza ($)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={moneyInput}
                    onChange={(e) => setMoneyInput(e.target.value)}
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
              {mode === 'GRANEL'
                ? 'Si pones gramos calcula el $; si pones $ calcula los gramos.'
                : 'Por pieza imprime el código directo sin recargo de granel.'}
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
              Busca o escanea un producto y agrégalo para generar su QR.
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
                      COD: {item.code} · {formatMoneyShort(item.amountMoney)}
                      {item.mode === 'GRANEL' ? ` · ${item.grams} g` : ` · ${item.piecesCount} PZ`} · ×{item.labelsToPrint}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setJobs((prev) => prev.filter((j) => j.id !== item.id))}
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
              Aquí verás la etiqueta con el QR del código y el peso/importe.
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
                  {formatMoneyShort(item.amountMoney)}
                  {item.mode === 'GRANEL' ? ` · ${item.grams} g` : ''} · {item.code}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
