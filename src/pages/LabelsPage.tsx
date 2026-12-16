import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import QRCode from 'qrcode';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { formatCurrency } from '@/lib/format';
import { matchesQuery, sanitizeFilterValue } from '@/lib/search';
import type { Product, Department } from '@/lib/types';
import { PageHeader, Card, EmptyState } from '@/components/ui';
import Button from '@/components/Button';
import BarcodeScanner from '@/components/BarcodeScanner';
import LabelDesignerModal from '@/components/LabelDesignerModal';
import LabelStripRollModal from '@/components/LabelStripRollModal';
import { printLabels, getProductCode, type LabelData } from '@/lib/labelPrint';
import { LABEL_PRINTER_STORAGE_KEY, defaultLabelTemplates, loadLabelTemplates, saveLabelTemplates, type LabelTemplate } from '@/lib/labelTemplates';
import { Camera, FileSpreadsheet, Image as ImageIcon, Layers, PackageSearch, Plus, Printer, Receipt, RefreshCw, Save, ScanLine, Scale, Trash2, X } from 'lucide-react';
import GranelLabelsTab from '../components/GranelLabelsTab';

interface QueueItem {
  product: Product;
  quantity: number;
}

interface PrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
}

interface SavedBatch {
  id: string;
  name: string;
  status: 'pending' | 'printed';
  total_labels: number;
  branch_id: string | null;
  created_at: string;
  printed_at: string | null;
}

interface SavedBatchItem {
  id: string;
  batch_id: string;
  product_id: string | null;
  product_name: string;
  product_image_url: string | null;
  product_code: string;
  department: string | null;
  sale_price: number;
  quantity: number;
  sort_order: number;
}

const fieldClass = 'rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-700 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/10';

const DEFAULT_ROLL_LOGO_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 115" width="360" height="115">
  <circle cx="58" cy="56" r="44" fill="#E8D8A6"/>
  <path d="M58 14 C69 27, 72 45, 62 63 C51 47, 49 28, 58 14 Z" fill="#A6822A"/>
  <path d="M22 33 C36 39, 43 52, 39 67 C25 60, 19 47, 22 33 Z" fill="#6B1435"/>
  <ellipse cx="33" cy="65" rx="13" ry="8" transform="rotate(18 33 65)" fill="#1E1E1E"/>
  <circle cx="77" cy="49" r="10" fill="#8C1D40"/>
  <circle cx="88" cy="62" r="9" fill="#8C1D40"/>
  <path d="M16 68 C42 66, 68 78, 96 92 C72 106, 36 104, 16 68 Z" fill="#134E3A"/>
  <path d="M44 96 C66 82, 86 78, 102 82 C90 100, 66 105, 44 96 Z" fill="#1B6B50"/>
  <text x="215" y="45" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="25" fill="#A6822A">Tienda</text>
  <text x="225" y="88" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="44" fill="#6B1435">Bienestar</text>
</svg>
`)}`;

function escapeRollHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (ch) => ({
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

function getRollPriceFontSize(priceText: string): number {
  const len = priceText.length;
  if (len <= 3) return 50;
  if (len === 4) return 44;
  if (len === 5) return 38;
  return 32;
}

function abbreviateRollProductName(rawName: string, maxLen = 28): string {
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

function buildRollLabelsHtml(params: {
  storeHeader: string;
  logoSrc: string;
  entries: Array<{ name: string; price: number; code: string; department?: string; quantity: number; qrDataUrl?: string }>;
}): string {
  const rows: string[] = [];
  for (const entry of params.entries) {
    const copies = Math.max(1, Math.round(Number(entry.quantity) || 1));
    const deptAbbr = getDepartmentAbbr4(entry.department);
    const qrSrc = entry.qrDataUrl || '';
    const displayProductName = abbreviateRollProductName(entry.name, 28);
    const priceText = formatRollPrice(entry.price);
    const priceFontPx = getRollPriceFontSize(priceText);
    for (let i = 0; i < copies; i++) {
      rows.push(`
        <tr>
          <td class="roll-cell">
            <div class="roll-product">${escapeRollHtml(displayProductName)}</div>
            <div class="roll-top-row">
              ${qrSrc ? `<img src="${qrSrc}" alt="${escapeRollHtml(entry.code)}" class="roll-qr" />` : `<div class="roll-qr-empty"></div>`}
              <div class="roll-price" style="font-size:${priceFontPx}px">${escapeRollHtml(priceText)}</div>
            </div>
            <div class="roll-bottom-row">
              <div class="roll-dept-box">${escapeRollHtml(deptAbbr)}</div>
              <div class="roll-code">${escapeRollHtml(entry.code)}</div>
            </div>
            <div class="roll-cut-line"></div>
          </td>
        </tr>
      `);
    }
  }

  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas en Rollo</title><style>
    @page { size: 46mm auto; margin: 0mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    html, body {
      width: 100%;
      max-width: 46mm;
      margin: 0;
      padding: 0;
      background: #fff;
      color: #000;
      font-family: Arial, Helvetica, sans-serif;
    }
    body { padding: 1mm 1.5mm 1mm 1mm; }
    .roll-table {
      width: 100%;
      border-collapse: collapse;
    }
    .roll-table tr {
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .roll-cell {
      width: 100%;
      padding: 1mm 1mm 0.5mm 1mm;
      text-align: center;
      vertical-align: middle;
    }
    .roll-product {
      font-size: 8.8px;
      font-weight: 900;
      text-transform: uppercase;
      line-height: 1.1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: clip;
      margin-bottom: 1mm;
      text-align: center;
      width: 100%;
    }
    .roll-top-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1.2mm;
      margin-bottom: 1.1mm;
    }
    .roll-qr {
      width: 11.5mm;
      height: 11.5mm;
      flex-shrink: 0;
      display: block;
      image-rendering: pixelated;
      image-rendering: crisp-edges;
    }
    .roll-qr-empty {
      width: 11.5mm;
      height: 11.5mm;
      flex-shrink: 0;
    }
    .roll-price {
      font-size: 50px;
      font-weight: 900;
      line-height: 0.92;
      letter-spacing: -1.5px;
      white-space: nowrap;
      text-align: center;
      flex: 1 1 auto;
    }
    .roll-bottom-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1.5mm;
      margin-bottom: 1.2mm;
    }
    .roll-dept-box {
      border: 1.5px solid #000;
      padding: 0.4mm 2mm;
      font-size: 8.5px;
      font-weight: 900;
      letter-spacing: 0.4px;
      line-height: 1.05;
      text-transform: uppercase;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .roll-code {
      font-family: 'Courier New', Courier, monospace;
      font-size: 8.5px;
      font-weight: 800;
      letter-spacing: 0.3px;
      line-height: 1.1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      text-align: right;
      flex: 1 1 auto;
    }
    .roll-cut-line {
      width: 100%;
      height: 0;
      border-top: 1.5px dashed #000;
      margin-top: 0.8mm;
    }
    @media print { html, body { width: 100%; max-width: 46mm; margin: 0; } }
  </style></head><body><table class="roll-table" cellspacing="0" cellpadding="0"><tbody>${rows.join('')}</tbody></table><script>
    (function () {
      function goPrint() { try { window.print(); } catch (e) {} }
      if (document.readyState === 'complete') { setTimeout(goPrint, 200); }
      else { window.addEventListener('load', function () { setTimeout(goPrint, 200); }); }
    })();
  <\/script></body></html>`;
}

async function loadAllActiveProducts(): Promise<Product[]> {
  const allProducts: Product[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('products')
      .select('*')
      .eq('active', true)
      .order('name')
      .range(from, from + 999);
    if (error) throw error;
    allProducts.push(...((data as Product[]) ?? []));
    if (!data || data.length < 1000) return allProducts;
  }
}

function buildLabelData(product: Product, price: number, department: string, qrDataUrl: string, logoDataUrl: string): LabelData {
  return { product, price, code: getProductCode(product), department, qrDataUrl, logoDataUrl };
}

function productFromBatchItem(item: SavedBatchItem): Product {
  return {
    id: item.product_id ?? item.id,
    sku: null,
    barcode: item.product_code,
    barcode_2: null,
    name: item.product_name,
    description: null,
    department: item.department,
    category_id: null,
    location_id: null,
    supplier_id: null,
    cost_price: 0,
    sale_price: Number(item.sale_price),
    price_2: 0,
    price_3: 0,
    tax_rate: 0,
    ieps_rate: 0,
    unit: 'pieza',
    bulk: false,
    track_inventory: false,
    prices_shared: true,
    is_package: false,
    image_url: item.product_image_url,
    active: true,
    favorite: false,
    acumula_puntos: false,
    deleted_at: null,
    deleted_by: null,
    created_at: new Date().toISOString(),
  };
}

function formatBatchDate(value: string): string {
  return new Date(value).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
}

function formatElaborationDateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = pad(date.getDate());
  const month = pad(date.getMonth() + 1);
  const year = date.getFullYear();
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  return `${day}/${month}/${year} ${hours}:${minutes}:${seconds}`;
}

export default function LabelsPage() {
  const { hasPermission } = useAuth();
  if (!hasPermission('products')) {
    return <EmptyState title="Sin acceso" description="No tienes permiso para usar el módulo de etiquetas." />;
  }
  return <LabelsPageContent />;
}

function LabelsPageContent() {
  const auth = useAuth() as {
    currentBranch?: { id?: string | null; name?: string | null } | null;
    user?: { name?: string | null; full_name?: string | null; email?: string | null } | null;
    profile?: { name?: string | null; full_name?: string | null } | null;
  };
  const { currentBranch } = auth;

  const [products, setProducts] = useState<Product[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [activeTab, setActiveTab] = useState<'precios' | 'granel'>('precios');
  const [productInput, setProductInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [designerOpen, setDesignerOpen] = useState(false);
  const [stripModalOpen, setStripModalOpen] = useState(false);
  const [templates, setTemplates] = useState<LabelTemplate[]>(() => [...defaultLabelTemplates(), ...loadLabelTemplates()]);
  const [activeTemplateId, setActiveTemplateId] = useState('builtin-standard-37x30');
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [printerName, setPrinterName] = useState('');
  const [printerError, setPrinterError] = useState<string | null>(null);
  const [batches, setBatches] = useState<SavedBatch[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [batchName, setBatchName] = useState(() => `Lote ${new Date().toLocaleDateString('es-MX')}`);
  const [loading, setLoading] = useState(true);
  const [loadingBatch, setLoadingBatch] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [printingRoll, setPrintingRoll] = useState(false);
  const [rollHeader, setRollHeader] = useState(() => currentBranch?.name?.trim() || 'OMETEPEC-TIENDA BIENESTAR 280');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanAlert, setScanAlert] = useState<string | null>(null);
  const [numpadTarget, setNumpadTarget] = useState<{ productId: string; productName: string; valueStr: string; replaceOnFirstDigit: boolean } | null>(null);
  const [numpadPos, setNumpadPos] = useState<{ x: number; y: number }>({ x: 24, y: 120 });
  const draggingNumpadRef = useRef<{ offsetX: number; offsetY: number } | null>(null);
  const productInputRef = useRef<HTMLInputElement>(null);
  const scanAlertTimerRef = useRef<number | null>(null);
  const loadedRef = useRef(false);

  const activeTemplate = useMemo(
    () => templates.find((template) => template.id === activeTemplateId) ?? templates[0],
    [templates, activeTemplateId],
  );
  const departmentNames = useMemo(
    () => Object.fromEntries(departments.map((department) => [department.code, department.name])),
    [departments],
  );
  const isElectron = Boolean(window.electronAPI?.printLabels);
  const totalLabels = queue.reduce((sum, item) => sum + item.quantity, 0);
  const suggestions = useMemo(() => {
    const query = productInput.trim();
    if (!query) return [];
    return products
      .filter((product) => product.active && matchesQuery(query, product.name, product.sku ?? '', product.barcode ?? '', product.barcode_2 ?? ''))
      .slice(0, 8);
  }, [products, productInput]);

  const loadBatches = useCallback(async () => {
    const { data, error: batchError } = await supabase
      .from('label_print_batches')
      .select('id, name, status, total_labels, branch_id, created_at, printed_at')
      .order('created_at', { ascending: false })
      .limit(30);
    if (batchError) {
      setError('No se pudieron cargar los lotes guardados.');
      return;
    }
    setBatches((data as SavedBatch[]) ?? []);
  }, []);

  useEffect(() => {
    const channel = supabase
      .channel('label-batches-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'label_print_batches' }, () => { void loadBatches(); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [loadBatches]);

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    void (async () => {
      try {
        const [loadedProducts, departmentResult] = await Promise.all([
          loadAllActiveProducts(),
          supabase.from('departments').select('*').order('name'),
        ]);
        if (departmentResult.error) throw departmentResult.error;
        setProducts(loadedProducts);
        setDepartments((departmentResult.data as Department[]) ?? []);
      } catch (cause) {
        console.error('label catalog load failed', cause);
        setError('No se pudo cargar el catálogo completo de productos.');
      } finally {
        setLoading(false);
        await loadBatches();
      }
    })();
  }, [loadBatches]);

  useEffect(() => {
    setPrinterName((current) => {
      try { return window.localStorage.getItem(LABEL_PRINTER_STORAGE_KEY) ?? current; } catch { return current; }
    });
  }, []);

  const refreshPrinters = useCallback(async () => {
    setPrinterError(null);
    if (!window.electronAPI?.getPrinters) {
      setPrinters([]);
      return;
    }
    try {
      const list = await window.electronAPI.getPrinters();
      setPrinters(list);
      let saved = '';
      try { saved = window.localStorage.getItem(LABEL_PRINTER_STORAGE_KEY) ?? ''; } catch { /* best effort */ }
      if (saved && !list.some((printer) => printer.name === saved)) {
        setPrinterError(`La impresora de etiquetas guardada no está conectada: ${saved}. Elige otra impresora.`);
      }
      setPrinterName((current) => current || saved || list.find((printer) => printer.isDefault)?.name || list[0]?.name || '');
    } catch {
      setPrinterError('No se pudieron detectar las impresoras instaladas.');
    }
  }, []);

  useEffect(() => { void refreshPrinters(); }, [refreshPrinters]);
  useEffect(() => {
    if (currentBranch?.name?.trim()) {
      setRollHeader((prev) => (prev === 'OMETEPEC-TIENDA BIENESTAR 280' ? currentBranch.name!.trim() : prev));
    }
  }, [currentBranch?.name]);

  const handlePrinterChange = (value: string) => {
    setPrinterName(value);
    setPrinterError(null);
    try { window.localStorage.setItem(LABEL_PRINTER_STORAGE_KEY, value); } catch { /* best effort */ }
  };

  const showScanAlert = useCallback((text: string, durationMs = 2200) => {
    setScanAlert(text);
    if (scanAlertTimerRef.current !== null) {
      window.clearTimeout(scanAlertTimerRef.current);
      scanAlertTimerRef.current = null;
    }
    scanAlertTimerRef.current = window.setTimeout(() => {
      setScanAlert(null);
      scanAlertTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (scanAlertTimerRef.current !== null) {
        window.clearTimeout(scanAlertTimerRef.current);
      }
    };
  }, []);

  const addProduct = useCallback((product: Product) => {
    setScanAlert(null);
    if (scanAlertTimerRef.current !== null) {
      window.clearTimeout(scanAlertTimerRef.current);
      scanAlertTimerRef.current = null;
    }
    setQueue((current) => {
      const existing = current.find((item) => item.product.id === product.id);
      if (existing) {
        return [
          { product, quantity: existing.quantity + 1 },
          ...current.filter((item) => item.product.id !== product.id),
        ];
      }
      return [{ product, quantity: 1 }, ...current];
    });
    setProductInput('');
    setMessage(null);
    setError(null);
    window.setTimeout(() => productInputRef.current?.focus(), 0);
  }, []);

  const findProductByCode = useCallback(async (raw: string): Promise<Product | null> => {
    const value = raw.trim();
    if (!value) return null;
    const normalized = value.toLowerCase();
    const localMatch = products.find((product) => [product.barcode, product.barcode_2, product.sku, product.name].some((candidate) => candidate?.trim().toLowerCase() === normalized));
    if (localMatch) return localMatch;
    const filter = sanitizeFilterValue(value);
    if (!filter) return null;
    const { data, error: lookupError } = await supabase
      .from('products')
      .select('*')
      .eq('active', true)
      .or(`barcode.eq.${filter},barcode_2.eq.${filter},sku.eq.${filter}`)
      .limit(1);
    if (lookupError) {
      console.error('label product lookup failed', lookupError);
      return null;
    }
    const match = ((data as Product[]) ?? [])[0] ?? null;
    if (match) setProducts((current) => current.some((product) => product.id === match.id) ? current : [...current, match]);
    return match;
  }, [products]);

  const handleProductInput = async (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    const product = await findProductByCode(value);
    if (product) {
      addProduct(product);
      return;
    }
    if (suggestions.length === 1) {
      addProduct(suggestions[0]);
      return;
    }
    setMessage(null);
    setError(null);
    showScanAlert(`VALIDAR ARTICULO AUN NO ESTA EN SISTEMA (${value})`, 2200);
    setProductInput('');
    window.setTimeout(() => productInputRef.current?.focus(), 0);
  };

  const setQuantity = (productId: string, quantity: number) => {
    const value = Math.max(1, Math.min(999, Math.round(quantity) || 1));
    setQueue((current) => current.map((item) => item.product.id === productId ? { ...item, quantity: value } : item));
  };

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!draggingNumpadRef.current) return;
      const nextX = Math.max(8, Math.min(window.innerWidth - 230, e.clientX - draggingNumpadRef.current.offsetX));
      const nextY = Math.max(8, Math.min(window.innerHeight - 310, e.clientY - draggingNumpadRef.current.offsetY));
      setNumpadPos({ x: nextX, y: nextY });
    };
    const handlePointerUp = () => {
      draggingNumpadRef.current = null;
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const openFloatingNumpad = (productId: string, productName: string, currentQty: number, anchorEl?: HTMLElement | null) => {
    if (anchorEl) {
      const rect = anchorEl.getBoundingClientRect();
      const x = Math.max(12, Math.min(window.innerWidth - 236, rect.left - 140));
      const y = Math.max(12, Math.min(window.innerHeight - 320, rect.bottom + 8));
      setNumpadPos({ x, y });
    }
    setNumpadTarget({
      productId,
      productName,
      valueStr: String(currentQty),
      replaceOnFirstDigit: true,
    });
  };

  const applyNumpadValue = (raw: string) => {
    if (!numpadTarget) return;
    const parsed = Math.max(1, Math.min(999, parseInt(raw || '1', 10) || 1));
    setQuantity(numpadTarget.productId, parsed);
    setNumpadTarget(null);
    window.setTimeout(() => productInputRef.current?.focus(), 0);
  };

  const pressNumpadDigit = (digit: string) => {
    setNumpadTarget((prev) => {
      if (!prev) return null;
      if (prev.replaceOnFirstDigit) {
        return { ...prev, valueStr: digit, replaceOnFirstDigit: false };
      }
      const next = `${prev.valueStr}${digit}`.replace(/^0+(?=\d)/, '');
      if (next.length > 3) return prev;
      return { ...prev, valueStr: next };
    });
  };

  const backspaceNumpad = () => {
    setNumpadTarget((prev) => {
      if (!prev) return null;
      const trimmed = prev.valueStr.slice(0, -1);
      return { ...prev, valueStr: trimmed || '1', replaceOnFirstDigit: false };
    });
  };

  const removeItem = (productId: string) => setQueue((current) => current.filter((item) => item.product.id !== productId));

  const saveBatch = async () => {
    setError(null);
    setMessage(null);
    if (queue.length === 0) { setError('Agrega productos antes de guardar un lote.'); return; }
    const name = batchName.trim() || `Lote ${new Date().toLocaleDateString('es-MX')}`;
    const { data: batch, error: batchError } = await supabase
      .from('label_print_batches')
      .insert({ name, branch_id: currentBranch?.id ?? null, total_labels: totalLabels })
      .select('id, name, status, total_labels, branch_id, created_at, printed_at')
      .maybeSingle();
    if (batchError || !batch) { setError('No se pudo guardar el lote.'); return; }
    const items = queue.map((item, index) => ({
      batch_id: batch.id,
      product_id: item.product.id,
      product_name: item.product.name,
      product_image_url: item.product.image_url,
      product_code: getProductCode(item.product),
      department: departmentNames[item.product.department ?? ''] ?? item.product.department ?? item.product.category?.name ?? null,
      sale_price: Number(item.product.sale_price),
      quantity: item.quantity,
      sort_order: index,
    }));
    const { error: itemsError } = await supabase.from('label_print_batch_items').insert(items);
    if (itemsError) {
      await supabase.from('label_print_batches').delete().eq('id', batch.id);
      setError('No se pudo guardar el contenido del lote.');
      return;
    }
    setSelectedBatchId(null);
    setQueue([]);
    setBatchName(`Lote ${new Date().toLocaleDateString('es-MX')}`);
    await loadBatches();
    setMessage(`Lote "${name}" guardado. Ya puedes abrirlo desde cualquier usuario o equipo de la sucursal. La cola quedó lista para un lote nuevo.`);
  };

  const loadBatch = async (batch: SavedBatch) => {
    setLoadingBatch(true);
    setError(null);
    const { data, error: itemsError } = await supabase
      .from('label_print_batch_items')
      .select('*')
      .eq('batch_id', batch.id)
      .order('sort_order');
    if (itemsError) {
      setError('No se pudo cargar ese lote.');
      setLoadingBatch(false);
      return;
    }
    const nextQueue = ((data as SavedBatchItem[]) ?? []).map((item) => {
      const current = item.product_id ? products.find((product) => product.id === item.product_id) : undefined;
      const product = current ? { ...current, name: item.product_name, image_url: item.product_image_url, sale_price: Number(item.sale_price), department: item.department } : productFromBatchItem(item);
      return { product, quantity: item.quantity };
    });
    setQueue(nextQueue);
    setSelectedBatchId(batch.id);
    setBatchName(batch.name);
    setMessage(`Lote "${batch.name}" cargado.`);
    setLoadingBatch(false);
    productInputRef.current?.focus();
  };

  const deleteBatch = async (batchId: string) => {
    const { error: deleteError } = await supabase.from('label_print_batches').delete().eq('id', batchId);
    if (deleteError) { setError('No se pudo eliminar el lote.'); return; }
    setBatches((current) => current.filter((batch) => batch.id !== batchId));
    if (selectedBatchId === batchId) setSelectedBatchId(null);
  };

  const handleSaveTemplate = (name: string, layout: LabelTemplate['layout']) => {
    const template: LabelTemplate = { id: `tpl-${Date.now()}`, name, layout };
    const next = [...templates, template];
    setTemplates(next);
    saveLabelTemplates(next.filter((item) => !item.builtin));
    setActiveTemplateId(template.id);
    setMessage(`Plantilla "${name}" guardada.`);
  };

  const handleDeleteTemplate = (templateId: string) => {
    const next = templates.filter((template) => template.id !== templateId);
    setTemplates(next);
    saveLabelTemplates(next.filter((item) => !item.builtin));
    if (activeTemplateId === templateId) setActiveTemplateId(next[0]?.id ?? '');
  };

  const markBatchPrintedIfSelected = async () => {
    if (!selectedBatchId) return;
    await supabase
      .from('label_print_batches')
      .update({ status: 'printed', printed_at: new Date().toISOString() })
      .eq('id', selectedBatchId);
    setBatches((current) =>
      current.map((batch) =>
        batch.id === selectedBatchId ? { ...batch, status: 'printed', printed_at: new Date().toISOString() } : batch
      )
    );
  };

  const handlePrint = async () => {
    setError(null);
    setMessage(null);
    if (queue.length === 0) { setError('La cola está vacía. Agrega productos o carga un lote guardado.'); return; }
    if (isElectron) {
      if (printers.length === 0) { setError('No hay una impresora disponible. Conecta la impresora de etiquetas y actualiza la lista.'); return; }
      if (!printerName || !printers.some((printer) => printer.name === printerName)) {
        setPrinterError(`Selecciona una impresora de etiquetas conectada antes de imprimir${printerName ? `: ${printerName}` : '.'}`);
        return;
      }
    }
    if (!activeTemplate) { setError('Selecciona una plantilla válida.'); return; }
    setPrinting(true);
    try {
      const logoDataUrl = (() => {
        try { return window.localStorage.getItem('pos_label_logo_data_url') ?? ''; } catch { return ''; }
      })();
      const labels: LabelData[] = [];
      for (const item of queue) {
        const qrDataUrl = await QRCode.toDataURL(getProductCode(item.product), { margin: 0, width: 220, color: { dark: '#000000', light: '#ffffff' } });
        const department = departmentNames[item.product.department ?? ''] ?? item.product.department ?? item.product.category?.name ?? '';
        for (let copy = 0; copy < item.quantity; copy++) labels.push(buildLabelData(item.product, Number(item.product.sale_price), department, qrDataUrl, logoDataUrl));
      }
      await printLabels(labels, activeTemplate.layout, printerName);
      await markBatchPrintedIfSelected();
      setMessage(`${totalLabels} etiqueta(s) enviadas a la impresora.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron imprimir las etiquetas.');
    } finally {
      setPrinting(false);
    }
  };

  const handlePrintRoll = async () => {
    setError(null);
    setMessage(null);
    if (queue.length === 0) {
      setError('La cola está vacía. Agrega productos o carga un lote guardado.');
      return;
    }
    setPrintingRoll(true);
    try {
      const logoSrc = (() => {
        try {
          return window.localStorage.getItem('pos_label_logo_data_url') || DEFAULT_ROLL_LOGO_SVG;
        } catch {
          return DEFAULT_ROLL_LOGO_SVG;
        }
      })();
      const headerText = (rollHeader.trim() || currentBranch?.name?.trim() || 'OMETEPEC-TIENDA BIENESTAR 280').toUpperCase();
      const entries = await Promise.all(
        queue.map(async (item) => {
          const code = getProductCode(item.product);
          const qrDataUrl = await QRCode.toDataURL(code, {
            margin: 0,
            width: 200,
            color: { dark: '#000000', light: '#ffffff' },
          });
          const department =
            departmentNames[item.product.department ?? ''] ??
            item.product.department ??
            item.product.category?.name ??
            'GRAL';
          return {
            name: item.product.name,
            price: Number(item.product.sale_price ?? 0),
            code,
            department,
            quantity: item.quantity,
            qrDataUrl,
          };
        }),
      );
      const html = buildRollLabelsHtml({
        storeHeader: headerText,
        logoSrc,
        entries,
      });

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

      await markBatchPrintedIfSelected();
      setMessage(`${totalLabels} etiqueta(s) enviadas en formato de rollo de ticket.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron imprimir las etiquetas en rollo de ticket.');
    } finally {
      setPrintingRoll(false);
    }
  };

  const handleExportExcel = async () => {
    setError(null);
    setMessage(null);
    if (queue.length === 0) {
      setError('La cola está vacía. Agrega productos o carga un lote guardado.');
      return;
    }

    setExporting(true);
    try {
      const employeeName = (
        auth.profile?.full_name ||
        auth.profile?.name ||
        auth.user?.full_name ||
        auth.user?.name ||
        'ISMAEL LEAL'
      ).toUpperCase();
      const timestamp = formatElaborationDateTime(new Date());

      const rows: Array<{
        CODIGO: string;
        PRODUCTO: string;
        PRECIO: string;
        DEPARTAMENTO: string;
        EMPLEADO: string;
        'FECHA Y HORA DE ELABORACION': string;
      }> = [];

      for (const item of queue) {
        const code = String(getProductCode(item.product) ?? '').trim();
        const name = String(item.product.name ?? '').toUpperCase();
        const priceFormatted = `$${Number(item.product.sale_price ?? 0).toFixed(2)}`;
        const dept = String(
          departmentNames[item.product.department ?? ''] ??
          item.product.department ??
          item.product.category?.name ??
          'SIN DEPARTAMENTO'
        ).toUpperCase();

        const copies = Math.max(1, Number(item.quantity) || 1);
        for (let copy = 0; copy < copies; copy++) {
          rows.push({
            CODIGO: code,
            PRODUCTO: name,
            PRECIO: priceFormatted,
            DEPARTAMENTO: dept,
            EMPLEADO: employeeName,
            'FECHA Y HORA DE ELABORACION': timestamp,
          });
        }
      }

      const worksheet = XLSX.utils.json_to_sheet(rows, {
        header: ['CODIGO', 'PRODUCTO', 'PRECIO', 'DEPARTAMENTO', 'EMPLEADO', 'FECHA Y HORA DE ELABORACION'],
      });
      worksheet['!cols'] = [
        { wch: 20 },
        { wch: 42 },
        { wch: 14 },
        { wch: 32 },
        { wch: 22 },
        { wch: 26 },
      ];

      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'ETIQUETAS');
      XLSX.writeFile(workbook, 'ETIQUETAS_DTB.xlsx');

      await markBatchPrintedIfSelected();
      setMessage(`Plantilla ETIQUETAS_DTB.xlsx descargada con ${rows.length} etiqueta(s).`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo descargar la plantilla ETIQUETAS_DTB.xlsx.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="p-4 lg:p-6">
      <PageHeader title="Etiquetas" subtitle="Usa el mismo control para lector USB, búsqueda o cámara. Imprime directo o descarga la plantilla." />

      <div className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('precios')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
            activeTab === 'precios'
              ? 'bg-slate-900 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          Etiquetas de Precios
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('granel')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
            activeTab === 'granel'
              ? 'bg-emerald-700 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          <Scale size={14} />
          Etiquetas Granel
        </button>
      </div>

      {activeTab === 'granel' ? (
        <div className="space-y-4">
          {message && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{message}</div>}
          <GranelLabelsTab
            products={products}
            onPrintedSuccess={async (count) => {
              setMessage(`${count} etiqueta(s) a granel / PZ enviada(s) en rollo.`);
            }}
          />
        </div>
      ) : (
      <>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(320px,1fr)]">
        <div className="space-y-5">
          <Card className="p-4">
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Agregar producto</label>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                {scanAlert && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="pointer-events-none absolute -top-9 left-0 z-30 max-w-full truncate rounded-lg border border-red-300 bg-red-600 px-3 py-1 text-xs font-extrabold tracking-wide text-white shadow-md"
                  >
                    {scanAlert}
                  </div>
                )}
                <input
                  ref={productInputRef}
                  className={`${fieldClass} w-full`}
                  value={productInput}
                  onChange={(event) => setProductInput(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void handleProductInput(productInput); } }}
                  placeholder="Escanea, escribe nombre/código y presiona Enter"
                  autoFocus
                  autoComplete="off"
                />
                {productInput.trim() && suggestions.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-20 mt-1 divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
                    {suggestions.map((product) => (
                      <button key={product.id} type="button" onClick={() => addProduct(product)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-emerald-50">
                        <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100">{product.image_url ? <img src={product.image_url} alt="" className="h-full w-full object-cover" /> : <ImageIcon size={15} className="text-slate-400" />}</div>
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-slate-700">{product.name}</span><span className="block text-xs text-slate-400">{getProductCode(product)} · {formatCurrency(Number(product.sale_price))}</span></span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <Button className="w-full flex-shrink-0 sm:w-auto" variant="secondary" onClick={() => setScannerOpen(true)} title="Escanear con cámara"><Camera size={17} /><span className="hidden sm:inline">Cámara</span><span className="sm:hidden">Escanear con cámara</span></Button>
            </div>
            <p className="mt-2 flex items-center gap-1.5 text-[11px] leading-4 text-slate-500"><ScanLine size={13} /> El lector USB funciona cuando este campo está enfocado; la cámara agrega el producto desde el celular.</p>
          </Card>

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
              <div className="text-sm font-bold text-slate-800">Cola de impresión · {queue.length} producto(s) · {totalLabels} etiqueta(s)</div>
              <div className="flex gap-2">{queue.length > 0 && <Button variant="secondary" size="sm" onClick={() => setQueue([])}>Vaciar cola</Button>}</div>
            </div>
            {loading ? <p className="px-4 py-8 text-center text-sm text-slate-500">Cargando catálogo...</p> : queue.length === 0 ? (
              <EmptyState title="Cola vacía" description="Escanea, busca o carga un lote guardado para comenzar." icon={<PackageSearch size={48} />} />
            ) : (
              <div className="divide-y divide-slate-100">
                {queue.map((item, index) => {
                  const department = departmentNames[item.product.department ?? ''] ?? item.product.department ?? item.product.category?.name ?? 'Sin departamento';
                  return <div key={item.product.id} className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-3 px-4 py-3 sm:flex sm:flex-wrap">
                    <span className="w-6 flex-shrink-0 text-xs font-semibold text-slate-400">{index + 1}</span>
                    <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-100">{item.product.image_url ? <img src={item.product.image_url} alt="" className="h-full w-full object-cover" /> : <ImageIcon size={18} className="text-slate-400" />}</div>
                    <div className="min-w-0"><div className="truncate text-sm font-semibold text-slate-800">{item.product.name}</div><div className="truncate text-xs text-slate-500">{getProductCode(item.product)} · {formatCurrency(Number(item.product.sale_price))} · Departamento: {department}</div></div>
                    <div className="col-span-3 flex items-center justify-end gap-1 sm:col-auto sm:ml-auto"><button type="button" onClick={() => setQuantity(item.product.id, item.quantity - 1)} className="rounded-lg border border-slate-200 px-2.5 py-1 text-sm font-bold text-slate-600 hover:bg-slate-50" title="Restar"><span aria-hidden="true">−</span></button><input
                      className={`${fieldClass} w-16 text-center`}
                      type="number"
                      min="1"
                      max="999"
                      value={item.quantity}
                      onFocus={(event) => openFloatingNumpad(item.product.id, item.product.name, item.quantity, event.currentTarget)}
                      onChange={(event) => setQuantity(item.product.id, Number(event.target.value))}
                    />
                    <button
                      type="button"
                      onClick={(event) => openFloatingNumpad(item.product.id, item.product.name, item.quantity, event.currentTarget)}
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-extrabold text-emerald-700 hover:bg-emerald-100"
                      title="Abrir teclado numérico flotante"
                    >
                      123
                    </button><button type="button" onClick={() => setQuantity(item.product.id, item.quantity + 1)} className="rounded-lg border border-slate-200 px-2.5 py-1 text-sm font-bold text-slate-600 hover:bg-slate-50" title="Sumar"><Plus size={15} /></button><button type="button" onClick={() => removeItem(item.product.id)} className="ml-2 rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Quitar"><X size={17} /></button></div>
                  </div>;
                })}
              </div>
            )}
          </Card>

          <Card className="p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3"><div><div className="text-sm font-bold text-slate-800">Guardar lote para imprimir después</div><p className="mt-1 text-xs text-slate-500">Guárdalo desde el celular y cárgalo aquí desde la computadora con la misma cuenta.</p></div><Save size={20} className="text-emerald-600" /></div>
            <div className="flex flex-col gap-2 sm:flex-row"><input className={`${fieldClass} min-w-0 flex-1`} value={batchName} onChange={(event) => setBatchName(event.target.value)} placeholder="Nombre del lote" /><Button className="w-full sm:w-auto" onClick={() => void saveBatch()} disabled={queue.length === 0}><Save size={15} /> Guardar lote</Button></div>
          </Card>
        </div>

        <div className="space-y-5">
          <Card className="p-4">
            <div className="mb-3 flex items-center justify-between gap-2"><div><div className="text-sm font-bold text-slate-800">Lotes guardados</div><p className="mt-1 text-xs text-slate-500">Pendientes y ya impresos de tu cuenta.</p></div><button type="button" onClick={() => void loadBatches()} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" title="Actualizar lotes"><RefreshCw size={16} /></button></div>
            {batches.length === 0 ? <p className="rounded-lg bg-slate-50 px-3 py-3 text-xs text-slate-500">Todavía no hay lotes guardados.</p> : <div className="max-h-64 space-y-2 overflow-y-auto">{batches.map((batch) => <div key={batch.id} className={`rounded-lg border p-3 ${selectedBatchId === batch.id ? 'border-emerald-300 bg-emerald-50/50' : 'border-slate-200'}`}><div className="flex items-start gap-2"><button type="button" onClick={() => void loadBatch(batch)} disabled={loadingBatch} className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-semibold text-slate-700">{batch.name}</span><span className="mt-1 block text-xs text-slate-500">{batch.total_labels} etiqueta(s) · {formatBatchDate(batch.created_at)} · {batch.status === 'printed' ? 'Impreso' : 'Pendiente'}</span></button><button type="button" onClick={() => void deleteBatch(batch.id)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Eliminar lote"><Trash2 size={15} /></button></div></div>)}</div>}
          </Card>

          <Card className="p-4">
            <div className="mb-3 text-sm font-bold text-slate-800">Plantilla</div>
            <select className={`${fieldClass} w-full`} value={activeTemplate?.id ?? ''} onChange={(event) => setActiveTemplateId(event.target.value)}>{templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}</select>
            <div className="mt-3 flex flex-wrap gap-2"><Button variant="secondary" size="sm" onClick={() => setDesignerOpen(true)}>Abrir diseñador de plantillas</Button>{activeTemplate && !activeTemplate.builtin && <Button variant="danger" size="sm" onClick={() => handleDeleteTemplate(activeTemplate.id)}>Eliminar plantilla</Button>}</div>
          </Card>

          <Card className="p-4">
            <div className="mb-3 flex items-center justify-between gap-2"><div className="text-sm font-bold text-slate-800">Impresora de etiquetas</div><button type="button" onClick={() => void refreshPrinters()} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" title="Actualizar impresoras"><RefreshCw size={16} /></button></div>
            {printers.length > 0 ? <select className={`${fieldClass} w-full`} value={printerName} onChange={(event) => handlePrinterChange(event.target.value)}><option value="">Selecciona una impresora</option>{printers.map((printer) => <option key={printer.name} value={printer.name}>{printer.displayName}{printer.isDefault ? ' · predeterminada del sistema' : ''}</option>)}</select> : <p className="text-xs text-slate-500">{isElectron ? 'No se detectaron impresoras instaladas.' : 'En el navegador se abrirá la vista previa; el programa de escritorio mostrará la impresora de etiquetas.'}</p>}
            <p className="mt-2 text-[11px] leading-4 text-slate-500">Esta selección solo se usa para etiquetas. No cambia la impresora de tickets ni la predeterminada de Windows.</p>{printerError && <div className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{printerError}</div>}
          </Card>

          <Card className="p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="text-sm font-bold text-slate-800">Respaldo en impresora de ticket (rollo)</div>
              <Receipt size={16} className="text-emerald-600" />
            </div>
            <p className="mb-2.5 text-xs text-slate-500">
              Segunda opción cuando falle la impresora de etiquetas: imprime cada copia en el rollo de ticket con encabezado, nombre, precio grande y código.
            </p>
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Encabezado del rollo
            </label>
            <input
              className={`${fieldClass} w-full`}
              value={rollHeader}
              onChange={(event) => setRollHeader(event.target.value)}
              placeholder="Ej. OMETEPEC-TIENDA BIENESTAR 280"
            />
          </Card>

          {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}{message && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{message}</div>}

          <div className="space-y-2">
            <Button className="w-full" onClick={() => void handlePrint()} disabled={printing || exporting || queue.length === 0}>
              <Printer size={16} />
              {printing ? 'Imprimiendo...' : `Imprimir ${totalLabels} etiqueta(s)`}
            </Button>
            <Button className="w-full" variant="secondary" onClick={() => setStripModalOpen(true)} disabled={printing || exporting || printingRoll || queue.length === 0}>
              <Layers size={16} />
              {`Configurar e imprimir en tira (${totalLabels})`}
            </Button>
            <Button className="w-full" variant="secondary" onClick={() => void handlePrintRoll()} disabled={printing || exporting || printingRoll || queue.length === 0}>
              <Receipt size={16} />
              {printingRoll ? 'Imprimiendo rollo...' : `Imprimir rápido en rollo (${totalLabels})`}
            </Button>
            <Button className="w-full" variant="secondary" onClick={() => void handleExportExcel()} disabled={printing || exporting || printingRoll || queue.length === 0}>
              <FileSpreadsheet size={16} />
              {exporting ? 'Descargando plantilla...' : 'Descargar plantilla'}
            </Button>
          </div>
        </div>
      </div>

      {numpadTarget && (
        <div
          style={{ left: `${numpadPos.x}px`, top: `${numpadPos.y}px` }}
          className="fixed z-50 w-56 rounded-xl border border-slate-300 bg-white p-2.5 shadow-2xl select-none"
        >
          <div
            onPointerDown={(e) => {
              draggingNumpadRef.current = {
                offsetX: e.clientX - numpadPos.x,
                offsetY: e.clientY - numpadPos.y,
              };
            }}
            className="mb-2 flex cursor-grab items-center justify-between rounded-lg bg-slate-800 px-2.5 py-1.5 text-white active:cursor-grabbing"
          >
            <span className="truncate text-[11px] font-bold tracking-wide">CANTIDAD · ARRASTRAR</span>
            <button
              type="button"
              onClick={() => setNumpadTarget(null)}
              className="rounded p-0.5 text-slate-300 hover:bg-slate-700 hover:text-white"
              title="Cerrar teclado"
            >
              <X size={14} />
            </button>
          </div>
          <div className="mb-2 truncate text-[11px] font-medium text-slate-500">{numpadTarget.productName}</div>
          <div className="mb-2.5 flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
            <span className="text-[11px] font-semibold uppercase text-slate-400">Copias</span>
            <span className="text-xl font-black text-slate-900">{numpadTarget.valueStr || '1'}</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {['7', '8', '9', '4', '5', '6', '1', '2', '3'].map((digit) => (
              <button
                key={digit}
                type="button"
                onClick={() => pressNumpadDigit(digit)}
                className="rounded-lg border border-slate-200 bg-white py-2 text-base font-extrabold text-slate-800 hover:bg-slate-100 active:bg-emerald-100"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              onClick={backspaceNumpad}
              className="rounded-lg border border-amber-200 bg-amber-50 py-2 text-xs font-extrabold text-amber-800 hover:bg-amber-100"
            >
              BORRAR
            </button>
            <button
              type="button"
              onClick={() => pressNumpadDigit('0')}
              className="rounded-lg border border-slate-200 bg-white py-2 text-base font-extrabold text-slate-800 hover:bg-slate-100 active:bg-emerald-100"
            >
              0
            </button>
            <button
              type="button"
              onClick={() => applyNumpadValue(numpadTarget.valueStr)}
              className="rounded-lg bg-emerald-600 py-2 text-xs font-extrabold text-white hover:bg-emerald-700"
            >
              OK
            </button>
          </div>
        </div>
      )}
      </>)}

      <BarcodeScanner open={scannerOpen} onClose={() => setScannerOpen(false)} onDetect={(code) => { void handleProductInput(code); }} title="Escanear producto para etiquetas" />
      <LabelDesignerModal open={designerOpen} onClose={() => setDesignerOpen(false)} product={queue[0]?.product ?? null} template={activeTemplate ?? { id: 'fallback', name: 'Estándar 37.5 × 30 mm (Sin logo)', layout: defaultLabelTemplates()[0].layout, builtin: true }} onSaveTemplate={handleSaveTemplate} departmentNames={departmentNames} />
      <LabelStripRollModal
        open={stripModalOpen}
        onClose={() => setStripModalOpen(false)}
        queue={queue}
        departmentNames={departmentNames}
        onPrintedSuccess={async (count) => {
          await markBatchPrintedIfSelected();
          setMessage(`${count} etiqueta(s) enviadas en formato de tira / rollo.`);
        }}
      />
    </div>
  );
}
