import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { formatCurrency, formatDateTime, generateFolio } from '@/lib/format';
import type {
  Branch,
  Product,
  ProductBranchPrice,
  Purchase as BasePurchase,
  PurchaseItem,
  Supplier,
  SupplierOrder,
} from '@/lib/types';

type Purchase = BasePurchase & {
  notes?: string | Record<string, unknown> | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  cash_box_id?: string | null;
  payment_method?: string | null;
};

import Button from '@/components/Button';
import Modal from '@/components/Modal';
import { Field, Input, Select } from '@/components/Field';
import { SearchInput, Card, EmptyState, Spinner, Badge } from '@/components/ui';
import {
  Eye,
  Plus,
  Trash2,
  ScanLine,
  Search as SearchIcon,
  X,
  ArrowDown,
  ArrowUp,
  Minus,
  Download,
  Mail,
  Loader2,
  CheckCircle2,
  Printer,
  Truck,
  Calendar,
  Hash,
  CornerDownLeft,
  Image as ImageIcon,
  ArrowLeft,
  AlertTriangle,
  FileText,
  ChevronUp,
  ChevronDown,
  PackageCheck,
  Sparkles,
} from 'lucide-react';
import { sendBusinessEmail } from '@/services/emailService';
import { fetchCashReportRecipient } from '@/lib/cashReportEmail';
import { PROGRAM_LOGO } from '@/lib/branding';
import { generateQrDataUrl, printCashTicket } from '@/components/TicketPrint';
import { sanitizeFilterValue, searchAndRank } from '@/lib/search';
import { effectivePrices, fetchAllBranchPrices, saveProductPrices } from '@/lib/branchPrices';
import BienestarOrderModal from '@/components/BienestarOrderModal';

type Tab = 'purchases' | 'orders';
type PurchaseUnit = 'pieza' | 'caja' | 'media_caja' | 'granel';
type TaxType = 'sin_impuesto' | 'iva_16' | 'ieps_8' | 'iva_16_ieps_8';

interface LineItem {
  product_id: string;
  product_code?: string;
  product_name: string;
  purchase_unit: PurchaseUnit;
  box_count: string;
  pieces_per_box: string;
  box_price: string;
  piece_quantity: string;
  tax_type: TaxType;
  includes_tax: boolean;
  price_input: string;
  unit_label: string;
  original_cost_price: number | null;
  image_url: string | null;
}

interface RememberedPurchaseFormat {
  purchase_unit: PurchaseUnit;
  pieces_per_box: number;
  box_count: number;
  tax_type: TaxType;
  updatedAt: string;
}

interface ProductSupplierHistorySummary {
  lastSupplierId: string | null;
  lastSupplierName: string;
  lastUnitCost: number;
  lastDate: string;
  cheapestSupplierId: string | null;
  cheapestSupplierName: string;
  cheapestUnitCost: number;
}

const REMEMBERED_FORMATS_KEY = 'pdv_purchase_remembered_formats_v1';

function readRememberedFormats(): Record<string, RememberedPurchaseFormat> {
  try {
    const raw = localStorage.getItem(REMEMBERED_FORMATS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, RememberedPurchaseFormat>) : {};
  } catch {
    return {};
  }
}

function saveRememberedFormat(productId: string, entry: RememberedPurchaseFormat) {
  if (!productId) return;
  try {
    const current = readRememberedFormats();
    current[productId] = entry;
    localStorage.setItem(REMEMBERED_FORMATS_KEY, JSON.stringify(current));
  } catch {
    /* ignore */
  }
}

const blankLine = (): LineItem => ({
  product_id: '',
  product_code: '',
  product_name: '',
  purchase_unit: 'pieza',
  box_count: '1',
  pieces_per_box: '1',
  box_price: '0',
  piece_quantity: '1',
  tax_type: 'sin_impuesto',
  includes_tax: true,
  price_input: '0',
  unit_label: 'pieza',
  original_cost_price: null,
  image_url: null,
});

const taxRate = (type: TaxType): number => ({ sin_impuesto: 0, iva_16: 16, ieps_8: 8, iva_16_ieps_8: 24 }[type]);
const taxLabel = (type: TaxType): string => ({
  sin_impuesto: 'Sin impuesto',
  iva_16: 'IVA 16%',
  ieps_8: 'IEPS 8%',
  iva_16_ieps_8: 'IVA 16% + IEPS 8%',
}[type]);

function getHalfBoxPieces(piecesPerBox: number): number {
  const clean = Math.max(1, Number(piecesPerBox) || 1);
  return clean >= 2 ? Math.round(clean / 2) : 1;
}

function calculateLine(line: LineItem) {
  let pieces: number;
  let unitCostAfter = 0;
  const fullBoxPcs = Math.max(1, Number(line.pieces_per_box) || 1);

  if (line.purchase_unit === 'caja') {
    pieces = Math.max(0, Number(line.box_count) || 0) * fullBoxPcs;
    const boxTotal = Math.max(0, Number(line.box_price) || 0);
    unitCostAfter = pieces > 0 ? boxTotal / pieces : 0;
  } else if (line.purchase_unit === 'media_caja') {
    const halfPcs = getHalfBoxPieces(fullBoxPcs);
    const halfBoxes = Math.max(0, Number(line.box_count) || 0);
    pieces = halfBoxes * halfPcs;
    const fullBoxCost = Math.max(0, Number(line.box_price) || 0);
    const halfBoxCost = fullBoxCost > 0 ? (fullBoxCost * halfPcs) / fullBoxPcs : 0;
    unitCostAfter = pieces > 0 ? (halfBoxes * halfBoxCost) / pieces : 0;
  } else {
    pieces = Math.max(0, Number(line.piece_quantity) || 0);
    unitCostAfter = Math.max(0, Number(line.price_input) || 0);
  }
  const rate = taxRate(line.tax_type) / 100;
  const after = unitCostAfter;
  const before = rate > 0 ? after / (1 + rate) : after;
  return {
    pieces,
    before,
    after,
    tax: after - before,
    beforeTotal: before * pieces,
    afterTotal: after * pieces,
    taxTotal: (after - before) * pieces,
    unitCostAfter: after,
  };
}

interface PriceChangeEntry {
  product: Product;
  oldCost: number;
  newCost: number;
  diff: number;
  newSalePrice: string;
  newPrice2: string;
  newPrice3: string;
}

interface AppliedPriceChangeRecord {
  product_id: string;
  product_name: string;
  old_cost: number;
  new_cost: number;
  old_sale_price: number;
  new_sale_price: number;
  old_price_2: number;
  new_price_2: number;
  old_price_3: number;
  new_price_3: number;
  profit_per_piece: number;
  margin_pct: number;
}

interface PurchaseExtraMeta {
  payment_method?: string;
  cash_box_id?: string;
  cash_box_name?: string;
  cash_exit?: boolean;
  cash_register_id?: string | null;
  created_by_name?: string;
  created_by_contact?: string;
  source_order_folio?: string;
  applied_price_changes?: AppliedPriceChangeRecord[];
  cancel_reason?: string;
  cancelled_at?: string;
  cancelled_by?: string;
  refunded_to_cash?: boolean;
  stock_reverted?: boolean;
}

const NEW_PRODUCT_DRAFT_KEY = 'purchase_new_product_draft_v1';

interface NewProductDraftState {
  npName: string;
  npSku: string;
  npBarcode1: string;
  npBarcode2: string;
  npDepartment: string;
  npCategory: string;
  npSupplierId: string;
  npUnit: string;
  npTrackInventory: boolean;
  npBulk: boolean;
  npSharedPrices: boolean;
  npCost: string;
  npSalePrice: string;
  npTaxMode: 'iva_16' | 'ieps_8' | 'sin_impuesto';
  npMarginMode: 'porcentaje' | 'manual';
  npMarginPct: string;
  npImageUrl: string;
  npStockQty: string;
  npMinStock: string;
  npFavorite: boolean;
  npEarnPoints: boolean;
}

function saveNewProductDraft(data: NewProductDraftState) {
  try {
    const raw = JSON.stringify(data);
    localStorage.setItem(NEW_PRODUCT_DRAFT_KEY, raw);
    sessionStorage.setItem(NEW_PRODUCT_DRAFT_KEY, raw);
  } catch {
    /* ignore */
  }
}

function loadNewProductDraft(): NewProductDraftState | null {
  try {
    const raw = localStorage.getItem(NEW_PRODUCT_DRAFT_KEY) || sessionStorage.getItem(NEW_PRODUCT_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as NewProductDraftState;
    if (!parsed || (!parsed.npName?.trim() && !parsed.npBarcode1?.trim() && !parsed.npSku?.trim() && (!parsed.npCost || parsed.npCost === '0'))) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function clearNewProductDraft() {
  try {
    localStorage.removeItem(NEW_PRODUCT_DRAFT_KEY);
    sessionStorage.removeItem(NEW_PRODUCT_DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

const PRODUCT_IMAGE_CACHE_KEY = 'pdv_product_images_cache_v1';
const memoryProductImageCache: Record<string, string> = {};

function readCachedProductImages(): Record<string, string> {
  let storageMap: Record<string, string> = {};
  try {
    const raw = sessionStorage.getItem(PRODUCT_IMAGE_CACHE_KEY) || localStorage.getItem(PRODUCT_IMAGE_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        storageMap = parsed as Record<string, string>;
      }
    }
  } catch {
    storageMap = {};
  }
  return { ...storageMap, ...memoryProductImageCache };
}

function cacheProductImage(keys: Array<string | null | undefined>, url: string | null | undefined) {
  if (!url || !url.trim()) return;
  const cleanUrl = url.trim();
  const validKeys = keys.map((k) => (k ?? '').trim().toLowerCase()).filter(Boolean);
  if (validKeys.length === 0) return;

  for (const k of validKeys) {
    memoryProductImageCache[k] = cleanUrl;
  }

  try {
    const current = readCachedProductImages();
    for (const k of validKeys) {
      current[k] = cleanUrl;
    }
    const serialized = JSON.stringify(current);
    try {
      sessionStorage.setItem(PRODUCT_IMAGE_CACHE_KEY, serialized);
    } catch {
      /* sessionStorage full */
    }
    try {
      localStorage.setItem(PRODUCT_IMAGE_CACHE_KEY, serialized);
    } catch {
      const compact: Record<string, string> = {};
      for (const k of validKeys) compact[k] = cleanUrl;
      try {
        localStorage.setItem(PRODUCT_IMAGE_CACHE_KEY, JSON.stringify(compact));
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

function resolveCachedProductImage(
  product?: Partial<Product> | null,
  extraKeys: Array<string | null | undefined> = [],
  directUrl?: string | null,
): string | null {
  if (directUrl && directUrl.trim()) return directUrl.trim();
  if (product?.image_url && product.image_url.trim()) return product.image_url.trim();
  const map = readCachedProductImages();
  const lookupKeys = [
    product?.id,
    product?.barcode,
    product?.barcode_2,
    product?.sku,
    product?.name,
    ...extraKeys,
  ]
    .map((k) => (k ?? '').trim().toLowerCase())
    .filter(Boolean);
  for (const key of lookupKeys) {
    if (map[key]) return map[key];
  }
  return null;
}

const DRAFT_KEY = 'purchase_draft_v2';
const PRICE_CHANGE_DRAFT_KEY = 'purchase_price_change_draft_v1';

interface PriceChangeDraftState {
  folio: string;
  purchaseId?: string;
  branchId: string;
  items: PriceChangeEntry[];
  currentIndex: number;
  savedAt: string;
}

function loadPriceChangeDraft(branchId?: string): PriceChangeDraftState | null {
  try {
    const raw = localStorage.getItem(PRICE_CHANGE_DRAFT_KEY) || sessionStorage.getItem(PRICE_CHANGE_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PriceChangeDraftState;
    if (!parsed.items || parsed.items.length === 0) return null;
    if (branchId && parsed.branchId && parsed.branchId !== branchId) return null;
    return parsed;
  } catch {
    return null;
  }
}

function savePriceChangeDraft(state: PriceChangeDraftState) {
  try {
    const serialized = JSON.stringify(state);
    localStorage.setItem(PRICE_CHANGE_DRAFT_KEY, serialized);
    sessionStorage.setItem(PRICE_CHANGE_DRAFT_KEY, serialized);
  } catch {
    /* ignore */
  }
}

function clearPriceChangeDraft() {
  try {
    localStorage.removeItem(PRICE_CHANGE_DRAFT_KEY);
    sessionStorage.removeItem(PRICE_CHANGE_DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

function parsePurchaseMeta(notes: unknown): PurchaseExtraMeta {
  if (!notes) return {};
  if (typeof notes === 'object') return (notes as PurchaseExtraMeta) || {};
  if (typeof notes === 'string') {
    const trimmed = notes.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') return parsed as PurchaseExtraMeta;
    } catch {
      return { cancel_reason: trimmed };
    }
  }
  return {};
}

interface DraftState {
  tab: Tab;
  supplierId: string;
  lineItems: LineItem[];
  purchaseFolio?: string;
  purchaseDate?: string;
  paymentMethod?: string;
  cashBoxId?: string;
  cashExit?: boolean;
  sourceOrderId?: string | null;
}

interface CashBoxOption {
  id: string;
  name: string;
  registerId: string | null;
  active?: boolean;
}

interface PurchaseReceiptLine {
  product_id?: string;
  product_name: string;
  purchase_unit: PurchaseUnit;
  quantity: number;
  box_count: number;
  pieces_per_box: number;
  unit_cost_before_tax: number;
  unit_cost_after_tax: number;
  line_subtotal_before_tax: number;
  line_subtotal_after_tax: number;
  tax_amount: number;
  tax_type: TaxType;
}

interface PurchaseReceipt {
  folio: string;
  pdfUrl: string;
  pdfBase64: string;
  report: string;
  supplierName: string;
  branchName: string;
  payment: string;
  cashBox: string;
  subtotal: number;
  tax: number;
  total: number;
  cashExit: boolean;
  createdAt: string;
  userName: string;
  userContact: string;
  validationCode: string;
  lines: PurchaseReceiptLine[];
  pendingPriceChanges?: PriceChangeEntry[];
}

function loadDraft(): DraftState | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY) || localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DraftState;
    if (!parsed.lineItems || parsed.lineItems.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveDraft(state: DraftState) {
  try {
    const serialized = JSON.stringify(state);
    sessionStorage.setItem(DRAFT_KEY, serialized);
    localStorage.setItem(DRAFT_KEY, serialized);
  } catch {
    /* ignore */
  }
}

function clearDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

function priceComparisonLabel(original: number | null, newCost: number): { label: string; color: string; icon: React.ReactNode } {
  if (original == null || original === 0) return { label: 'Costo nuevo', color: 'text-emerald-700', icon: <Plus size={12} /> };
  const diff = newCost - original;
  if (Math.abs(diff) < 0.001) return { label: 'Mismo precio de compra', color: 'text-slate-500', icon: <Minus size={12} /> };
  if (diff > 0) return { label: `Más caro (+${formatCurrency(diff)})`, color: 'text-red-600', icon: <ArrowUp size={12} /> };
  return { label: `Más barato (${formatCurrency(diff)})`, color: 'text-emerald-700', icon: <ArrowDown size={12} /> };
}

function formatPresentationLabel(unit: PurchaseUnit, boxCount: number, piecesPerBox: number, qty: number): string {
  if (unit === 'caja') return `${boxCount} caja(s) x ${piecesPerBox}`;
  if (unit === 'media_caja') return `${boxCount} 1/2 caja(s) (${qty} pzas)`;
  return `${unit}`;
}

async function logoDataUrl(): Promise<string> {
  try {
    const response = await fetch(`${window.location.origin}${PROGRAM_LOGO}`);
    if (!response.ok) return '';
    const blob = await response.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });
  } catch {
    return '';
  }
}

async function buildPurchasePdfDocument({
  branchName,
  supplierName,
  folio,
  userName,
  userContact,
  lines,
  subtotal,
  tax,
  total,
  payment,
  cashBox,
  createdAt,
}: {
  branchName: string;
  supplierName: string;
  folio: string;
  userName: string;
  userContact: string;
  lines: PurchaseReceiptLine[];
  subtotal: number;
  tax: number;
  total: number;
  payment: string;
  cashBox: string;
  createdAt: string;
}): Promise<{ doc: jsPDF; url: string; pdfBase64: string; report: string; validationCode: string }> {
  const validationPayload = `${folio}|${createdAt}|${supplierName}|${total.toFixed(2)}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(validationPayload));
  const validationCode = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 24)
    .toUpperCase();
  const qrData = await generateQrDataUrl(
    `Compra ${folio}
Proveedor: ${supplierName}
Total: ${formatCurrency(total)}
Validación: ${validationCode}`,
  );
  const doc = new jsPDF({ unit: 'mm', format: 'letter' });
  const logo = await logoDataUrl();
  if (logo) {
    try {
      doc.addImage(logo, logo.includes('image/jpeg') ? 'JPEG' : 'PNG', 18, 14, 34, 17);
    } catch {
      /* logo optional */
    }
  }
  let y = 18;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(15, 118, 110);
  doc.text('Comprobante de compra', 58, y + 4);
  doc.setFontSize(10);
  doc.setTextColor(70, 70, 70);
  doc.setFont('helvetica', 'normal');
  doc.text(`Sucursal: ${branchName}`, 58, y + 11);
  doc.text(`Folio: ${folio}`, 58, y + 16);
  doc.text(`Fecha: ${createdAt}`, 58, y + 21);
  y = 48;
  doc.setDrawColor(220, 220, 220);
  doc.line(18, y, 198, y);
  y += 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('Proveedor', 18, y);
  doc.text('Usuario responsable', 112, y);
  doc.setFont('helvetica', 'normal');
  y += 6;
  doc.text(supplierName.slice(0, 42), 18, y);
  doc.text(userName.slice(0, 35), 112, y);
  y += 5;
  doc.setFontSize(8);
  doc.text(userContact.slice(0, 42), 112, y);
  y += 9;
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.text('Método de pago', 18, y);
  doc.text('Caja de salida', 112, y);
  doc.setFont('helvetica', 'normal');
  y += 6;
  doc.text(payment, 18, y);
  doc.text(cashBox || 'No aplica', 112, y);
  y += 10;
  doc.setFillColor(15, 118, 110);
  doc.rect(18, y - 5, 180, 8, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('Producto', 20, y);
  doc.text('Presentación', 85, y);
  doc.text('Cantidad', 122, y);
  doc.text('Impuesto', 145, y);
  doc.text('Total', 178, y);
  y += 8;
  doc.setTextColor(50, 50, 50);
  doc.setFont('helvetica', 'normal');
  lines.forEach((line) => {
    if (y > 258) {
      doc.addPage();
      y = 20;
    }
    const presentation = formatPresentationLabel(line.purchase_unit, line.box_count, line.pieces_per_box, line.quantity);
    doc.text(line.product_name.slice(0, 32), 20, y);
    doc.text(presentation.slice(0, 20), 85, y);
    doc.text(String(line.quantity), 122, y);
    doc.text(taxLabel(line.tax_type).slice(0, 18), 145, y);
    doc.text(formatCurrency(line.line_subtotal_after_tax), 178, y);
    y += 6;
  });
  y += 5;
  doc.line(112, y, 198, y);
  y += 7;
  doc.text('Subtotal', 145, y);
  doc.text(formatCurrency(subtotal), 178, y);
  y += 6;
  doc.text('Impuestos', 145, y);
  doc.text(formatCurrency(tax), 178, y);
  y += 7;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('TOTAL', 145, y);
  doc.text(formatCurrency(total), 178, y);
  y += 14;
  doc.setFontSize(8);
  doc.setTextColor(70, 70, 70);
  doc.setFont('helvetica', 'bold');
  doc.text('Cadena única de validación', 18, y);
  doc.setFont('helvetica', 'normal');
  y += 5;
  doc.text(validationCode, 18, y);
  if (qrData) {
    try {
      doc.addImage(qrData, 'PNG', 164, y - 14, 28, 28);
    } catch {
      /* QR optional */
    }
  }
  doc.setFontSize(8);
  doc.setTextColor(130, 130, 130);
  doc.text('Generado automáticamente por el sistema de punto de venta.', 18, 282);
  const report = `Compra ${folio}
Fecha: ${createdAt}
Sucursal: ${branchName}
Proveedor: ${supplierName}
Usuario: ${userName} (${userContact})
Método de pago: ${payment}
Caja de salida: ${cashBox || 'No aplica'}
Subtotal: ${formatCurrency(subtotal)}
Impuestos: ${formatCurrency(tax)}
Total: ${formatCurrency(total)}
Cadena de validación: ${validationCode}`;
  const dataUri = doc.output('datauristring');
  return { doc, url: String(doc.output('bloburl')), pdfBase64: dataUri.slice(dataUri.indexOf(',') + 1), report, validationCode };
}

export default function PurchasesPage({ initialTab = 'purchases' }: { initialTab?: Tab }) {
  const { user, profile, currentBranch } = useAuth();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [orders, setOrders] = useState<SupplierOrder[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [profilesById, setProfilesById] = useState<
    Record<string, { full_name?: string | null; name?: string | null; display_name?: string | null; email?: string | null; position?: string | null }>
  >({});
  const [branchPriceRows, setBranchPriceRows] = useState<ProductBranchPrice[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [selectedBranchFilter, setSelectedBranchFilter] = useState<string>('current');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [bienestarOpen, setBienestarOpen] = useState(false);

  const [productSupplierHistory, setProductSupplierHistory] = useState<Record<string, ProductSupplierHistorySummary>>({});
  const [rememberedFormats, setRememberedFormats] = useState<Record<string, RememberedPurchaseFormat>>(() => readRememberedFormats());
  const [sourceOrderId, setSourceOrderId] = useState<string | null>(null);
  const [receivingOrderId, setReceivingOrderId] = useState<string | null>(null);

  const [viewItem, setViewItem] = useState<Purchase | SupplierOrder | null>(null);
  const [viewType, setViewType] = useState<Tab>('purchases');
  const [viewItems, setViewItems] = useState<
    Array<
      PurchaseItem & {
        purchase_unit?: PurchaseUnit;
        box_count?: number;
        pieces_per_box?: number;
        tax_type?: TaxType;
        unit_cost_before_tax?: number;
        unit_cost_after_tax?: number;
        line_subtotal_before_tax?: number;
        line_subtotal_after_tax?: number;
        tax_amount?: number;
      }
    >
  >([]);
  const [viewLoading, setViewLoading] = useState(false);
  const [viewNotice, setViewNotice] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [deletingPurchase, setDeletingPurchase] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [lineItems, setLineItems] = useState<LineItem[]>([blankLine()]);
  const [hasDraft, setHasDraft] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [, setScannerLineIndex] = useState<number | null>(null);
  const [priceChanges, setPriceChanges] = useState<PriceChangeEntry[]>([]);
  const [priceChangeIndex, setPriceChangeIndex] = useState(0);
  const [priceChangeFolio, setPriceChangeFolio] = useState('');
  const [priceChangePurchaseId, setPriceChangePurchaseId] = useState<string | undefined>(undefined);
  const [priceChangeDraftAvailable, setPriceChangeDraftAvailable] = useState<PriceChangeDraftState | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [confirmingPriceChanges, setConfirmingPriceChanges] = useState(false);
  const [summaryModalOpen, setSummaryModalOpen] = useState(false);
  const [activeLineIndex, setActiveLineIndex] = useState(0);
  const [purchaseFolio, setPurchaseFolio] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = useState('efectivo');
  const [cashExit, setCashExit] = useState(true);
  const [cashBoxes, setCashBoxes] = useState<CashBoxOption[]>([]);
  const [cashBoxId, setCashBoxId] = useState('');
  const [purchaseReceipt, setPurchaseReceipt] = useState<PurchaseReceipt | null>(null);
  const [emailSending, setEmailSending] = useState(false);
  const [emailMessage, setEmailMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [recipientEmail, setRecipientEmail] = useState('');
  const [captureQuery, setCaptureQuery] = useState('');
  const [liveDropdownOpen, setLiveDropdownOpen] = useState(false);
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [supplierSearch, setSupplierSearch] = useState('');

  const [newProductOpen, setNewProductOpen] = useState(false);
  const [npName, setNpName] = useState('');
  const [npSku, setNpSku] = useState('');
  const [npBarcode1, setNpBarcode1] = useState('');
  const [npBarcode2, setNpBarcode2] = useState('');
  const [npDepartment, setNpDepartment] = useState('');
  const [npCategory, setNpCategory] = useState('');
  const [extraCategories, setExtraCategories] = useState<string[]>([]);
  const [extraDepartments, setExtraDepartments] = useState<string[]>([]);
  const [npSupplierId, setNpSupplierId] = useState('');
  const [npUnit, setNpUnit] = useState('pieza');
  const [npTrackInventory, setNpTrackInventory] = useState(true);
  const [npBulk, setNpBulk] = useState(false);
  const [npSharedPrices, setNpSharedPrices] = useState(true);
  const [npCost, setNpCost] = useState('0');
  const [npSalePrice, setNpSalePrice] = useState('0');
  const [npTaxMode, setNpTaxMode] = useState<'iva_16' | 'ieps_8' | 'sin_impuesto'>('iva_16');
  const [npMarginMode, setNpMarginMode] = useState<'porcentaje' | 'manual'>('porcentaje');
  const [npMarginPct, setNpMarginPct] = useState('0');
  const [npImageUrl, setNpImageUrl] = useState('');
  const [npPhotoFile, setNpPhotoFile] = useState<File | null>(null);
  const [npStockQty, setNpStockQty] = useState('0');
  const [npMinStock, setNpMinStock] = useState('0');
  const [npFavorite, setNpFavorite] = useState(false);
  const [npEarnPoints, setNpEarnPoints] = useState(true);
  const [npSaving, setNpSaving] = useState(false);
  const [npSavedSuccess, setNpSavedSuccess] = useState<{ product: Product; name: string } | null>(null);
  const [npDraftAvailable, setNpDraftAvailable] = useState(false);

  const [showCheckoutStep, setShowCheckoutStep] = useState(false);
  const [, setHighlightedLineIndex] = useState<number | null>(null);
  const quantityInputRef = useRef<HTMLInputElement | null>(null);
  const qtyFocusRef = useRef<HTMLInputElement | null>(null);
  const lineInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const captureSearchRef = useRef<HTMLInputElement | null>(null);
  const purchaseListScrollRef = useRef<HTMLDivElement | null>(null);
  const leftCaptureScrollRef = useRef<HTMLDivElement | null>(null);

  const isOwnerUser = useMemo(() => {
    const pObj = (profile ?? {}) as Record<string, unknown>;
    const roleStr = String(pObj.role ?? pObj.rol ?? pObj.user_role ?? pObj.position ?? '').toLowerCase();
    const nameStr = String(pObj.full_name ?? pObj.name ?? pObj.display_name ?? '').toLowerCase();
    const emailStr = String(user?.email ?? pObj.email ?? '').toLowerCase();
    if (
      roleStr.includes('admin') ||
      roleStr.includes('owner') ||
      roleStr.includes('dueño') ||
      roleStr.includes('encargado') ||
      roleStr.includes('gerente')
    ) {
      return true;
    }
    if (nameStr.includes('ismael') && nameStr.includes('leal')) return true;
    if (emailStr.includes('ismael')) return true;
    return false;
  }, [profile, user]);

  const branchNameById = useMemo(() => {
    const map = new Map<string, string>();
    if (currentBranch?.id && currentBranch?.name) map.set(currentBranch.id, currentBranch.name);
    for (const b of branches) {
      if (b?.id && b?.name) map.set(b.id, b.name);
    }
    return map;
  }, [branches, currentBranch]);

  const branchRowByProduct = useMemo(() => {
    const map = new Map<string, ProductBranchPrice>();
    for (const row of branchPriceRows) if (row.branch_id === currentBranch?.id) map.set(row.product_id, row);
    return map;
  }, [branchPriceRows, currentBranch]);

  const branchCost = (product: Product): number => effectivePrices(product, branchRowByProduct.get(product.id)).cost_price;

  const departments = useMemo(() => {
    const set = new Set(extraDepartments);
    for (const p of products) if (p.department && p.department.trim()) set.add(p.department.trim());
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [products, extraDepartments]);

  const categories = useMemo(() => {
    const set = new Set(extraCategories);
    for (const p of products) if (p.category && p.category.trim()) set.add(p.category.trim());
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [products, extraCategories]);

  const load = useCallback(async () => {
    if (!currentBranch) return;
    setLoading(true);
    const allProducts: Product[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error: prodErr } = await supabase
        .from('products')
        .select('*')
        .eq('active', true)
        .order('name')
        .range(from, from + 999);
      if (prodErr) {
        console.error(prodErr);
        break;
      }
      allProducts.push(...((data as Product[]) ?? []));
      if ((data ?? []).length < 1000) break;
    }

    const filterMode = isOwnerUser ? selectedBranchFilter : 'current';
    let purchasesQuery = supabase.from('purchases').select('*, supplier:suppliers(*)').order('created_at', { ascending: false }).limit(250);
    let ordersQuery = supabase.from('supplier_orders').select('*, supplier:suppliers(*)').order('created_at', { ascending: false }).limit(250);
    if (filterMode === 'current') {
      purchasesQuery = purchasesQuery.eq('branch_id', currentBranch.id);
      ordersQuery = ordersQuery.eq('branch_id', currentBranch.id);
    } else if (filterMode && filterMode !== 'all') {
      purchasesQuery = purchasesQuery.eq('branch_id', filterMode);
      ordersQuery = ordersQuery.eq('branch_id', filterMode);
    }

    const [{ data: purchaseRows }, { data: orderRows }, { data: supplierRows }, profileRes, catRes, deptRes, branchRes] = await Promise.all([
      purchasesQuery,
      ordersQuery,
      supabase.from('suppliers').select('*').order('name'),
      supabase.from('profiles').select('*').limit(1000),
      supabase.from('categories').select('*').limit(500),
      supabase.from('departments').select('*').limit(500),
      supabase.from('branches').select('*').order('name'),
    ]);

    if (!branchRes.error && Array.isArray(branchRes.data)) {
      setBranches(branchRes.data as Branch[]);
    }

    const profileMap: Record<
      string,
      { full_name?: string | null; name?: string | null; display_name?: string | null; email?: string | null; position?: string | null }
    > = {};
    if (!profileRes.error && Array.isArray(profileRes.data)) {
      for (const pr of profileRes.data as Array<Record<string, unknown>>) {
        const pid = String(pr.id ?? pr.user_id ?? '').trim();
        if (pid) {
          profileMap[pid] = {
            full_name: (pr.full_name as string | null) ?? null,
            name: (pr.name as string | null) ?? null,
            display_name: (pr.display_name as string | null) ?? null,
            email: (pr.email as string | null) ?? null,
            position: (pr.position as string | null) ?? null,
          };
        }
      }
    }
    setProfilesById(profileMap);

    const loadedCats: string[] = [];
    if (!catRes.error && Array.isArray(catRes.data)) {
      for (const row of catRes.data as Array<Record<string, unknown>>) {
        const val = String(row.name ?? row.title ?? row.category ?? '').trim();
        if (val) loadedCats.push(val);
      }
    }
    const loadedDepts: string[] = [];
    if (!deptRes.error && Array.isArray(deptRes.data)) {
      for (const row of deptRes.data as Array<Record<string, unknown>>) {
        const val = String(row.name ?? row.title ?? row.department ?? '').trim();
        if (val) loadedDepts.push(val);
      }
    }
    setExtraCategories(loadedCats);
    setExtraDepartments(loadedDepts);

    const safePurchases = (purchaseRows as Purchase[]) ?? [];
    const safeOrders = (orderRows as SupplierOrder[]) ?? [];
    const safeSuppliers = (supplierRows as Supplier[]) ?? [];

    setPurchases(safePurchases);
    setOrders(safeOrders);
    setSuppliers(safeSuppliers);

    try {
      const supplierById = new Map<string, string>();
      for (const s of safeSuppliers) {
        supplierById.set(s.id, s.commercial_name || s.name || 'Proveedor');
      }

      const purchaseMetaMap = new Map<string, { supplierId: string | null; supplierName: string; date: string; status: string }>();
      for (const p of safePurchases) {
        const supName = p.supplier?.commercial_name || p.supplier?.name || supplierById.get(p.supplier_id || '') || 'Proveedor';
        purchaseMetaMap.set(p.id, {
          supplierId: p.supplier_id ?? null,
          supplierName: supName,
          date: p.created_at || '',
          status: (p.status || '').toLowerCase(),
        });
      }

      const orderMetaMap = new Map<string, { supplierId: string | null; supplierName: string; date: string }>();
      for (const o of safeOrders) {
        const supName = o.supplier?.commercial_name || o.supplier?.name || supplierById.get(o.supplier_id || '') || 'Proveedor';
        orderMetaMap.set(o.id, {
          supplierId: o.supplier_id ?? null,
          supplierName: supName,
          date: o.created_at || '',
        });
      }

      const pIds = safePurchases.filter((p) => (p.status || '').toLowerCase() !== 'cancelada').map((p) => p.id);
      const oIds = safeOrders.map((o) => o.id);

      const [pItemsRes, oItemsRes] = await Promise.all([
        pIds.length > 0
          ? supabase
              .from('purchase_items')
              .select('purchase_id, product_id, quantity, unit_cost, unit_cost_after_tax, line_total, line_subtotal_after_tax')
              .in('purchase_id', pIds.slice(0, 150))
          : Promise.resolve({ data: [] }),
        oIds.length > 0
          ? supabase
              .from('supplier_order_items')
              .select('supplier_order_id, product_id, quantity, unit_cost, unit_cost_after_tax, line_total, line_subtotal_after_tax')
              .in('supplier_order_id', oIds.slice(0, 150))
          : Promise.resolve({ data: [] }),
      ]);

      const historyByProduct = new Map<
        string,
        {
          last: { supplierId: string | null; supplierName: string; unitCost: number; date: string; ts: number } | null;
          cheapestBySupplier: Map<string, { supplierId: string | null; supplierName: string; unitCost: number }>;
        }
      >();

      const registerRecord = (
        productId: string | null | undefined,
        supplierIdVal: string | null,
        supplierNameVal: string,
        rawUnitCost: number,
        qtyVal: number,
        rawLineTotal: number,
        dateStr: string,
      ) => {
        if (!productId) return;
        const unitCost = rawUnitCost > 0 ? rawUnitCost : qtyVal > 0 && rawLineTotal > 0 ? rawLineTotal / qtyVal : 0;
        if (unitCost <= 0) return;

        const ts = dateStr ? new Date(dateStr).getTime() || 0 : 0;
        const current = historyByProduct.get(productId) ?? {
          last: null,
          cheapestBySupplier: new Map(),
        };

        if (!current.last || ts >= current.last.ts) {
          current.last = {
            supplierId: supplierIdVal,
            supplierName: supplierNameVal,
            unitCost,
            date: dateStr,
            ts,
          };
        }

        const supKey = supplierIdVal || supplierNameVal;
        const prevSup = current.cheapestBySupplier.get(supKey);
        if (!prevSup || unitCost < prevSup.unitCost) {
          current.cheapestBySupplier.set(supKey, {
            supplierId: supplierIdVal,
            supplierName: supplierNameVal,
            unitCost,
          });
        }

        historyByProduct.set(productId, current);
      };

      for (const row of (pItemsRes.data as Array<Record<string, unknown>>) ?? []) {
        const meta = purchaseMetaMap.get(String(row.purchase_id ?? ''));
        if (!meta || meta.status === 'cancelada') continue;
        registerRecord(
          String(row.product_id ?? ''),
          meta.supplierId,
          meta.supplierName,
          Number(row.unit_cost_after_tax ?? row.unit_cost ?? 0),
          Number(row.quantity ?? 0),
          Number(row.line_subtotal_after_tax ?? row.line_total ?? 0),
          meta.date,
        );
      }

      for (const row of (oItemsRes.data as Array<Record<string, unknown>>) ?? []) {
        const meta = orderMetaMap.get(String(row.supplier_order_id ?? ''));
        if (!meta) continue;
        registerRecord(
          String(row.product_id ?? ''),
          meta.supplierId,
          meta.supplierName,
          Number(row.unit_cost_after_tax ?? row.unit_cost ?? 0),
          Number(row.quantity ?? 0),
          Number(row.line_subtotal_after_tax ?? row.line_total ?? 0),
          meta.date,
        );
      }

      const summaryMap: Record<string, ProductSupplierHistorySummary> = {};
      for (const [prodId, info] of historyByProduct.entries()) {
        let cheapest: { supplierId: string | null; supplierName: string; unitCost: number } | null = null;
        for (const entry of info.cheapestBySupplier.values()) {
          if (!cheapest || entry.unitCost < cheapest.unitCost) {
            cheapest = entry;
          }
        }
        summaryMap[prodId] = {
          lastSupplierId: info.last?.supplierId ?? null,
          lastSupplierName: info.last?.supplierName ?? 'Sin registro',
          lastUnitCost: info.last?.unitCost ?? 0,
          lastDate: info.last?.date ?? '',
          cheapestSupplierId: cheapest?.supplierId ?? null,
          cheapestSupplierName: cheapest?.supplierName ?? 'Sin registro',
          cheapestUnitCost: cheapest?.unitCost ?? 0,
        };
      }
      setProductSupplierHistory(summaryMap);
    } catch (histErr) {
      console.warn('supplier price history warning:', histErr);
    }

    const hydratedProducts = allProducts.map((p) => {
      const img = resolveCachedProductImage(p);
      return img && img !== p.image_url ? { ...p, image_url: img } : p;
    });
    setProducts(hydratedProducts);
    setBranchPriceRows(await fetchAllBranchPrices());
    setLoading(false);
  }, [currentBranch, isOwnerUser, selectedBranchFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const draft = loadDraft();
    if (draft) setHasDraft(true);
    const pcDraft = loadPriceChangeDraft(currentBranch?.id);
    if (pcDraft) setPriceChangeDraftAvailable(pcDraft);
    const npDraft = loadNewProductDraft();
    if (npDraft) setNpDraftAvailable(true);
  }, [currentBranch?.id]);

  useEffect(() => {
    if (reviewOpen && priceChanges.length > 0 && currentBranch) {
      savePriceChangeDraft({
        folio: priceChangeFolio || purchaseFolio || 'COMPRA',
        purchaseId: priceChangePurchaseId,
        branchId: currentBranch.id,
        items: priceChanges,
        currentIndex: priceChangeIndex,
        savedAt: new Date().toISOString(),
      });
    }
  }, [reviewOpen, priceChanges, priceChangeIndex, priceChangeFolio, priceChangePurchaseId, purchaseFolio, currentBranch]);

  useEffect(() => {
    if (!newProductOpen || npSavedSuccess) return;
    if (npName.trim() || npBarcode1.trim() || npSku.trim() || Number(npCost) > 0 || Number(npSalePrice) > 0) {
      saveNewProductDraft({
        npName,
        npSku,
        npBarcode1,
        npBarcode2,
        npDepartment,
        npCategory,
        npSupplierId,
        npUnit,
        npTrackInventory,
        npBulk,
        npSharedPrices,
        npCost,
        npSalePrice,
        npTaxMode,
        npMarginMode,
        npMarginPct,
        npImageUrl,
        npStockQty,
        npMinStock,
        npFavorite,
        npEarnPoints,
      });
      setNpDraftAvailable(true);
    }
  }, [
    newProductOpen,
    npSavedSuccess,
    npName,
    npSku,
    npBarcode1,
    npBarcode2,
    npDepartment,
    npCategory,
    npSupplierId,
    npUnit,
    npTrackInventory,
    npBulk,
    npSharedPrices,
    npCost,
    npSalePrice,
    npTaxMode,
    npMarginMode,
    npMarginPct,
    npImageUrl,
    npStockQty,
    npMinStock,
    npFavorite,
    npEarnPoints,
  ]);

  useEffect(() => {
    if (open && lineItems.length > 0) {
      saveDraft({
        tab,
        supplierId,
        lineItems,
        purchaseFolio,
        purchaseDate,
        paymentMethod,
        cashBoxId,
        cashExit,
        sourceOrderId,
      });
    }
  }, [tab, supplierId, lineItems, purchaseFolio, purchaseDate, paymentMethod, cashBoxId, cashExit, sourceOrderId, open]);

  useEffect(() => {
    const onBeforeUnload = () => {
      if (open && lineItems.length > 0) {
        saveDraft({
          tab,
          supplierId,
          lineItems,
          purchaseFolio,
          purchaseDate,
          paymentMethod,
          cashBoxId,
          cashExit,
          sourceOrderId,
        });
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [tab, supplierId, lineItems, purchaseFolio, purchaseDate, paymentMethod, cashBoxId, cashExit, sourceOrderId, open]);

  const filteredPurchases = useMemo(
    () =>
      searchAndRank(search, purchases, (item) => [
        item.folio ?? '',
        item.supplier?.name ?? '',
        branchNameById.get(String((item as { branch_id?: string }).branch_id ?? '')) ?? '',
      ]),
    [purchases, search, branchNameById],
  );

  const filteredOrders = useMemo(
    () =>
      searchAndRank(search, orders, (item) => [
        item.folio ?? '',
        item.supplier?.name ?? '',
        branchNameById.get(String((item as { branch_id?: string }).branch_id ?? '')) ?? '',
      ]),
    [orders, search, branchNameById],
  );

  const selectedSupplier = suppliers.find((supplier) => supplier.id === supplierId);
  const filteredSuppliers = useMemo(
    () => searchAndRank(supplierSearch, suppliers, (s) => [s.commercial_name ?? '', s.name ?? '', s.rfc ?? '']),
    [suppliers, supplierSearch],
  );

  const liveSearchProducts = useMemo(() => {
    if (!captureQuery.trim()) return [];
    return searchAndRank(captureQuery, products, (p) => [p.name ?? '', p.barcode ?? '', p.barcode_2 ?? '', p.sku ?? '']).slice(0, 15);
  }, [products, captureQuery]);

  const totals = lineItems.reduce(
    (summary, line) => {
      const value = calculateLine(line);
      return { before: summary.before + value.beforeTotal, after: summary.after + value.afterTotal, tax: summary.tax + value.taxTotal };
    },
    { before: 0, after: 0, tax: 0 },
  );

  const totalPartidas = useMemo(
    () => lineItems.filter((l) => Boolean(l.product_id) && calculateLine(l).pieces > 0).length,
    [lineItems],
  );

  const loadCashBoxes = useCallback(async (branchId: string) => {
    const [{ data: boxes, error: boxesError }, { data: occupied, error: occError }, { data: openRegisters }] = await Promise.all([
      supabase.from('cash_boxes').select('id, name, active').eq('branch_id', branchId).eq('active', true).order('name'),
      supabase.rpc('get_occupied_cash_boxes', { p_branch_id: branchId }),
      supabase.from('cash_registers').select('id, cash_box_id, status, closed_at').eq('branch_id', branchId).is('closed_at', null),
    ]);

    if (boxesError) {
      console.error('cash boxes load failed', boxesError);
      setCashBoxes([]);
      setError('No se pudieron cargar las cajas de la sucursal. Cierra y vuelve a abrir la pantalla.');
      return;
    }

    if (occError) {
      console.warn('get_occupied_cash_boxes warning, falling back to cash_registers:', occError);
    }

    const registerByBox = new Map<string, string>();
    for (const reg of (openRegisters as { id: string; cash_box_id?: string | null; status?: string | null; closed_at?: string | null }[]) ?? []) {
      const isClosedByStatus = (reg.status ?? '').toLowerCase() === 'cerrado' || (reg.status ?? '').toLowerCase() === 'closed';
      if (!isClosedByStatus && reg.cash_box_id && reg.id) {
        registerByBox.set(reg.cash_box_id, reg.id);
      }
    }
    for (const row of (occupied as { box_id?: string; cash_box_id?: string; register_id?: string; id?: string }[]) ?? []) {
      const boxKey = row.box_id ?? row.cash_box_id;
      const regKey = row.register_id ?? row.id;
      if (boxKey && regKey && !registerByBox.has(boxKey)) {
        registerByBox.set(boxKey, regKey);
      }
    }

    const mappedBoxes: CashBoxOption[] = ((boxes as { id: string; name: string; active?: boolean }[]) ?? [])
      .filter((box) => box.active !== false)
      .map((box) => ({
        id: box.id,
        name: box.name,
        active: box.active,
        registerId: registerByBox.get(box.id) ?? null,
      }));

    setCashBoxes(mappedBoxes);
    if (mappedBoxes.length === 1 && mappedBoxes[0].registerId) {
      setCashBoxId((prev) => prev || mappedBoxes[0].id);
    }
  }, []);

  const openNew = (type: Tab) => {
    setTab(type);
    setSupplierId('');
    setLineItems([blankLine()]);
    setError(null);
    setSourceOrderId(null);
    setActiveLineIndex(0);
    setPurchaseFolio(generateFolio(type === 'purchases' ? 'C' : 'P'));
    setPurchaseDate(new Date().toISOString().slice(0, 10));
    setPaymentMethod('efectivo');
    setCashExit(type === 'purchases');
    setCashBoxId('');
    setCaptureQuery('');
    setLiveDropdownOpen(false);
    setShowCheckoutStep(false);
    setEmailMessage(null);
    clearDraft();
    setHasDraft(false);
    setOpen(true);
    if (type === 'purchases' && currentBranch) void loadCashBoxes(currentBranch.id);
    window.setTimeout(() => captureSearchRef.current?.focus(), 30);
  };

  const loadOrderIntoEditor = async (order: SupplierOrder, targetTab: Tab) => {
    if (!currentBranch) return;
    setReceivingOrderId(order.id);
    setError(null);
    try {
      const { data: rawItems } = await supabase.from('supplier_order_items').select('*').eq('supplier_order_id', order.id);

      const items = (rawItems as Array<Record<string, unknown>>) ?? [];
      const mappedLines: LineItem[] = items.map((it) => {
        const pid = String(it.product_id ?? '');
        const prod = products.find((p) => p.id === pid);
        const qty = Math.max(0, Number(it.quantity ?? 1));
        const pUnit = (it.purchase_unit as PurchaseUnit) || (prod?.bulk ? 'granel' : 'pieza');
        const pBoxCount = Math.max(0, Number(it.box_count ?? 1));
        const pPerBox = Math.max(1, Number(it.pieces_per_box ?? 1));
        const unitAfter = Number(it.unit_cost_after_tax ?? it.unit_cost ?? (prod ? branchCost(prod) : 0));
        const tType =
          (it.tax_type as TaxType) ||
          (prod?.tax_rate === 16 && prod?.ieps_rate === 8
            ? 'iva_16_ieps_8'
            : prod?.tax_rate === 16
              ? 'iva_16'
              : prod?.ieps_rate === 8
                ? 'ieps_8'
                : 'sin_impuesto');
        const codeStr = prod?.barcode || prod?.sku || prod?.barcode_2 || '';
        const boxPriceVal = String((unitAfter * pPerBox).toFixed(2));

        return {
          product_id: pid,
          product_code: codeStr,
          product_name: String(it.product_name ?? prod?.name ?? 'Producto'),
          purchase_unit: pUnit,
          box_count: String(pBoxCount || 1),
          pieces_per_box: String(pPerBox),
          box_price: boxPriceVal,
          piece_quantity: String(qty || 1),
          tax_type: tType,
          includes_tax: true,
          price_input: String(unitAfter),
          unit_label: prod?.unit ?? 'pieza',
          original_cost_price: prod ? branchCost(prod) : unitAfter,
          image_url: resolveCachedProductImage(prod, [codeStr, String(it.product_name ?? '')]),
        };
      });

      setTab(targetTab);
      setSupplierId(order.supplier_id || '');
      setSourceOrderId(targetTab === 'purchases' ? order.id : null);
      setLineItems(mappedLines.length > 0 ? mappedLines : [blankLine()]);
      setActiveLineIndex(0);
      setPurchaseFolio(targetTab === 'purchases' ? generateFolio('C') : order.folio || generateFolio('P'));
      setPurchaseDate(new Date().toISOString().slice(0, 10));
      setPaymentMethod('efectivo');
      setCashExit(targetTab === 'purchases');
      setCashBoxId('');
      setShowCheckoutStep(false);
      setLiveDropdownOpen(false);
      setEmailMessage(null);
      setOpen(true);
      if (targetTab === 'purchases') {
        void loadCashBoxes(currentBranch.id);
      }
      window.setTimeout(() => captureSearchRef.current?.focus(), 40);
    } finally {
      setReceivingOrderId(null);
    }
  };

  const restoreDraft = () => {
    const draft = loadDraft();
    if (!draft) return;
    setTab(draft.tab);
    setSupplierId(draft.supplierId);
    setLineItems(draft.lineItems);
    setSourceOrderId(draft.sourceOrderId ?? null);
    if (draft.purchaseFolio) setPurchaseFolio(draft.purchaseFolio);
    if (draft.purchaseDate) setPurchaseDate(draft.purchaseDate);
    if (draft.paymentMethod) setPaymentMethod(draft.paymentMethod);
    if (draft.cashBoxId) setCashBoxId(draft.cashBoxId);
    if (typeof draft.cashExit === 'boolean') setCashExit(draft.cashExit);
    setError(null);
    setHasDraft(false);
    setShowCheckoutStep(false);
    setOpen(true);
    if (draft.tab === 'purchases' && currentBranch) void loadCashBoxes(currentBranch.id);
    window.setTimeout(() => captureSearchRef.current?.focus(), 30);
  };

  const discardDraft = () => {
    clearDraft();
    setHasDraft(false);
  };

  const closeModal = () => {
    if (lineItems.some((l) => Boolean(l.product_id)) || supplierId) {
      saveDraft({
        tab,
        supplierId,
        lineItems,
        purchaseFolio,
        purchaseDate,
        paymentMethod,
        cashBoxId,
        cashExit,
        sourceOrderId,
      });
      setHasDraft(true);
    }
    setOpen(false);
    setShowCheckoutStep(false);
    setLiveDropdownOpen(false);
  };

  const advanceToNextLineAfterSave = (index: number) => {
    const line = lineItems[index];
    if (!line || !line.product_id || calculateLine(line).pieces <= 0) {
      setError('Selecciona o escanea un producto y captura una cantidad válida.');
      return;
    }
    saveRememberedFormat(line.product_id, {
      purchase_unit: line.purchase_unit,
      pieces_per_box: Math.max(1, Number(line.pieces_per_box) || 1),
      box_count: Math.max(1, Number(line.box_count) || 1),
      tax_type: line.tax_type,
      updatedAt: new Date().toISOString(),
    });
    setRememberedFormats(readRememberedFormats());

    setError(null);
    setCaptureQuery('');
    setLiveDropdownOpen(false);
    const emptyIdx = lineItems.findIndex((l) => !l.product_id);
    if (emptyIdx >= 0) {
      setActiveLineIndex(emptyIdx);
    } else {
      const nextIdx = lineItems.length;
      setLineItems((prev) => [...prev, blankLine()]);
      setActiveLineIndex(nextIdx);
    }
    window.setTimeout(() => {
      captureSearchRef.current?.focus();
      captureSearchRef.current?.select();
    }, 25);
  };

  const removeLine = (index: number) => {
    setLineItems((previous) => {
      const next = previous.filter((_, current) => current !== index);
      return next.length > 0 ? next : [blankLine()];
    });
    setActiveLineIndex((current) => Math.max(0, Math.min(current, lineItems.length - 2)));
  };

  const updateLine = (index: number, key: keyof LineItem, value: string | boolean) =>
    setLineItems((previous) =>
      previous.map((line, current) => {
        if (current !== index) return line;
        if (key === 'product_id' && typeof value === 'string') {
          const product = products.find((item) => item.id === value);
          const isBulk = product?.bulk ?? false;
          const mem = value ? rememberedFormats[value] : undefined;
          const defaultTax: TaxType = mem?.tax_type
            ? mem.tax_type
            : product?.tax_rate === 16 && product.ieps_rate === 8
              ? 'iva_16_ieps_8'
              : product?.tax_rate === 16
                ? 'iva_16'
                : product?.ieps_rate === 8
                  ? 'ieps_8'
                  : 'sin_impuesto';
          const defaultUnit: PurchaseUnit = isBulk ? 'granel' : mem?.purchase_unit ?? 'pieza';
          const pPerBox = mem?.pieces_per_box && mem.pieces_per_box > 0 ? mem.pieces_per_box : Number(line.pieces_per_box || 1);
          const bCount = mem?.box_count && mem.box_count > 0 ? mem.box_count : Number(line.box_count || 1);
          const unitCostVal = product ? branchCost(product) : 0;

          return {
            ...line,
            product_id: value,
            product_code: product?.barcode || product?.sku || product?.barcode_2 || '',
            product_name: product?.name ?? '',
            image_url: resolveCachedProductImage(product, [line.product_code]),
            price_input: String(unitCostVal),
            box_count: String(bCount),
            pieces_per_box: String(pPerBox),
            box_price: String((unitCostVal * pPerBox).toFixed(2)),
            piece_quantity: defaultUnit === 'pieza' ? String(line.piece_quantity || '1') : String(bCount * pPerBox),
            tax_type: defaultTax,
            purchase_unit: defaultUnit,
            unit_label: product?.unit ?? 'pieza',
            original_cost_price: product ? unitCostVal : null,
          };
        }
        if (key === 'purchase_unit' && typeof value === 'string') {
          const nextUnit = value as PurchaseUnit;
          const pPerBox = Math.max(1, Number(line.pieces_per_box) || 1);
          const bCount = Math.max(0, Number(line.box_count) || 1);
          const pieceCost = Math.max(0, Number(line.price_input) || 0);
          const nextBoxPrice = Number(line.box_price) > 0 ? line.box_price : String((pieceCost * pPerBox).toFixed(2));
          const nextPieceQty =
            nextUnit === 'media_caja'
              ? String(bCount * getHalfBoxPieces(pPerBox))
              : nextUnit === 'caja'
                ? String(bCount * pPerBox)
                : line.piece_quantity;
          return {
            ...line,
            purchase_unit: nextUnit,
            box_price: nextBoxPrice,
            piece_quantity: nextPieceQty,
          };
        }
        if (key === 'box_price' && typeof value === 'string') {
          const pPerBox = Math.max(1, Number(line.pieces_per_box) || 1);
          const bCount = Math.max(0, Number(line.box_count) || 0);
          const boxTotal = Math.max(0, Number(value) || 0);
          const pieces = line.purchase_unit === 'media_caja' ? bCount * getHalfBoxPieces(pPerBox) : bCount * pPerBox;
          const pieceCost = pieces > 0 ? boxTotal / pieces : 0;
          return { ...line, box_price: value, price_input: pieceCost.toFixed(4) };
        }
        if (key === 'pieces_per_box' && typeof value === 'string') {
          const pPerBox = Math.max(1, Number(value) || 1);
          const bCount = Math.max(0, Number(line.box_count) || 0);
          const pieces = line.purchase_unit === 'media_caja' ? bCount * getHalfBoxPieces(pPerBox) : bCount * pPerBox;
          const boxTotal = Math.max(0, Number(line.box_price) || 0);
          const pieceCost = pieces > 0 ? boxTotal / pieces : 0;
          return { ...line, pieces_per_box: value, price_input: pieceCost.toFixed(4) };
        }
        if (key === 'box_count' && typeof value === 'string') {
          const pPerBox = Math.max(1, Number(line.pieces_per_box) || 1);
          const bCount = Math.max(0, Number(line.box_count) || 0);
          const pieces = line.purchase_unit === 'media_caja' ? bCount * getHalfBoxPieces(pPerBox) : bCount * pPerBox;
          const boxTotal = Math.max(0, Number(line.box_price) || 0);
          const pieceCost = pieces > 0 ? boxTotal / pieces : 0;
          return { ...line, box_count: value, price_input: pieceCost.toFixed(4) };
        }
        return { ...line, [key]: value };
      }),
    );

  const triggerProductHighlightAndFocusQty = (lineIndex: number, isBoxUnit = false) => {
    setHighlightedLineIndex(lineIndex);
    window.setTimeout(() => {
      if (isBoxUnit) {
        const boxEl = document.getElementById('purchase-box-count-input') as HTMLInputElement | null;
        if (boxEl) {
          boxEl.focus();
          try {
            boxEl.select();
          } catch {
            /* ignore */
          }
          return;
        }
      }
      const qtyEl = qtyFocusRef.current || quantityInputRef.current || lineInputRefs.current[lineIndex];
      if (qtyEl) {
        qtyEl.focus();
        try {
          qtyEl.select();
        } catch {
          /* ignore */
        }
      }
    }, 45);
  };

  const buildLineFromProduct = (product: Product, baseLine?: LineItem): LineItem => {
    const line = baseLine ?? blankLine();
    const isBulk = product.bulk ?? false;
    const cost = branchCost(product);
    const mem = rememberedFormats[product.id];
    const defaultUnit: PurchaseUnit = isBulk ? 'granel' : mem?.purchase_unit ?? 'pieza';
    const piecesPerBox = mem?.pieces_per_box && mem.pieces_per_box > 0 ? mem.pieces_per_box : Number(line.pieces_per_box || 1);
    const boxCountVal = mem?.box_count && mem.box_count > 0 ? mem.box_count : Number(line.box_count || 1);
    const codeStr = product.barcode || product.sku || product.barcode_2 || '';
    const defaultTax: TaxType = mem?.tax_type
      ? mem.tax_type
      : product.tax_rate === 16 && product.ieps_rate === 8
        ? 'iva_16_ieps_8'
        : product.tax_rate === 16
          ? 'iva_16'
          : product.ieps_rate === 8
            ? 'ieps_8'
            : 'sin_impuesto';

    return {
      ...line,
      product_id: product.id,
      product_code: codeStr,
      product_name: product.name,
      image_url: resolveCachedProductImage(product, [codeStr, product.name, line.product_code]),
      price_input: String(cost),
      box_count: String(boxCountVal),
      pieces_per_box: String(piecesPerBox),
      box_price: String((cost * piecesPerBox).toFixed(2)),
      piece_quantity: defaultUnit === 'pieza' ? '1' : String(boxCountVal * piecesPerBox),
      tax_type: defaultTax,
      purchase_unit: defaultUnit,
      unit_label: product.unit ?? 'pieza',
      original_cost_price: cost,
    };
  };

  const applyProductToLine = (product: Product, lineIndex: number) => {
    setLineItems((prev) => {
      const targetBase = prev[lineIndex] && prev[lineIndex].product_id === product.id ? prev[lineIndex] : blankLine();
      const newEntry = buildLineFromProduct(product, targetBase);
      const existingProducts = prev.filter((l, idx) => Boolean(l.product_id) && idx !== lineIndex);
      return [newEntry, ...existingProducts];
    });
    setActiveLineIndex(0);
    setCaptureQuery('');
    setLiveDropdownOpen(false);
    const mem = rememberedFormats[product.id];
    const isBox = mem?.purchase_unit === 'caja' || mem?.purchase_unit === 'media_caja';
    triggerProductHighlightAndFocusQty(0, isBox);
  };

  const applySuggestedSupplierCostToLine = (lineIndex: number, targetSupplierId: string | null, unitCost: number) => {
    if (unitCost <= 0) return;
    if (targetSupplierId) {
      setSupplierId(targetSupplierId);
    }
    setLineItems((prev) =>
      prev.map((line, idx) => {
        if (idx !== lineIndex) return line;
        const pPerBox = Math.max(1, Number(line.pieces_per_box) || 1);
        const bCount = Math.max(0, Number(line.box_count) || 1);
        const pieces =
          line.purchase_unit === 'media_caja'
            ? bCount * getHalfBoxPieces(pPerBox)
            : line.purchase_unit === 'caja'
              ? bCount * pPerBox
              : Math.max(0, Number(line.piece_quantity) || 1);
        const totalForBox = line.purchase_unit === 'caja' || line.purchase_unit === 'media_caja' ? unitCost * Math.max(1, pieces) : unitCost * pPerBox;
        return {
          ...line,
          price_input: unitCost.toFixed(4),
          box_price: totalForBox.toFixed(2),
        };
      }),
    );
  };

  const openScannerForLine = (lineIndex: number) => {
    setScannerLineIndex(lineIndex);
    setScannerOpen(true);
  };

  const findProductByCode = async (code: string): Promise<Product | null> => {
    const trimmed = sanitizeFilterValue(code);
    if (!trimmed) return null;
    const localMatch = products.find((p) =>
      [p.barcode, p.barcode_2, p.sku].some((value) => value?.trim().toLowerCase() === trimmed.toLowerCase()),
    );
    if (localMatch) return localMatch;
    const { data, error: productError } = await supabase
      .from('products')
      .select('*')
      .eq('active', true)
      .or(`barcode.eq.${trimmed},barcode_2.eq.${trimmed},sku.eq.${trimmed}`)
      .maybeSingle();
    if (productError || !data) {
      if (productError) console.error('product code lookup failed', productError);
      return null;
    }
    const product = data as Product;
    setProducts((prev) => (prev.some((p) => p.id === product.id) ? prev : [...prev, product]));
    return product;
  };

  const handleScan = async (code: string) => {
    if (!code.trim()) return;
    const product = await findProductByCode(code);
    if (product) {
      applyProductToLine(product, -1);
    }
    setScannerOpen(false);
    setScannerLineIndex(null);
  };

  const handleCaptureSearchSubmit = async () => {
    const raw = captureQuery.trim();
    if (!raw) {
      setLiveDropdownOpen(true);
      return;
    }
    const exactProduct = await findProductByCode(raw);
    if (exactProduct) {
      applyProductToLine(exactProduct, -1);
      return;
    }
    setLiveDropdownOpen(true);
  };

  const resetNewProductFields = (initialCode = '') => {
    const clean = initialCode.trim();
    setNpName('');
    setNpSku(clean);
    setNpBarcode1(clean);
    setNpBarcode2('');
    setNpDepartment(departments[0] ?? '');
    setNpCategory(categories[0] ?? '');
    setNpSupplierId(supplierId || '');
    setNpUnit('pieza');
    setNpTrackInventory(true);
    setNpBulk(false);
    setNpSharedPrices(true);
    setNpCost('0');
    setNpSalePrice('0');
    setNpTaxMode('iva_16');
    setNpMarginMode('porcentaje');
    setNpMarginPct('0');
    setNpImageUrl('');
    setNpPhotoFile(null);
    setNpStockQty('0');
    setNpMinStock('0');
    setNpFavorite(false);
    setNpEarnPoints(true);
    setNpSavedSuccess(null);
  };

  const restoreNewProductDraft = () => {
    const d = loadNewProductDraft();
    if (!d) return;
    setNpName(d.npName || '');
    setNpSku(d.npSku || '');
    setNpBarcode1(d.npBarcode1 || '');
    setNpBarcode2(d.npBarcode2 || '');
    setNpDepartment(d.npDepartment || '');
    setNpCategory(d.npCategory || '');
    setNpSupplierId(d.npSupplierId || supplierId || '');
    setNpUnit(d.npUnit || 'pieza');
    setNpTrackInventory(d.npTrackInventory ?? true);
    setNpBulk(d.npBulk ?? false);
    setNpSharedPrices(d.npSharedPrices ?? true);
    setNpCost(d.npCost || '0');
    setNpSalePrice(d.npSalePrice || '0');
    setNpTaxMode(d.npTaxMode || 'iva_16');
    setNpMarginMode(d.npMarginMode || 'porcentaje');
    setNpMarginPct(d.npMarginPct || '0');
    setNpImageUrl(d.npImageUrl || '');
    setNpStockQty(d.npStockQty || '0');
    setNpMinStock(d.npMinStock || '0');
    setNpFavorite(d.npFavorite ?? false);
    setNpEarnPoints(d.npEarnPoints ?? true);
    setNpSavedSuccess(null);
    setNpDraftAvailable(false);
    setNewProductOpen(true);
  };

  const openFullNewProductModal = (initialCode: string) => {
    const existingDraft = loadNewProductDraft();
    if (existingDraft && !initialCode.trim()) {
      restoreNewProductDraft();
      return;
    }
    resetNewProductFields(initialCode);
    setError(null);
    setNewProductOpen(true);
  };

  const handlePhotoFileChange = (file?: File) => {
    if (!file) return;
    setNpPhotoFile(file);
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      setNpImageUrl(result);
    };
    reader.readAsDataURL(file);
  };

  const compressImageToDataUrl = async (file: File): Promise<string> => {
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const raw = String(reader.result ?? '');
        if (!raw.startsWith('data:image/')) {
          resolve(raw);
          return;
        }
        const img = new Image();
        img.onload = () => {
          try {
            const maxDim = 480;
            let w = img.width || 300;
            let h = img.height || 300;
            if (w > maxDim || h > maxDim) {
              if (w >= h) {
                h = Math.round((h * maxDim) / w);
                w = maxDim;
              } else {
                w = Math.round((w * maxDim) / h);
                h = maxDim;
              }
            }
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              resolve(raw);
              return;
            }
            ctx.drawImage(img, 0, 0, w, h);
            const compressed = canvas.toDataURL('image/jpeg', 0.72);
            resolve(compressed || raw);
          } catch {
            resolve(raw);
          }
        };
        img.onerror = () => resolve(raw);
        img.src = raw;
      };
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  };

  const resolveProductImageUrl = async (productName: string): Promise<string | null> => {
    let preparedDataUrl = npImageUrl.trim();
    if (npPhotoFile) {
      preparedDataUrl = await compressImageToDataUrl(npPhotoFile);
      try {
        const ext = (npPhotoFile.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
        const safeSlug =
          productName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 32) || 'producto';
        const path = `products/${Date.now()}-${safeSlug}.${ext}`;
        const buckets = ['products', 'product-images', 'images', 'uploads'];
        for (const bucket of buckets) {
          const up = await supabase.storage.from(bucket).upload(path, npPhotoFile, { upsert: true });
          if (!up.error) {
            const pub = supabase.storage.from(bucket).getPublicUrl(path);
            if (pub?.data?.publicUrl) {
              cacheProductImage([productName, npBarcode1, npBarcode2, npSku], pub.data.publicUrl);
              return pub.data.publicUrl;
            }
          }
        }
      } catch (e) {
        console.warn('Storage upload fallback to data/url:', e);
      }
    }
    const clean = (preparedDataUrl || npImageUrl).trim();
    if (clean) {
      cacheProductImage([productName, npBarcode1, npBarcode2, npSku], clean);
      return clean;
    }
    return null;
  };

  const computedMarginPct = useMemo(() => {
    const c = Number(npCost) || 0;
    const s = Number(npSalePrice) || 0;
    if (c <= 0 || s <= 0) return '0.0';
    return (((s - c) / c) * 100).toFixed(1);
  }, [npCost, npSalePrice]);

  const handleCreateFullProduct = async () => {
    if (!npName.trim()) return;
    setNpSaving(true);
    try {
      const costNum = Math.max(0, Number(npCost) || 0);
      const saleNum = Math.max(0, Number(npSalePrice) || 0);
      const finalImageUrl = await resolveProductImageUrl(npName.trim());
      const basePayload: Record<string, unknown> = {
        name: npName.trim(),
        sku: npSku.trim() || null,
        barcode: npBarcode1.trim() || null,
        barcode_2: npBarcode2.trim() || null,
        department: npDepartment.trim() || null,
        category: npCategory.trim() || null,
        supplier_id: npSupplierId || null,
        unit: npBulk ? 'kg' : npUnit,
        track_inventory: npTrackInventory,
        bulk: npBulk,
        prices_shared: npSharedPrices,
        cost_price: costNum,
        sale_price: saleNum,
        tax_rate: npTaxMode === 'iva_16' ? 16 : 0,
        ieps_rate: npTaxMode === 'ieps_8' ? 8 : 0,
        image_url: finalImageUrl,
        favorite: npFavorite,
        earn_points: npEarnPoints,
        active: true,
      };

      let createdData: Product | null = null;
      let lastErr: { message?: string; details?: string; hint?: string } | null = null;
      const candidatePayloads: Array<Record<string, unknown>> = [
        basePayload,
        Object.fromEntries(Object.entries(basePayload).filter(([k]) => k !== 'prices_shared')),
        Object.fromEntries(Object.entries(basePayload).filter(([k]) => !['prices_shared', 'barcode_2', 'earn_points'].includes(k))),
        {
          name: npName.trim(),
          barcode: npBarcode1.trim() || null,
          sku: npSku.trim() || null,
          cost_price: costNum,
          sale_price: saleNum,
          image_url: finalImageUrl,
          active: true,
        },
      ];

      for (const candidate of candidatePayloads) {
        const res = await supabase.from('products').insert(candidate).select('*').maybeSingle();
        if (!res.error && res.data) {
          createdData = res.data as Product;
          lastErr = null;
          break;
        }
        lastErr = res.error;
      }

      if (!createdData) {
        console.error('full product create failed', lastErr);
        const reason = lastErr?.message ? ` (${lastErr.message})` : '';
        setError(`No se pudo guardar el nuevo producto${reason}.`);
        return;
      }
      let resolvedImg = createdData.image_url || finalImageUrl || null;
      if (finalImageUrl && !createdData.image_url && createdData.id) {
        const { error: imgUpdErr } = await supabase.from('products').update({ image_url: finalImageUrl }).eq('id', createdData.id);
        if (!imgUpdErr) {
          resolvedImg = finalImageUrl;
        }
      }
      const created: Product = {
        ...createdData,
        image_url: resolvedImg,
      };
      cacheProductImage(
        [created.id, created.barcode, created.barcode_2, created.sku, created.name, npBarcode1, npBarcode2, npSku],
        resolvedImg,
      );
      if (currentBranch && (Number(npStockQty) > 0 || Number(npMinStock) > 0)) {
        await supabase.from('product_stock').insert({
          product_id: created.id,
          branch_id: currentBranch.id,
          quantity: Number(npStockQty) || 0,
          min_stock: Number(npMinStock) || 0,
        });
      }
      setProducts((prev) => [created, ...prev]);
      clearNewProductDraft();
      setNpDraftAvailable(false);
      setError(null);
      setLiveDropdownOpen(false);
      setNpSavedSuccess({ product: created, name: created.name });
    } finally {
      setNpSaving(false);
    }
  };

  const save = async () => {
    if (!user || !currentBranch) return;
    if (!supplierId) {
      setError('Selecciona un proveedor.');
      return;
    }
    if (tab === 'purchases' && cashExit && !cashBoxId) {
      setError('Selecciona la caja de origen para registrar la salida.');
      return;
    }
    const selectedCashBox = cashBoxes.find((box) => box.id === cashBoxId);
    if (tab === 'purchases' && cashExit && selectedCashBox?.active === false) {
      setError('La caja seleccionada no está activa.');
      return;
    }
    const canRegisterCashExit = Boolean(tab === 'purchases' && cashExit && selectedCashBox?.registerId);
    const validLines = lineItems.filter((l) => l.product_id);
    if (validLines.length === 0) {
      setError('Agrega al menos un producto.');
      return;
    }
    if (validLines.some((line) => calculateLine(line).pieces <= 0)) {
      setError('Cada producto debe tener una cantidad válida.');
      return;
    }
    setSaving(true);
    setError(null);
    setEmailMessage(null);

    for (const line of validLines) {
      saveRememberedFormat(line.product_id, {
        purchase_unit: line.purchase_unit,
        pieces_per_box: Math.max(1, Number(line.pieces_per_box) || 1),
        box_count: Math.max(1, Number(line.box_count) || 1),
        tax_type: line.tax_type,
        updatedAt: new Date().toISOString(),
      });
    }
    setRememberedFormats(readRememberedFormats());

    const itemPayload: PurchaseReceiptLine[] = validLines.map((line) => {
      const value = calculateLine(line);
      return {
        product_id: line.product_id,
        product_name: line.product_name,
        quantity: value.pieces,
        unit_cost: value.after,
        line_total: value.afterTotal,
        purchase_unit: line.purchase_unit,
        box_count: line.purchase_unit === 'caja' || line.purchase_unit === 'media_caja' ? Number(line.box_count) : 0,
        pieces_per_box: line.purchase_unit === 'caja' || line.purchase_unit === 'media_caja' ? Number(line.pieces_per_box) : 1,
        piece_quantity: value.pieces,
        tax_type: line.tax_type,
        includes_tax: line.includes_tax,
        unit_cost_before_tax: value.before,
        unit_cost_after_tax: value.after,
        line_subtotal_before_tax: value.beforeTotal,
        line_subtotal_after_tax: value.afterTotal,
        tax_amount: value.taxTotal,
      } as PurchaseReceiptLine & Record<string, unknown>;
    });

    const folio = purchaseFolio || generateFolio(tab === 'purchases' ? 'C' : 'P');
    const common = {
      branch_id: currentBranch.id,
      supplier_id: supplierId,
      user_id: user.id,
      folio,
      subtotal_before_tax: totals.before,
      subtotal_after_tax: totals.after,
      tax_total: totals.tax,
      total: totals.after,
      status: tab === 'purchases' ? 'recibida' : 'pendiente',
    };

    if (tab === 'purchases') {
      const selectedBoxObj = cashBoxes.find((box) => box.id === cashBoxId);
      const creatorName = (profile?.full_name || user.email || 'Usuario').trim();
      const creatorContact = [profile?.position, profile?.email || user.email].filter(Boolean).join(' · ');
      const linkedOrderObj = sourceOrderId ? orders.find((o) => o.id === sourceOrderId) : undefined;
      const initialMeta: PurchaseExtraMeta = {
        payment_method: paymentMethod,
        cash_box_id: cashBoxId || undefined,
        cash_box_name: selectedBoxObj?.name || (cashBoxes.length === 1 ? cashBoxes[0].name : undefined),
        cash_exit: Boolean(cashExit),
        cash_register_id: selectedBoxObj?.registerId ?? null,
        created_by_name: creatorName,
        created_by_contact: creatorContact,
        source_order_folio: linkedOrderObj?.folio,
        applied_price_changes: [],
      };
      const purchasePayloadWithMeta = {
        ...common,
        notes: JSON.stringify(initialMeta),
      };
      let insertRes = await supabase.from('purchases').insert(purchasePayloadWithMeta).select().maybeSingle();
      if (insertRes.error && /notes/i.test(insertRes.error.message || '')) {
        insertRes = await supabase.from('purchases').insert(common).select().maybeSingle();
      }
      const { data, error: purchaseError } = insertRes;
      if (purchaseError || !data) {
        console.error(purchaseError);
        setError('No se pudo guardar la compra.');
        setSaving(false);
        return;
      }
      const { error: itemError } = await supabase.from('purchase_items').insert(itemPayload.map((item) => ({ ...item, purchase_id: data.id })));
      if (itemError) {
        console.error(itemError);
        setError('La compra se guardó, pero no se pudieron guardar sus productos.');
        setSaving(false);
        return;
      }
      for (const item of itemPayload) {
        const pid = (item as unknown as { product_id: string }).product_id;
        const { data: stock } = await supabase
          .from('product_stock')
          .select('id, quantity')
          .eq('product_id', pid)
          .eq('branch_id', currentBranch.id)
          .maybeSingle();
        if (stock) await supabase.from('product_stock').update({ quantity: Number(stock.quantity) + item.quantity }).eq('id', stock.id);
        else await supabase.from('product_stock').insert({ product_id: pid, branch_id: currentBranch.id, quantity: item.quantity, min_stock: 0 });
      }

      if (sourceOrderId) {
        await supabase.from('supplier_orders').update({ status: 'recibido' }).eq('id', sourceOrderId);
        setSourceOrderId(null);
      }

      const changes: PriceChangeEntry[] = [];
      const uniqueProductCosts = new Map<string, number>();
      for (const item of itemPayload) {
        const pid = (item as unknown as { product_id: string }).product_id;
        if (!uniqueProductCosts.has(pid)) {
          uniqueProductCosts.set(pid, item.unit_cost_after_tax);
        }
      }
      for (const [productId, newCost] of uniqueProductCosts) {
        const { data: prod } = await supabase
          .from('products')
          .select('id, name, cost_price, sale_price, price_2, price_3, tax_rate, ieps_rate, sku, barcode, barcode_2, prices_shared')
          .eq('id', productId)
          .maybeSingle();
        if (prod) {
          const product = prod as Product;
          const { data: branchRow } = await supabase
            .from('product_branch_prices')
            .select('*')
            .eq('product_id', productId)
            .eq('branch_id', currentBranch.id)
            .maybeSingle();
          const current = effectivePrices(product, (branchRow as ProductBranchPrice | null) ?? undefined);
          const oldCost = current.cost_price;
          const marginRatio = oldCost > 0 && current.sale_price > 0 ? current.sale_price / oldCost : 1;
          const suggestedSalePrice =
            oldCost > 0 && Math.abs(oldCost - newCost) > 0.001 ? Math.ceil(newCost * marginRatio) : current.sale_price;
          if (Math.abs(oldCost - newCost) > 0.001) {
            changes.push({
              product: { ...product, ...current },
              oldCost,
              newCost,
              diff: newCost - oldCost,
              newSalePrice: String(suggestedSalePrice),
              newPrice2: String(current.price_2 ?? 0),
              newPrice3: String(current.price_3 ?? 0),
            });
          }
          const saved = await saveProductPrices(product, currentBranch.id, { ...current, cost_price: newCost });
          if (!saved) console.error('Failed to update cost_price', productId);
        }
      }
      if (canRegisterCashExit && selectedCashBox?.registerId) {
        const { error: cashError } = await supabase.from('cash_movements').insert({
          cash_register_id: selectedCashBox.registerId,
          type: 'egreso',
          amount: totals.after,
          reason: `Compra ${folio} · ${selectedSupplier?.commercial_name || selectedSupplier?.name || 'Proveedor'}`,
        });
        if (cashError) console.error('purchase cash exit failed', cashError);
      }

      const defaultRecipient = await fetchCashReportRecipient().catch(() => '');
      if (defaultRecipient && !recipientEmail) setRecipientEmail(defaultRecipient);

      const createdAt = purchaseDate ? `${purchaseDate} ${new Date().toLocaleTimeString('es-MX')}` : new Date().toLocaleString('es-MX');
      const supplierName = selectedSupplier?.commercial_name || selectedSupplier?.name || 'Proveedor';
      const payment =
        paymentMethod === 'efectivo'
          ? 'Efectivo'
          : paymentMethod === 'transferencia'
            ? 'Transferencia'
            : paymentMethod === 'tarjeta'
              ? 'Tarjeta'
              : 'Crédito';
      const userName = profile?.full_name || user.email || 'Usuario';
      const userContact = [profile?.position, profile?.email || user.email].filter(Boolean).join(' · ');
      const cashBoxLabel = selectedCashBox?.name ?? '';
      const pdf = await buildPurchasePdfDocument({
        branchName: currentBranch.name,
        supplierName,
        folio,
        userName,
        userContact,
        lines: itemPayload,
        subtotal: totals.before,
        tax: totals.tax,
        total: totals.after,
        payment,
        cashBox: cashBoxLabel,
        createdAt,
      });
      const receiptData: PurchaseReceipt = {
        folio,
        pdfUrl: pdf.url,
        pdfBase64: pdf.pdfBase64,
        report: pdf.report,
        supplierName,
        branchName: currentBranch.name,
        payment,
        cashBox: cashBoxLabel,
        subtotal: totals.before,
        tax: totals.tax,
        total: totals.after,
        cashExit: Boolean(tab === 'purchases' && cashExit),
        createdAt,
        userName,
        userContact,
        validationCode: pdf.validationCode,
        lines: itemPayload,
        pendingPriceChanges: changes,
      };
      setPurchaseReceipt(receiptData);
      setSaving(false);
      setOpen(false);
      setShowCheckoutStep(false);
      clearDraft();
      setHasDraft(false);
      await load();

      if (changes.length > 0) {
        setPriceChanges(changes);
        setPriceChangeIndex(0);
        setPriceChangeFolio(folio);
        setPriceChangePurchaseId((data as { id?: string })?.id);
        setReviewOpen(true);
      } else {
        clearPriceChangeDraft();
        setPriceChangeDraftAvailable(null);
      }
    } else {
      const { data, error: orderError } = await supabase.from('supplier_orders').insert(common).select().maybeSingle();
      if (orderError || !data) {
        console.error(orderError);
        setError('No se pudo guardar el pedido.');
        setSaving(false);
        return;
      }
      const { error: itemError } = await supabase
        .from('supplier_order_items')
        .insert(itemPayload.map((item) => ({ ...item, supplier_order_id: data.id })));
      if (itemError) {
        console.error(itemError);
        setError('El pedido se guardó, pero no se pudieron guardar sus productos.');
        setSaving(false);
        return;
      }
      setSaving(false);
      setOpen(false);
      setShowCheckoutStep(false);
      clearDraft();
      setHasDraft(false);
      await load();
    }
  };

  const handleConfirmPriceChanges = async () => {
    if (!currentBranch) return;
    setConfirmingPriceChanges(true);
    try {
      const editedNames: string[] = [];
      const appliedRecords: AppliedPriceChangeRecord[] = [];
      for (const ch of priceChanges) {
        const parsedSale = Math.max(0, Number(ch.newSalePrice) || 0);
        const parsedP2 = Math.max(0, Number(ch.newPrice2) || 0);
        const parsedP3 = Math.max(0, Number(ch.newPrice3) || 0);
        const savedOk = await saveProductPrices(ch.product, currentBranch.id, {
          cost_price: ch.newCost,
          sale_price: parsedSale,
          price_2: parsedP2,
          price_3: parsedP3,
        });
        if (savedOk) {
          editedNames.push(`${ch.product.name} (${formatCurrency(parsedSale)})`);
          const profitPerPiece = parsedSale - ch.newCost;
          const marginPct = parsedSale > 0 ? (profitPerPiece / parsedSale) * 100 : 0;
          appliedRecords.push({
            product_id: ch.product.id,
            product_name: ch.product.name,
            old_cost: ch.oldCost,
            new_cost: ch.newCost,
            old_sale_price: Number(ch.product.sale_price || 0),
            new_sale_price: parsedSale,
            old_price_2: Number(ch.product.price_2 || 0),
            new_price_2: parsedP2,
            old_price_3: Number(ch.product.price_3 || 0),
            new_price_3: parsedP3,
            profit_per_piece: profitPerPiece,
            margin_pct: marginPct,
          });
        }
      }

      if (priceChangePurchaseId && appliedRecords.length > 0) {
        const targetPurchase = purchases.find((p) => p.id === priceChangePurchaseId);
        const existingMeta = parsePurchaseMeta(targetPurchase?.notes);
        const nextMeta: PurchaseExtraMeta = {
          ...existingMeta,
          applied_price_changes: appliedRecords,
        };
        await supabase.from('purchases').update({ notes: JSON.stringify(nextMeta) }).eq('id', priceChangePurchaseId);
      }

      clearPriceChangeDraft();
      setPriceChangeDraftAvailable(null);
      setPurchaseReceipt((prev) => (prev ? { ...prev, pendingPriceChanges: [] } : prev));
      setReviewOpen(false);
      setPriceChangeIndex(0);
      await load();
      if (editedNames.length > 0 && viewItem) {
        setViewNotice({
          type: 'warning',
          text: `Precios actualizados en esta compra: ${editedNames.join(', ')}. Si cancelas esta compra, revisa o restaura manualmente los precios editados de venta.`,
        });
      }
    } finally {
      setConfirmingPriceChanges(false);
    }
  };

  const sendReceiptEmail = async () => {
    if (!purchaseReceipt) return;
    setEmailSending(true);
    setEmailMessage(null);
    try {
      const targetEmail = (recipientEmail.trim() || (await fetchCashReportRecipient()) || user?.email || '').trim();
      if (!targetEmail) {
        throw new Error('Ingresa un correo destino o configura el correo de gerencia.');
      }
      const linesSummary = purchaseReceipt.lines
        .map((l) => `- ${l.product_name} (${l.quantity} pzas): ${formatCurrency(l.line_subtotal_after_tax)}`)
        .join('
');

      const result = await sendBusinessEmail('PURCHASE_ORDER', {
        to: targetEmail,
        to_email: targetEmail,
        email: targetEmail,
        recipient: targetEmail,
        subject: `Comprobante de Compra ${purchaseReceipt.folio} — ${purchaseReceipt.branchName}`,
        folio: purchaseReceipt.folio,
        branchName: purchaseReceipt.branchName,
        storeName: purchaseReceipt.branchName,
        supplierName: purchaseReceipt.supplierName,
        total: formatCurrency(purchaseReceipt.total),
        subtotal: formatCurrency(purchaseReceipt.subtotal),
        tax: formatCurrency(purchaseReceipt.tax),
        paymentMethod: purchaseReceipt.payment,
        cashBox: purchaseReceipt.cashBox || 'No aplica',
        validationCode: purchaseReceipt.validationCode,
        report: `${purchaseReceipt.report}

Detalle de partidas:
${linesSummary}`,
        pdfBase64: purchaseReceipt.pdfBase64,
        attachmentBase64: purchaseReceipt.pdfBase64,
        pdfName: `Compra_${purchaseReceipt.folio}.pdf`,
      });
      if (!result?.success) {
        throw new Error(result?.error || 'El servicio de correo no confirmó el envío.');
      }
      setEmailMessage({ ok: true, text: `Comprobante enviado a ${targetEmail}.` });
    } catch (err) {
      setEmailMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'No se pudo enviar el correo.',
      });
    } finally {
      setEmailSending(false);
    }
  };

  const resolveRecordUser = (recordUserId?: string | null, recordNotes?: unknown) => {
    const meta = parsePurchaseMeta(recordNotes);
    if (meta.created_by_name && meta.created_by_name.trim()) {
      return {
        name: meta.created_by_name.trim(),
        contact: (meta.created_by_contact || '').trim(),
      };
    }
    if (recordUserId && profilesById[recordUserId]) {
      const p = profilesById[recordUserId];
      const name = (p.full_name || p.name || p.display_name || p.email || '').trim();
      const contact = [p.position, p.email].filter(Boolean).join(' · ');
      if (name) return { name, contact };
    }
    if (recordUserId && user?.id && recordUserId === user.id) {
      const name = (profile?.full_name || user.email || 'Usuario').trim();
      const contact = [profile?.position, profile?.email || user.email].filter(Boolean).join(' · ');
      return { name, contact };
    }
    if (recordUserId) {
      return { name: `Usuario #${recordUserId.slice(0, 8)}`, contact: '' };
    }
    return {
      name: 'Sin usuario asignado',
      contact: '',
    };
  };

  const buildOrderedPurchaseTicketRows = ({
    lines,
    totalArticles,
    subVal,
    taxVal,
    totalVal,
    paymentLabel,
    originBoxLabel,
    createdLabel,
    folioLabel,
    supplierLabel,
    userLabel,
    isCancellationReceipt = false,
    reasonText = '',
  }: {
    lines: PurchaseReceiptLine[];
    totalArticles: number;
    subVal: number;
    taxVal: number;
    totalVal: number;
    paymentLabel: string;
    originBoxLabel: string;
    createdLabel: string;
    folioLabel: string;
    supplierLabel: string;
    userLabel: string;
    isCancellationReceipt?: boolean;
    reasonText?: string;
  }) => {
    const fullDivider = '------------------------------------------------';
    const fitOneLine = (text: string, maxLen = 28) => {
      const clean = text.trim();
      return clean.length > maxLen ? clean.slice(0, maxLen) : clean;
    };

    const formattedItemRows = lines.flatMap((l) => {
      const prodMatch = l.product_id ? products.find((p) => p.id === l.product_id) : undefined;
      const eff = prodMatch ? effectivePrices(prodMatch, branchRowByProduct.get(prodMatch.id)) : undefined;
      const diffCost = eff ? l.unit_cost_after_tax - eff.cost_price : 0;
      const statusTxt = !eff
        ? 'NUEVO'
        : Math.abs(diffCost) < 0.001
          ? 'IGUAL'
          : diffCost > 0
            ? `MAS CARO +${formatCurrency(diffCost)}`
            : `MAS BARATO ${formatCurrency(diffCost)}`;
      const keyCode = prodMatch?.sku || prodMatch?.barcode || '-';

      return [
        { label: fullDivider, value: '' },
        { label: fitOneLine(l.product_name.toUpperCase(), 32), value: '' },
        { label: 'CODIGO:', value: fitOneLine(String(keyCode), 18) },
        { label: 'PIEZAS COMPRADAS:', value: String(l.quantity) },
        { label: 'COSTO POR PIEZA:', value: formatCurrency(l.unit_cost_after_tax) },
        { label: 'SUBTOTAL:', value: formatCurrency(l.line_subtotal_after_tax) },
        { label: 'ESTADO:', value: fitOneLine(statusTxt, 20) },
        { label: fullDivider, value: '' },
      ];
    });

    return [
      ...formattedItemRows,
      { label: 'ARTICULOS RECIBIDOS:', value: String(totalArticles) },
      { label: 'SUBTOTAL:', value: formatCurrency(subVal) },
      { label: 'IMPUESTOS:', value: formatCurrency(taxVal) },
      {
        label: isCancellationReceipt ? 'MONTO CANCELADO:' : 'TOTAL PAGADO:',
        value: formatCurrency(totalVal),
      },
      { label: 'METODO:', value: paymentLabel },
      { label: 'CAJA:', value: originBoxLabel },
      ...(isCancellationReceipt ? [{ label: 'MOTIVO CANC.:', value: fitOneLine(reasonText || 'No especificado', 22) }] : []),
      { label: fullDivider, value: '' },
      { label: 'FECHA:', value: createdLabel },
      { label: 'FOLIO:', value: folioLabel },
      { label: 'CAJA:', value: originBoxLabel },
      { label: 'SUCURSAL:', value: fitOneLine((currentBranch?.name || 'SUCURSAL').toUpperCase(), 24) },
      { label: 'PROVEEDOR:', value: fitOneLine(supplierLabel, 24) },
      { label: 'REALIZO:', value: fitOneLine(userLabel, 24) },
    ];
  };

  const printPurchaseTicketAndExit = () => {
    if (!purchaseReceipt || !currentBranch) return;
    const totalArticles = purchaseReceipt.lines.reduce((s, l) => s + Number(l.quantity || 0), 0);
    const originBoxLabel = (purchaseReceipt.cashBox || (purchaseReceipt.cashExit ? 'CAJA 1' : 'NO APLICA')).toUpperCase();
    const rows = buildOrderedPurchaseTicketRows({
      lines: purchaseReceipt.lines,
      totalArticles,
      subVal: purchaseReceipt.subtotal,
      taxVal: purchaseReceipt.tax,
      totalVal: purchaseReceipt.total,
      paymentLabel: purchaseReceipt.payment.toUpperCase(),
      originBoxLabel,
      createdLabel: purchaseReceipt.createdAt,
      folioLabel: purchaseReceipt.folio,
      supplierLabel: purchaseReceipt.supplierName.toUpperCase(),
      userLabel: purchaseReceipt.userName.toUpperCase(),
    });

    void printCashTicket({
      branch: currentBranch as Branch,
      logoUrl: PROGRAM_LOGO,
      storeName: currentBranch.name,
      title: 'TICKET COMPROBANTE DE COMPRA',
      folio: purchaseReceipt.folio,
      cashierName: purchaseReceipt.userName.toUpperCase(),
      createdAt: purchaseReceipt.createdAt,
      currencySymbol: '$',
      rows,
      signatureLine: true,
    });
  };

  const view = async (item: Purchase | SupplierOrder, type: Tab) => {
    setViewItem(item);
    setViewType(type);
    setViewNotice(null);
    setViewLoading(true);
    try {
      const { data } =
        type === 'purchases'
          ? await supabase.from('purchase_items').select('*').eq('purchase_id', item.id)
          : await supabase.from('supplier_order_items').select('*').eq('supplier_order_id', item.id);
      setViewItems((data as typeof viewItems) ?? []);
    } finally {
      setViewLoading(false);
    }
  };

  const mapViewItemsToReceiptLines = (): PurchaseReceiptLine[] => {
    return viewItems.map((it) => {
      const qty = Number(it.quantity) || 0;
      const lineTotal = Number(it.line_total ?? it.line_subtotal_after_tax ?? 0);
      const unitAfter = Number(it.unit_cost_after_tax ?? it.unit_cost ?? (qty > 0 ? lineTotal / qty : 0));
      const tType: TaxType = it.tax_type ?? 'sin_impuesto';
      const rate = taxRate(tType) / 100;
      const unitBefore = Number(it.unit_cost_before_tax ?? (rate > 0 ? unitAfter / (1 + rate) : unitAfter));
      const subBefore = Number(it.line_subtotal_before_tax ?? unitBefore * qty);
      const taxAmt = Number(it.tax_amount ?? Math.max(0, lineTotal - subBefore));
      return {
        product_id: it.product_id,
        product_name: it.product_name,
        purchase_unit: (it.purchase_unit as PurchaseUnit) || 'pieza',
        quantity: qty,
        box_count: Number(it.box_count) || 0,
        pieces_per_box: Number(it.pieces_per_box) || 1,
        unit_cost_before_tax: unitBefore,
        unit_cost_after_tax: unitAfter,
        line_subtotal_before_tax: subBefore,
        line_subtotal_after_tax: lineTotal,
        tax_amount: taxAmt,
        tax_type: tType,
      };
    });
  };

  const handleDownloadPdfFromView = async () => {
    if (!viewItem || !currentBranch) return;
    const lines = mapViewItemsToReceiptLines();
    const totalVal = Number(viewItem.total) || lines.reduce((s, l) => s + l.line_subtotal_after_tax, 0);
    const subVal = lines.reduce((s, l) => s + l.line_subtotal_before_tax, 0);
    const taxVal = lines.reduce((s, l) => s + l.tax_amount, 0);
    const supplierLabel = viewItem.supplier?.commercial_name || viewItem.supplier?.name || 'Proveedor';
    const createdLabel = formatDateTime(viewItem.created_at);
    const recUser = resolveRecordUser((viewItem as { user_id?: string | null }).user_id, (viewItem as Purchase).notes);
    const userLabel = recUser.name;
    const userContactLabel = recUser.contact;

    const pdf = await buildPurchasePdfDocument({
      branchName: currentBranch.name,
      supplierName: supplierLabel,
      folio: viewItem.folio,
      userName: userLabel,
      userContact: userContactLabel,
      lines,
      subtotal: subVal,
      tax: taxVal,
      total: totalVal,
      payment: 'Efectivo',
      cashBox: 'Caja 1',
      createdAt: createdLabel,
    });
    pdf.doc.save(`${viewType === 'purchases' ? 'Compra' : 'Pedido'}_${viewItem.folio}.pdf`);
  };

  const handleReprintTicketFromView = (isCancellationReceipt = false, reasonText = '') => {
    if (!viewItem || !currentBranch) return;
    const meta = parsePurchaseMeta((viewItem as Purchase).notes);
    const lines = mapViewItemsToReceiptLines();
    const totalVal = Number(viewItem.total) || lines.reduce((s, l) => s + l.line_subtotal_after_tax, 0);
    const subVal = lines.reduce((s, l) => s + l.line_subtotal_before_tax, 0);
    const taxVal = lines.reduce((s, l) => s + l.tax_amount, 0);
    const totalArticles = lines.reduce((s, l) => s + Number(l.quantity || 0), 0);
    const supplierLabel = (viewItem.supplier?.commercial_name || viewItem.supplier?.name || 'PROVEEDOR').toUpperCase();
    const createdLabel = formatDateTime(viewItem.created_at);
    const userLabel = resolveRecordUser((viewItem as { user_id?: string | null }).user_id, (viewItem as Purchase).notes).name.toUpperCase();
    const matchedBox = cashBoxes.find((b) => b.id === (meta.cash_box_id || cashBoxId));
    const originBoxLabel = (meta.cash_box_name || matchedBox?.name || (cashBoxes.length === 1 ? cashBoxes[0].name : 'CAJA 1')).toUpperCase();
    const paymentLabel = (meta.payment_method || paymentMethod || 'efectivo').toUpperCase();

    const rows = buildOrderedPurchaseTicketRows({
      lines,
      totalArticles,
      subVal,
      taxVal,
      totalVal,
      paymentLabel,
      originBoxLabel,
      createdLabel,
      folioLabel: viewItem.folio,
      supplierLabel,
      userLabel,
      isCancellationReceipt,
      reasonText,
    });

    void printCashTicket({
      branch: currentBranch as Branch,
      logoUrl: PROGRAM_LOGO,
      storeName: currentBranch.name,
      title: isCancellationReceipt ? 'COMPROBANTE DE CANCELACIÓN DE COMPRA' : 'REIMPRESIÓN TICKET DE COMPRA',
      folio: viewItem.folio,
      cashierName: userLabel,
      createdAt: createdLabel,
      currencySymbol: '$',
      rows,
      signatureLine: true,
    });
  };

  const handleCancelPurchase = async (printAfterCancel: boolean) => {
    if (!isOwnerUser) {
      setViewNotice({ type: 'error', text: 'Solo el usuario administrador/encargado autorizado puede cancelar compras.' });
      return;
    }
    if (!viewItem || !currentBranch) return;
    const targetBranchId = String((viewItem as { branch_id?: string | null }).branch_id || currentBranch.id);
    const cleanReason = deleteReason.trim();
    if (!cleanReason) {
      setViewNotice({ type: 'error', text: 'Escribe el motivo para cancelar la compra.' });
      return;
    }

    setDeletingPurchase(true);
    try {
      const currentP = viewItem as Purchase;
      const meta = parsePurchaseMeta(currentP.notes);
      const alreadyCancelled = (currentP.status || '').toLowerCase() === 'cancelada';
      if (alreadyCancelled) {
        setViewNotice({ type: 'warning', text: 'Esta compra ya se encuentra cancelada.' });
        setDeleteModalOpen(false);
        return;
      }

      const linesToRevert = mapViewItemsToReceiptLines();
      const editedPricesWarnings: string[] = [];

      for (const line of linesToRevert) {
        if (!line.product_id || line.quantity <= 0) continue;
        const { data: stockRow } = await supabase
          .from('product_stock')
          .select('id, quantity')
          .eq('product_id', line.product_id)
          .eq('branch_id', targetBranchId)
          .maybeSingle();

        if (stockRow) {
          const nextQty = Math.max(0, Number(stockRow.quantity) - Number(line.quantity));
          await supabase.from('product_stock').update({ quantity: nextQty }).eq('id', stockRow.id);
        }

        const prodMatch = products.find((p) => p.id === line.product_id);
        if (prodMatch) {
          const branchRow = branchRowByProduct.get(prodMatch.id);
          const eff = effectivePrices(prodMatch, branchRow);
          if (Math.abs(eff.cost_price - line.unit_cost_after_tax) < 0.01) {
            editedPricesWarnings.push(`${prodMatch.name} (costo ${formatCurrency(eff.cost_price)} / venta ${formatCurrency(eff.sale_price)})`);
          }
        }
      }

      let refundedToCash = false;
      const totalVal = Number(currentP.total) || linesToRevert.reduce((s, l) => s + l.line_subtotal_after_tax, 0);
      let targetRegisterId = meta.cash_register_id || null;
      if (!targetRegisterId && meta.cash_box_id) {
        const { data: regRow } = await supabase
          .from('cash_registers')
          .select('id, status, closed_at')
          .eq('cash_box_id', meta.cash_box_id)
          .is('closed_at', null)
          .maybeSingle();
        if (regRow?.id) targetRegisterId = String(regRow.id);
      }
      if (!targetRegisterId && cashBoxes.length > 0) {
        const boxMatch =
          cashBoxes.find((b) => b.id === (meta.cash_box_id || cashBoxId) && b.registerId) || cashBoxes.find((b) => b.registerId);
        if (boxMatch?.registerId) targetRegisterId = boxMatch.registerId;
      }
      if ((meta.cash_exit || currentP.total > 0) && targetRegisterId && totalVal > 0) {
        const { error: refundErr } = await supabase.from('cash_movements').insert({
          cash_register_id: targetRegisterId,
          type: 'ingreso',
          amount: totalVal,
          reason: `Devolución por cancelación de compra ${currentP.folio} · ${cleanReason}`,
        });
        if (!refundErr) refundedToCash = true;
      }

      const updatedMeta: PurchaseExtraMeta = {
        ...meta,
        cancel_reason: cleanReason,
        cancelled_at: new Date().toISOString(),
        cancelled_by: profile?.full_name || user?.email || 'Usuario',
        refunded_to_cash: refundedToCash,
        stock_reverted: true,
      };

      const { error: updErr } = await supabase
        .from('purchases')
        .update({
          status: 'cancelada',
          notes: JSON.stringify(updatedMeta),
        })
        .eq('id', currentP.id);

      if (updErr) {
        const fallbackUpd = await supabase.from('purchases').update({ status: 'cancelada' }).eq('id', currentP.id);
        if (fallbackUpd.error) {
          console.error('cancel purchase failed', fallbackUpd.error);
          setViewNotice({ type: 'error', text: 'No se pudo cancelar la compra en la base de datos.' });
          return;
        }
      }

      if (printAfterCancel) {
        handleReprintTicketFromView(true, cleanReason);
      }

      const updatedPurchase: Purchase = {
        ...currentP,
        status: 'cancelada',
        notes: JSON.stringify(updatedMeta),
      };

      setDeleteModalOpen(false);
      setDeleteReason('');
      setViewItem(updatedPurchase);
      setViewNotice({
        type: 'success',
        text: `Compra ${currentP.folio} cancelada. Existencias descontadas del inventario${refundedToCash ? ' y monto devuelto a caja.' : '.'}`,
      });
      await load();

      if (editedPricesWarnings.length > 0) {
        window.alert(
          `Compra ${currentP.folio} cancelada.

Aviso sobre precios editados:
Los siguientes productos tienen precios asociados a esta compra; revísalos en tu catálogo si deseas ajustarlos:
- ${editedPricesWarnings.join('
- ')}`,
        );
      }
    } finally {
      setDeletingPurchase(false);
    }
  };

  const updateOrderStatus = async (order: SupplierOrder, status: string) => {
    await supabase.from('supplier_orders').update({ status }).eq('id', order.id);
    await load();
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner size={28} />
      </div>
    );
  }

  // Vista integrada de detalle de compra / pedido
  if (viewItem && !open) {
    const lines = mapViewItemsToReceiptLines();
    const totalVal = Number(viewItem.total) || lines.reduce((s, l) => s + l.line_subtotal_after_tax, 0);
    const subVal = lines.reduce((s, l) => s + l.line_subtotal_before_tax, 0);
    const taxVal = lines.reduce((s, l) => s + l.tax_amount, 0);
    const totalArticlesReceived = lines.reduce((s, l) => s + Number(l.quantity || 0), 0);
    const itemBranchId = String((viewItem as { branch_id?: string | null }).branch_id || currentBranch?.id || '');
    const itemBranchName = branchNameById.get(itemBranchId) || currentBranch?.name || 'Sucursal';
    const supplierLabel = viewItem.supplier?.commercial_name || viewItem.supplier?.name || 'Proveedor';
    const recordUser = resolveRecordUser((viewItem as { user_id?: string | null }).user_id, (viewItem as Purchase).notes);
    const buyerLabel = recordUser.name;

    return (
      <div className="relative z-10 pointer-events-auto space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setViewItem(null);
                setViewItems([]);
                setViewNotice(null);
              }}
            >
              <ArrowLeft size={16} /> Volver a {viewType === 'purchases' ? 'compras' : 'pedidos'}
            </Button>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900">
                  {viewType === 'purchases' ? 'Detalle de Compra' : 'Detalle de Pedido'} · {viewItem.folio}
                </h2>
                <Badge>{viewItem.status || (viewType === 'purchases' ? 'recibida' : 'pendiente')}</Badge>
              </div>
              <p className="text-xs text-slate-500">
                Proveedor: <strong>{supplierLabel}</strong> · Sucursal: <strong>{itemBranchName}</strong> · Realizó: <strong>{buyerLabel}</strong> · Fecha:{' '}
                {formatDateTime(viewItem.created_at)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {viewType === 'orders' && (
              <button
                type="button"
                onClick={() => void loadOrderIntoEditor(viewItem as SupplierOrder, 'purchases')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700"
              >
                <PackageCheck size={15} /> Recibir como compra
              </button>
            )}
            <Button type="button" variant="secondary" onClick={() => void handleDownloadPdfFromView()}>
              <Download size={16} /> Descargar PDF
            </Button>
            <Button type="button" variant="secondary" onClick={() => handleReprintTicketFromView(false)}>
              <Printer size={16} /> Reimprimir ticket
            </Button>
            {viewType === 'purchases' && (viewItem.status || '').toLowerCase() !== 'cancelada' && (
              <button
                type="button"
                onClick={() => {
                  if (!isOwnerUser) {
                    setViewNotice({
                      type: 'error',
                      text: 'Solo el usuario administrador/encargado autorizado puede cancelar compras.',
                    });
                    return;
                  }
                  setDeleteReason('');
                  setDeleteModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
              >
                <Trash2 size={15} /> Cancelar compra
              </button>
            )}
          </div>
        </div>

        {viewNotice && (
          <div
            className={`rounded-xl border px-4 py-3 text-sm font-medium ${
              viewNotice.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : viewNotice.type === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-red-200 bg-red-50 text-red-800'
            }`}
          >
            {viewNotice.text}
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-4">
          <Card className="p-4">
            <div className="text-xs font-medium text-slate-500">Artículos recibidos</div>
            <div className="mt-1 text-xl font-bold text-slate-900">{totalArticlesReceived}</div>
          </Card>
          <Card className="p-4">
            <div className="text-xs font-medium text-slate-500">Subtotal</div>
            <div className="mt-1 text-xl font-bold text-slate-900">{formatCurrency(subVal)}</div>
          </Card>
          <Card className="p-4">
            <div className="text-xs font-medium text-slate-500">Impuestos</div>
            <div className="mt-1 text-xl font-bold text-slate-900">{formatCurrency(taxVal)}</div>
          </Card>
          <Card className="p-4">
            <div className="text-xs font-medium text-slate-500">Total</div>
            <div className="mt-1 text-xl font-bold text-emerald-700">{formatCurrency(totalVal)}</div>
          </Card>
        </div>

        <Card className="overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-3">
            <h3 className="text-sm font-semibold text-slate-800">Productos incluidos</h3>
          </div>
          {viewLoading ? (
            <div className="flex h-36 items-center justify-center">
              <Spinner size={24} />
            </div>
          ) : viewItems.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">No hay partidas registradas en este movimiento.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Producto</th>
                    <th className="px-4 py-3">Presentación</th>
                    <th className="px-4 py-3 text-right">Cantidad</th>
                    <th className="px-4 py-3 text-right">Costo unit.</th>
                    <th className="px-4 py-3">Impuesto</th>
                    <th className="px-4 py-3 text-right">Importe</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((line, idx) => (
                    <tr key={`${line.product_id ?? 'item'}-${idx}`} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-medium text-slate-900">{line.product_name}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {formatPresentationLabel(line.purchase_unit, line.box_count, line.pieces_per_box, line.quantity)}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-800">{line.quantity}</td>
                      <td className="px-4 py-3 text-right text-slate-700">{formatCurrency(line.unit_cost_after_tax)}</td>
                      <td className="px-4 py-3 text-slate-600">{taxLabel(line.tax_type)}</td>
                      <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(line.line_subtotal_after_tax)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {deleteModalOpen && viewType === 'purchases' && (
          <Modal
            open={deleteModalOpen}
            onClose={() => {
              if (!deletingPurchase) {
                setDeleteModalOpen(false);
                setDeleteReason('');
              }
            }}
            title={`Cancelar compra ${viewItem.folio}`}
          >
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />
                <div>
                  Esta acción marcará la compra como <strong>cancelada</strong>, descontará las piezas recibidas del inventario de{' '}
                  <strong>{itemBranchName}</strong> y devolverá el monto a la caja si aplica.
                </div>
              </div>
              <Field label="Motivo de cancelación" required>
                <Input
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="Ej. Error de captura, mercancía devuelta al proveedor..."
                  autoFocus
                />
              </Field>
              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={deletingPurchase}
                  onClick={() => {
                    setDeleteModalOpen(false);
                    setDeleteReason('');
                  }}
                >
                  Cerrar
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={deletingPurchase || !deleteReason.trim()}
                  onClick={() => void handleCancelPurchase(false)}
                >
                  {deletingPurchase ? 'Cancelando...' : 'Confirmar cancelación'}
                </Button>
                <Button
                  type="button"
                  disabled={deletingPurchase || !deleteReason.trim()}
                  onClick={() => void handleCancelPurchase(true)}
                >
                  <Printer size={15} /> {deletingPurchase ? 'Cancelando...' : 'Cancelar e imprimir ticket'}
                </Button>
              </div>
            </div>
          </Modal>
        )}
      </div>
    );
  }

  // Vista principal de listado de compras y pedidos
  return (
    <div className="relative z-10 pointer-events-auto space-y-4 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Compras y Pedidos</h1>
          <p className="text-sm text-slate-500">
            Sucursal activa: <strong>{currentBranch?.name ?? 'Sin sucursal'}</strong>
          </p>
        </div>

        <div className="relative z-20 flex flex-wrap items-center gap-2">
          {isOwnerUser && branches.length > 0 && (
            <Select value={selectedBranchFilter} onChange={(e) => setSelectedBranchFilter(e.target.value)} className="w-48">
              <option value="current">Sucursal actual ({currentBranch?.name})</option>
              <option value="all">Todas las sucursales</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          )}
          <Button type="button" variant="secondary" onClick={() => setBienestarOpen(true)}>
            <Sparkles size={16} /> Pedido Bienestar
          </Button>
          <Button type="button" variant="secondary" onClick={() => openNew('orders')}>
            <Truck size={16} /> Nuevo pedido
          </Button>
          <Button type="button" onClick={() => openNew('purchases')}>
            <Plus size={16} /> Nueva compra
          </Button>
        </div>
      </div>

      {hasDraft && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>Tienes un borrador de captura sin terminar.</span>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" onClick={restoreDraft}>
              Continuar borrador
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={discardDraft}>
              Descartar
            </Button>
          </div>
        </div>
      )}

      {priceChangeDraftAvailable && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          <span>
            Tienes ajustes de precios pendientes del folio <strong>{priceChangeDraftAvailable.folio}</strong> ({priceChangeDraftAvailable.items.length} producto(s)).
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setPriceChanges(priceChangeDraftAvailable.items);
                setPriceChangeIndex(priceChangeDraftAvailable.currentIndex || 0);
                setPriceChangeFolio(priceChangeDraftAvailable.folio);
                setPriceChangePurchaseId(priceChangeDraftAvailable.purchaseId);
                setReviewOpen(true);
              }}
            >
              Revisar precios
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                clearPriceChangeDraft();
                setPriceChangeDraftAvailable(null);
              }}
            >
              Ocultar
            </Button>
          </div>
        </div>
      )}

      <div className="relative z-20 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setTab('purchases')}
            className={`cursor-pointer rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
              tab === 'purchases' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Compras ({purchases.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('orders')}
            className={`cursor-pointer rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
              tab === 'orders' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Pedidos a proveedor ({orders.length})
          </button>
        </div>

        <SearchInput value={search} onChange={setSearch} placeholder="Buscar por folio, proveedor o sucursal..." className="w-full sm:w-80" />
      </div>

      {tab === 'purchases' ? (
        filteredPurchases.length === 0 ? (
          <EmptyState
            title="Sin compras registradas"
            description="Registra tu primera compra para sumar existencias al inventario y actualizar costos."
            actionLabel="Nueva compra"
            onAction={() => openNew('purchases')}
          />
        ) : (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Folio</th>
                    <th className="px-4 py-3">Fecha</th>
                    <th className="px-4 py-3">Proveedor</th>
                    {isOwnerUser && selectedBranchFilter !== 'current' && <th className="px-4 py-3">Sucursal</th>}
                    <th className="px-4 py-3">Estado</th>
                    <th className="px-4 py-3 text-right">Total</th>
                    <th className="px-4 py-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPurchases.map((p) => {
                    const bName = branchNameById.get(String((p as { branch_id?: string }).branch_id ?? '')) ?? currentBranch?.name ?? '';
                    return (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-semibold text-slate-900">{p.folio}</td>
                        <td className="px-4 py-3 text-slate-600">{formatDateTime(p.created_at)}</td>
                        <td className="px-4 py-3 text-slate-800">{p.supplier?.commercial_name || p.supplier?.name || 'Proveedor'}</td>
                        {isOwnerUser && selectedBranchFilter !== 'current' && <td className="px-4 py-3 text-slate-600">{bName}</td>}
                        <td className="px-4 py-3">
                          <Badge>{p.status || 'recibida'}</Badge>
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(Number(p.total) || 0)}</td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => void view(p, 'purchases')}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Eye size={14} /> Ver detalle
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )
      ) : filteredOrders.length === 0 ? (
        <EmptyState
          title="Sin pedidos registrados"
          description="Crea un pedido a proveedor para planear surtido y luego recibirlo como compra."
          actionLabel="Nuevo pedido"
          onAction={() => openNew('orders')}
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-3">Folio</th>
                  <th className="px-4 py-3">Fecha</th>
                  <th className="px-4 py-3">Proveedor</th>
                  {isOwnerUser && selectedBranchFilter !== 'current' && <th className="px-4 py-3">Sucursal</th>}
                  <th className="px-4 py-3">Estado</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredOrders.map((o) => {
                  const bName = branchNameById.get(String((o as { branch_id?: string }).branch_id ?? '')) ?? currentBranch?.name ?? '';
                  const isReceived = (o.status || '').toLowerCase() === 'recibido';
                  return (
                    <tr key={o.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-semibold text-slate-900">{o.folio}</td>
                      <td className="px-4 py-3 text-slate-600">{formatDateTime(o.created_at)}</td>
                      <td className="px-4 py-3 text-slate-800">{o.supplier?.commercial_name || o.supplier?.name || 'Proveedor'}</td>
                      {isOwnerUser && selectedBranchFilter !== 'current' && <td className="px-4 py-3 text-slate-600">{bName}</td>}
                      <td className="px-4 py-3">
                        <Badge>{o.status || 'pendiente'}</Badge>
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(Number(o.total) || 0)}</td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void view(o, 'orders')}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Eye size={14} /> Ver
                          </button>
                          {!isReceived && (
                            <button
                              type="button"
                              disabled={receivingOrderId === o.id}
                              onClick={() => void loadOrderIntoEditor(o, 'purchases')}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              <PackageCheck size={14} /> {receivingOrderId === o.id ? 'Cargando...' : 'Recibir'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Modal principal de captura de Compra o Pedido */}
      {open && (
        <Modal
          open={open}
          onClose={closeModal}
          title={tab === 'purchases' ? 'Nueva compra a proveedor' : 'Nuevo pedido a proveedor'}
        >
          <div className="space-y-4">
            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                {error}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Proveedor" required>
                <div className="flex gap-1.5">
                  <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className="w-full">
                    <option value="">Selecciona un proveedor...</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.commercial_name || s.name}
                      </option>
                    ))}
                  </Select>
                  <button
                    type="button"
                    onClick={() => {
                      setSupplierSearch('');
                      setSupplierModalOpen(true);
                    }}
                    title="Buscar proveedor"
                    className="inline-flex cursor-pointer shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white px-2.5 text-slate-700 hover:bg-slate-50"
                  >
                    <SearchIcon size={15} />
                  </button>
                </div>
              </Field>

              <Field label="Folio">
                <Input value={purchaseFolio} onChange={(e) => setPurchaseFolio(e.target.value)} />
              </Field>

              <Field label="Fecha">
                <Input type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} />
              </Field>
            </div>

            {tab === 'purchases' && (
              <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
                <Field label="Método de pago">
                  <Select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                    <option value="efectivo">Efectivo</option>
                    <option value="transferencia">Transferencia</option>
                    <option value="tarjeta">Tarjeta</option>
                    <option value="credito">Crédito</option>
                  </Select>
                </Field>

                <Field label="Salida de caja">
                  <div className="flex h-10 items-center gap-2">
                    <input
                      id="purchase-cash-exit"
                      type="checkbox"
                      checked={cashExit}
                      onChange={(e) => setCashExit(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300"
                    />
                    <label htmlFor="purchase-cash-exit" className="text-xs font-medium text-slate-700">
                      Registrar egreso en caja
                    </label>
                  </div>
                </Field>

                <Field label="Caja" required={cashExit}>
                  <Select
                    value={cashBoxId}
                    onChange={(e) => setCashBoxId(e.target.value)}
                    disabled={!cashExit}
                  >
                    <option value="">Selecciona caja...</option>
                    {cashBoxes.map((box) => (
                      <option key={box.id} value={box.id}>
                        {box.name} {box.registerId ? '(Abierta)' : '(Sin turno abierto)'}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            )}

            {/* Buscador rápido de productos */}
            <div className="relative">
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Buscar o escanear producto
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    ref={captureSearchRef}
                    value={captureQuery}
                    onChange={(e) => {
                      setCaptureQuery(e.target.value);
                      setLiveDropdownOpen(true);
                    }}
                    onFocus={() => {
                      if (captureQuery.trim()) setLiveDropdownOpen(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleCaptureSearchSubmit();
                      }
                    }}
                    placeholder="Escribe nombre, SKU o código de barras y presiona Enter..."
                  />
                </div>
                <Button type="button" variant="secondary" onClick={() => openScannerForLine(activeLineIndex)}>
                  <ScanLine size={16} /> Escanear
                </Button>
                <Button type="button" variant="secondary" onClick={() => openFullNewProductModal(captureQuery)}>
                  <Plus size={16} /> Nuevo producto
                </Button>
              </div>

              {liveDropdownOpen && captureQuery.trim() && (
                <div className="absolute z-30 mt-1 max-h-60 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg">
                  {liveSearchProducts.length === 0 ? (
                    <div className="flex items-center justify-between px-3.5 py-3 text-xs text-slate-600">
                      <span>No se encontraron coincidencias para "{captureQuery}".</span>
                      <button
                        type="button"
                        onClick={() => openFullNewProductModal(captureQuery)}
                        className="font-semibold text-emerald-700 hover:underline"
                      >
                        Crear producto
                      </button>
                    </div>
                  ) : (
                    liveSearchProducts.map((prod) => (
                      <button
                        key={prod.id}
                        type="button"
                        onClick={() => applyProductToLine(prod, activeLineIndex)}
                        className="flex w-full cursor-pointer items-center justify-between border-b border-slate-100 px-3.5 py-2.5 text-left text-xs hover:bg-slate-50"
                      >
                        <div>
                          <div className="font-semibold text-slate-900">{prod.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {prod.barcode || prod.sku || 'Sin código'} · Costo actual: {formatCurrency(branchCost(prod))}
                          </div>
                        </div>
                        <span className="font-semibold text-emerald-700">Seleccionar</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Partidas capturadas */}
            <div ref={leftCaptureScrollRef} className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
              {lineItems.map((line, idx) => {
                const calc = calculateLine(line);
                const comp = priceComparisonLabel(line.original_cost_price, calc.unitCostAfter);
                const hist = line.product_id ? productSupplierHistory[line.product_id] : undefined;

                return (
                  <div
                    key={`line-${idx}`}
                    onClick={() => setActiveLineIndex(idx)}
                    className={`rounded-xl border p-3 transition ${
                      activeLineIndex === idx ? 'border-emerald-500 bg-emerald-50/20' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                          #{idx + 1}
                        </span>
                        <span className="text-sm font-semibold text-slate-900">
                          {line.product_name || 'Sin producto seleccionado'}
                        </span>
                        {line.product_id && (
                          <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${comp.color}`}>
                            {comp.icon} {comp.label}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeLine(idx);
                        }}
                        className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        title="Eliminar partida"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-5">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-600">Presentación</label>
                        <Select
                          value={line.purchase_unit}
                          onChange={(e) => updateLine(idx, 'purchase_unit', e.target.value)}
                        >
                          <option value="pieza">Pieza</option>
                          <option value="caja">Caja</option>
                          <option value="media_caja">1/2 Caja</option>
                          <option value="granel">Granel</option>
                        </Select>
                      </div>

                      {line.purchase_unit === 'caja' || line.purchase_unit === 'media_caja' ? (
                        <>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-slate-600">
                              {line.purchase_unit === 'media_caja' ? 'Cant. 1/2 cajas' : 'Cant. cajas'}
                            </label>
                            <Input
                              id={idx === 0 ? 'purchase-box-count-input' : undefined}
                              type="number"
                              step="any"
                              min="0"
                              value={line.box_count}
                              onChange={(e) => updateLine(idx, 'box_count', e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-slate-600">Pzas / caja</label>
                            <Input
                              type="number"
                              step="any"
                              min="1"
                              value={line.pieces_per_box}
                              onChange={(e) => updateLine(idx, 'pieces_per_box', e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-slate-600">Costo caja</label>
                            <Input
                              type="number"
                              step="any"
                              min="0"
                              value={line.box_price}
                              onChange={(e) => updateLine(idx, 'box_price', e.target.value)}
                            />
                          </div>
                        </>
                      ) : (
                        <>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-slate-600">Cantidad</label>
                            <Input
                              ref={(el) => {
                                lineInputRefs.current[idx] = el;
                                if (idx === 0) {
                                  quantityInputRef.current = el;
                                  qtyFocusRef.current = el;
                                }
                              }}
                              type="number"
                              step="any"
                              min="0"
                              value={line.piece_quantity}
                              onChange={(e) => updateLine(idx, 'piece_quantity', e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-slate-600">Costo unitario</label>
                            <Input
                              type="number"
                              step="any"
                              min="0"
                              value={line.price_input}
                              onChange={(e) => updateLine(idx, 'price_input', e.target.value)}
                            />
                          </div>
                          <div className="flex flex-col justify-end">
                            <span className="text-[11px] text-slate-500">Total piezas: {calc.pieces}</span>
                          </div>
                        </>
                      )}

                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-600">Impuesto</label>
                        <Select
                          value={line.tax_type}
                          onChange={(e) => updateLine(idx, 'tax_type', e.target.value)}
                        >
                          <option value="sin_impuesto">Sin impuesto</option>
                          <option value="iva_16">IVA 16%</option>
                          <option value="ieps_8">IEPS 8%</option>
                          <option value="iva_16_ieps_8">IVA 16% + IEPS 8%</option>
                        </Select>
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                      <div className="flex flex-wrap items-center gap-3">
                        <span>
                          Piezas: <strong>{calc.pieces}</strong>
                        </span>
                        <span>
                          Costo pza: <strong>{formatCurrency(calc.unitCostAfter)}</strong>
                        </span>
                        <span>
                          Importe: <strong className="text-slate-900">{formatCurrency(calc.afterTotal)}</strong>
                        </span>
                      </div>

                      {hist && hist.cheapestUnitCost > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            applySuggestedSupplierCostToLine(idx, hist.cheapestSupplierId, hist.cheapestUnitCost);
                          }}
                          className="cursor-pointer text-[11px] font-medium text-emerald-700 hover:underline"
                        >
                          Menor hist.: {formatCurrency(hist.cheapestUnitCost)} ({hist.cheapestSupplierName})
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setLineItems((prev) => [...prev, blankLine()]);
                    setActiveLineIndex(lineItems.length);
                  }}
                >
                  <Plus size={14} /> Agregar línea
                </Button>
                <span className="text-xs text-slate-500">
                  Partidas válidas: <strong>{totalPartidas}</strong>
                </span>
              </div>

              <div className="text-right text-xs">
                <div className="text-slate-500">
                  Subtotal: <strong>{formatCurrency(totals.before)}</strong> · Impuestos: <strong>{formatCurrency(totals.tax)}</strong>
                </div>
                <div className="text-base font-bold text-slate-900">
                  Total: <span className="text-emerald-700">{formatCurrency(totals.after)}</span>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="secondary" onClick={closeModal}>
                Cancelar
              </Button>
              <Button type="button" disabled={saving} onClick={() => void save()}>
                {saving ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> Guardando...
                  </>
                ) : tab === 'purchases' ? (
                  <>
                    <CheckCircle2 size={16} /> Guardar compra
                  </>
                ) : (
                  <>
                    <Truck size={16} /> Guardar pedido
                  </>
                )}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal de búsqueda de proveedor */}
      {supplierModalOpen && (
        <Modal open={supplierModalOpen} onClose={() => setSupplierModalOpen(false)} title="Seleccionar proveedor">
          <div className="space-y-3">
            <SearchInput
              value={supplierSearch}
              onChange={setSupplierSearch}
              placeholder="Buscar proveedor por nombre o RFC..."
            />
            <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
              {filteredSuppliers.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500">No hay proveedores que coincidan.</div>
              ) : (
                filteredSuppliers.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setSupplierId(s.id);
                      setSupplierModalOpen(false);
                    }}
                    className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-left text-xs hover:bg-slate-50"
                  >
                    <div>
                      <div className="font-semibold text-slate-900">{s.commercial_name || s.name}</div>
                      {s.rfc && <div className="text-[11px] text-slate-500">RFC: {s.rfc}</div>}
                    </div>
                    <span className="font-semibold text-emerald-700">Elegir</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* Modal de nuevo producto rápido/completo */}
      {newProductOpen && (
        <Modal
          open={newProductOpen}
          onClose={() => {
            setNewProductOpen(false);
            setNpSavedSuccess(null);
          }}
          title="Nuevo producto"
        >
          {npSavedSuccess ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
                Producto <strong>{npSavedSuccess.name}</strong> guardado en el catálogo.
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    applyProductToLine(npSavedSuccess.product, activeLineIndex);
                    setNewProductOpen(false);
                    setNpSavedSuccess(null);
                  }}
                >
                  Agregar a la compra
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <Field label="Nombre del producto" required>
                <Input value={npName} onChange={(e) => setNpName(e.target.value)} placeholder="Nombre comercial" autoFocus />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Código de barras">
                  <Input value={npBarcode1} onChange={(e) => setNpBarcode1(e.target.value)} placeholder="750..." />
                </Field>
                <Field label="SKU / Clave">
                  <Input value={npSku} onChange={(e) => setNpSku(e.target.value)} placeholder="SKU" />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Costo unitario">
                  <Input type="number" step="any" min="0" value={npCost} onChange={(e) => setNpCost(e.target.value)} />
                </Field>
                <Field label="Precio de venta">
                  <Input type="number" step="any" min="0" value={npSalePrice} onChange={(e) => setNpSalePrice(e.target.value)} />
                </Field>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="secondary" onClick={() => setNewProductOpen(false)}>
                  Cancelar
                </Button>
                <Button type="button" disabled={npSaving || !npName.trim()} onClick={() => void handleCreateFullProduct()}>
                  {npSaving ? 'Guardando...' : 'Guardar producto'}
                </Button>
              </div>
            </div>
          )}
        </Modal>
      )}

      {/* Comprobante de compra recién registrada */}
      {purchaseReceipt && (
        <Modal
          open={Boolean(purchaseReceipt)}
          onClose={() => setPurchaseReceipt(null)}
          title={`Compra registrada · ${purchaseReceipt.folio}`}
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900">
              <div className="font-bold">Compra guardada correctamente</div>
              <div className="mt-1">
                Proveedor: <strong>{purchaseReceipt.supplierName}</strong> · Total: <strong>{formatCurrency(purchaseReceipt.total)}</strong>
              </div>
              <div className="mt-0.5 text-[11px] text-emerald-800">
                Validación: {purchaseReceipt.validationCode}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={printPurchaseTicketAndExit}>
                <Printer size={16} /> Imprimir ticket
              </Button>
              <a
                href={purchaseReceipt.pdfUrl}
                download={`Compra_${purchaseReceipt.folio}.pdf`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Download size={16} /> Descargar PDF
              </a>
            </div>

            <div className="space-y-2 border-t border-slate-200 pt-3">
              <label className="block text-xs font-semibold text-slate-700">Enviar comprobante por correo</label>
              <div className="flex gap-2">
                <Input
                  type="email"
                  value={recipientEmail}
                  onChange={(e) => setRecipientEmail(e.target.value)}
                  placeholder="correo@ejemplo.com"
                />
                <Button type="button" variant="secondary" disabled={emailSending} onClick={() => void sendReceiptEmail()}>
                  {emailSending ? <Loader2 size={15} className="animate-spin" /> : <Mail size={15} />} Enviar
                </Button>
              </div>
              {emailMessage && (
                <p className={`text-xs font-medium ${emailMessage.ok ? 'text-emerald-700' : 'text-red-600'}`}>
                  {emailMessage.text}
                </p>
              )}
            </div>

            <div className="flex justify-end">
              <Button type="button" onClick={() => setPurchaseReceipt(null)}>
                Listo
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal de ajuste de precios de venta tras cambio de costo */}
      {reviewOpen && priceChanges.length > 0 && (
        <Modal
          open={reviewOpen}
          onClose={() => setReviewOpen(false)}
          title={`Ajuste de precios por cambio de costo (${priceChangeIndex + 1} de ${priceChanges.length})`}
        >
          {(() => {
            const currentEntry = priceChanges[priceChangeIndex];
            if (!currentEntry) return null;
            return (
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                  <div className="font-bold text-slate-900">{currentEntry.product.name}</div>
                  <div className="mt-1 text-slate-600">
                    Costo anterior: <strong>{formatCurrency(currentEntry.oldCost)}</strong> → Nuevo costo:{' '}
                    <strong className="text-emerald-700">{formatCurrency(currentEntry.newCost)}</strong>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Precio venta 1">
                    <Input
                      type="number"
                      step="any"
                      min="0"
                      value={currentEntry.newSalePrice}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPriceChanges((prev) =>
                          prev.map((it, i) => (i === priceChangeIndex ? { ...it, newSalePrice: val } : it)),
                        );
                      }}
                    />
                  </Field>
                  <Field label="Precio 2">
                    <Input
                      type="number"
                      step="any"
                      min="0"
                      value={currentEntry.newPrice2}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPriceChanges((prev) =>
                          prev.map((it, i) => (i === priceChangeIndex ? { ...it, newPrice2: val } : it)),
                        );
                      }}
                    />
                  </Field>
                  <Field label="Precio 3">
                    <Input
                      type="number"
                      step="any"
                      min="0"
                      value={currentEntry.newPrice3}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPriceChanges((prev) =>
                          prev.map((it, i) => (i === priceChangeIndex ? { ...it, newPrice3: val } : it)),
                        );
                      }}
                    />
                  </Field>
                </div>

                <div className="flex items-center justify-between pt-2">
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={priceChangeIndex === 0}
                      onClick={() => setPriceChangeIndex((i) => Math.max(0, i - 1))}
                    >
                      Anterior
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={priceChangeIndex >= priceChanges.length - 1}
                      onClick={() => setPriceChangeIndex((i) => Math.min(priceChanges.length - 1, i + 1))}
                    >
                      Siguiente
                    </Button>
                  </div>

                  <div className="flex gap-2">
                    <Button type="button" variant="secondary" onClick={() => setReviewOpen(false)}>
                      Después
                    </Button>
                    <Button type="button" disabled={confirmingPriceChanges} onClick={() => void handleConfirmPriceChanges()}>
                      {confirmingPriceChanges ? 'Guardando...' : 'Guardar precios'}
                    </Button>
                  </div>
                </div>
              </div>
            );
          })()}
        </Modal>
      )}

      {bienestarOpen && (
        <BienestarOrderModal
          open={bienestarOpen}
          onClose={() => setBienestarOpen(false)}
          branchId={currentBranch?.id ?? ''}
          onCreated={async () => {
            setBienestarOpen(false);
            await load();
          }}
        />
      )}
    </div>
  );
}
