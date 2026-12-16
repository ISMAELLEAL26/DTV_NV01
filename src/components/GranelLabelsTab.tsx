import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Barcode, Image as ImageIcon, PackageCheck, Plus, Printer, RotateCcw, Scale, Search, Trash2, Upload } from 'lucide-react';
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

const CUSTOM_LOGO_STORAGE_KEY = 'dtv_granel_roll_logo_v1';

const DEFAULT_BIENESTAR_LOGO_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 200" width="680" height="200">
  <circle cx="96" cy="100" r="76" fill="#000000"/>
  <path d="M96 30 C112 52, 116 80, 102 108 C85 83, 82 54, 96 30 Z" fill="#FFFFFF"/>
  <path d="M44 58 C66 68, 76 88, 70 112 C48 101, 40 81, 44 58 Z" fill="#FFFFFF"/>
  <ellipse cx="62" cy="110" rx="18" ry="11" transform="rotate(18 62 110)" fill="#FFFFFF"/>
  <circle cx="126" cy="84" r="14" fill="#FFFFFF"/>
  <circle cx="142" cy="104" r="12" fill="#FFFFFF"/>
  <path d="M36 114 C74 110, 114 128, 154 150 C118 172, 66 168, 36 114 Z" fill="#FFFFFF"/>
  <text x="435" y="72" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="44" fill="#000000">Tienda</text>
  <text x="435" y="148" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-weight="800" font-size="86" letter-spacing="-1.5" fill="#000000">Bienestar</text>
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
    const legacy = window.localStorage.getItem('pos_label_logo_data_url');
    if (legacy && legacy.trim()) return legacy.trim();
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

function abbreviateSingleLineName(rawName: string, maxLen = 24): string {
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

/**
 * - Si es PZ: el QR contiene ÚNICAMENTE el Código de barras 1 (nada más).
 * - Si es GRANEL: el QR contiene el código de barras 1, gramos, kg e importe para venta automática.
 */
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
  const cleanName = abbreviateSingleLineName(params.name, 24).replace(/\|/g, '/');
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
        // ignore storage quota errors
      }
      setStatusMsg('Logo de etiqueta actualizado.');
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
    setStatusMsg('Logo restaurado al predeterminado de Tienda Bienestar.');
  };

  const applyProductSelection = (product: Product) => {
    setSelectedProduct(product);
    const b1 = getBarcode1Only(product);
    setManualBarcode1(b1);
    setManualName(abbreviateSingleLineName(product.name, 24));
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
    const shortName = abbreviateSingleLineName(rawName, 24) || barcode1;
    const imageUrl = selectedProduct?.image_url ?? null;
    const basePrice = Number(selectedProduct?.sale_price ?? manualUnitPrice) || 0;
    const copies = Math.max(1, Math.min(999, Math.round(Number(labelsToPrint) || 1)));

    if (!barcode1 && !shortName) {
      setStatusMsg('Escanea o busca un producto con Código de barras 1.');
      return;
    }

    if (mode === 'PZ') {
      const pcs = Math.max(1, Math.min(999, Math.round(Number(piecesInput) || 1)));
      const finalPrice = Number((basePrice * pcs).toFixed(2));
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
            width: 200,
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
          width: 240,
          color: { dark: '#000000', light: '#ffffff' },
        });
        qrById.set(item.id, qrUrl);
      }

      const cards: string[] = [];
      for (const item of jobs) {
        const qrSrc = qrById.get(item.id) ?? '';
        const count = Math.max(1, Math.min(999, Math.round(Number(item.labelsToPrint) || 1)));
        const singleLineName = abbreviateSingleLineName(item.productName, 24);
        const infoText =
          item.mode === 'GRANEL'
            ? `${formatMoneyShort(item.amountMoney)} · ${item.grams}g (${item.kg}kg) · ${item.barcode1}`
            : `PZ · ${item.barcode1}`;

        for (let i = 0; i < count; i++) {
          cards.push(`
            <div class="granel-strip-item">
              <div class="granel-logo-wrap">
                <img src="${activeLogoSrc}" alt="Tienda Bienestar" class="granel-logo" />
              </div>
              <div class="granel-qr-wrap">
                ${qrSrc ? `<img src="${qrSrc}" alt="${escapeHtml(item.barcode1)}" class="granel-qr" />` : ''}
              </div>
              <div class="granel-name">${escapeHtml(singleLineName)}</div>
              <div class="granel-info">${escapeHtml(infoText)}</div>
              <div class="granel-cut">----------------------------------------</div>
            </div>
          `);
        }
      }

      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas Granel</title><style>
        @page { size: ${rw}mm auto; margin: 0mm; }
        * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        html, body {
          width: 100%;
          max-width: ${rw}mm;
          margin: 0;
          padding: 0;
          background: #fff;
          color: #000;
          font-family: Arial, Helvetica, sans-serif;
          text-align: center;
        }
        .granel-strip-item {
          width: 100%;
          padding: 0;
          margin: 0;
          background: #fff;
          text-align: center;
          display: block;
          page-break-inside: avoid;
          break-inside: avoid;
        }
        .granel-logo-wrap {
          width: 100%;
          display: flex;
          justify-content: center;
          align-items: center;
          padding: 0;
          margin: 0;
        }
        .granel-logo {
          width: 100%;
          max-width: 100%;
          max-height: 12mm;
          height: auto;
          display: block;
          margin: 0 auto;
          object-fit: contain;
        }
        .granel-qr-wrap {
          width: 100%;
          display: flex;
          justify-content: center;
          align-items: center;
          margin: 0.4mm 0;
        }
        .granel-qr {
          width: 19mm;
          height: 19mm;
          display: block;
          margin: 0 auto;
          image-rendering: pixelated;
          image-rendering: crisp-edges;
        }
        .granel-name {
          width: 100%;
          font-size: 9.5px;
          font-weight: 900;
          text-transform: uppercase;
          line-height: 1.05;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: clip;
          text-align: center;
        }
        .granel-info {
          width: 100%;
          font-size: 7.5px;
          font-weight: 800;
          margin-top: 0.3mm;
          font-family: 'Courier New', Courier, monospace;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: clip;
          text-align: center;
        }
        .granel-cut {
          width: 100%;
          font-size: 8px;
          line-height: 1;
          letter-spacing: -0.6px;
          overflow: hidden;
          white-space: nowrap;
          margin: 0.5mm 0 0 0;
          padding: 0;
          text-align: center;
        }
        @media print {
          html, body {
            width: 100%;
            max-width: ${rw}mm;
            margin: 0;
            padding: 0;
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
      setStatusMsg(err instanceof Error ? err.message : 'No se pudo imprimir en rollo.');
    } finally {
      setPrinting(false);
    }
  };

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
                <Upload size={12} /> Cambiar logo
              </button>
              {rollLogoSrc !== DEFAULT_BIENESTAR_LOGO_SVG && (
                <button
                  type="button"
                  onClick={handleResetLogo}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-100"
                  title="Restaurar logo Tienda Bienestar"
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
                {matchingProducts.map((p) => (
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
                    <span className="ml-2 font-mono text-[11px] text-slate-500">
                      {getBarcode1Only(p) || 'SIN COD1'} · ${Number(p.sale_price ?? 0).toFixed(2)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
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
                <span className="flex-shrink-0 rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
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
              {mode === 'GRANEL' ? <Scale size={14} className="text-emerald-600" /> : <PackageCheck size={14} className="text-emerald-600" />}
              Etiquetas listas para rollo ({totalLabels} en total)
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
                        : `PZ · COD1: ${item.barcode1}`} · ×{item.labelsToPrint}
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

        <div className="max-h-[460px] flex-1 overflow-y-auto rounded-lg bg-white p-0">
          {jobs.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500">
              Vista previa centrada con logo de Tienda Bienestar, QR, nombre en 1 renglón y línea de corte.
            </div>
          ) : (
            jobs.map((item) => {
              const singleLineName = abbreviateSingleLineName(item.productName, 24);
              const infoText =
                item.mode === 'GRANEL'
                  ? `${formatMoneyShort(item.amountMoney)} · ${item.grams}g (${item.kg}kg) · ${item.barcode1}`
                  : `PZ · ${item.barcode1}`;

              return (
                <div key={item.id} className="w-full bg-white text-center text-black">
                  <div className="flex w-full justify-center">
                    <img
                      src={rollLogoSrc}
                      alt="Tienda Bienestar"
                      className="mx-auto h-11 w-full max-w-[230px] object-contain"
                    />
                  </div>

                  <div className="my-1 flex w-full items-center justify-center gap-2 px-2">
                    {item.imageUrl && (
                      <img
                        src={item.imageUrl}
                        alt={singleLineName}
                        className="h-12 w-12 rounded object-cover"
                      />
                    )}
                    {qrMap[item.id] ? (
                      <img src={qrMap[item.id]} alt={item.barcode1} className="h-20 w-20 object-contain" />
                    ) : (
                      <div className="flex h-20 w-20 items-center justify-center text-xs font-bold">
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
                  <div className="mt-1 overflow-hidden whitespace-nowrap text-center font-mono text-[10px] tracking-tighter text-slate-700">
                    ----------------------------------------
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
