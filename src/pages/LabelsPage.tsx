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
import { printLabels, getProductCode, type LabelData } from '@/lib/labelPrint';
import { LABEL_PRINTER_STORAGE_KEY, defaultLabelTemplates, loadLabelTemplates, saveLabelTemplates, type LabelTemplate } from '@/lib/labelTemplates';
import { Camera, FileSpreadsheet, Image as ImageIcon, PackageSearch, Plus, Printer, Receipt, RefreshCw, Save, ScanLine, Trash2, X } from 'lucide-react';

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


const CODE128_PATTERNS = [
  '11011001100','11001101100','11001100110','10010011000','10010001100','10001001100',
  '10011001000','10011000100','10001100100','11001001000','11001000100','11000100100',
  '10110011100','10011011100','10011001110','10111001100','10011101100','10011100110',
  '11001110010','11001011100','11001001110','11011100100','11001110100','11101101110',
  '11101001100','11100101100','11100100110','11101100100','11100110100','11100110010',
  '11011011000','11011000110','11000110110','10100011000','10001011000','10001000110',
  '10110001000','10001101000','10001100010','11010001000','11000101000','11000100010',
  '10110111000','10110001110','10001101110','10111011000','10111000110','10001110110',
  '11101110110','11010001110','11000101110','11011101000','11011100010','11011101110',
  '11101011000','11101000110','11100010110','11101101000','11101100010','11100011010',
  '11101111010','11001000010','11110001010','10100110000','10100001100','10010110000',
  '10010000110','10000101100','10000100110','10110010000','10110000100','10011010000',
  '10011000010','10000110100','10000110010','11000010010','11001010000','11110111010',
  '11000010100','10001111010','10100111100','10010111100','10010011110','10111100100',
  '10011110100','10011110010','11110100100','11110010100','11110010010','11011011110',
  '11011110110','11110110110','10101111000','10100011110','10001011110','10111101000',
  '10111100010','11110101000','11110100010','10111011110','10111101110','11101011110',
  '11110101110','11010000100','11010010000','11010011100','1100011101011'
];


const EAN13_L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
const EAN13_G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
const EAN13_R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];
const EAN13_PARITY = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];

function encodeEan13Bits(code: string): string | null {
  if (!/^\d{12,13}$/.test(code)) return null;
  const digits = code.split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += digits[i] * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  if (digits.length === 13 && digits[12] !== check) return null;
  const full = digits.length === 13 ? digits : [...digits, check];
  const parity = EAN13_PARITY[full[0]];
  let bits = '101'; // Left guard
  for (let i = 1; i <= 6; i++) {
    const d = full[i];
    bits += parity[i - 1] === 'L' ? EAN13_L[d] : EAN13_G[d];
  }
  bits += '01010'; // Center guard
  for (let i = 7; i <= 12; i++) {
    bits += EAN13_R[full[i]];
  }
  bits += '101'; // Right guard
  return bits;
}

function encodeCode128BBits(rawValue: string): string {
  const clean = (rawValue || '0').replace(/[^\x20-\x7E]/g, '').trim() || '0';
  const codes: number[] = [104]; // Start Code B puro (compatible con 100% de escáneres)
  let checksum = 104;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i) - 32;
    const val = code >= 0 && code <= 94 ? code : 0;
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop
  return codes.map((c) => CODE128_PATTERNS[c] ?? '').join('');
}

function buildBarcodeDataUrl(rawValue: string): string {
  const clean = (rawValue || '0').replace(/[^\x20-\x7E]/g, '').trim() || '0';
  const bits = encodeCode128BBits(clean);
  const quiet = 10;
  const totalModules = bits.length + quiet * 2;
  const modulePx = 4;
  const width = totalModules * modulePx;
  const height = 96;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000000';

  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === '1') {
      ctx.fillRect((quiet + i) * modulePx, 0, modulePx, height);
    }
  }
  return canvas.toDataURL('image/png');
}

function abbreviateLongProductName(rawName: string, maxLen = 28): string {
  const upper = (rawName || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (upper.length <= maxLen) return upper;

  const replacements: Array<[RegExp, string]> = [
    [/\bACEITE\b/g, 'ACT.'],
    [/\bDE\s+OLIVO\b/g, 'OLIVO'],
    [/\bPURO\s+DE\s+SOYA\b/g, 'SOYA'],
    [/\bDE\b/g, ''],
    [/\bPARA\b/g, 'P/'],
    [/\bCON\b/g, 'C/'],
    [/\bNATURAL\b/g, 'NAT.'],
    [/\bORIGINAL\b/g, 'ORIG.'],
    [/\bESPECIAL\b/g, 'ESP.'],
    [/\bPRESENTACION\b/g, 'PRES.'],
    [/\bBOTELLA\b/g, 'BOT.'],
    [/\bSOBRE\b/g, 'SOB.'],
    [/\bPAQUETE\b/g, 'PAQ.'],
    [/\bREFRESCO\b/g, 'REF.'],
    [/\bDETERGENTE\b/g, 'DET.'],
    [/\bSHAMPOO\b/g, 'SHP.'],
    [/\bJABON\b/g, 'JAB.'],
    [/\bCHOCOLATE\b/g, 'CHOC.'],
    [/\bGALLETA(S)?\b/g, 'GAL.'],
    [/\bMERMELADA\b/g, 'MERM.'],
    [/\bCONDENSADA\b/g, 'COND.'],
    [/\bEVAPORADA\b/g, 'EVAP.'],
  ];

  let candidate = upper;
  for (const [pattern, short] of replacements) {
    if (candidate.length <= maxLen) break;
    candidate = candidate.replace(pattern, short).replace(/\s+/g, ' ').trim();
  }

  if (candidate.length <= maxLen) return candidate;
  const sliced = candidate.slice(0, maxLen - 1).trimEnd();
  const lastSpace = sliced.lastIndexOf(' ');
  const cleanCut = lastSpace >= Math.floor(maxLen * 0.55) ? sliced.slice(0, lastSpace) : sliced;
  return `${cleanCut}…`;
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
  codeMode?: 'code128' | 'qr';
  entries: Array<{ name: string; price: number; code: string; department: string; quantity: number; qrDataUrl?: string }>;
}): string {
  const mode = params.codeMode ?? 'qr';
  const rows: string[] = [];
  for (const entry of params.entries) {
    const copies = Math.max(1, Math.round(Number(entry.quantity) || 1));
    const codeImgSrc = mode === 'qr' && entry.qrDataUrl ? entry.qrDataUrl : buildBarcodeDataUrl(entry.code);
    const imgClass = mode === 'qr' ? 'roll-qr-img' : 'roll-barcode-img';
    const deptAbbr = getDepartmentAbbr4(entry.department);
    const singleLineName = abbreviateLongProductName(entry.name, 28);
    for (let i = 0; i < copies; i++) {
      rows.push(`
        <tr class="roll-label-row">
          <td class="roll-cell">
            <div class="roll-product">${escapeRollHtml(singleLineName)}</div>
            <div class="roll-body">
              <div class="roll-left">
                <div class="roll-barcode-wrap">
                  <img src="${codeImgSrc}" alt="${escapeRollHtml(entry.code)}" class="${imgClass}" />
                </div>
                <div class="roll-dept-wrap"><span class="roll-dept">${escapeRollHtml(deptAbbr)}</span></div>
              </div>
              <div class="roll-right">
                <div class="roll-price">${escapeRollHtml(formatRollPrice(entry.price))}</div>
                <div class="roll-code">${escapeRollHtml(entry.code)}</div>
              </div>
            </div>
          </td>
        </tr>
        <tr class="roll-sep-row">
          <td class="roll-sep-cell"><div class="roll-sep-rule"></div></td>
        </tr>
      `);
    }
  }

  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas en Rollo</title><style>
    @page { size: 58mm auto; margin: 0mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    html, body {
      width: 58mm;
      max-width: 58mm;
      margin: 0;
      padding: 0;
      background: #fff;
      color: #000;
      font-family: Arial, Helvetica, sans-serif;
    }
    .roll-table {
      width: 58mm;
      border-collapse: collapse;
      table-layout: fixed;
    }
    .roll-label-row, .roll-sep-row {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .roll-cell {
      width: 58mm;
      height: 50.8mm;
      min-height: 50.8mm;
      max-height: 50.8mm;
      padding: 2mm 2mm 1.5mm 2mm;
      text-align: center;
      vertical-align: top;
      overflow: hidden;
    }
    .roll-product {
      font-size: 12.5px;
      font-weight: 900;
      text-transform: uppercase;
      line-height: 1.15;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin-bottom: 1.5mm;
      text-align: center;
      width: 100%;
    }
    .roll-body {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 2mm;
      width: 100%;
      height: 41.5mm;
    }
    .roll-left {
      flex: 0 0 21mm;
      width: 21mm;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      height: 100%;
    }
    .roll-barcode-wrap {
      width: 100%;
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #fff;
      overflow: hidden;
    }
    .roll-barcode-img {
      max-width: 20mm;
      width: auto;
      height: 12mm;
      display: block;
      image-rendering: pixelated;
      image-rendering: crisp-edges;
    }
    .roll-qr-img {
      width: 19.5mm;
      height: 19.5mm;
      display: block;
      image-rendering: pixelated;
      image-rendering: crisp-edges;
    }
    .roll-dept-wrap {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: 0.8mm;
    }
    .roll-dept {
      font-family: Arial, Helvetica, sans-serif;
      font-size: 10.5px;
      font-weight: 900;
      letter-spacing: 0.5px;
      border: 2px solid #000;
      padding: 0.6mm 3mm;
      line-height: 1.05;
      white-space: nowrap;
      text-align: center;
    }
    .roll-right {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      align-items: center;
      height: 100%;
      padding-top: 0.5mm;
    }
    .roll-price {
      font-size: 56px;
      font-weight: 900;
      line-height: 0.9;
      margin-top: 0;
      margin-bottom: 0;
      letter-spacing: -1.4px;
      white-space: nowrap;
      text-align: center;
      transform: translateY(-2pt);
    }
    .roll-code {
      font-family: Arial, Helvetica, sans-serif;
      font-size: 11.5px;
      font-weight: 800;
      letter-spacing: 0.3px;
      line-height: 1.15;
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      width: 100%;
      margin-bottom: 0.5mm;
    }
    .roll-sep-cell {
      width: 58mm;
      padding: 0;
      line-height: 0;
    }
    .roll-sep-rule {
      width: 100%;
      height: 0;
      border-top: 2px dashed #000;
    }
    @media print {
      @page { size: 58mm auto; margin: 0mm; }
      html, body { width: 58mm; max-width: 58mm; margin: 0; padding: 0; }
    }
  </style></head><body><table class="roll-table" cellspacing="0" cellpadding="0"><tbody>${rows.join('')}</tbody></table><script>
    (function () {
      var printed = false;
      function goPrint() {
        if (printed) return;
        printed = true;
        try { window.print(); } catch (e) {}
      }
      if (document.readyState === 'complete') { setTimeout(goPrint, 200); }
      else { window.addEventListener('load', function () { setTimeout(goPrint, 200); }, { once: true }); }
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
  const [productInput, setProductInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [designerOpen, setDesignerOpen] = useState(false);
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
  const [rollCodeMode, setRollCodeMode] = useState<'code128' | 'qr'>('qr');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const productInputRef = useRef<HTMLInputElement>(null);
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

  const addProduct = useCallback((product: Product) => {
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
    setError(`No se encontró un producto con "${value}". Selecciona una coincidencia o revisa el código.`);
  };

  const setQuantity = (productId: string, quantity: number) => {
    const value = Math.max(1, Math.min(999, Math.round(quantity) || 1));
    setQueue((current) => current.map((item) => item.product.id === productId ? { ...item, quantity: value } : item));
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
      const entriesWithQr = await Promise.all(
        queue.map(async (item) => {
          const code = getProductCode(item.product);
          const qrDataUrl = rollCodeMode === 'qr'
            ? await QRCode.toDataURL(code, { margin: 2, width: 240, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } })
            : undefined;
          return {
            name: item.product.name,
            price: Number(item.product.sale_price ?? 0),
            code,
            department: departmentNames[item.product.department ?? ''] ?? item.product.department ?? item.product.category?.name ?? 'GRAL',
            quantity: item.quantity,
            qrDataUrl,
          };
        }),
      );
      const html = buildRollLabelsHtml({
        storeHeader: headerText,
        logoSrc,
        codeMode: rollCodeMode,
        entries: entriesWithQr,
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

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(320px,1fr)]">
        <div className="space-y-5">
          <Card className="p-4">
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Agregar producto</label>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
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
                    <div className="col-span-3 flex items-center justify-end gap-1 sm:col-auto sm:ml-auto"><button type="button" onClick={() => setQuantity(item.product.id, item.quantity - 1)} className="rounded-lg border border-slate-200 px-2.5 py-1 text-sm font-bold text-slate-600 hover:bg-slate-50" title="Restar"><span aria-hidden="true">−</span></button><input className={`${fieldClass} w-16 text-center`} type="number" min="1" max="999" value={item.quantity} onChange={(event) => setQuantity(item.product.id, Number(event.target.value))} /><button type="button" onClick={() => setQuantity(item.product.id, item.quantity + 1)} className="rounded-lg border border-slate-200 px-2.5 py-1 text-sm font-bold text-slate-600 hover:bg-slate-50" title="Sumar"><Plus size={15} /></button><button type="button" onClick={() => removeItem(item.product.id)} className="ml-2 rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Quitar"><X size={17} /></button></div>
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
            <label className="mb-1 mt-2.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Tipo de código en rollo
            </label>
            <select
              className={`${fieldClass} w-full`}
              value={rollCodeMode}
              onChange={(event) => setRollCodeMode(event.target.value as 'code128' | 'qr')}
            >
              <option value="code128">Código de barras (Code 128)</option>
              <option value="qr">Código QR (sin barras finas)</option>
            </select>
          </Card>

          {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}{message && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{message}</div>}

          <div className="space-y-2">
            <Button className="w-full" onClick={() => void handlePrint()} disabled={printing || exporting || queue.length === 0}>
              <Printer size={16} />
              {printing ? 'Imprimiendo...' : `Imprimir ${totalLabels} etiqueta(s)`}
            </Button>
            <Button className="w-full" variant="secondary" onClick={() => void handlePrintRoll()} disabled={printing || exporting || printingRoll || queue.length === 0}>
              <Receipt size={16} />
              {printingRoll ? 'Imprimiendo rollo...' : `Imprimir en rollo de ticket (${totalLabels})`}
            </Button>
            <Button className="w-full" variant="secondary" onClick={() => void handleExportExcel()} disabled={printing || exporting || printingRoll || queue.length === 0}>
              <FileSpreadsheet size={16} />
              {exporting ? 'Descargando plantilla...' : 'Descargar plantilla'}
            </Button>
          </div>
        </div>
      </div>

      <BarcodeScanner open={scannerOpen} onClose={() => setScannerOpen(false)} onDetect={(code) => { void handleProductInput(code); }} title="Escanear producto para etiquetas" />
      <LabelDesignerModal open={designerOpen} onClose={() => setDesignerOpen(false)} product={queue[0]?.product ?? null} template={activeTemplate ?? { id: 'fallback', name: 'Estándar 37.5 × 30 mm (Sin logo)', layout: defaultLabelTemplates()[0].layout, builtin: true }} onSaveTemplate={handleSaveTemplate} departmentNames={departmentNames} />
    </div>
  );
}
