import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Barcode,
  Image as ImageIcon,
  Lock,
  Minus,
  PackageCheck,
  Plus,
  Printer,
  RotateCcw,
  Scale,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import Button from './Button';
import { matchesQuery } from '../lib/search';
import type { Product } from '../lib/types';

export type GranelSaleMode = 'GRANEL' | 'PZ';

export interface GranelLabelJob {
  id: string;
  product: Product | null;
  barcode1: string;
  productName: string;
  imageUrl: string | null;
  unitPrice: number;
  amountMoney: number;
  mode: GranelSaleMode;
  grams: number;
  kg: number;
  piecesCount: number;
  labelsToPrint: number;
}

export interface ParsedGranelQrData {
  isValidGranelQr: boolean;
  mode: GranelSaleMode;
  barcode1: string;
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

const CUSTOM_LOGO_STORAGE_KEY = 'dtv_granel_custom_logo_v3';

// Logo oficial de Tienda Bienestar (LOGO TICKERT.png / Imagen2.png)
const DEFAULT_BIENESTAR_LOGO_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 820 220" width="820" height="220">
  <rect width="820" height="220" fill="#FFFFFF"/>
  <circle cx="105" cy="110" r="84" fill="#000000"/>
  <path d="M105 32 C123 57, 127 89, 110 120 C91 92, 88 59, 105 32 Z" fill="#FFFFFF"/>
  <path d="M44 63 C69 75, 82 97, 74 124 C49 112, 40 90, 44 63 Z" fill="#FFFFFF"/>
  <ellipse cx="65" cy="122" rx="20" ry="12" transform="rotate(18 65 122)" fill="#FFFFFF"/>
  <circle cx="139" cy="92" r="16" fill="#FFFFFF"/>
  <circle cx="157" cy="114" r="14" fill="#FFFFFF"/>
  <path d="M35 126 C80 122, 126 142, 170 166 C128 191, 69 187, 35 126 Z" fill="#FFFFFF"/>
  <text x="515" y="72" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="50" fill="#000000">Tienda</text>
  <text x="515" y="158" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-weight="800" font-size="96" letter-spacing="-2" fill="#000000">Bienestar</text>
</svg>
`)}`;

function escapeHtml(value: string): string {
  return String(value ?? '').replace(/[&<>'"]/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
  }[ch] ?? ch));
}

function getStoredOrDefaultLogo(): string {
  try {
    const saved = window.localStorage.getItem(CUSTOM_LOGO_STORAGE_KEY);
    if (saved && saved.trim()) return saved.trim();
  } catch {
    // ignore storage errors
  }
  return DEFAULT_BIENESTAR_LOGO_SVG;
}

export function getBarcode1Only(product: Product | null | undefined, fallback = ''): string {
  const b1 = String(product?.barcode ?? '').trim();
  if (b1) return b1;
  return String(fallback ?? '').trim();
}

function abbreviateSingleLineName(rawName: string, maxLen = 22): string {
  const normalized = String(rawName ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
  if (!normalized) return '';
  if (normalized.length <= maxLen) return normalized;

  const abbr: Record<string, string> = {
    ACEITE: 'ACT.',
    ACONDICIONADOR: 'ACOND.',
    AGUA: 'AG.',
    ALIMENTO: 'ALIM.',
    AMARILLO: 'AMAR.',
    ARROZ: 'ARR.',
    ATUN: 'AT.',
    AZUCAR: 'AZUC.',
    BEBIDA: 'BEB.',
    BLANCO: 'BLCO.',
    BOLSA: 'BSA.',
    BOTELLA: 'BOT.',
    CAFE: 'CAF.',
    CAJA: 'CJA.',
    CHILE: 'CHL.',
    CHOCOLATE: 'CHOC.',
    CLASICO: 'CLAS.',
    CLASICA: 'CLAS.',
    CON: 'C/',
    CREMA: 'CRM.',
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
    GUAJILLO: 'GUAJ.',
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
    REGULAR: 'REG.',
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

  const words = normalized.split(' ').map((w) => {
    const plain = w.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return abbr[plain] ?? w;
  });

  let joined = words.join(' ');
  if (joined.length <= maxLen) return joined;

  joined = words
    .map((w) => (w.endsWith('.') || w.endsWith('/') || w.length <= 4 ? w : `${w.slice(0, 3)}.`))
    .join(' ');

  if (joined.length <= maxLen) return joined;
  return `${joined.slice(0, maxLen - 1).trimEnd()}.`;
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
  barcode1: string;
  name: string;
  grams: number;
  pieces: number;
  salePrice: number;
}): string {
  const cleanBarcode1 = String(params.barcode1 ?? '').trim();
  if (params.mode === 'PZ') {
    return cleanBarcode1;
  }
  const cleanGrams = Math.max(0, Math.round(Number(params.grams) || 0));
  const kg = Number((cleanGrams / 1000).toFixed(4));
  const cleanPieces = Math.max(1, Math.round(Number(params.pieces) || 1));
  const cleanName = abbreviateSingleLineName(params.name, 22).replace(/\|/g, '/');
  const price = Number(Number(params.salePrice) || 0).toFixed(2);
  return `DTVQR|TIPO:GRANEL|COD:${cleanBarcode1}|GR:${cleanGrams}|KG:${kg}|PZ:${cleanPieces}|PRECIO:${price}|PROD:${cleanName}`;
}

export function parseGranelQrPayload(scannedText: string): ParsedGranelQrData {
  const raw = String(scannedText ?? '').trim();
  const normalized = raw.replace(/\]/g, '|').replace(/Ñ/g, ':').replace(/ñ/g, ':');
  const isValidGranelQr = normalized.startsWith('DTVQR|') || normalized.startsWith('GRANEL|');
  if (!isValidGranelQr) {
    return {
      isValidGranelQr: false,
      mode: 'PZ',
      barcode1: raw,
      grams: 0,
      kg: 0,
      pieces: 1,
      salePrice: 0,
      productName: '',
      raw,
    };
  }
  const map: Record<string, string> = {};
  for (const part of normalized.split('|')) {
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
    isValidGranelQr: true,
    mode,
    barcode1: map.COD ?? '',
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
  const logoFileInputRef = useRef<HTMLInputElement | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [manualBarcode1, setManualBarcode1] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualUnitPrice, setManualUnitPrice] = useState('0');
  const [stepIncrement, setStepIncrement] = useState('5');

  const [mode, setMode] = useState<GranelSaleMode>('GRANEL');
  const [gramsInput, setGramsInput] = useState('60');
  const [moneyInput, setMoneyInput] = useState('10');
  const [piecesInput, setPiecesInput] = useState('1');
  const [labelsToPrint, setLabelsToPrint] = useState('1');

  const [rollLogoSrc, setRollLogoSrc] = useState<string>(() => getStoredOrDefaultLogo());
  const [rollWidthMm, setRollWidthMm] = useState('58');
  const [jobs, setJobs] = useState<GranelLabelJob[]>([]);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [printing, setPrinting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Si hay un producto seleccionado y NO es a granel, se bloquea edición de precio/cantidad
  const isPieceLocked = Boolean(selectedProduct && !isBulkProduct(selectedProduct));

  const matchingProducts = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return [];
    return products
      .filter((p) => p.active !== false && matchesQuery(q, p.name, p.barcode ?? ''))
      .slice(0, 10);
  }, [products, searchQuery]);

  const handleLogoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      setRollLogoSrc(dataUrl);
      try {
        window.localStorage.setItem(CUSTOM_LOGO_STORAGE_KEY, dataUrl);
      } catch {
        // ignore storage errors
      }
      setStatusMsg('Logo cambiado y guardado.');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleResetLogo = () => {
    setRollLogoSrc(DEFAULT_BIENESTAR_LOGO_SVG);
    try {
      window.localStorage.removeItem(CUSTOM_LOGO_STORAGE_KEY);
    } catch {
      // ignore
    }
    setStatusMsg('Logo restaurado al predeterminado.');
  };

  const applyProductSelection = (product: Product) => {
    setSelectedProduct(product);
    const b1 = getBarcode1Only(product);
    setManualBarcode1(b1);
    setManualName(abbreviateSingleLineName(product.name, 22));
    const prodPrice = Number(product.sale_price ?? 0);
    setManualUnitPrice(String(prodPrice));
    setSearchQuery('');
    setDropdownOpen(false);
    setStatusMsg(null);

    if (isBulkProduct(product)) {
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
    if (isPieceLocked || mode !== 'GRANEL') return;
    setGramsInput(val);
    const g = Math.max(0, Number(val) || 0);
    const computedMoney = calculateMoneyFromGrams(selectedProduct, g, Number(manualUnitPrice) || 0);
    setMoneyInput(computedMoney > 0 ? String(computedMoney) : '0');
  };

  const handleMoneyChange = (val: string) => {
    if (isPieceLocked || mode !== 'GRANEL') return;
    setMoneyInput(val);
    const cash = Math.max(0, Number(val) || 0);
    const computedGrams = calculateGramsFromMoney(selectedProduct, cash, Number(manualUnitPrice) || 0);
    setGramsInput(computedGrams > 0 ? String(computedGrams) : '0');
  };

  const handleAddMoneyDelta = (delta: number) => {
    if (isPieceLocked || mode !== 'GRANEL') return;
    const currentCash = Math.max(0, Number(moneyInput) || 0);
    const nextCash = Math.max(0, Number((currentCash + delta).toFixed(2)));
    setMoneyInput(String(nextCash));
    const computedGrams = calculateGramsFromMoney(selectedProduct, nextCash, Number(manualUnitPrice) || 0);
    setGramsInput(String(computedGrams));
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = searchQuery.trim().toLowerCase();
      if (!q) return;
      const exact = products.find((p) => String(p.barcode ?? '').trim().toLowerCase() === q);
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
    const barcode1 = getBarcode1Only(selectedProduct, manualBarcode1).toUpperCase();
    const rawName = selectedProduct ? selectedProduct.name : manualName;
    const shortName = abbreviateSingleLineName(rawName, 22) || barcode1;
    const imageUrl = selectedProduct?.image_url ?? null;
    const basePrice = Number(selectedProduct?.sale_price ?? manualUnitPrice) || 0;
    const copies = Math.max(1, Math.min(999, Math.round(Number(labelsToPrint) || 1)));

    if (!barcode1 && !shortName) {
      setStatusMsg('Escanea o busca un producto con Código de barras 1.');
      return;
    }

    if (mode === 'PZ' || isPieceLocked) {
      const pcs = 1;
      const finalPrice = Number(basePrice.toFixed(2));
      const newJob: GranelLabelJob = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        product: selectedProduct,
        barcode1: barcode1 || 'SIN-COD1',
        productName: shortName,
        imageUrl,
        unitPrice: basePrice,
        amountMoney: finalPrice,
        mode: 'PZ',
        grams: 0,
        kg: 0,
        piecesCount: pcs,
        labelsToPrint: copies,
      };
      setJobs((prev) => [newJob, ...prev]);
    } else {
      const g = Math.max(0, Math.round(Number(gramsInput) || 0));
      const cash = Math.max(0, Number(moneyInput) || 0);
      const finalGrams = g > 0 ? g : calculateGramsFromMoney(selectedProduct, cash, basePrice);
      const finalMoney = cash > 0 ? cash : calculateMoneyFromGrams(selectedProduct, finalGrams, basePrice);
      const finalKg = Number((finalGrams / 1000).toFixed(4));

      if (finalGrams <= 0 && finalMoney <= 0) {
        setStatusMsg('Captura el peso en gramos o el importe en pesos ($).');
        return;
      }

      const newJob: GranelLabelJob = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        product: selectedProduct,
        barcode1: barcode1 || 'SIN-COD1',
        productName: shortName,
        imageUrl,
        unitPrice: basePrice,
        amountMoney: Number(finalMoney.toFixed(2)),
        mode: 'GRANEL',
        grams: finalGrams,
        kg: finalKg,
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
          barcode1: item.barcode1,
          name: item.productName,
          grams: item.grams,
          pieces: item.piecesCount,
          salePrice: item.amountMoney,
        });
        try {
          next[item.id] = await QRCode.toDataURL(payload, {
            errorCorrectionLevel: 'H',
            margin: 0,
            width: 220,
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

    const activeLogoSrc = getStoredOrDefaultLogo();

    setPrinting(true);
    try {
      const qrById = new Map<string, string>();
      for (const item of jobs) {
        const payload = buildGranelQrPayload({
          mode: item.mode,
          barcode1: item.barcode1,
          name: item.productName,
          grams: item.grams,
          pieces: item.piecesCount,
          salePrice: item.amountMoney,
        });
        const qrUrl = await QRCode.toDataURL(payload, {
          errorCorrectionLevel: 'H',
          margin: 0,
          width: 260,
          color: { dark: '#000000', light: '#ffffff' },
        });
        qrById.set(item.id, qrUrl);
      }

      const cards: string[] = [];
      for (const item of jobs) {
        const qrSrc = qrById.get(item.id) ?? '';
        const count = Math.max(1, Math.min(999, Math.round(Number(item.labelsToPrint) || 1)));
        const singleLineName = abbreviateSingleLineName(item.productName, 22);
        const infoText =
          item.mode === 'GRANEL'
            ? `${formatMoneyShort(item.amountMoney)} · ${item.grams}g (${item.kg}kg) · ${item.barcode1}`
            : `PZ · ${item.barcode1}`;

        for (let i = 0; i < count; i++) {
          cards.push(`
            <div class="roll-item">
              <img src="${activeLogoSrc}" alt="Tienda Bienestar" class="roll-logo" />
              ${qrSrc ? `<img src="${qrSrc}" alt="${escapeHtml(item.barcode1)}" class="roll-qr" />` : ''}
              <div class="roll-name">${escapeHtml(singleLineName)}</div>
              <div class="roll-info">${escapeHtml(infoText)}</div>
              <div class="roll-cut"></div>
            </div>
          `);
        }
      }

      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas 58mm</title><style>
        @page { size: auto; margin: 0mm; }
        * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        html, body {
          width: 100%;
          margin: 0;
          padding: 0;
          background: #fff;
          color: #000;
          font-family: Arial, Helvetica, sans-serif;
          text-align: center;
        }
        .roll-item {
          width: 100%;
          margin: 0 0 0 -2.5mm;
          padding: 1mm 6mm 0 0;
          text-align: center;
          page-break-inside: avoid;
          break-inside: avoid;
        }
        .roll-logo {
          display: block;
          width: auto;
          max-width: 100%;
          height: 11mm;
          margin: 0 auto 0.8mm auto;
          object-fit: contain;
        }
        .roll-qr {
          display: block;
          width: 20mm;
          height: 20mm;
          margin: 0 auto 0.8mm auto;
          image-rendering: pixelated;
          image-rendering: crisp-edges;
        }
        .roll-name {
          width: 100%;
          text-align: center;
          font-size: 9.5px;
          font-weight: 900;
          line-height: 1.1;
          text-transform: uppercase;
          white-space: nowrap;
          margin: 0;
          padding: 0;
        }
        .roll-info {
          width: 100%;
          text-align: center;
          font-size: 7.5px;
          font-weight: 800;
          line-height: 1.15;
          font-family: 'Courier New', Courier, monospace;
          white-space: nowrap;
          margin: 0.4mm 0 1.2mm 0;
          padding: 0;
        }
        .roll-cut {
          width: 100%;
          height: 0;
          border-top: 1.5px dashed #000;
          margin: 0;
          padding: 0;
        }
        @media print {
          html, body {
            width: 100%;
            margin: 0;
            padding: 0;
            text-align: center;
          }
        }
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
      setStatusMsg(err instanceof Error ? err.message : 'No se pudo imprimir en rollo de 58 mm.');
    } finally {
      setPrinting(false);
    }
  };

  const quickStep = Math.max(0.5, Number(stepIncrement) || 5);

  return (
    <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Barcode size={16} className="text-emerald-600" />
              Buscar o escanear por Código de barras 1
            </h3>

            <div className="flex items-center gap-1.5">
              <input
                ref={logoFileInputRef}
                type="file"
                accept="image/*"
                onChange={handleLogoFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => logoFileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
              >
                <Upload size={12} /> Subir / Cambiar logo
              </button>
              {rollLogoSrc !== DEFAULT_BIENESTAR_LOGO_SVG && (
                <button
                  type="button"
                  onClick={handleResetLogo}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-100"
                  title="Restaurar logo predeterminado"
                >
                  <RotateCcw size={12} /> Default
                </button>
              )}
            </div>
          </div>

          <div className="relative">
            <label className="block text-xs font-semibold text-slate-600">
              Buscar por nombre o escanear Código de barras 1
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
                  placeholder="Escribe nombre o escanea Código de barras 1 y presiona Enter..."
                  className="w-full rounded-lg border border-slate-300 py-2 pl-3 pr-9 text-sm text-slate-900 outline-none focus:border-emerald-600"
                />
                <Search size={15} className="pointer-events-none absolute right-3 top-2.5 text-slate-400" />
              </div>
            </label>

            {dropdownOpen && matchingProducts.length > 0 && (
              <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
                {matchingProducts.map((p) => {
                  const bulk = isBulkProduct(p);
                  return (
                    <button
                      key={String(p.id)}
                      type="button"
                      onClick={() => applyProductSelection(p)}
                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs hover:bg-emerald-50"
                    >
                      <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center overflow-hidden rounded bg-slate-100">
                        {p.image_url ? (
                          <img src={p.image_url} alt={p.name} className="h-full w-full object-cover" />
                        ) : (
                          <ImageIcon size={14} className="text-slate-400" />
                        )}
                      </div>
                      <span className="min-w-0 flex-1 truncate font-bold text-slate-800">{p.name}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          bulk ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {bulk ? 'GRANEL' : 'PZ'}
                      </span>
                      <span className="ml-1 font-mono text-[11px] text-slate-500">
                        {getBarcode1Only(p) || 'SIN COD1'} · ${Number(p.sale_price ?? 0).toFixed(2)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
            {selectedProduct ? (
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-white">
                    {selectedProduct.image_url ? (
                      <img src={selectedProduct.image_url} alt={selectedProduct.name} className="h-full w-full object-cover" />
                    ) : (
                      <ImageIcon size={16} className="text-slate-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate font-extrabold uppercase text-slate-900">{selectedProduct.name}</div>
                    <div className="font-mono text-[11px] text-slate-600">
                      COD1: {getBarcode1Only(selectedProduct) || 'SIN COD1'} · Precio: ${Number(selectedProduct.sale_price ?? 0).toFixed(2)}
                    </div>
                  </div>
                </div>
                <span
                  className={`inline-flex flex-shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold ${
                    isPieceLocked
                      ? 'bg-slate-200 text-slate-800'
                      : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  {isPieceLocked && <Lock size={11} />}
                  {mode === 'GRANEL' ? 'A GRANEL' : 'POR PIEZA (PZ)'}
                </span>
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-3">
                <input
                  type="text"
                  value={manualBarcode1}
                  onChange={(e) => setManualBarcode1(e.target.value)}
                  placeholder="Código de barras 1"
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

          {isPieceLocked ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <span className="flex items-center gap-1.5 font-medium">
                <Lock size={14} className="text-slate-500" />
                Producto por pieza (no a granel): precio y cantidad bloqueados para evitar errores.
              </span>
              <label className="flex items-center gap-2 font-semibold text-slate-600">
                Copias:
                <input
                  type="number"
                  min="1"
                  max="999"
                  step="1"
                  value={labelsToPrint}
                  onChange={(e) => setLabelsToPrint(e.target.value)}
                  className="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-slate-900"
                />
              </label>
            </div>
          ) : (
            <>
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
                        setPiecesInput('1');
                        setMoneyInput(String(Number(base.toFixed(2))));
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
                      <div className="mt-1 flex items-center gap-1">
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          value={moneyInput}
                          onChange={(e) => handleMoneyChange(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-bold text-slate-900"
                        />
                        <button
                          type="button"
                          onClick={() => handleAddMoneyDelta(quickStep)}
                          title={`Sumar +$${quickStep} al precio de la etiqueta`}
                          className="inline-flex h-[34px] w-[34px] flex-shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
                        >
                          <Plus size={15} />
                        </button>
                      </div>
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

              {mode === 'GRANEL' && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-emerald-50/70 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-emerald-900">Sumar precio:</span>
                    <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                      Paso $:
                      <input
                        type="number"
                        min="0.5"
                        step="0.5"
                        value={stepIncrement}
                        onChange={(e) => setStepIncrement(e.target.value)}
                        className="w-16 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs font-bold text-slate-900"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => handleAddMoneyDelta(-quickStep)}
                      className="inline-flex items-center gap-0.5 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                    >
                      <Minus size={11} /> ${quickStep}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddMoneyDelta(quickStep)}
                      className="inline-flex items-center gap-0.5 rounded-md border border-emerald-300 bg-emerald-100 px-2 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-200"
                    >
                      <Plus size={11} /> ${quickStep}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddMoneyDelta(10)}
                      className="rounded-md border border-emerald-200 bg-white px-2 py-1 text-[11px] font-bold text-emerald-800 hover:bg-emerald-50"
                    >
                      +$10
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddMoneyDelta(20)}
                      className="rounded-md border border-emerald-200 bg-white px-2 py-1 text-[11px] font-bold text-emerald-800 hover:bg-emerald-50"
                    >
                      +$20
                    </button>
                  </div>
                  <span className="font-mono text-[11px] font-bold text-emerald-900">
                    Total: ${Number(moneyInput || 0).toFixed(2)} · {Number(gramsInput || 0)}g
                  </span>
                </div>
              )}
            </>
          )}

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-slate-500">
              {mode === 'GRANEL'
                ? 'QR con COD1, peso e importe para venta automática.'
                : 'PZ: QR con COD1 únicamente y sin precio en etiqueta.'}
            </span>
            <Button type="button" onClick={handleAddJob}>
              <Plus size={14} /> Agregar etiqueta
            </Button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700">
              {mode === 'GRANEL' ? (
                <Scale size={14} className="text-emerald-600" />
              ) : (
                <PackageCheck size={14} className="text-emerald-600" />
              )}
              Etiquetas listas para rollo 58 mm ({totalLabels} en total)
            </span>
          </div>

          {jobs.length === 0 ? (
            <p className="py-5 text-center text-xs text-slate-400">
              Busca o escanea un producto y agrégalo para generar su etiqueta.
            </p>
          ) : (
            <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
              {jobs.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                >
                  <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center overflow-hidden rounded border border-slate-200 bg-white">
                    {item.imageUrl ? (
                      <img src={item.imageUrl} alt={item.productName} className="h-full w-full object-cover" />
                    ) : (
                      <ImageIcon size={15} className="text-slate-400" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-extrabold uppercase text-slate-900">
                      {item.productName}{' '}
                      <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                        {item.mode}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-600">
                      {item.mode === 'GRANEL'
                        ? `${formatMoneyShort(item.amountMoney)} · ${item.grams}g (${item.kg}kg) · COD1: ${item.barcode1}`
                        : `PZ · COD1: ${item.barcode1}`}{' '}
                      · ×{item.labelsToPrint}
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

          <div className="pt-1">
            <label className="block text-xs font-semibold text-slate-600">
              Ancho del rollo térmico (mm)
              <input
                type="number"
                min="44"
                max="80"
                step="1"
                value={rollWidthMm}
                onChange={(e) => setRollWidthMm(e.target.value)}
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

        <div className="max-h-[460px] flex-1 overflow-y-auto rounded-lg bg-white p-0 text-center">
          {jobs.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500">
              Vista previa centrada para rollo térmico de 58 mm con logo, QR, nombre en 1 renglón y línea de corte.
            </div>
          ) : (
            jobs.map((item) => {
              const singleLineName = abbreviateSingleLineName(item.productName, 22);
              const infoText =
                item.mode === 'GRANEL'
                  ? `${formatMoneyShort(item.amountMoney)} · ${item.grams}g (${item.kg}kg) · ${item.barcode1}`
                  : `PZ · ${item.barcode1}`;

              return (
                <div key={item.id} className="mx-auto w-full bg-white text-center text-black">
                  <div className="w-full pt-1">
                    <img
                      src={rollLogoSrc}
                      alt="Tienda Bienestar"
                      className="mx-auto h-11 w-auto max-w-[92%] object-contain"
                    />
                  </div>

                  <div className="my-1 flex w-full items-center justify-center">
                    {qrMap[item.id] ? (
                      <img src={qrMap[item.id]} alt={item.barcode1} className="mx-auto h-20 w-20 object-contain" />
                    ) : (
                      <div className="mx-auto flex h-20 w-20 items-center justify-center text-xs font-bold">
                        QR
                      </div>
                    )}
                  </div>

                  <div className="w-full truncate px-1 text-center text-xs font-black uppercase tracking-tight">
                    {singleLineName}
                  </div>
                  <div className="mt-0.5 w-full truncate px-1 text-center font-mono text-[10px] font-bold text-slate-700">
                    {infoText}
                  </div>
                  <div className="mx-auto mt-1 w-11/12 border-t-[1.5px] border-dashed border-black" />
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
