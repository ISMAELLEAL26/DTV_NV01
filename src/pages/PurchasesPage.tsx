import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Search,
  Plus,
  Trash2,
  Printer,
  X,
  Calendar,
  AlertCircle,
  RefreshCw,
  Truck,
  CheckCircle2,
  Eye,
  RotateCcw,
  PackageCheck,
  FileDown,
  ClipboardCheck,
  Ban,
  ArrowRight,
  History,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
// Fallback seguro para BranchContext cuando el repo no expone BranchContext
function useBranchSafe(): { currentBranch: any } {
  try {
    const branchMod = (globalThis as any).__BRANCH_CONTEXT__;
    if (branchMod?.currentBranch) {
      return { currentBranch: branchMod.currentBranch };
    }
  } catch {
    // ignorar
  }
  return { currentBranch: null };
}

// Fallback seguro para AuthContext cuando el repo no expone AuthContext
function useAuthSafe(): { user: any; profile: any } {
  try {
    const authMod = (globalThis as any).__AUTH_CONTEXT__;
    if (authMod?.user || authMod?.profile) {
      return { user: authMod.user || null, profile: authMod.profile || null };
    }
  } catch {
    // ignorar
  }
  return { user: null, profile: null };
}

// ============================================================================
// TIPOS E INTERFACES
// ============================================================================

interface Supplier {
  id: string;
  name: string;
  rfc?: string;
  phone?: string;
  email?: string;
  active?: boolean;
}

interface Product {
  id: string;
  barcode: string;
  name: string;
  category?: string;
  cost_price: number;
  sale_price: number;
  stock: number;
  min_stock?: number;
  pieces_per_box?: number;
  tax_type?: 'none' | 'iva' | 'ieps' | 'both';
  supplier_id?: string | null;
  branch_id?: string;
  active?: boolean;
}

interface PurchaseLineItem {
  id: string;
  product_id: string;
  barcode: string;
  name: string;
  unit_type: 'piece' | 'box';
  pieces_per_box: number;
  quantity: number; // Cantidad en cajas o piezas según unit_type
  total_pieces: number; // Piezas reales totales
  box_cost: number; // Costo por caja (sin impuesto o base captura)
  unit_cost: number; // Costo por pieza base (6 decimales)
  tax_type: 'none' | 'iva' | 'ieps' | 'both';
  tax_amount: number;
  subtotal_without_tax: number;
  total_with_tax: number;
  final_unit_cost: number; // Costo unitario real con impuestos (6 decimales)
  previous_cost: number;
  current_sale_price: number;
  suggested_sale_price: number;
  last_supplier_id?: string | null;
  last_supplier_name?: string;
  last_supplier_cost?: number;
  cheaper_supplier_id?: string | null;
  cheaper_supplier_name?: string;
  cheaper_supplier_cost?: number;
}

interface PriceChangeItem {
  product_id: string;
  barcode: string;
  name: string;
  old_cost: number;
  new_cost: number;
  old_sale_price: number;
  new_sale_price: number;
  margin_percent: number;
  apply_change: boolean;
}

interface NewProductDraft {
  barcode: string;
  name: string;
  category: string;
  pieces_per_box: number;
  cost_price: number;
  sale_price: number;
  tax_type: 'none' | 'iva' | 'ieps' | 'both';
  min_stock: number;
}

interface PurchaseRecord {
  id: string;
  folio: string;
  purchase_date: string;
  supplier_id: string | null;
  supplier_name?: string;
  branch_id: string;
  type: 'purchase' | 'order';
  status: 'completed' | 'pending' | 'partial' | 'cancelled';
  payment_method: string;
  subtotal: number;
  tax_total: number;
  total: number;
  notes?: string;
  created_at: string;
  items?: any[];
}

interface SupplierPriceHistoryEntry {
  supplier_id: string;
  supplier_name: string;
  unit_cost: number;
  purchase_date: string;
}

interface ReceiveOrderRow {
  id: string;
  product_id: string;
  barcode: string;
  name: string;
  unit_type: 'piece' | 'box';
  pieces_per_box: number;
  ordered_qty: number;
  received_qty: number;
  unit_cost: number;
  box_cost: number;
  tax_type: 'none' | 'iva' | 'ieps' | 'both';
  status: 'pending' | 'received' | 'no_supplier';
  not_brought_note: string;
}

// ============================================================================
// CLAVES DE BORRADOR EN LOCALSTORAGE / SESSIONSTORAGE
// ============================================================================

const DRAFT_STORAGE_KEY = 'purchase_draft_v3';
const NEW_PRODUCT_DRAFT_KEY = 'purchase_new_product_draft_v1';
const PRICE_CHANGE_DRAFT_KEY = 'purchase_price_change_draft_v1';

// ============================================================================
// UTILIDADES DE CÁLCULO Y REDONDEO COMERCIAL
// ============================================================================

const round6 = (num: number): number => {
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 1_000_000) / 1_000_000;
};

const round2 = (num: number): number => {
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
};

/**
 * Redondeo comercial siempre hacia arriba al entero siguiente (sin redondear hacia abajo)
 */
const roundCommercialUp = (price: number): number => {
  if (!Number.isFinite(price) || price <= 0) return 0;
  return Math.ceil(price - 1e-9);
};

const getTaxMultiplier = (taxType: 'none' | 'iva' | 'ieps' | 'both'): number => {
  switch (taxType) {
    case 'iva':
      return 1.16;
    case 'ieps':
      return 1.08;
    case 'both':
      return 1.24; // 16% IVA + 8% IEPS
    default:
      return 1;
  }
};

const formatCurrency = (val: number, decimals = 2): string => {
  const safe = Number.isFinite(val) ? val : 0;
  return safe.toLocaleString('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
};

const generateFolio = (prefix = 'P'): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${prefix}-${y}${m}${d}${hh}${mm}${ss}`;
};

// ============================================================================
// COMPONENTE PRINCIPAL
// ============================================================================

export default function PurchasesPage() {
  const { user, profile } = useAuthSafe();
  const { currentBranch } = useBranchSafe();

  const branchId =
    currentBranch?.id ||
    profile?.branch_id ||
    (typeof window !== 'undefined'
      ? localStorage.getItem('currentBranchId') ||
        localStorage.getItem('branch_id') ||
        localStorage.getItem('selectedBranchId') ||
        sessionStorage.getItem('currentBranchId') ||
        sessionStorage.getItem('branch_id') ||
        ''
      : '');
  const branchName =
    currentBranch?.name ||
    (typeof window !== 'undefined'
      ? localStorage.getItem('currentBranchName') ||
        localStorage.getItem('branch_name') ||
        ''
      : '') ||
    '274-TIENDA BIENESTAR MILPILLAS';

  // Pestaña principal: 'order' (Pedido a Proveedor), 'purchase' (Nueva Compra), 'history' (Historial)
  const [activeTab, setActiveTab] = useState<'purchase' | 'order' | 'history'>('order');

  // Catálogos
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [purchasesHistory, setPurchasesHistory] = useState<PurchaseRecord[]>([]);
  const [latestSupplierPrices, setLatestSupplierPrices] = useState<
    Record<string, SupplierPriceHistoryEntry[]>
  >({});

  // Encabezado del documento
  const [supplierId, setSupplierId] = useState<string>('');
  const [purchaseFolio, setPurchaseFolio] = useState<string>(() => generateFolio('P'));
  const [purchaseDate, setPurchaseDate] = useState<string>(() =>
    new Date().toISOString().split('T')[0]
  );
  const [paymentMethod, setPaymentMethod] = useState<string>('efectivo');
  const [cashExit, setCashExit] = useState<boolean>(true);
  const [sourceOrderId, setSourceOrderId] = useState<string | null>(null);
  const [orderNotes, setOrderNotes] = useState<string>('');

  // Buscador de productos
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showDropdown, setShowDropdown] = useState<boolean>(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Partida actualmente en edición / captura
  const [editingItem, setEditingItem] = useState<PurchaseLineItem | null>(null);

  // Lista de partidas agregadas
  const [lineItems, setLineItems] = useState<PurchaseLineItem[]>([]);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);

  // Modales y estados UI
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(
    null
  );

  // Modal Precargar Pedido (desde Nueva Compra)
  const [showLoadOrderModal, setShowLoadOrderModal] = useState<boolean>(false);
  const [previewOrder, setPreviewOrder] = useState<PurchaseRecord | null>(null);

  // Modal / Vista de Recibir Pedido (cuando está el proveedor en tienda)
  const [receivingOrder, setReceivingOrder] = useState<PurchaseRecord | null>(null);
  const [receiveRows, setReceiveRows] = useState<ReceiveOrderRow[]>([]);
  const [receiveGeneralNote, setReceiveGeneralNote] = useState<string>('');
  const [showFinishReviewModal, setShowFinishReviewModal] = useState<boolean>(false);

  // Modal Nuevo Producto
  const [showNewProductModal, setShowNewProductModal] = useState<boolean>(false);
  const [newProductDraft, setNewProductDraft] = useState<NewProductDraft>({
    barcode: '',
    name: '',
    category: 'Abarrotes',
    pieces_per_box: 1,
    cost_price: 0,
    sale_price: 0,
    tax_type: 'none',
    min_stock: 5,
  });

  // Modal Cambios de Precio
  const [showPriceModal, setShowPriceModal] = useState<boolean>(false);
  const [priceChanges, setPriceChanges] = useState<PriceChangeItem[]>([]);
  const [priceChangeIndex, setPriceChangeIndex] = useState<number>(0);

  // Modal Detalle / Reimpresión
  const [selectedHistoryPurchase, setSelectedHistoryPurchase] = useState<PurchaseRecord | null>(
    null
  );

  // Confirmación de borrador recuperado
  const [pendingDraft, setPendingDraft] = useState<any | null>(null);
  const [draftChecked, setDraftChecked] = useState<boolean>(false);

  const showMessage = useCallback(
    (type: 'success' | 'error' | 'info', message: string) => {
      setToast({ type, message });
      setTimeout(() => {
        setToast((prev) => (prev?.message === message ? null : prev));
      }, 4500);
    },
    []
  );

  // ==========================================================================
  // CARGA DE CATÁLOGOS E HISTORIAL DE PRECIOS POR PROVEEDOR
  // ==========================================================================

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    try {
      let prodQuery = supabase
        .from('products')
        .select('*')
        .order('name', { ascending: true });
      let histQuery = supabase
        .from('purchases')
        .select('*, suppliers(name)')
        .order('created_at', { ascending: false })
        .limit(60);
      let pricesQuery = supabase
        .from('purchase_items')
        .select(
          'product_id, unit_cost, created_at, purchases!inner(supplier_id, purchase_date, branch_id, status, type, suppliers(name))'
        )
        .order('created_at', { ascending: false })
        .limit(1000);

      if (branchId) {
        prodQuery = prodQuery.eq('branch_id', branchId);
        histQuery = histQuery.eq('branch_id', branchId);
        pricesQuery = pricesQuery.eq('purchases.branch_id', branchId);
      }

      const [supRes, prodRes, histRes, itemPricesRes] = await Promise.all([
        supabase.from('suppliers').select('*').order('name', { ascending: true }),
        prodQuery,
        histQuery,
        pricesQuery,
      ]);

      if (supRes.data) {
        setSuppliers(supRes.data);
        if (!supplierId && supRes.data.length > 0) {
          setSupplierId(supRes.data[0].id);
        }
      }

      if (prodRes.data) {
        setProducts(prodRes.data);
      }

      if (histRes.data) {
        const formatted: PurchaseRecord[] = histRes.data.map((p: any) => ({
          ...p,
          supplier_name: p.suppliers?.name || 'Proveedor general',
        }));
        setPurchasesHistory(formatted);
      }

      // Construir mapa del ÚLTIMO precio vigente por (producto, proveedor)
      // Solo de compras reales (type === 'purchase' o no 'order'), y nunca precios viejos superados
      if (itemPricesRes.data) {
        const grouped: Record<string, Record<string, SupplierPriceHistoryEntry>> = {};

        for (const row of itemPricesRes.data as any[]) {
          const pId = row.product_id;
          const purchaseInfo = row.purchases;
          if (!pId || !purchaseInfo || purchaseInfo.status === 'cancelled') continue;
          if (purchaseInfo.type === 'order') continue;

          const sId = purchaseInfo.supplier_id || 'unknown';
          const sName = purchaseInfo.suppliers?.name || 'Proveedor';
          const pDate = purchaseInfo.purchase_date || row.created_at || '';
          const uCost = Number(row.unit_cost) || 0;

          if (!grouped[pId]) grouped[pId] = {};
          if (!grouped[pId][sId]) {
            grouped[pId][sId] = {
              supplier_id: sId,
              supplier_name: sName,
              unit_cost: uCost,
              purchase_date: pDate,
            };
          }
        }

        const finalMap: Record<string, SupplierPriceHistoryEntry[]> = {};
        for (const [pId, bySupplier] of Object.entries(grouped)) {
          finalMap[pId] = Object.values(bySupplier);
        }
        setLatestSupplierPrices(finalMap);
      }
    } catch (err) {
      console.error('Error cargando datos de compras:', err);
    } finally {
      setLoading(false);
    }
  }, [branchId, supplierId]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  // ==========================================================================
  // PERSISTENCIA AUTOMÁTICA DE BORRADORES (IDENTIFICANDO PEDIDO VS COMPRA)
  // ==========================================================================

  useEffect(() => {
    if (draftChecked) return;
    try {
      const raw =
        sessionStorage.getItem(DRAFT_STORAGE_KEY) || localStorage.getItem(DRAFT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          ((Array.isArray(parsed.lineItems) && parsed.lineItems.length > 0) || parsed.editingItem)
        ) {
          setPendingDraft(parsed);
        }
      }

      const rawNewProd =
        sessionStorage.getItem(NEW_PRODUCT_DRAFT_KEY) ||
        localStorage.getItem(NEW_PRODUCT_DRAFT_KEY);
      if (rawNewProd) {
        const parsedProd = JSON.parse(rawNewProd);
        if (parsedProd && (parsedProd.name || parsedProd.barcode)) {
          setNewProductDraft(parsedProd);
        }
      }

      const rawPriceDraft =
        sessionStorage.getItem(PRICE_CHANGE_DRAFT_KEY) ||
        localStorage.getItem(PRICE_CHANGE_DRAFT_KEY);
      if (rawPriceDraft) {
        const parsedPrice = JSON.parse(rawPriceDraft);
        if (parsedPrice && Array.isArray(parsedPrice.items) && parsedPrice.items.length > 0) {
          setPriceChanges(parsedPrice.items);
          setPriceChangeIndex(parsedPrice.currentIndex || 0);
          setShowPriceModal(true);
        }
      }
    } catch (e) {
      console.error('Error leyendo borrador:', e);
    } finally {
      setDraftChecked(true);
    }
  }, [draftChecked]);

  const persistDraftNow = useCallback(() => {
    try {
      if (lineItems.length === 0 && !editingItem) {
        sessionStorage.removeItem(DRAFT_STORAGE_KEY);
        localStorage.removeItem(DRAFT_STORAGE_KEY);
        return;
      }
      const payload = {
        tab: activeTab,
        modeLabel: activeTab === 'order' ? 'PEDIDO A PROVEEDOR' : 'NUEVA COMPRA',
        supplierId,
        purchaseFolio,
        purchaseDate,
        paymentMethod,
        cashExit,
        sourceOrderId,
        orderNotes,
        editingItem,
        lineItems,
        updatedAt: new Date().toISOString(),
      };
      const serialized = JSON.stringify(payload);
      sessionStorage.setItem(DRAFT_STORAGE_KEY, serialized);
      localStorage.setItem(DRAFT_STORAGE_KEY, serialized);
    } catch (e) {
      console.error('Error guardando borrador:', e);
    }
  }, [
    activeTab,
    supplierId,
    purchaseFolio,
    purchaseDate,
    paymentMethod,
    cashExit,
    sourceOrderId,
    orderNotes,
    editingItem,
    lineItems,
  ]);

  useEffect(() => {
    if (!draftChecked || pendingDraft) return;
    persistDraftNow();
  }, [draftChecked, pendingDraft, persistDraftNow]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      persistDraftNow();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [persistDraftNow]);

  useEffect(() => {
    if (!showNewProductModal) return;
    try {
      const serialized = JSON.stringify(newProductDraft);
      sessionStorage.setItem(NEW_PRODUCT_DRAFT_KEY, serialized);
      localStorage.setItem(NEW_PRODUCT_DRAFT_KEY, serialized);
    } catch {
      // ignorar
    }
  }, [showNewProductModal, newProductDraft]);

  useEffect(() => {
    if (!showPriceModal || priceChanges.length === 0) return;
    try {
      const serialized = JSON.stringify({
        items: priceChanges,
        currentIndex: priceChangeIndex,
      });
      sessionStorage.setItem(PRICE_CHANGE_DRAFT_KEY, serialized);
      localStorage.setItem(PRICE_CHANGE_DRAFT_KEY, serialized);
    } catch {
      // ignorar
    }
  }, [showPriceModal, priceChanges, priceChangeIndex]);

  const restoreDraft = () => {
    if (!pendingDraft) return;
    const restoredTab = pendingDraft.tab === 'purchase' ? 'purchase' : 'order';
    setActiveTab(restoredTab);
    if (pendingDraft.supplierId) setSupplierId(pendingDraft.supplierId);
    if (pendingDraft.purchaseFolio) setPurchaseFolio(pendingDraft.purchaseFolio);
    if (pendingDraft.purchaseDate) setPurchaseDate(pendingDraft.purchaseDate);
    if (pendingDraft.paymentMethod) setPaymentMethod(pendingDraft.paymentMethod);
    if (typeof pendingDraft.cashExit === 'boolean') setCashExit(pendingDraft.cashExit);
    if (pendingDraft.sourceOrderId) setSourceOrderId(pendingDraft.sourceOrderId);
    if (pendingDraft.orderNotes) setOrderNotes(pendingDraft.orderNotes);
    if (pendingDraft.editingItem) setEditingItem(pendingDraft.editingItem);
    if (Array.isArray(pendingDraft.lineItems)) setLineItems(pendingDraft.lineItems);
    setPendingDraft(null);
    showMessage(
      'info',
      `Borrador de ${restoredTab === 'order' ? 'PEDIDO' : 'COMPRA'} recuperado.`
    );
  };

  const discardDraft = () => {
    sessionStorage.removeItem(DRAFT_STORAGE_KEY);
    localStorage.removeItem(DRAFT_STORAGE_KEY);
    setPendingDraft(null);
  };

  // ==========================================================================
  // RECÁLCULO EXACTO DE PARTIDA (PIEZA VS CAJA + IMPUESTOS + 6 DECIMALES)
  // ==========================================================================

  const recalculateLineItem = useCallback((raw: PurchaseLineItem): PurchaseLineItem => {
    const safeUnitType = raw.unit_type || 'piece';
    const safePiecesPerBox =
      safeUnitType === 'box' ? Math.max(1, Math.floor(Number(raw.pieces_per_box) || 1)) : 1;
    const safeQty = Math.max(0, Number(raw.quantity) || 0);
    const totalPieces = safeUnitType === 'box' ? safeQty * safePiecesPerBox : safeQty;

    let unitCost = Math.max(0, Number(raw.unit_cost) || 0);
    let boxCost = Math.max(0, Number(raw.box_cost) || 0);

    if (safeUnitType === 'box') {
      // En modo CAJA: el importe base de la partida es Cajas * Precio por caja
      // y el costo unitario por pieza es Precio por caja / Piezas por caja
      unitCost = round6(boxCost / safePiecesPerBox);
    } else {
      // En modo PIEZA: el importe base de la partida es Piezas * Costo unitario
      unitCost = round6(unitCost);
      boxCost = round6(unitCost * Math.max(1, Number(raw.pieces_per_box) || 1));
    }

    const subtotalWithoutTax =
      safeUnitType === 'box'
        ? round2(safeQty * boxCost)
        : round2(totalPieces * unitCost);

    const multiplier = getTaxMultiplier(raw.tax_type);
    const totalWithTax = round2(subtotalWithoutTax * multiplier);
    const taxAmount = round2(totalWithTax - subtotalWithoutTax);
    const finalUnitCost = round6(unitCost * multiplier);

    const oldCost = raw.previous_cost > 0 ? raw.previous_cost : finalUnitCost;
    const ratio = oldCost > 0 && raw.current_sale_price > 0 ? raw.current_sale_price / oldCost : 1.25;
    const rawSuggested = finalUnitCost * Math.max(1.05, ratio);
    const suggestedSalePrice =
      raw.current_sale_price > 0 && Math.abs(finalUnitCost - raw.previous_cost) < 0.0001
        ? raw.current_sale_price
        : roundCommercialUp(rawSuggested);

    return {
      ...raw,
      unit_type: safeUnitType,
      pieces_per_box: safePiecesPerBox,
      quantity: safeQty,
      total_pieces: totalPieces,
      box_cost: boxCost,
      unit_cost: unitCost,
      subtotal_without_tax: subtotalWithoutTax,
      tax_amount: taxAmount,
      total_with_tax: totalWithTax,
      final_unit_cost: finalUnitCost,
      suggested_sale_price: suggestedSalePrice,
    };
  }, []);

  // ==========================================================================
  // SELECCIÓN DE PRODUCTO Y VALIDACIÓN ESTRICTA DE PROVEEDORES
  // ==========================================================================

  const selectProductForCapture = useCallback(
    (product: Product) => {
      const currentSupplier = suppliers.find((s) => s.id === supplierId);
      const supplierEntries = latestSupplierPrices[product.id] || [];

      const currentSupEntry = supplierEntries.find((e) => e.supplier_id === supplierId);
      const lastSupplierName = currentSupEntry?.supplier_name || currentSupplier?.name || '';
      const lastSupplierCost =
        currentSupEntry && currentSupEntry.unit_cost > 0
          ? currentSupEntry.unit_cost
          : Number(product.cost_price) || 0;

      // Solo sugerir "OTRO PROVEEDOR MÁS BARATO" cuando exista un proveedor
      // REALMENTE DISTINTO (supplier_id !== supplierId) y su último precio registrado
      // sea menor que el costo vigente actual del producto. Nunca usa precios pasados
      // del mismo proveedor ni crea sugerencias falsas si no hay otro proveedor.
      const currentCost = Number(product.cost_price) || 0;
      const otherSuppliersCheaper = supplierEntries
        .filter(
          (e) =>
            Boolean(supplierId) &&
            e.supplier_id !== supplierId &&
            e.supplier_id !== 'unknown' &&
            e.unit_cost > 0 &&
            currentCost > 0 &&
            e.unit_cost < currentCost - 0.009
        )
        .sort((a, b) => a.unit_cost - b.unit_cost);

      const bestOtherSupplier = otherSuppliersCheaper[0] || null;

      const defaultUnitCost = round6(Number(product.cost_price) || lastSupplierCost || 0);
      const ppb = Math.max(1, Number(product.pieces_per_box) || 1);

      const initialItem: PurchaseLineItem = recalculateLineItem({
        id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
        product_id: product.id,
        barcode: product.barcode,
        name: product.name,
        unit_type: 'piece',
        pieces_per_box: ppb,
        quantity: 1,
        total_pieces: 1,
        box_cost: round6(defaultUnitCost * ppb),
        unit_cost: defaultUnitCost,
        tax_type: product.tax_type || 'none',
        tax_amount: 0,
        subtotal_without_tax: defaultUnitCost,
        total_with_tax: defaultUnitCost,
        final_unit_cost: defaultUnitCost,
        previous_cost: Number(product.cost_price) || 0,
        current_sale_price: Number(product.sale_price) || 0,
        suggested_sale_price: Number(product.sale_price) || 0,
        last_supplier_id: supplierId || null,
        last_supplier_name: lastSupplierName,
        last_supplier_cost: lastSupplierCost,
        cheaper_supplier_id: bestOtherSupplier?.supplier_id || null,
        cheaper_supplier_name: bestOtherSupplier?.supplier_name || undefined,
        cheaper_supplier_cost: bestOtherSupplier?.unit_cost || undefined,
      });

      setEditingItem(initialItem);
      setSearchQuery('');
      setShowDropdown(false);
    },
    [suppliers, supplierId, latestSupplierPrices, recalculateLineItem]
  );

  // ==========================================================================
  // MANEJADORES DE CAMBIO EN LA PARTIDA ACTUAL (UNIDAD, CAJAS, COSTOS)
  // ==========================================================================

  const handleUnitTypeChange = (newUnitType: 'piece' | 'box') => {
    if (!editingItem) return;
    if (newUnitType === 'box') {
      const ppb = editingItem.pieces_per_box > 1 ? editingItem.pieces_per_box : 1;
      const computedBoxCost = round6(editingItem.unit_cost * ppb);
      setEditingItem(
        recalculateLineItem({
          ...editingItem,
          unit_type: 'box',
          pieces_per_box: ppb,
          box_cost: computedBoxCost,
        })
      );
    } else {
      setEditingItem(
        recalculateLineItem({
          ...editingItem,
          unit_type: 'piece',
          unit_cost: round6(editingItem.unit_cost),
        })
      );
    }
  };

  const handlePiecesPerBoxChange = (newPpbRaw: number) => {
    if (!editingItem) return;
    const newPpb = Math.max(1, Math.floor(newPpbRaw || 1));
    setEditingItem(
      recalculateLineItem({
        ...editingItem,
        pieces_per_box: newPpb,
      })
    );
  };

  const handleQuantityChange = (newQtyRaw: number) => {
    if (!editingItem) return;
    const newQty = Math.max(0, newQtyRaw);
    setEditingItem(
      recalculateLineItem({
        ...editingItem,
        quantity: newQty,
      })
    );
  };

  const handleCostInputChange = (valRaw: number) => {
    if (!editingItem) return;
    const val = Math.max(0, valRaw);
    if (editingItem.unit_type === 'box') {
      setEditingItem(
        recalculateLineItem({
          ...editingItem,
          box_cost: val,
        })
      );
    } else {
      setEditingItem(
        recalculateLineItem({
          ...editingItem,
          unit_cost: val,
        })
      );
    }
  };

  const handleTaxChange = (newTax: 'none' | 'iva' | 'ieps' | 'both') => {
    if (!editingItem) return;
    setEditingItem(
      recalculateLineItem({
        ...editingItem,
        tax_type: newTax,
      })
    );
  };

  const handleSaveEditingLine = () => {
    if (!editingItem) return;
    if (editingItem.quantity <= 0) {
      showMessage('error', 'La cantidad debe ser mayor a 0.');
      return;
    }

    const finalized = recalculateLineItem(editingItem);

    setLineItems((prev) => {
      const existingIdx = prev.findIndex((i) => i.id === finalized.id);
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = finalized;
        return copy;
      }
      return [finalized, ...prev];
    });

    setSelectedLineId(finalized.id);
    setEditingItem(null);
    setTimeout(() => searchInputRef.current?.focus(), 50);
  };

  // ==========================================================================
  // PRECARGAR PEDIDO DESDE COMPRA + FLUJO DE RECIBIR PEDIDO EN TIENDA
  // ==========================================================================

  const availableOrders = useMemo(
    () =>
      purchasesHistory.filter(
        (p) => p.type === 'order' && p.status !== 'cancelled' && p.status !== 'completed'
      ),
    [purchasesHistory]
  );

  const loadOrderItems = async (orderId: string) => {
    const { data } = await supabase
      .from('purchase_items')
      .select('*, products(id, barcode, name, cost_price, sale_price, pieces_per_box, tax_type, supplier_id)')
      .eq('purchase_id', orderId);
    return data || [];
  };

  const handlePreloadOrderToPurchase = async (order: PurchaseRecord) => {
    const rawItems = await loadOrderItems(order.id);
    const mappedItems: PurchaseLineItem[] = rawItems.map((it: any) => {
      const prod = it.products || {};
      const unitType: 'piece' | 'box' = it.unit_type === 'box' ? 'box' : 'piece';
      const ppb = Math.max(1, Number(it.pieces_per_box || prod.pieces_per_box || 1));
      const qty = Math.max(0, Number(it.quantity) || 1);
      const mult = getTaxMultiplier(it.tax_type || prod.tax_type || 'none');
      const baseUnitCost = round6((Number(it.unit_cost) || Number(prod.cost_price) || 0) / mult);
      const boxCost = round6(baseUnitCost * ppb);

      return recalculateLineItem({
        id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
        product_id: it.product_id,
        barcode: prod.barcode || '',
        name: prod.name || 'Producto',
        unit_type: unitType,
        pieces_per_box: ppb,
        quantity: qty,
        total_pieces: unitType === 'box' ? qty * ppb : qty,
        box_cost: boxCost,
        unit_cost: baseUnitCost,
        tax_type: it.tax_type || prod.tax_type || 'none',
        tax_amount: 0,
        subtotal_without_tax: 0,
        total_with_tax: 0,
        final_unit_cost: baseUnitCost,
        previous_cost: Number(prod.cost_price) || 0,
        current_sale_price: Number(prod.sale_price) || 0,
        suggested_sale_price: Number(prod.sale_price) || 0,
      });
    });

    setActiveTab('purchase');
    setPurchaseFolio(generateFolio('C'));
    if (order.supplier_id) setSupplierId(order.supplier_id);
    setSourceOrderId(order.id);
    setLineItems(mappedItems);
    setEditingItem(null);
    setShowLoadOrderModal(false);
    setPreviewOrder(null);
    showMessage(
      'info',
      `Pedido ${order.folio} precargado en Nueva Compra. Revisa y valida existencias.`
    );
  };

  // Abrir pantalla / modal de RECIBIR PEDIDO cuando el proveedor llega a tienda
  const handleOpenReceiveOrder = async (order: PurchaseRecord) => {
    const rawItems = await loadOrderItems(order.id);
    const rows: ReceiveOrderRow[] = rawItems.map((it: any) => {
      const prod = it.products || {};
      const unitType: 'piece' | 'box' = it.unit_type === 'box' ? 'box' : 'piece';
      const ppb = Math.max(1, Number(it.pieces_per_box || prod.pieces_per_box || 1));
      const qty = Math.max(0, Number(it.quantity) || 1);
      const unitCost = round6(Number(it.unit_cost) || Number(prod.cost_price) || 0);
      return {
        id: it.id,
        product_id: it.product_id,
        barcode: prod.barcode || '',
        name: prod.name || 'Producto',
        unit_type: unitType,
        pieces_per_box: ppb,
        ordered_qty: qty,
        received_qty: qty,
        unit_cost: unitCost,
        box_cost: round6(unitCost * ppb),
        tax_type: it.tax_type || prod.tax_type || 'none',
        status: 'pending',
        not_brought_note: '',
      };
    });

    setReceivingOrder(order);
    setReceiveRows(rows);
    setReceiveGeneralNote('');
    setShowFinishReviewModal(false);
  };

  const handleMarkNoSupplierInReceive = (rowId: string) => {
    setReceiveRows((prev) =>
      prev.map((r) =>
        r.id === rowId
          ? {
              ...r,
              status: r.status === 'no_supplier' ? 'pending' : 'no_supplier',
              received_qty: r.status === 'no_supplier' ? r.ordered_qty : 0,
              not_brought_note:
                r.status === 'no_supplier'
                  ? ''
                  : r.not_brought_note || 'No lo traía el proveedor',
            }
          : r
      )
    );
  };

  const handleDeleteRowInReceive = (rowId: string) => {
    setReceiveRows((prev) => prev.filter((r) => r.id !== rowId));
  };

  // Convertir los artículos recibidos a partidas de compra para pasar directo a Compra si se desea
  const buildPurchaseItemsFromReceiveRows = (): PurchaseLineItem[] => {
    return receiveRows
      .filter((r) => r.status !== 'no_supplier' && r.received_qty > 0)
      .map((r) => {
        const prod = products.find((p) => p.id === r.product_id);
        return recalculateLineItem({
          id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
          product_id: r.product_id,
          barcode: r.barcode,
          name: r.name,
          unit_type: r.unit_type,
          pieces_per_box: r.pieces_per_box,
          quantity: r.received_qty,
          total_pieces:
            r.unit_type === 'box' ? r.received_qty * r.pieces_per_box : r.received_qty,
          box_cost: r.box_cost,
          unit_cost: r.unit_cost,
          tax_type: r.tax_type,
          tax_amount: 0,
          subtotal_without_tax: 0,
          total_with_tax: 0,
          final_unit_cost: r.unit_cost,
          previous_cost: Number(prod?.cost_price) || r.unit_cost,
          current_sale_price: Number(prod?.sale_price) || 0,
          suggested_sale_price: Number(prod?.sale_price) || 0,
        });
      });
  };

  const handleFinalizeOrderReview = async (actionMode: 'move_to_purchase' | 'save_notes_only') => {
    if (!receivingOrder) return;
    setSaving(true);
    try {
      const missingItems = receiveRows.filter(
        (r) => r.status === 'no_supplier' || r.received_qty < r.ordered_qty
      );
      const missingSummary = missingItems
        .map(
          (m) =>
            `${m.name} (Pedido: ${m.ordered_qty}, Trajo: ${m.received_qty})${
              m.not_brought_note ? ` - Nota: ${m.not_brought_note}` : ''
            }`
        )
        .join(' | ');

      const combinedNotes = [
        receiveGeneralNote.trim(),
        missingSummary ? `No traído / faltante: ${missingSummary}` : '',
      ]
        .filter(Boolean)
        .join(' // ');

      await supabase
        .from('purchases')
        .update({
          notes: combinedNotes || 'Revisión de pedido realizada en tienda',
          status: actionMode === 'move_to_purchase' ? 'partial' : receivingOrder.status,
        })
        .eq('id', receivingOrder.id);

      if (actionMode === 'move_to_purchase') {
        const converted = buildPurchaseItemsFromReceiveRows();
        setActiveTab('purchase');
        setPurchaseFolio(generateFolio('C'));
        if (receivingOrder.supplier_id) setSupplierId(receivingOrder.supplier_id);
        setSourceOrderId(receivingOrder.id);
        setLineItems(converted);
        setEditingItem(null);
        showMessage(
          'success',
          'Revisión guardada y artículos enviados a Nueva Compra para validar existencias.'
        );
      } else {
        showMessage('success', 'Revisión y notas de lo no traído guardadas en el pedido.');
      }

      setShowFinishReviewModal(false);
      setReceivingOrder(null);
      setReceiveRows([]);
      await loadInitialData();
    } catch (err: any) {
      showMessage('error', err?.message || 'Error al guardar la revisión del pedido.');
    } finally {
      setSaving(false);
    }
  };

  // ==========================================================================
  // BÚSQUEDA Y ESCANEO DE CÓDIGO DE BARRAS
  // ==========================================================================

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return products
      .filter(
        (p) =>
          p.barcode?.toLowerCase().includes(q) ||
          p.name?.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [products, searchQuery]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = searchQuery.trim().toLowerCase();
      if (!q) return;

      const exactBarcode = products.find((p) => p.barcode?.toLowerCase() === q);
      if (exactBarcode) {
        selectProductForCapture(exactBarcode);
        return;
      }

      if (filteredProducts.length === 1) {
        selectProductForCapture(filteredProducts[0]);
        return;
      }

      if (filteredProducts.length === 0) {
        setNewProductDraft((prev) => ({
          ...prev,
          barcode: /^\d+$/.test(q) ? q : prev.barcode,
          name: !/^\d+$/.test(q) ? searchQuery.trim().toUpperCase() : prev.name,
        }));
        setShowNewProductModal(true);
      }
    }
  };

  // ==========================================================================
  // TOTALES GENERALES DEL DOCUMENTO
  // ==========================================================================

  const totals = useMemo(() => {
    let subtotal = 0;
    let tax = 0;
    let total = 0;
    let totalPieces = 0;

    for (const item of lineItems) {
      subtotal += item.subtotal_without_tax;
      tax += item.tax_amount;
      total += item.total_with_tax;
      totalPieces += item.total_pieces;
    }

    return {
      subtotal: round2(subtotal),
      tax: round2(tax),
      total: round2(total),
      totalPieces,
    };
  }, [lineItems]);

  // ==========================================================================
  // CREACIÓN DE PRODUCTO NUEVO DESDE COMPRA / PEDIDO
  // ==========================================================================

  const handleCreateNewProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProductDraft.name.trim()) {
      showMessage('error', 'El nombre del producto es obligatorio.');
      return;
    }

    try {
      const cleanSalePrice = roundCommercialUp(Number(newProductDraft.sale_price) || 0);
      const cleanCostPrice = round6(Number(newProductDraft.cost_price) || 0);
      const cleanPpb = Math.max(1, Math.floor(Number(newProductDraft.pieces_per_box) || 1));

      const payload = {
        barcode: newProductDraft.barcode.trim() || `INT-${Date.now()}`,
        name: newProductDraft.name.trim().toUpperCase(),
        category: newProductDraft.category || 'Abarrotes',
        pieces_per_box: cleanPpb,
        cost_price: cleanCostPrice,
        sale_price: cleanSalePrice,
        stock: 0,
        min_stock: Number(newProductDraft.min_stock) || 5,
        tax_type: newProductDraft.tax_type,
        supplier_id: supplierId || null,
        branch_id: branchId || products[0]?.branch_id || purchasesHistory[0]?.branch_id || null,
        active: true,
      };

      const { data, error } = await supabase
        .from('products')
        .insert([payload])
        .select()
        .single();

      if (error) throw error;

      if (data) {
        setProducts((prev) => [data, ...prev]);
        selectProductForCapture(data);
        sessionStorage.removeItem(NEW_PRODUCT_DRAFT_KEY);
        localStorage.removeItem(NEW_PRODUCT_DRAFT_KEY);
        setNewProductDraft({
          barcode: '',
          name: '',
          category: 'Abarrotes',
          pieces_per_box: 1,
          cost_price: 0,
          sale_price: 0,
          tax_type: 'none',
          min_stock: 5,
        });
        setShowNewProductModal(false);
        showMessage('success', 'Producto creado y listo para capturar.');
      }
    } catch (err: any) {
      showMessage('error', err?.message || 'Error al crear el producto.');
    }
  };

  // ==========================================================================
  // CONFIRMACIÓN DE COMPRA / PEDIDO Y FLUJO DE CAMBIO DE PRECIOS
  // ==========================================================================

  const handleInitiateConfirm = () => {
    if (lineItems.length === 0) {
      showMessage('error', 'Agrega al menos un producto antes de confirmar.');
      return;
    }

    if (activeTab === 'purchase') {
      const changes: PriceChangeItem[] = [];
      for (const item of lineItems) {
        const diff = Math.abs(item.final_unit_cost - item.previous_cost);
        if (diff >= 0.01) {
          const suggested = roundCommercialUp(
            item.suggested_sale_price > 0
              ? item.suggested_sale_price
              : item.final_unit_cost * 1.25
          );
          const margin =
            suggested > 0
              ? round2(((suggested - item.final_unit_cost) / suggested) * 100)
              : 0;
          changes.push({
            product_id: item.product_id,
            barcode: item.barcode,
            name: item.name,
            old_cost: item.previous_cost,
            new_cost: item.final_unit_cost,
            old_sale_price: item.current_sale_price,
            new_sale_price: suggested,
            margin_percent: margin,
            apply_change: true,
          });
        }
      }

      if (changes.length > 0) {
        setPriceChanges(changes);
        setPriceChangeIndex(0);
        setShowPriceModal(true);
        return;
      }
    }

    executeFinalSave([]);
  };

  const executeFinalSave = async (approvedPriceChanges: PriceChangeItem[]) => {
    setSaving(true);
    try {
      const isOrder = activeTab === 'order';
      const supplierObj = suppliers.find((s) => s.id === supplierId);

      const purchasePayload = {
        folio: purchaseFolio,
        purchase_date: purchaseDate,
        supplier_id: supplierId || null,
        branch_id: branchId,
        type: isOrder ? 'order' : 'purchase',
        status: isOrder ? 'pending' : 'completed',
        payment_method: paymentMethod,
        subtotal: totals.subtotal,
        tax_total: totals.tax,
        total: totals.total,
        notes: orderNotes || null,
        user_id: user?.id || null,
      };

      const { data: savedPurchase, error: purchaseError } = await supabase
        .from('purchases')
        .insert([purchasePayload])
        .select()
        .single();

      if (purchaseError) throw purchaseError;

      const itemsPayload = lineItems.map((item) => ({
        purchase_id: savedPurchase.id,
        product_id: item.product_id,
        unit_type: item.unit_type,
        pieces_per_box: item.pieces_per_box,
        quantity: item.quantity,
        total_pieces: item.total_pieces,
        unit_cost: item.final_unit_cost,
        tax_type: item.tax_type,
        tax_amount: item.tax_amount,
        subtotal: item.subtotal_without_tax,
        total: item.total_with_tax,
      }));

      const { error: itemsError } = await supabase.from('purchase_items').insert(itemsPayload);
      if (itemsError) throw itemsError;

      if (!isOrder) {
        const priceMap = new Map<string, PriceChangeItem>();
        approvedPriceChanges
          .filter((c) => c.apply_change)
          .forEach((c) => priceMap.set(c.product_id, c));

        for (const item of lineItems) {
          const prod = products.find((p) => p.id === item.product_id);
          const currentStock = Number(prod?.stock) || 0;
          const newStock = currentStock + item.total_pieces;
          const approvedPrice = priceMap.get(item.product_id);

          const updateData: any = {
            stock: newStock,
            cost_price: item.final_unit_cost,
            pieces_per_box: item.pieces_per_box,
            supplier_id: supplierId || prod?.supplier_id || null,
          };

          if (approvedPrice) {
            updateData.sale_price = roundCommercialUp(approvedPrice.new_sale_price);
          }

          await supabase.from('products').update(updateData).eq('id', item.product_id);

          await supabase.from('inventory_movements').insert([
            {
              product_id: item.product_id,
              branch_id: branchId,
              type: 'purchase',
              quantity: item.total_pieces,
              previous_stock: currentStock,
              new_stock: newStock,
              reference_id: savedPurchase.id,
              notes: `Compra ${purchaseFolio} (${supplierObj?.name || 'Proveedor'})`,
              user_id: user?.id || null,
            },
          ]);

          if (approvedPrice) {
            await supabase.from('price_history').insert([
              {
                product_id: item.product_id,
                branch_id: branchId,
                old_cost: approvedPrice.old_cost,
                new_cost: approvedPrice.new_cost,
                old_price: approvedPrice.old_sale_price,
                new_price: roundCommercialUp(approvedPrice.new_sale_price),
                reason: `Compra ${purchaseFolio}`,
                user_id: user?.id || null,
              },
            ]);
          }
        }

        if (cashExit && paymentMethod === 'efectivo' && totals.total > 0) {
          await supabase.from('cash_movements').insert([
            {
              branch_id: branchId,
              type: 'expense',
              amount: totals.total,
              concept: `Pago compra ${purchaseFolio} - ${supplierObj?.name || 'Proveedor'}`,
              reference_id: savedPurchase.id,
              user_id: user?.id || null,
            },
          ]);
        }

        if (sourceOrderId) {
          await supabase
            .from('purchases')
            .update({ status: 'completed' })
            .eq('id', sourceOrderId);
        }
      }

      sessionStorage.removeItem(DRAFT_STORAGE_KEY);
      localStorage.removeItem(DRAFT_STORAGE_KEY);
      sessionStorage.removeItem(PRICE_CHANGE_DRAFT_KEY);
      localStorage.removeItem(PRICE_CHANGE_DRAFT_KEY);

      setShowPriceModal(false);
      setPriceChanges([]);
      setLineItems([]);
      setEditingItem(null);
      setSourceOrderId(null);
      setOrderNotes('');
      setPurchaseFolio(generateFolio(isOrder ? 'P' : 'C'));

      await loadInitialData();
      showMessage(
        'success',
        isOrder
          ? `Pedido ${savedPurchase.folio} guardado correctamente.`
          : `Compra ${savedPurchase.folio} registrada e inventario actualizado.`
      );
    } catch (err: any) {
      console.error('Error guardando compra:', err);
      showMessage('error', err?.message || 'No se pudo guardar el registro.');
    } finally {
      setSaving(false);
    }
  };

  // ==========================================================================
  // IMPRESIÓN DE TICKET TÉRMICO (58MM / 80MM)
  // ==========================================================================

  const printPurchaseTicket = (record: {
    folio: string;
    date: string;
    supplierName: string;
    type: string;
    items: {
      name: string;
      qty: number;
      unitType: string;
      totalPieces: number;
      unitCost: number;
      total: number;
    }[];
    subtotal: number;
    tax: number;
    total: number;
  }) => {
    const win = window.open('', '_blank', 'width=380,height=650');
    if (!win) return;

    const rowsHtml = record.items
      .map(
        (it) => `
        <tr>
          <td colspan="3" style="padding-top:4px;font-weight:bold;">${it.name}</td>
        </tr>
        <tr>
          <td>${it.qty} ${it.unitType === 'box' ? 'CAJA' : 'PZA'} (${it.totalPieces} pzas)</td>
          <td style="text-align:right;">$${it.unitCost.toFixed(2)}</td>
          <td style="text-align:right;">$${it.total.toFixed(2)}</td>
        </tr>
      `
      )
      .join('');

    win.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8" />
        <title>Ticket ${record.folio}</title>
        <style>
          body {
            font-family: 'Courier New', monospace;
            font-size: 12px;
            width: 270px;
            margin: 0 auto;
            padding: 8px;
            color: #000;
          }
          .center { text-align: center; }
          .bold { font-weight: bold; }
          .line { border-top: 1px dashed #000; margin: 6px 0; }
          table { width: 100%; border-collapse: collapse; font-size: 11px; }
        </style>
      </head>
      <body onload="window.print(); window.close();">
        <div class="center bold">${branchName}</div>
        <div class="center">${record.type === 'order' ? 'PEDIDO A PROVEEDOR' : 'COMPROBANTE DE COMPRA'}</div>
        <div class="line"></div>
        <div>Folio: <b>${record.folio}</b></div>
        <div>Fecha: ${record.date}</div>
        <div>Proveedor: ${record.supplierName}</div>
        <div class="line"></div>
        <table>
          <thead>
            <tr>
              <th style="text-align:left;">Cant</th>
              <th style="text-align:right;">C.Unit</th>
              <th style="text-align:right;">Importe</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="line"></div>
        <table>
          <tr><td>Subtotal:</td><td style="text-align:right;">$${record.subtotal.toFixed(2)}</td></tr>
          <tr><td>Impuestos:</td><td style="text-align:right;">$${record.tax.toFixed(2)}</td></tr>
          <tr class="bold" style="font-size:14px;"><td>TOTAL:</td><td style="text-align:right;">$${record.total.toFixed(2)}</td></tr>
        </table>
        <div class="line"></div>
        <div class="center">PDV DRISRED</div>
      </body>
      </html>
    `);
    win.document.close();
  };

  // ==========================================================================
  // RENDERIZADO DE INTERFAZ
  // ==========================================================================

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 pb-10">
      {/* NOTIFICACIÓN FLOTANTE */}
      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 flex items-center gap-2 px-4 py-3 rounded-xl shadow-lg text-sm font-medium text-white ${
            toast.type === 'success'
              ? 'bg-emerald-600'
              : toast.type === 'error'
              ? 'bg-rose-600'
              : 'bg-slate-800'
          }`}
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{toast.message}</span>
        </div>
      )}

      {/* BANNER DE RECUPERACIÓN DE BORRADOR (INDICA SI ERA PEDIDO O COMPRA) */}
      {pendingDraft && (
        <div className="bg-amber-50 border-b border-amber-300 px-4 py-3">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-amber-900 text-sm">
              <RotateCcw className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                Tienes un borrador guardado de{' '}
                <strong className="px-1.5 py-0.5 rounded bg-amber-200 text-amber-950">
                  {pendingDraft.tab === 'purchase' ? 'NUEVA COMPRA' : 'PEDIDO A PROVEEDOR'}
                </strong>{' '}
                ({pendingDraft.lineItems?.length || 0} partidas, folio{' '}
                <strong>{pendingDraft.purchaseFolio}</strong>). ¿Deseas continuarlo?
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={discardDraft}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-amber-300 bg-white text-amber-800 hover:bg-amber-100"
              >
                Descartar
              </button>
              <button
                onClick={restoreDraft}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-700"
              >
                Continuar borrador
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BARRA SUPERIOR DE MÓDULO */}
      <div className="bg-slate-900 text-white px-4 py-3 shadow-sm">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex bg-slate-800 p-1 rounded-xl">
              <button
                onClick={() => {
                  setActiveTab('order');
                  setPurchaseFolio(generateFolio('P'));
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  activeTab === 'order'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Pedido a Proveedor
              </button>
              <button
                onClick={() => {
                  setActiveTab('purchase');
                  setPurchaseFolio(generateFolio('C'));
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  activeTab === 'purchase'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Nueva Compra
              </button>
              <button
                onClick={() => setActiveTab('history')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  activeTab === 'history'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Historial ({purchasesHistory.length})
              </button>
            </div>

            {/* BOTÓN DEDICADO DE PRECARGAR PEDIDO DENTRO DE COMPRAS */}
            {activeTab === 'purchase' && (
              <button
                type="button"
                onClick={() => setShowLoadOrderModal(true)}
                className="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-extrabold flex items-center gap-1.5 shadow-sm"
              >
                <FileDown className="w-4 h-4" />
                Precargar pedido ({availableOrders.length})
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="px-3 py-1.5 rounded-xl bg-slate-800 text-xs font-semibold text-slate-200">
              {branchName}
            </span>
            <div className="flex items-center gap-1.5 bg-amber-500/15 border border-amber-400/40 rounded-xl px-2.5 py-1">
              <Truck className="w-4 h-4 text-amber-400" />
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                className="bg-transparent text-xs font-bold text-amber-300 focus:outline-none"
              >
                <option value="" className="text-slate-900">
                  Seleccionar proveedor...
                </option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id} className="text-slate-900">
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* PANEL DE RECEPCIÓN ACTIVA DE PEDIDO CUANDO LLEGA EL PROVEEDOR A TIENDA */}
      {receivingOrder ? (
        <div className="max-w-7xl mx-auto px-4 mt-5">
          <div className="bg-white rounded-2xl border-2 border-emerald-500 shadow-md p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-extrabold">
                    PROVEEDOR EN TIENDA · RECEPCIÓN DE PEDIDO
                  </span>
                  <span className="font-mono text-xs font-bold text-slate-500">
                    {receivingOrder.folio}
                  </span>
                </div>
                <h2 className="text-lg font-black text-slate-900 mt-1">
                  Proveedor: {receivingOrder.supplier_name}
                </h2>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setReceivingOrder(null);
                    setReceiveRows([]);
                  }}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50"
                >
                  Cerrar sin guardar
                </button>
                <button
                  type="button"
                  onClick={() => setShowFinishReviewModal(true)}
                  className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold flex items-center gap-1.5"
                >
                  <ClipboardCheck className="w-4 h-4" />
                  Finalizar revisión
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Producto</th>
                    <th className="px-3 py-2.5 text-center">Pedido</th>
                    <th className="px-3 py-2.5 text-center">Trajo hoy</th>
                    <th className="px-3 py-2.5 text-left">Nota de lo que no traía</th>
                    <th className="px-3 py-2.5 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {receiveRows.map((row) => {
                    const isNoSup = row.status === 'no_supplier';
                    return (
                      <tr
                        key={row.id}
                        className={isNoSup ? 'bg-rose-50/60 text-slate-400' : 'hover:bg-slate-50'}
                      >
                        <td className="px-3 py-2.5">
                          <div className="font-bold text-slate-900">{row.name}</div>
                          <div className="text-xs text-slate-500">
                            {row.barcode} ·{' '}
                            {row.unit_type === 'box'
                              ? `CAJA (${row.pieces_per_box} pzas/caja)`
                              : 'PIEZA'}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-center font-bold">
                          {row.ordered_qty}{' '}
                          {row.unit_type === 'box' ? 'caja(s)' : 'pza(s)'}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <input
                            type="number"
                            min={0}
                            step="any"
                            disabled={isNoSup}
                            value={row.received_qty}
                            onChange={(e) => {
                              const val = Math.max(0, Number(e.target.value));
                              setReceiveRows((prev) =>
                                prev.map((r) =>
                                  r.id === row.id
                                    ? {
                                        ...r,
                                        received_qty: val,
                                        status: val === 0 ? 'no_supplier' : 'received',
                                      }
                                    : r
                                )
                              );
                            }}
                            className="w-20 px-2 py-1 rounded-lg border border-slate-300 text-center font-bold text-slate-900 disabled:bg-slate-100"
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <input
                            type="text"
                            placeholder="Ej. Agotado en bodega, subió precio..."
                            value={row.not_brought_note}
                            onChange={(e) =>
                              setReceiveRows((prev) =>
                                prev.map((r) =>
                                  r.id === row.id
                                    ? { ...r, not_brought_note: e.target.value }
                                    : r
                                )
                              )
                            }
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800"
                          />
                        </td>
                        <td className="px-3 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleMarkNoSupplierInReceive(row.id)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 ${
                              isNoSup
                                ? 'bg-amber-500 text-white'
                                : 'bg-amber-100 text-amber-900 hover:bg-amber-200'
                            }`}
                          >
                            <Ban className="w-3.5 h-3.5" />
                            {isNoSup ? 'Quitar marca' : 'No tenía proveedor'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteRowInReceive(row.id)}
                            className="px-2 py-1 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-100 text-xs font-bold inline-flex items-center gap-1"
                            title="Eliminar de la revisión"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Nota general de la visita del proveedor (queda guardada en el pedido)
              </label>
              <input
                type="text"
                value={receiveGeneralNote}
                onChange={(e) => setReceiveGeneralNote(e.target.value)}
                placeholder="Ej. Vino temprano, quedó pendiente refresco 3L hasta el martes..."
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
              />
            </div>
          </div>
        </div>
      ) : activeTab === 'history' ? (
        <div className="max-w-7xl mx-auto px-4 mt-5">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="font-bold text-slate-800 flex items-center gap-2">
                <History className="w-5 h-5 text-emerald-600" />
                Historial de Compras y Pedidos
              </h2>
              <button
                onClick={loadInitialData}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Actualizar
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3 text-left">Folio</th>
                    <th className="px-4 py-3 text-left">Tipo</th>
                    <th className="px-4 py-3 text-left">Fecha</th>
                    <th className="px-4 py-3 text-left">Proveedor</th>
                    <th className="px-4 py-3 text-right">Total</th>
                    <th className="px-4 py-3 text-center">Estado</th>
                    <th className="px-4 py-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {purchasesHistory.map((rec) => (
                    <tr key={rec.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-bold text-slate-800">{rec.folio}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                            rec.type === 'order'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {rec.type === 'order' ? 'Pedido' : 'Compra'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{rec.purchase_date}</td>
                      <td className="px-4 py-3 font-medium">
                        <div>{rec.supplier_name}</div>
                        {rec.notes && (
                          <div className="text-[11px] text-amber-700 truncate max-w-xs">
                            Nota: {rec.notes}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-slate-900">
                        {formatCurrency(rec.total)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                            rec.status === 'completed'
                              ? 'bg-emerald-100 text-emerald-700'
                              : rec.status === 'partial'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {rec.status === 'completed'
                            ? 'Surtido'
                            : rec.status === 'partial'
                            ? 'Revisado'
                            : 'Pendiente'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                        {rec.type === 'order' && rec.status !== 'completed' && (
                          <button
                            onClick={() => handleOpenReceiveOrder(rec)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1"
                          >
                            <PackageCheck className="w-3.5 h-3.5" />
                            Recibir pedido
                          </button>
                        )}
                        <button
                          onClick={async () => {
                            const data = await loadOrderItems(rec.id);
                            setSelectedHistoryPurchase({
                              ...rec,
                              items: data,
                            });
                          }}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 inline-flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Ver / Ticket
                        </button>
                      </td>
                    </tr>
                  ))}
                  {purchasesHistory.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                        No hay registros en el historial todavía.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="max-w-7xl mx-auto px-4 mt-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* COLUMNA IZQUIERDA: CAPTURA */}
          <div className="lg:col-span-7 space-y-3">
            {/* Folio y Fecha */}
            <div className="bg-white p-3 rounded-2xl border border-slate-200 shadow-sm grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                <span className="text-xs font-semibold text-slate-400"># Folio</span>
                <input
                  type="text"
                  value={purchaseFolio}
                  onChange={(e) => setPurchaseFolio(e.target.value)}
                  className="bg-transparent text-sm font-bold text-slate-800 w-full focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                <Calendar className="w-4 h-4 text-slate-400" />
                <span className="text-xs font-semibold text-slate-400">Fecha</span>
                <input
                  type="date"
                  value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                  className="bg-transparent text-sm font-bold text-slate-800 w-full focus:outline-none"
                />
              </div>
            </div>

            {/* Buscador de Productos */}
            <div className="bg-white p-3 rounded-2xl border border-slate-200 shadow-sm relative">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-emerald-600 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setShowDropdown(true);
                    }}
                    onFocus={() => setShowDropdown(true)}
                    onKeyDown={handleSearchKeyDown}
                    placeholder="Escanea un código o busca un producto..."
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border-2 border-emerald-600 text-sm font-medium focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowNewProductModal(true)}
                  className="px-3.5 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold flex items-center gap-1.5 shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  Nuevo
                </button>
              </div>

              {showDropdown && filteredProducts.length > 0 && (
                <div className="absolute left-3 right-3 top-full mt-1 bg-white border border-slate-200 rounded-xl shadow-xl z-30 max-h-64 overflow-y-auto divide-y divide-slate-100">
                  {filteredProducts.map((prod) => (
                    <button
                      key={prod.id}
                      type="button"
                      onClick={() => selectProductForCapture(prod)}
                      className="w-full px-3.5 py-2.5 text-left hover:bg-emerald-50 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-sm font-bold text-slate-800">{prod.name}</div>
                        <div className="text-xs text-slate-500">
                          Código: {prod.barcode} · Existencia: {prod.stock} · Caja:{' '}
                          {prod.pieces_per_box || 1} pzas
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-xs font-bold text-emerald-700">
                          Costo: {formatCurrency(prod.cost_price)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Venta: {formatCurrency(prod.sale_price)}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* TARJETA DE CAPTURA ACTIVA */}
            {editingItem && (
              <div className="bg-orange-50/40 border-2 border-orange-300 rounded-2xl p-4 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-lg bg-orange-500 text-white text-xs font-bold">
                        Captura #{lineItems.length + 1}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-lg bg-white border border-slate-200 text-xs font-medium text-slate-600">
                        {Math.abs(editingItem.final_unit_cost - editingItem.previous_cost) < 0.01
                          ? '— Mismo precio de compra'
                          : editingItem.final_unit_cost > editingItem.previous_cost
                          ? `▲ Subió +${formatCurrency(
                              editingItem.final_unit_cost - editingItem.previous_cost
                            )}`
                          : `▼ Bajó -${formatCurrency(
                              editingItem.previous_cost - editingItem.final_unit_cost
                            )}`}
                      </span>
                    </div>
                    <h3 className="text-base font-extrabold text-slate-900 mt-1">
                      {editingItem.name}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Código: {editingItem.barcode} · Costo vigente en sistema:{' '}
                      <strong>{formatCurrency(editingItem.previous_cost)}</strong>
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveEditingLine}
                    className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-bold flex items-center gap-1.5 shadow-sm"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Guardar partida
                  </button>
                </div>

                {/* COMPARATIVA DE PROVEEDORES (SOLO MUESTRA OTRO PROVEEDOR SI EXISTE Y ES MÁS BARATO) */}
                {(editingItem.last_supplier_name || editingItem.cheaper_supplier_name) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {editingItem.last_supplier_name && (
                      <div className="bg-white border border-slate-200 rounded-xl p-3 flex items-center justify-between">
                        <div>
                          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            COSTO VIGENTE ACTUAL
                          </div>
                          <div className="text-xs font-bold text-slate-800">
                            {editingItem.last_supplier_name}{' '}
                            <span className="text-slate-600">
                              (
                              {formatCurrency(
                                editingItem.previous_cost || editingItem.last_supplier_cost || 0
                              )}
                              /pza)
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const refCost =
                              editingItem.previous_cost || editingItem.last_supplier_cost || 0;
                            setEditingItem(
                              recalculateLineItem({
                                ...editingItem,
                                unit_cost: refCost,
                                box_cost: round6(refCost * editingItem.pieces_per_box),
                              })
                            );
                          }}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700"
                        >
                          Usar
                        </button>
                      </div>
                    )}

                    {Boolean(supplierId) &&
                      Boolean(editingItem.cheaper_supplier_id) &&
                      editingItem.cheaper_supplier_id !== supplierId &&
                      Boolean(editingItem.cheaper_supplier_name) &&
                      typeof editingItem.cheaper_supplier_cost === 'number' &&
                      editingItem.cheaper_supplier_cost <
                        (editingItem.previous_cost || editingItem.unit_cost) - 0.009 && (
                        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-center justify-between">
                          <div>
                            <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                              OTRO PROVEEDOR MÁS BARATO
                            </div>
                            <div className="text-xs font-bold text-emerald-900">
                              {editingItem.cheaper_supplier_name} a{' '}
                              {formatCurrency(editingItem.cheaper_supplier_cost)}{' '}
                              <span className="font-normal">
                                (ahorras{' '}
                                {formatCurrency(
                                  editingItem.unit_cost - editingItem.cheaper_supplier_cost
                                )}
                                /u)
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const cheaperCost = editingItem.cheaper_supplier_cost || 0;
                              if (editingItem.cheaper_supplier_id) {
                                setSupplierId(editingItem.cheaper_supplier_id);
                              }
                              setEditingItem(
                                recalculateLineItem({
                                  ...editingItem,
                                  unit_cost: cheaperCost,
                                  box_cost: round6(cheaperCost * editingItem.pieces_per_box),
                                })
                              );
                            }}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                          >
                            Elegir
                          </button>
                        </div>
                      )}
                  </div>
                )}

                {/* CAMPOS DE CAPTURA */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Unidad compra
                    </label>
                    <select
                      value={editingItem.unit_type}
                      onChange={(e) =>
                        handleUnitTypeChange(e.target.value as 'piece' | 'box')
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold focus:outline-none focus:border-emerald-600"
                    >
                      <option value="piece">Pieza</option>
                      <option value="box">Caja</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Impuesto
                    </label>
                    <select
                      value={editingItem.tax_type}
                      onChange={(e) =>
                        handleTaxChange(
                          e.target.value as 'none' | 'iva' | 'ieps' | 'both'
                        )
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold focus:outline-none focus:border-emerald-600"
                    >
                      <option value="none">Sin impuesto</option>
                      <option value="iva">IVA (16%)</option>
                      <option value="ieps">IEPS (8%)</option>
                      <option value="both">IVA + IEPS (24%)</option>
                    </select>
                  </div>

                  {editingItem.unit_type === 'box' && (
                    <div className="sm:col-span-2 bg-amber-50 border border-amber-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex-1 min-w-[160px]">
                        <label className="block text-xs font-bold text-amber-900 mb-1">
                          Piezas / caja
                        </label>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={editingItem.pieces_per_box}
                          onChange={(e) =>
                            handlePiecesPerBoxChange(Number(e.target.value))
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-amber-300 bg-white text-sm font-bold text-slate-900"
                        />
                      </div>
                      <div className="text-right text-xs text-amber-900">
                        <div>
                          Total piezas:{' '}
                          <strong className="text-sm">
                            {editingItem.total_pieces} pzas
                          </strong>
                        </div>
                        <div>
                          Costo por pieza:{' '}
                          <strong>${editingItem.unit_cost.toFixed(6)}</strong>
                        </div>
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      {editingItem.unit_type === 'box' ? 'Cajas' : 'Cantidad (Piezas)'}
                    </label>
                    <input
                      type="number"
                      min={0.01}
                      step="any"
                      value={editingItem.quantity}
                      onChange={(e) => handleQuantityChange(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      {editingItem.unit_type === 'box'
                        ? 'Precio por caja (s/imp)'
                        : 'Costo unitario por pieza'}
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={
                        editingItem.unit_type === 'box'
                          ? editingItem.box_cost
                          : editingItem.unit_cost
                      }
                      onChange={(e) => handleCostInputChange(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>

                {/* IMPORTE CALCULADO CORRECTAMENTE PARA CAJAS O PIEZAS */}
                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-orange-200/70">
                  <div className="bg-white rounded-xl p-2.5 border border-slate-200">
                    <div className="text-[11px] font-semibold text-slate-500">
                      Costo s/impuesto ({editingItem.total_pieces} pzas)
                    </div>
                    <div className="text-sm font-extrabold text-slate-800">
                      {formatCurrency(editingItem.subtotal_without_tax)}
                    </div>
                  </div>
                  <div className="bg-emerald-50 rounded-xl p-2.5 border border-emerald-200">
                    <div className="text-[11px] font-semibold text-emerald-700">
                      Importe ({editingItem.total_pieces} pzas)
                    </div>
                    <div className="text-sm font-extrabold text-emerald-800">
                      {formatCurrency(editingItem.total_with_tax)}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* COLUMNA DERECHA: LISTA DE PARTIDAS Y TOTALES */}
          <div className="lg:col-span-5">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 flex flex-col justify-between min-h-[420px]">
              <div>
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <h2 className="font-extrabold text-slate-900 text-sm">
                      {activeTab === 'order' ? 'Lista de pedido' : 'Lista de compra'} (
                      {lineItems.length})
                    </h2>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-[11px] text-slate-500">
                      Último agregado arriba
                    </span>
                  </div>

                  {lineItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setLineItems([]);
                        setSelectedLineId(null);
                      }}
                      className="text-xs font-bold text-rose-600 hover:text-rose-700"
                    >
                      Vaciar
                    </button>
                  )}
                </div>

                {/* PARTIDAS AGREGADAS */}
                <div className="mt-3 space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
                  {lineItems.map((item) => (
                    <div
                      key={item.id}
                      onClick={() => {
                        setSelectedLineId(item.id);
                        setEditingItem(item);
                      }}
                      className={`p-3 rounded-xl border cursor-pointer transition ${
                        selectedLineId === item.id
                          ? 'bg-amber-50/70 border-amber-300'
                          : 'bg-slate-50 border-slate-200 hover:bg-slate-100/70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-extrabold text-slate-900">
                            {item.name}
                          </div>
                          <div className="text-xs text-slate-500">
                            {item.barcode} ·{' '}
                            {item.unit_type === 'box'
                              ? `CAJA (${item.pieces_per_box} pzas/caja · $${item.box_cost.toFixed(
                                  2
                                )}/caja)`
                              : `PIEZA · Costo: $${item.unit_cost.toFixed(2)}`}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-sm font-extrabold text-slate-900">
                            {formatCurrency(item.total_with_tax)}
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setLineItems((prev) => prev.filter((x) => x.id !== item.id));
                            }}
                            className="text-slate-400 hover:text-rose-600 mt-1"
                            title="Eliminar partida"
                          >
                            <Trash2 className="w-4 h-4 inline" />
                          </button>
                        </div>
                      </div>

                      <div className="mt-2 flex items-center gap-2 text-xs">
                        <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-bold">
                          Cant: {item.quantity}{' '}
                          {item.unit_type === 'box'
                            ? `caja(s) = ${item.total_pieces} pzas`
                            : 'pza(s)'}
                        </span>
                        <span className="text-slate-500">
                          Sub s/imp: {formatCurrency(item.subtotal_without_tax)}
                        </span>
                      </div>
                    </div>
                  ))}

                  {lineItems.length === 0 && (
                    <div className="py-12 text-center text-slate-400 text-sm">
                      Escanea o busca un producto para agregarlo a la lista.
                    </div>
                  )}
                </div>
              </div>

              {/* TOTALES Y BOTÓN CONFIRMAR */}
              <div className="pt-4 mt-4 border-t border-slate-200 space-y-2">
                <div className="flex justify-between text-xs text-slate-600">
                  <span>Subtotal ({totals.totalPieces} piezas)</span>
                  <span className="font-semibold">{formatCurrency(totals.subtotal)}</span>
                </div>
                <div className="flex justify-between text-xs text-slate-600">
                  <span>Impuestos</span>
                  <span className="font-semibold">{formatCurrency(totals.tax)}</span>
                </div>
                <div className="flex justify-between items-center pt-1">
                  <span className="text-base font-extrabold text-slate-900">Total</span>
                  <span className="text-xl font-black text-emerald-700">
                    {formatCurrency(totals.total)}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={saving || lineItems.length === 0}
                  onClick={handleInitiateConfirm}
                  className="w-full mt-2 py-3.5 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-extrabold text-sm shadow-sm transition"
                >
                  {saving
                    ? 'Guardando...'
                    : `${activeTab === 'order' ? 'Confirmar pedido' : 'Confirmar compra'} (${
                        lineItems.length
                      }) · ${formatCurrency(totals.total)}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: PRECARGAR PEDIDO EN COMPRA (CON VER Y OPCIÓN DE PRECARGAR) */}
      {showLoadOrderModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-extrabold text-slate-900">
                Pedidos disponibles para precargar a Compra
              </h3>
              <button
                onClick={() => {
                  setShowLoadOrderModal(false);
                  setPreviewOrder(null);
                }}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {previewOrder ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between bg-slate-50 p-3 rounded-xl">
                  <div>
                    <div className="font-extrabold text-slate-900">{previewOrder.folio}</div>
                    <div className="text-xs text-slate-500">
                      Proveedor: {previewOrder.supplier_name} · Fecha: {previewOrder.purchase_date}
                    </div>
                    {previewOrder.notes && (
                      <div className="text-xs text-amber-800 mt-1">Nota: {previewOrder.notes}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewOrder(null)}
                    className="text-xs font-bold text-slate-600 hover:underline"
                  >
                    ← Volver a lista
                  </button>
                </div>

                <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 border rounded-xl">
                  {(previewOrder.items || []).map((it: any) => (
                    <div key={it.id} className="p-2.5 flex justify-between text-xs">
                      <div>
                        <div className="font-bold text-slate-800">{it.products?.name}</div>
                        <div className="text-slate-500">
                          {it.quantity} {it.unit_type === 'box' ? 'caja(s)' : 'pza(s)'} (
                          {it.total_pieces} pzas)
                        </div>
                      </div>
                      <div className="font-bold text-slate-900">{formatCurrency(it.total)}</div>
                    </div>
                  ))}
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => handlePreloadOrderToPurchase(previewOrder)}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold"
                  >
                    Precargar en Nueva Compra
                  </button>
                </div>
              </div>
            ) : (
              <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 border rounded-xl">
                {availableOrders.map((ord) => (
                  <div
                    key={ord.id}
                    className="p-3 flex flex-wrap items-center justify-between gap-2 hover:bg-slate-50"
                  >
                    <div>
                      <div className="font-mono font-bold text-sm text-slate-900">
                        {ord.folio}{' '}
                        <span className="font-sans text-xs font-semibold text-slate-500">
                          · {ord.supplier_name}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500">
                        Fecha: {ord.purchase_date} · Total estimado: {formatCurrency(ord.total)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const items = await loadOrderItems(ord.id);
                          setPreviewOrder({ ...ord, items });
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-bold text-slate-700 inline-flex items-center gap-1"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Ver
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePreloadOrderToPurchase(ord)}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                        Precargar
                      </button>
                    </div>
                  </div>
                ))}

                {availableOrders.length === 0 && (
                  <div className="p-8 text-center text-sm text-slate-400">
                    No hay pedidos pendientes por surtir.
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL: FINALIZAR REVISIÓN DE PEDIDO (OPCIONES PARA AÑADIR A COMPRA O GUARDAR NOTAS) */}
      {showFinishReviewModal && receivingOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-slate-900">Finalizar revisión de pedido</h3>
              <button
                onClick={() => setShowFinishReviewModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Se guardarán las notas de lo que no traía el proveedor en el folio{' '}
              <strong>{receivingOrder.folio}</strong>. ¿Cómo deseas continuar?
            </p>
            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                disabled={saving}
                onClick={() => handleFinalizeOrderReview('move_to_purchase')}
                className="w-full py-3 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold"
              >
                Añadir artículos recibidos a Nueva Compra (validar existencias)
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleFinalizeOrderReview('save_notes_only')}
                className="w-full py-2.5 px-4 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-bold"
              >
                Solo guardar revisión y notas en el pedido
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: PRODUCTO NUEVO */}
      {showNewProductModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-slate-900">Nuevo Producto</h3>
              <button
                onClick={() => setShowNewProductModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateNewProduct} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Código de barras
                </label>
                <input
                  type="text"
                  value={newProductDraft.barcode}
                  onChange={(e) =>
                    setNewProductDraft({ ...newProductDraft, barcode: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Nombre del producto *
                </label>
                <input
                  type="text"
                  required
                  value={newProductDraft.name}
                  onChange={(e) =>
                    setNewProductDraft({ ...newProductDraft, name: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm uppercase"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Piezas por caja
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={newProductDraft.pieces_per_box}
                    onChange={(e) =>
                      setNewProductDraft({
                        ...newProductDraft,
                        pieces_per_box: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Impuesto
                  </label>
                  <select
                    value={newProductDraft.tax_type}
                    onChange={(e) =>
                      setNewProductDraft({
                        ...newProductDraft,
                        tax_type: e.target.value as any,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
                  >
                    <option value="none">Sin impuesto</option>
                    <option value="iva">IVA 16%</option>
                    <option value="ieps">IEPS 8%</option>
                    <option value="both">IVA + IEPS</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Costo por pieza
                  </label>
                  <input
                    type="number"
                    step="any"
                    min={0}
                    value={newProductDraft.cost_price}
                    onChange={(e) =>
                      setNewProductDraft({
                        ...newProductDraft,
                        cost_price: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Precio venta (redondeo arriba)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min={0}
                    value={newProductDraft.sale_price}
                    onChange={(e) =>
                      setNewProductDraft({
                        ...newProductDraft,
                        sale_price: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewProductModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold"
                >
                  Guardar producto
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CAMBIOS DE PRECIO DETECTADOS */}
      {showPriceModal && priceChanges.length > 0 && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-slate-900">
                Cambio de Costo Detectado ({priceChangeIndex + 1} de {priceChanges.length})
              </h3>
              <button
                onClick={() => setShowPriceModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {(() => {
              const current = priceChanges[priceChangeIndex];
              if (!current) return null;
              return (
                <div className="space-y-3">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="font-bold text-slate-900">{current.name}</div>
                    <div className="text-xs text-slate-500 mt-1">
                      Costo anterior: <strong>{formatCurrency(current.old_cost, 4)}</strong> →
                      Costo nuevo: <strong>{formatCurrency(current.new_cost, 4)}</strong>
                    </div>
                    <div className="text-xs text-slate-500">
                      Precio venta actual: <strong>{formatCurrency(current.old_sale_price)}</strong>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Nuevo precio de venta al público (entero hacia arriba)
                    </label>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={current.new_sale_price}
                      onChange={(e) => {
                        const val = roundCommercialUp(Number(e.target.value));
                        setPriceChanges((prev) =>
                          prev.map((item, idx) =>
                            idx === priceChangeIndex
                              ? { ...item, new_sale_price: val, apply_change: true }
                              : item
                          )
                        );
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-base font-extrabold text-emerald-700"
                    />
                  </div>

                  <div className="flex justify-between items-center pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        const updated = priceChanges.map((item, idx) =>
                          idx === priceChangeIndex ? { ...item, apply_change: false } : item
                        );
                        setPriceChanges(updated);
                        if (priceChangeIndex + 1 < updated.length) {
                          setPriceChangeIndex(priceChangeIndex + 1);
                        } else {
                          executeFinalSave(updated);
                        }
                      }}
                      className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600"
                    >
                      Mantener precio actual
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const updated = priceChanges.map((item, idx) =>
                          idx === priceChangeIndex ? { ...item, apply_change: true } : item
                        );
                        setPriceChanges(updated);
                        if (priceChangeIndex + 1 < updated.length) {
                          setPriceChangeIndex(priceChangeIndex + 1);
                        } else {
                          executeFinalSave(updated);
                        }
                      }}
                      className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold"
                    >
                      {priceChangeIndex + 1 < priceChanges.length
                        ? 'Aplicar y siguiente'
                        : 'Aplicar y finalizar compra'}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* MODAL: DETALLE Y REIMPRESIÓN DE TICKET */}
      {selectedHistoryPurchase && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-slate-900">
                Detalle {selectedHistoryPurchase.folio}
              </h3>
              <button
                onClick={() => setSelectedHistoryPurchase(null)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-slate-600 space-y-1">
              <div>
                Proveedor: <strong>{selectedHistoryPurchase.supplier_name}</strong>
              </div>
              <div>
                Fecha: <strong>{selectedHistoryPurchase.purchase_date}</strong>
              </div>
              {selectedHistoryPurchase.notes && (
                <div className="text-amber-800 bg-amber-50 p-2 rounded-lg border border-amber-200">
                  Nota: <strong>{selectedHistoryPurchase.notes}</strong>
                </div>
              )}
            </div>

            <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 border rounded-xl">
              {(selectedHistoryPurchase.items || []).map((it: any) => (
                <div key={it.id} className="p-2.5 flex justify-between text-xs">
                  <div>
                    <div className="font-bold text-slate-800">{it.products?.name}</div>
                    <div className="text-slate-500">
                      {it.quantity} {it.unit_type === 'box' ? 'caja(s)' : 'pza(s)'} (
                      {it.total_pieces} pzas) × {formatCurrency(it.unit_cost)}
                    </div>
                  </div>
                  <div className="font-bold text-slate-900">{formatCurrency(it.total)}</div>
                </div>
              ))}
            </div>

            <div className="flex justify-between items-center pt-2">
              <div className="text-sm font-extrabold">
                Total: {formatCurrency(selectedHistoryPurchase.total)}
              </div>
              <button
                type="button"
                onClick={() =>
                  printPurchaseTicket({
                    folio: selectedHistoryPurchase.folio,
                    date: selectedHistoryPurchase.purchase_date,
                    supplierName: selectedHistoryPurchase.supplier_name || 'Proveedor',
                    type: selectedHistoryPurchase.type,
                    items: (selectedHistoryPurchase.items || []).map((it: any) => ({
                      name: it.products?.name || 'Producto',
                      qty: it.quantity,
                      unitType: it.unit_type,
                      totalPieces: it.total_pieces,
                      unitCost: it.unit_cost,
                      total: it.total,
                    })),
                    subtotal: selectedHistoryPurchase.subtotal,
                    tax: selectedHistoryPurchase.tax_total,
                    total: selectedHistoryPurchase.total,
                  })
                }
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4" />
                Imprimir Ticket
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
