import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { formatCurrency } from '@/lib/format';
import type { Product, Category, Supplier, ProductStock, PackageItem, Branch, Department, Location, ProductBranchPrice } from '@/lib/types';
import Button from '@/components/Button';
import Modal from '@/components/Modal';
import { Field, Input, Select, Textarea } from '@/components/Field';
import { PageHeader, SearchInput, Card, EmptyState, Spinner, Badge } from '@/components/ui';
import { Package, Plus, Pencil, Trash2, Image as ImageIcon, AlertTriangle, Star, Boxes, Tags, Trash, FileSpreadsheet, Upload, Download, FolderTree, Layers, MapPin, CheckCircle2, XCircle, Loader2, Eye, ScanLine, Coins, History, ClipboardCheck } from 'lucide-react';
import { downloadXLSX, downloadXLSXTemplate, parseCSV, readSpreadsheet, readFileText } from '@/lib/excel';
import { matchesQuery } from '@/lib/search';
import PriceManagerPage from './PriceManagerPage';
import DeletedProductsPage from './DeletedProductsPage';
import BarcodeScanner from '@/components/BarcodeScanner';
import ProductPresentationsEditor from '@/components/ProductPresentationsEditor';
import ImageUploadPicker, { type ImageUploadValue } from '@/components/ImageUploadPicker';
import { uploadImage } from '@/lib/imageUpload';
import LocationsManager from '@/components/LocationsManager';
import ProductMassUpdateModal from '@/components/ProductMassUpdateModal';
import { locationHeader } from '@/lib/productMassUpdate';
import BranchPricesEditor from '@/components/products/BranchPricesEditor';
import { BRANCH_PRICE_FIELDS, branchPriceHeaders, buildBranchPriceRows, computeMarginPercent, draftFromPrices, draftToInput, effectivePrices, fetchAllBranchPrices, hasNegativePrice, upsertBranchPriceRows, type BranchPriceDraft, type BranchPriceField, type BranchPriceInput } from '@/lib/branchPrices';
import StockSummaryPanel from '@/components/stock/StockSummaryPanel';
import { logProductKardex, supabaseKardex } from '@/lib/supabaseKardex';
import KardexHistoryTab from '@/components/products/KardexHistoryTab';
import { AuditTabSection } from '@/components/products/AuditTabSection';

const CATEGORY_LOGO_BUCKET = 'category-logos';
const PRODUCT_PHOTO_BUCKET = 'product-photos';
const DRAFT_KEY = 'drisred_new_product_draft_v1';
const PAGE_SIZE = 50;
type SortOption = 'newest' | 'name_asc' | 'name_desc' | 'price_desc' | 'price_asc';

type Tab = 'catalog' | 'prices' | 'kardex' | 'audit' | 'trash' | 'import-export';

function normalizeImportHeader(value: string): string {
  const header = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/%/g, 'porcentaje')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (header === 'clave' || header === 'clave_sku') return 'sku';
  if (header === 'codigo_de_barras_1' || header === 'codigo_barras_1' || header === 'codigo') return 'barcode';
  if (header === 'codigo_de_barras_2' || header === 'codigo_barras_2') return 'barcode_2';
  if (header === 'nombre') return 'name';
  if (header === 'codigo_de_departamento' || header === 'departamento' || header === 'depto') return 'department_code';
  if (header === 'codigo_de_categoria' || header === 'categoria') return 'category_code';
  if (header === 'unidad') return 'unit';
  if (header === 'precio_de_costo' || header === 'precio_de_compra' || header === 'precio_compra' || header === 'p_compra' || header === 'costo') return 'cost_price';
  if (header === 'precio_de_venta_1' || header === 'precio_de_venta' || header === 'precio_venta' || header === 'p_venta' || header === 'venta') return 'sale_price';
  if (header === 'precio_de_venta_2') return 'price_2';
  if (header === 'precio_de_venta_3') return 'price_3';
  if (header === 'iva_porcentaje' || header === 'iva') return 'tax_rate';
  if (header === 'ieps_porcentaje' || header === 'ieps') return 'ieps_rate';
  if (header === 'venta_a_granel') return 'bulk';
  if (header === 'control_de_inventario') return 'track_inventory';
  if (header === 'url_de_foto' || header === 'url_de_imagen' || header === 'foto' || header === 'imagen') return 'image_url';
  if (header === 'descripcion') return 'description';
  if (header === 'activo') return 'active';
  if (header === 'favorito') return 'favorite';
  if (header === 'acumula_puntos' || header === 'acumula_puntos_monedero' || header === 'monedero') return 'acumula_puntos';
  if (header === 'descripcion') return 'description';
  if (header.startsWith('existencia_actual_')) return `stock_${header.slice('existencia_actual_'.length)}`;
  if (header.startsWith('existencia_')) return `stock_${header.slice('existencia_'.length)}`;
  if (header.startsWith('stock_')) return header;
  if (header.startsWith('minimo_inventario_')) return `min_stock_${header.slice('minimo_inventario_'.length)}`;
  if (header.startsWith('minimo_')) return `min_stock_${header.slice('minimo_'.length)}`;
  return header;
}

const TABS: { key: Tab; label: string; icon: React.ReactNode }[] = [
  { key: 'catalog', label: 'Catálogo', icon: <Package size={16} /> },
  { key: 'prices', label: 'Precios', icon: <Tags size={16} /> },
  { key: 'kardex', label: 'Kárdex', icon: <History size={16} /> },
  { key: 'audit', label: 'Auditoría', icon: <ClipboardCheck size={16} /> },
  { key: 'trash', label: 'Papelera', icon: <Trash size={16} /> },
  { key: 'import-export', label: 'Importar / Exportar', icon: <FileSpreadsheet size={16} /> },
];

const UNITS = ['pieza', 'kg', 'g', 'litro', 'ml', 'metro', 'caja', 'paquete', 'bolsa', 'docena'];

const TAX_PRESETS = [
  { label: 'IVA 16%', taxRate: 16, iepsRate: 0 },
  { label: 'IEPS 8%', taxRate: 0, iepsRate: 8 },
  { label: 'Sin impuesto', taxRate: 0, iepsRate: 0 },
];

type PriceMode = 'manual' | 'margin';

type ImportRowStatus = 'new' | 'existing' | 'error';
interface ImportPreviewRow {
  rowIndex: number;
  name: string;
  sku: string;
  barcode: string;
  barcode2: string;
  imageUrl: string;
  description: string;
  productCode: string;
  department: string;
  category: string;
  unit: string;
  costPrice: number;
  salePrice: number;
  price2: number;
  price3: number;
  taxRate: number;
  iepsRate: number;
  bulk: boolean;
  trackInventory: boolean;
  active: boolean;
  favorite: boolean;
  acumulaPuntos: boolean;
  pricesShared: boolean;
  branchPriceInputs: Record<string, BranchPriceInput>;
  stockColumns: Record<string, string>;
  locationIds: Record<string, string | null>;
  status: ImportRowStatus;
  existingProductId?: string;
  minStockColumns: Record<string, string>;
  existingStock?: Record<string, ProductStock>;
  error?: string;
}

export default function ProductsPage() {
  const { branches, user, profile } = useAuth();
  const isOwner = profile?.role?.permissions?.includes('all') ?? false;
  const [tab, setTab] = useState<Tab>('catalog');
  const [products, setProducts] = useState<Product[]>([]);
  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [stockRows, setStockRows] = useState<ProductStock[]>([]);
  const [packageItems, setPackageItems] = useState<PackageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [reportVersion, setReportVersion] = useState(0);
  const [search, setSearch] = useState('');
  const [filterCategory, setFilterCategory] = useState('');
  const [filterDept, setFilterDept] = useState('');
  const [editing, setEditing] = useState<Product | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<Partial<Product>>({});
  const [stockByBranch, setStockByBranch] = useState<Record<string, { quantity: string; min_stock: string; location_id: string }>>({});
  const [branchDrafts, setBranchDrafts] = useState<Record<string, BranchPriceDraft>>({});
  const [branchPriceRows, setBranchPriceRows] = useState<ProductBranchPrice[]>([]);
  const [comboItems, setComboItems] = useState<{ product_id: string; quantity: string; unit_cost: string }[]>([]);
  const [priceMode, setPriceMode] = useState<PriceMode>('manual');
  const [profitPercent, setProfitPercent] = useState('');
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [deptModalOpen, setDeptModalOpen] = useState(false);
  const [locModalOpen, setLocModalOpen] = useState(false);
  const [massOpen, setMassOpen] = useState(false);
  const [locations, setLocations] = useState<Location[]>([]);
  const [deptRows, setDeptRows] = useState<Department[]>([]);
  const [catForm, setCatForm] = useState({ id: '', code: '', name: '', description: '' });
  const [catLogo, setCatLogo] = useState<ImageUploadValue>({ file: null, currentUrl: null, removed: false });
  const [productPhoto, setProductPhoto] = useState<ImageUploadValue>({ file: null, currentUrl: null, removed: false });
  const [deptForm, setDeptForm] = useState({ id: '', code: '', name: '' });
  const [catSaving, setCatSaving] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [selectedCats, setSelectedCats] = useState<Set<string>>(new Set());
  const [selectedProducts, setSelectedProducts] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [resetStockOpen, setResetStockOpen] = useState(false);
  const [resetScope, setResetScope] = useState<'all' | 'branch' | 'category' | 'department'>('branch');
  const [resetBranchId, setResetBranchId] = useState('');
  const [resetCategoryId, setResetCategoryId] = useState('');
  const [resetDepartmentCode, setResetDepartmentCode] = useState('');
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerTarget, setScannerTarget] = useState<'search' | 'barcode' | 'barcode_2'>('search');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [page, setPage] = useState(1);
  const [hasDraft, setHasDraft] = useState<boolean>(() => {
    try {
      return Boolean(window.localStorage.getItem(DRAFT_KEY));
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!open || editing) return;
    try {
      const payload = {
        form,
        stockByBranch,
        branchDrafts,
        comboItems,
        priceMode,
        profitPercent,
        savedAt: new Date().toISOString(),
      };
      window.localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
      setHasDraft(true);
    } catch (e) {
      console.warn('No se pudo guardar borrador:', e);
    }
  }, [open, editing, form, stockByBranch, branchDrafts, comboItems, priceMode, profitPercent]);

  const clearDraft = useCallback(() => {
    try {
      window.localStorage.removeItem(DRAFT_KEY);
      setHasDraft(false);
    } catch {
      // ignorar
    }
  }, []);

  const locationNameById = useMemo(() => new Map(locations.map((l) => [l.id, l.name])), [locations]);

  const productsByLocation = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of stockRows) if (r.location_id) map.set(r.location_id, (map.get(r.location_id) ?? 0) + 1);
    return map;
  }, [stockRows]);

  const fetchAllProducts = useCallback(async (includeDeleted: boolean): Promise<Product[]> => {
    const all: Product[] = [];
    const select = '*, category:categories(*), supplier:suppliers(*)';
    for (let from = 0; ; from += 1000) {
      let query = supabase.from('products').select(select).order('created_at', { ascending: false }).range(from, from + 999);
      if (!includeDeleted) query = query.is('deleted_at', null);
      const { data, error } = await query;
      if (error) { console.error(error); break; }
      all.push(...((data as Product[]) ?? []));
      if ((data ?? []).length < 1000) break;
    }
    return all;
  }, []);

  const fetchAllStock = useCallback(async (): Promise<ProductStock[]> => {
    const all: ProductStock[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('product_stock').select('*').range(from, from + 999);
      if (error) { console.error(error); break; }
      all.push(...((data as ProductStock[]) ?? []));
      if ((data ?? []).length < 1000) break;
    }
    return all;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const [activeProducts, allProductsData, cData, sData, stData, piData, dData, lData, bpData] = await Promise.all([
      fetchAllProducts(false),
      fetchAllProducts(true),
      supabase.from('categories').select('*').order('name'),
      supabase.from('suppliers').select('*').order('name'),
      fetchAllStock(),
      supabase.from('package_items').select('*, product:products!package_items_product_id_fkey(*)'),
      supabase.from('departments').select('*').order('name'),
      supabase.from('locations').select('*').order('name'),
      fetchAllBranchPrices(),
    ]);
    setProducts(activeProducts);
    setAllProducts(allProductsData);
    setCategories((cData.data as Category[]) ?? []);
    setSuppliers((sData.data as Supplier[]) ?? []);
    setStockRows(stData);
    setPackageItems((piData.data as PackageItem[]) ?? []);
    setDeptRows((dData.data as Department[]) ?? []);
    setLocations((lData.data as Location[]) ?? []);
    setBranchPriceRows(bpData);
    setLoading(false);
    setReportVersion((v) => v + 1);
  }, [fetchAllProducts, fetchAllStock]);

  useEffect(() => { load(); }, [load]);

  const stockMap = useMemo(() => {
    const m = new Map<string, Record<string, ProductStock>>();
    stockRows.forEach((r) => {
      if (!m.has(r.product_id)) m.set(r.product_id, {});
      m.get(r.product_id)![r.branch_id] = r;
    });
    return m;
  }, [stockRows]);

  const comboMap = useMemo(() => {
    const m = new Map<string, PackageItem[]>();
    packageItems.forEach((pi) => {
      if (!m.has(pi.package_id)) m.set(pi.package_id, []);
      m.get(pi.package_id)!.push(pi);
    });
    return m;
  }, [packageItems]);

  const productsByCategory = useMemo(() => {
    const m = new Map<string, number>();
    products.forEach((p) => { if (p.category_id) m.set(p.category_id, (m.get(p.category_id) ?? 0) + 1); });
    return m;
  }, [products]);

  const productsByDepartment = useMemo(() => {
    const m = new Map<string, number>();
    products.forEach((p) => { if (p.department) m.set(p.department, (m.get(p.department) ?? 0) + 1); });
    return m;
  }, [products]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = products.filter((p) => {
      if (filterCategory && p.category_id !== filterCategory) return false;
      if (filterDept && p.department !== filterDept) return false;
      if (!q) return true;
      return matchesQuery(q, p.name, p.sku, p.barcode, p.barcode_2);
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'newest') {
        const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
        const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
        return tb - ta;
      }
      if (sortBy === 'name_asc') return a.name.localeCompare(b.name, 'es');
      if (sortBy === 'name_desc') return b.name.localeCompare(a.name, 'es');
      if (sortBy === 'price_desc') return Number(b.sale_price ?? 0) - Number(a.sale_price ?? 0);
      if (sortBy === 'price_asc') return Number(a.sale_price ?? 0) - Number(b.sale_price ?? 0);
      return 0;
    });
  }, [products, search, filterCategory, filterDept, sortBy]);

  useEffect(() => {
    setPage(1);
  }, [search, filterCategory, filterDept, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, page]);

  const computeSaleFromMargin = useCallback((cost: number, marginPct: number, taxRate: number, iepsRate: number): number => {
    const totalTaxRate = taxRate + iepsRate;
    const priceWithoutTax = cost * (1 + marginPct / 100);
    return totalTaxRate > 0 ? priceWithoutTax * (1 + totalTaxRate / 100) : priceWithoutTax;
  }, []);

  const computedMargin = useMemo(() => computeMarginPercent(
    Number(form.cost_price ?? 0),
    Number(form.sale_price ?? 0),
    Number(form.tax_rate ?? 0),
    Number(form.ieps_rate ?? 0),
  ), [form.cost_price, form.sale_price, form.tax_rate, form.ieps_rate]);

  const applyProfitPercent = () => {
    const pct = parseFloat(profitPercent) || 0;
    const cost = Number(form.cost_price ?? 0);
    const newSale = computeSaleFromMargin(cost, pct, Number(form.tax_rate ?? 0), Number(form.ieps_rate ?? 0));
    setForm({ ...form, sale_price: Math.round(newSale * 100) / 100 });
  };

  const applyTaxPreset = (preset: typeof TAX_PRESETS[0]) => {
    setForm({ ...form, tax_rate: preset.taxRate, ieps_rate: preset.iepsRate });
  };

  const openNew = () => {
    setEditing(null);
    setProductPhoto({ file: null, currentUrl: null, removed: false });
    setError(null);
    try {
      const raw = window.localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const draft = JSON.parse(raw);
        setForm(draft.form ?? { active: true, unit: 'pieza', cost_price: 0, sale_price: 0, tax_rate: 16, ieps_rate: 0, bulk: false, track_inventory: true, prices_shared: true, is_package: false, favorite: false, acumula_puntos: true, price_2: 0, price_3: 0 });
        setStockByBranch(draft.stockByBranch ?? {});
        setBranchDrafts(draft.branchDrafts ?? {});
        setComboItems(draft.comboItems ?? []);
        setPriceMode(draft.priceMode ?? 'manual');
        setProfitPercent(draft.profitPercent ?? '');
        setOpen(true);
        return;
      }
    } catch {
      clearDraft();
    }
    setForm({ active: true, unit: 'pieza', cost_price: 0, sale_price: 0, tax_rate: 16, ieps_rate: 0, bulk: false, track_inventory: true, prices_shared: true, is_package: false, favorite: false, acumula_puntos: true, price_2: 0, price_3: 0 });
    setPriceMode('manual');
    setProfitPercent('');
    const init: Record<string, { quantity: string; min_stock: string; location_id: string }> = {};
    branches.forEach((b) => { init[b.id] = { quantity: '0', min_stock: '0', location_id: '' }; });
    setStockByBranch(init);
    const zeroPrices = { cost_price: 0, sale_price: 0, price_2: 0, price_3: 0 };
    setBranchDrafts(Object.fromEntries(branches.map((b) => [b.id, draftFromPrices(zeroPrices)])));
    setComboItems([]);
    setOpen(true);
  };

  const openEdit = (p: Product) => {
    setEditing(p);
    setProductPhoto({ file: null, currentUrl: null, removed: false });
    setForm({
      ...p,
      cost_price: Number(p.cost_price),
      sale_price: Number(p.sale_price),
      price_2: Number(p.price_2),
      price_3: Number(p.price_3),
      tax_rate: Number(p.tax_rate),
      ieps_rate: Number(p.ieps_rate ?? 0),
    });
    setPriceMode('manual');
    setProfitPercent('');
    const init: Record<string, { quantity: string; min_stock: string; location_id: string }> = {};
    branches.forEach((b) => {
      const s = stockMap.get(p.id)?.[b.id];
      init[b.id] = { quantity: String(s?.quantity ?? 0), min_stock: String(s?.min_stock ?? 0), location_id: s?.location_id ?? '' };
    });
    setStockByBranch(init);
    const sharedPrices = { cost_price: Number(p.cost_price), sale_price: Number(p.sale_price), price_2: Number(p.price_2), price_3: Number(p.price_3) };
    setBranchDrafts(Object.fromEntries(branches.map((b) => {
      const row = branchPriceRows.find((r) => r.product_id === p.id && r.branch_id === b.id);
      return [b.id, draftFromPrices(effectivePrices({ ...sharedPrices, prices_shared: false }, row))];
    })));
    const existing = comboMap.get(p.id) ?? [];
    setComboItems(existing.map((pi) => ({ product_id: pi.product_id, quantity: String(pi.quantity), unit_cost: String(pi.unit_cost) })));
    setError(null);
    setOpen(true);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    if (!form.name || !form.name.trim()) { setError('El nombre es obligatorio'); setSaving(false); return; }
    if (form.is_package && comboItems.filter((c) => c.product_id && parseFloat(c.quantity) > 0).length === 0) {
      setError('Los paquetes deben incluir al menos un producto'); setSaving(false); return;
    }
    const pricesShared = form.prices_shared ?? true;
    const sharedPrices = { cost_price: Number(form.cost_price ?? 0), sale_price: Number(form.sale_price ?? 0), price_2: Number(form.price_2 ?? 0), price_3: Number(form.price_3 ?? 0) };
    const branchInputs = Object.fromEntries(branches.map((b) => [b.id, draftToInput(branchDrafts[b.id])]));
    if (!pricesShared && Object.values(branchInputs).some(hasNegativePrice)) { setError('Los precios por sucursal no pueden ser negativos'); setSaving(false); return; }
    let imageUrl: string | null = form.image_url || null;
    if (productPhoto.file) {
      imageUrl = await uploadImage(PRODUCT_PHOTO_BUCKET, productPhoto.file);
      if (!imageUrl) { setError('No se pudo subir la foto. Intenta de nuevo.'); setSaving(false); return; }
    }
    const payload = {
      sku: form.sku || null,
      barcode: form.barcode || null,
      barcode_2: form.barcode_2 || null,
      name: form.name.trim(),
      description: form.description ?? null,
      department: form.department || null,
      category_id: form.category_id || null,
      supplier_id: form.supplier_id || null,
      cost_price: Number(form.cost_price ?? 0),
      sale_price: Number(form.sale_price ?? 0),
      price_2: Number(form.price_2 ?? 0),
      price_3: Number(form.price_3 ?? 0),
      tax_rate: Number(form.tax_rate ?? 0),
      ieps_rate: Number(form.ieps_rate ?? 0),
      unit: form.unit ?? 'pieza',
      bulk: form.bulk ?? false,
      track_inventory: form.track_inventory ?? true,
      prices_shared: pricesShared,
      is_package: form.is_package ?? false,
      image_url: imageUrl,
      active: form.active ?? true,
      favorite: form.favorite ?? false,
      acumula_puntos: form.acumula_puntos ?? true,
    };
    let productId = editing?.id;
    if (editing) {
      const { error: e } = await supabase.from('products').update(payload).eq('id', editing.id);
      if (e) { console.error(e); setError('No se pudo completar la operación.'); setSaving(false); return; }
    } else {
      const { data, error: e } = await supabase.from('products').insert(payload).select().single();
      if (e) { console.error(e); setError('No se pudo completar la operación.'); setSaving(false); return; }
      productId = data.id;
    }
    if (!form.is_package && (form.track_inventory ?? true)) {
      for (const b of branches) {
        const v = stockByBranch[b.id];
        if (!v) continue;
        const existing = stockMap.get(productId!)?.[b.id];
        if (existing) {
          await supabase.from('product_stock').update({ quantity: Number(v.quantity), min_stock: Number(v.min_stock), location_id: v.location_id || null }).eq('id', existing.id);
        } else {
          await supabase.from('product_stock').insert({ product_id: productId, branch_id: b.id, quantity: Number(v.quantity), min_stock: Number(v.min_stock), location_id: v.location_id || null });
        }
      }
    }
    if (productId && !pricesShared) {
      const rows = buildBranchPriceRows(productId, branches.map((b) => b.id), sharedPrices, branchPriceRows.filter((r) => r.product_id === productId), branchInputs);
      if (!(await upsertBranchPriceRows(rows))) { setError('El producto se guardó, pero no se pudieron guardar los precios por sucursal.'); setSaving(false); load(); return; }
    }
    if (form.is_package && productId) {
      await supabase.from('package_items').delete().eq('package_id', productId);
      const validCombos = comboItems.filter((c) => c.product_id && parseFloat(c.quantity) > 0);
      if (validCombos.length > 0) {
        await supabase.from('package_items').insert(validCombos.map((c) => ({
          package_id: productId,
          product_id: c.product_id,
          quantity: parseFloat(c.quantity),
          unit_cost: parseFloat(c.unit_cost) || 0,
        })));
      }
    }
    if (!editing) clearDraft();
    if (productId) {
      await logProductKardex({
        product_id: productId,
        product_name: payload.name,
        action: editing ? 'EDICION' : 'CREACION',
        field_name: 'producto',
        old_value: editing ? editing.sale_price : null,
        new_value: payload.sale_price,
        user_id: user?.id,
        user_name: profile?.full_name || user?.email || 'Sistema',
      });
    }
    setSaving(false);
    setOpen(false);
    load();
  };

  const toggleFavorite = async (p: Product) => {
    await supabase.from('products').update({ favorite: !p.favorite }).eq('id', p.id);
    await logProductKardex({
      product_id: p.id,
      product_name: p.name,
      action: 'EDICION',
      field_name: 'favorite',
      old_value: p.favorite ? 'Sí' : 'No',
      new_value: !p.favorite ? 'Sí' : 'No',
      user_id: user?.id,
      user_name: profile?.full_name || user?.email || 'Sistema',
    });
    load();
  };

  const remove = async (p: Product) => {
    if (!confirm(`¿Eliminar el producto "${p.name}"? Irá a la papelera y podrá restaurarse.`)) return;
    await supabase.from('products').update({ deleted_at: new Date().toISOString(), deleted_by: user?.id ?? null, active: false }).eq('id', p.id);
    await logProductKardex({
      product_id: p.id,
      product_name: p.name,
      action: 'ELIMINACION',
      field_name: 'deleted_at',
      old_value: 'activo',
      new_value: 'papelera',
      user_id: user?.id,
      user_name: profile?.full_name || user?.email || 'Sistema',
    });
    load();
  };

  const deleteSelectedProducts = async () => {
    if (selectedProducts.size === 0 || bulkBusy) return;
    if (!confirm(`¿Enviar ${selectedProducts.size} producto(s) a la papelera?`)) return;
    setBulkBusy(true);
    setBulkError(null);
    const { error: updateError } = await supabase
      .from('products')
      .update({ deleted_at: new Date().toISOString(), deleted_by: user?.id ?? null, active: false })
      .in('id', Array.from(selectedProducts));
    if (updateError) {
      console.error(updateError);
      setBulkError('No se pudieron eliminar los productos. Verifica tus permisos e intenta de nuevo.');
      setBulkBusy(false);
      return;
    }
    setSelectedProducts(new Set());
    setBulkBusy(false);
    await load();
  };

  const setBulkGranel = async (value: boolean) => {
    if (selectedProducts.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    setBulkError(null);
    const { error: updateError } = await supabase
      .from('products')
      .update({ bulk: value })
      .in('id', Array.from(selectedProducts));
    if (updateError) {
      console.error(updateError);
      setBulkError('No se pudieron actualizar los productos. Verifica tus permisos.');
      setBulkBusy(false);
      return;
    }
    setSelectedProducts(new Set());
    setBulkBusy(false);
    await load();
  };

  const setBulkPuntos = async (value: boolean) => {
    if (selectedProducts.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    setBulkError(null);
    const { error: updateError } = await supabase
      .from('products')
      .update({ acumula_puntos: value })
      .in('id', Array.from(selectedProducts));
    if (updateError) {
      console.error(updateError);
      setBulkError('No se pudieron actualizar los productos. Verifica tus permisos.');
      setBulkBusy(false);
      return;
    }
    setSelectedProducts(new Set());
    setBulkBusy(false);
    await load();
  };

  const formatAllProducts = async () => {
    if (products.length === 0 || bulkBusy) return;
    if (!confirm(`¿Enviar los ${products.length} productos del catálogo a la papelera? Esta acción se puede revertir desde Papelera.`)) return;
    setBulkBusy(true);
    setBulkError(null);
    const { error: updateError } = await supabase
      .from('products')
      .update({ deleted_at: new Date().toISOString(), deleted_by: user?.id ?? null, active: false })
      .is('deleted_at', null);
    if (updateError) {
      console.error(updateError);
      setBulkError('No se pudo formatear el catálogo. Verifica tus permisos e intenta de nuevo.');
      setBulkBusy(false);
      return;
    }
    setSelectedProducts(new Set());
    setBulkBusy(false);
    await load();
  };

  const deleteFilteredProducts = async () => {
    if (bulkBusy || (!filterCategory && !filterDept)) return;
    const scopedProducts = products.filter((product) => {
      if (filterCategory && product.category_id !== filterCategory) return false;
      if (filterDept && product.department !== filterDept) return false;
      return true;
    });
    if (scopedProducts.length === 0) return;
    const categoryName = categories.find((category) => category.id === filterCategory)?.name;
    const departmentName = deptRows.find((department) => department.code === filterDept)?.name;
    const scopeName = [categoryName && `categoría ${categoryName}`, departmentName && `departamento ${departmentName}`].filter(Boolean).join(' y ');
    if (!confirm(`¿Enviar ${scopedProducts.length} producto(s) de ${scopeName} a la papelera? Esta acción se puede revertir desde Papelera.`)) return;
    setBulkBusy(true);
    setBulkError(null);
    const { error: updateError } = await supabase
      .from('products')
      .update({ deleted_at: new Date().toISOString(), deleted_by: user?.id ?? null, active: false })
      .in('id', scopedProducts.map((product) => product.id));
    if (updateError) {
      console.error(updateError);
      setBulkError(`No se pudieron borrar los productos de ${scopeName}. Verifica tus permisos e intenta de nuevo.`);
      setBulkBusy(false);
      return;
    }
    setSelectedProducts(new Set());
    setBulkBusy(false);
    await load();
  };

  const openResetStockModal = () => {
    if (!isOwner) return;
    setResetScope(branches.length > 0 ? 'branch' : 'all');
    setResetBranchId('');
    setResetCategoryId(filterCategory || categories[0]?.id || '');
    setResetDepartmentCode(filterDept || deptRows[0]?.code || '');
    setResetConfirmText('');
    setBulkError(null);
    setResetStockOpen(true);
  };

  const resetStockToZero = async () => {
    if (!isOwner || bulkBusy) return;
    if (resetScope === 'branch' && !resetBranchId) {
      setBulkError('Selecciona una sucursal para reiniciar su stock en cero.');
      return;
    }
    if (resetScope === 'category' && !resetCategoryId) {
      setBulkError('Selecciona una categoría para reiniciar su stock en cero.');
      return;
    }
    if (resetScope === 'department' && !resetDepartmentCode) {
      setBulkError('Selecciona un departamento para reiniciar su stock en cero.');
      return;
    }

    const branchObj = branches.find((b) => b.id === resetBranchId);
    const catObj = categories.find((c) => c.id === resetCategoryId);
    const deptObj = deptRows.find((d) => d.code === resetDepartmentCode);
    const branchSuffix = resetBranchId
      ? ` en la sucursal "${branchObj?.name ?? resetBranchId}"`
      : ' parejo (en todas las sucursales)';

    const scopeLabel =
      resetScope === 'all'
        ? resetBranchId
          ? `TODO el inventario de la sucursal "${branchObj?.name ?? resetBranchId}"`
          : 'TODO el inventario parejo (todas las sucursales y productos)'
        : resetScope === 'branch'
          ? `la sucursal "${branchObj?.name ?? resetBranchId}"`
          : resetScope === 'category'
            ? `la categoría "${catObj?.name ?? resetCategoryId}"${branchSuffix}`
            : `el departamento "${deptObj?.name ?? resetDepartmentCode}"${branchSuffix}`;

    if (resetScope === 'all' && resetConfirmText.trim().toUpperCase() !== 'CERO') {
      setBulkError('Para reiniciar TODO el stock en cero, escribe CERO en la confirmación.');
      return;
    }

    if (!confirm(`¿Seguro que deseas poner la existencia (quantity) en 0 de ${scopeLabel}? Los productos NO se eliminarán.`)) {
      return;
    }

    setBulkBusy(true);
    setBulkError(null);

    try {
      let targetProductIds: string[] | null = null;
      if (resetScope === 'category') {
        targetProductIds = allProducts.filter((p) => p.category_id === resetCategoryId).map((p) => p.id);
      } else if (resetScope === 'department') {
        targetProductIds = allProducts.filter((p) => p.department === resetDepartmentCode).map((p) => p.id);
      }

      if (targetProductIds !== null && targetProductIds.length === 0) {
        setBulkError('No hay productos que coincidan con ese filtro.');
        setBulkBusy(false);
        return;
      }

      const chunkSize = 200;
      if (targetProductIds !== null) {
        for (let i = 0; i < targetProductIds.length; i += chunkSize) {
          const chunk = targetProductIds.slice(i, i + chunkSize);
          let query = supabase
            .from('product_stock')
            .update({ quantity: 0 })
            .in('product_id', chunk);
          if (resetBranchId) {
            query = query.eq('branch_id', resetBranchId);
          }
          const { error: stErr } = await query;
          if (stErr) throw stErr;
        }
      } else if (resetScope === 'branch') {
        const { error: stErr } = await supabase
          .from('product_stock')
          .update({ quantity: 0 })
          .eq('branch_id', resetBranchId);
        if (stErr) throw stErr;
      } else {
        // resetScope === 'all' (parejo en todas las sucursales o en una sucursal específica)
        let query = supabase
          .from('product_stock')
          .update({ quantity: 0 });
        if (resetBranchId) {
          query = query.eq('branch_id', resetBranchId);
        } else {
          query = query.gte('quantity', -999999999);
        }
        const { error: stErr } = await query;
        if (stErr) throw stErr;
      }

      setResetStockOpen(false);
      setResetConfirmText('');
      await load();
    } catch (err) {
      console.error('resetStockToZero error:', err);
      setBulkError('No se pudo reiniciar el stock en cero. Verifica tus permisos en Supabase.');
    } finally {
      setBulkBusy(false);
    }
  };

  const toggleProductSelection = (id: string) => {
    setSelectedProducts((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  };

  const toggleSelectAll = () => {
    if (selectedProducts.size === filtered.length) {
      setSelectedProducts(new Set());
    } else {
      setSelectedProducts(new Set(filtered.map((p) => p.id)));
    }
  };

  // ─── Category / Department management ──────────────────────────────────────
  const openCatNew = () => { setCatForm({ id: '', code: '', name: '', description: '' }); setCatLogo({ file: null, currentUrl: null, removed: false }); setCatError(null); };
  const openCatEdit = (c: Category) => { setCatForm({ id: c.id, code: c.code ?? '', name: c.name, description: c.description ?? '' }); setCatLogo({ file: null, currentUrl: c.image_url, removed: false }); setCatError(null); };

  const saveCategory = async () => {
    if (!catForm.name.trim()) { setCatError('El nombre es obligatorio'); return; }
    if (!catForm.code.trim()) { setCatError('El código es obligatorio'); return; }
    setCatSaving(true); setCatError(null);
    const code = catForm.code.trim().toUpperCase();
    let logoUpdate: { image_url?: string | null } = {};
    if (catLogo.file) {
      const url = await uploadImage(CATEGORY_LOGO_BUCKET, catLogo.file);
      if (!url) { setCatError('No se pudo subir el logo. Intenta de nuevo.'); setCatSaving(false); return; }
      logoUpdate = { image_url: url };
    } else if (catLogo.removed) {
      logoUpdate = { image_url: null };
    }
    if (catForm.id) {
      const { error: e } = await supabase.from('categories').update({ name: catForm.name.trim(), code, description: catForm.description || null, ...logoUpdate }).eq('id', catForm.id);
      if (e) { console.error(e); setCatError(e.code === '23505' ? 'El código ya existe en otra categoría.' : 'No se pudo guardar.'); setCatSaving(false); return; }
    } else {
      const { error: e } = await supabase.from('categories').insert({ name: catForm.name.trim(), code, description: catForm.description || null, ...logoUpdate });
      if (e) { console.error(e); setCatError(e.code === '23505' ? 'El código ya existe.' : 'No se pudo guardar.'); setCatSaving(false); return; }
    }
    setCatSaving(false);
    setCatForm({ id: '', code: '', name: '', description: '' });
    setCatLogo({ file: null, currentUrl: null, removed: false });
    load();
  };

  const deleteCategory = async (id: string) => {
    const linked = productsByCategory.get(id) ?? 0;
    if (linked > 0) { setCatError(`No se puede eliminar: ${linked} producto(s) vinculado(s). Reasigna los productos primero.`); return; }
    if (!confirm('¿Eliminar esta categoría?')) return;
    await supabase.from('categories').delete().eq('id', id);
    setSelectedCats((prev) => { const n = new Set(prev); n.delete(id); return n; });
    load();
  };

  const deleteSelectedCategories = async () => {
    const blocked = Array.from(selectedCats).filter((id) => (productsByCategory.get(id) ?? 0) > 0);
    if (blocked.length > 0) {
      setCatError(`${blocked.length} categoría(s) no se pueden eliminar porque tienen productos vinculados.`);
      return;
    }
    if (!confirm(`¿Eliminar ${selectedCats.size} categoría(s)?`)) return;
    for (const id of selectedCats) {
      await supabase.from('categories').delete().eq('id', id);
    }
    setSelectedCats(new Set());
    load();
  };

  const saveDepartment = async () => {
    if (!deptForm.name.trim()) { setCatError('El nombre es obligatorio'); return; }
    if (!deptForm.code.trim()) { setCatError('El código es obligatorio'); return; }
    setCatSaving(true); setCatError(null);
    const code = deptForm.code.trim().toUpperCase();
    if (deptForm.id) {
      const { error: e } = await supabase.from('departments').update({ code, name: deptForm.name.trim() }).eq('id', deptForm.id);
      if (e) { console.error(e); setCatError(e.code === '23505' ? 'El código ya existe en otro departamento.' : 'No se pudo guardar.'); setCatSaving(false); return; }
      if (deptForm.id !== code) {
        await supabase.from('products').update({ department: code }).eq('department', deptForm.id);
      }
    } else {
      const { error: e } = await supabase.from('departments').insert({ code, name: deptForm.name.trim() });
      if (e) { console.error(e); setCatError(e.code === '23505' ? 'El código ya existe.' : 'No se pudo guardar.'); setCatSaving(false); return; }
    }
    setCatSaving(false);
    setDeptForm({ id: '', code: '', name: '' });
    load();
  };

  const deleteDepartment = async (dept: Department) => {
    const linked = productsByDepartment.get(dept.code) ?? 0;
    if (linked > 0) { setCatError(`No se puede eliminar: ${linked} producto(s) con este departamento. Reasigna primero.`); return; }
    if (!confirm('¿Eliminar este departamento?')) return;
    setCatSaving(true);
    await supabase.from('departments').delete().eq('id', dept.id);
    setCatSaving(false);
    load();
  };

  if (loading && tab === 'catalog') return <div className="p-6"><Spinner size={32} /></div>;

  if (open) {
    return (
      <div className="device-page p-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <h1 className="text-xl font-bold text-slate-800">
              {editing ? `Editar: ${editing.name}` : 'Nuevo producto'}
            </h1>
            {!editing && (
              <p className="text-xs font-medium text-emerald-600">
                Borrador guardado automáticamente en este equipo
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {!editing && hasDraft && (
              <Button
                variant="secondary"
                onClick={() => {
                  if (!confirm('¿Descartar el borrador actual y empezar de cero?')) return;
                  clearDraft();
                  openNew();
                }}
              >
                Descartar borrador
              </Button>
            )}
            <Button variant="secondary" onClick={() => setOpen(false)}>
              ← Volver al catálogo
            </Button>
          </div>
        </div>

        <Card className="p-6">
          <div className="space-y-5">
          {/* General info */}
          <div>
            <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-slate-500">Información general</h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label="Nombre *">
                <Input value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </Field>
              <Field label="SKU / Clave">
                <Input value={form.sku ?? ''} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
              </Field>
              <Field label="Código de barras 1">
                <div className="flex gap-2">
                  <Input value={form.barcode ?? ''} onChange={(e) => setForm({ ...form, barcode: e.target.value })} />
                  <button type="button" onClick={() => { setScannerTarget('barcode'); setScannerOpen(true); }} title="Escanear" className="flex-shrink-0 rounded-lg border border-slate-200 px-3 text-slate-500 hover:bg-blue-50 hover:text-blue-700"><ScanLine size={16} /></button>
                </div>
              </Field>
              <Field label="Código de barras 2">
                <div className="flex gap-2">
                  <Input value={form.barcode_2 ?? ''} onChange={(e) => setForm({ ...form, barcode_2: e.target.value })} placeholder="Opcional" />
                  <button type="button" onClick={() => { setScannerTarget('barcode_2'); setScannerOpen(true); }} title="Escanear" className="flex-shrink-0 rounded-lg border border-slate-200 px-3 text-slate-500 hover:bg-blue-50 hover:text-blue-700"><ScanLine size={16} /></button>
                </div>
              </Field>
              <Field label="Departamento">
                <Select value={form.department ?? ''} onChange={(e) => setForm({ ...form, department: e.target.value })}>
                  <option value="">Sin departamento</option>
                  {deptRows.map((d) => <option key={d.id} value={d.code}>{d.name}</option>)}
                </Select>
              </Field>
              <Field label="Categoría">
                <Select value={form.category_id ?? ''} onChange={(e) => setForm({ ...form, category_id: e.target.value })}>
                  <option value="">Sin categoría</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="Proveedor">
                <Select value={form.supplier_id ?? ''} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}>
                  <option value="">Sin proveedor</option>
                  {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </Field>
              <Field label="Unidad de venta">
                <Select value={form.unit ?? 'pieza'} onChange={(e) => setForm({ ...form, unit: e.target.value })}>
                  {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                </Select>
              </Field>
              <Field label="Control de inventario">
                <Select value={form.track_inventory ? '1' : '0'} onChange={(e) => setForm({ ...form, track_inventory: e.target.value === '1' })}>
                  <option value="1">Sí, llevar inventario</option>
                  <option value="0">No</option>
                </Select>
              </Field>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2.5 text-sm text-slate-700">
                <input type="checkbox" checked={form.bulk ?? false} onChange={(e) => setForm({ ...form, bulk: e.target.checked })} className="h-4 w-4 accent-emerald-600" />
                <span><span className="block font-semibold">Venta a granel</span><span className="block text-xs text-slate-500">Solicitar peso o importe al vender</span></span>
              </label>
            </div>
          </div>

          {/* Pricing — simplified: cost + sale, tax buttons, margin mode */}
          <div>
            <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-slate-500">Precio e impuestos</h3>
            <label className="mb-3 flex cursor-pointer items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2.5 text-sm text-slate-700">
              <input type="checkbox" checked={form.prices_shared ?? true} onChange={(e) => setForm({ ...form, prices_shared: e.target.checked })} className="h-4 w-4 accent-emerald-600" />
              <span><span className="block font-semibold">Precio compartido en todas las sucursales</span><span className="block text-xs text-slate-500">Si lo desmarcas, capturas costo y venta por sucursal</span></span>
            </label>
            {(form.prices_shared ?? true) ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Precio de costo">
                <Input type="number" step="0.01" value={form.cost_price ?? 0} onChange={(e) => setForm({ ...form, cost_price: parseFloat(e.target.value) || 0 })} />
              </Field>
              <Field label="Precio de venta">
                <Input type="number" step="0.01" value={form.sale_price ?? 0} onChange={(e) => { setForm({ ...form, sale_price: parseFloat(e.target.value) || 0 }); setPriceMode('manual'); }} />
              </Field>
            </div>
            ) : (
              <BranchPricesEditor
                branches={branches}
                drafts={branchDrafts}
                taxRate={Number(form.tax_rate ?? 0)}
                iepsRate={Number(form.ieps_rate ?? 0)}
                onChange={(branchId, field, value) => setBranchDrafts({ ...branchDrafts, [branchId]: { ...branchDrafts[branchId], [field]: value } })}
              />
            )}

            {/* Tax buttons */}
            <div className="mt-3 flex flex-wrap gap-2">
              {TAX_PRESETS.map((preset) => {
                const isActive = Number(form.tax_rate ?? 0) === preset.taxRate && Number(form.ieps_rate ?? 0) === preset.iepsRate;
                return (
                  <button
                    key={preset.label}
                    onClick={() => applyTaxPreset(preset)}
                    className={`rounded-lg px-3 py-2 text-sm font-medium transition ${
                      isActive ? 'bg-emerald-600 text-white shadow-sm' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            {/* Profit margin mode */}
            {(form.prices_shared ?? true) && (
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div className="mb-2 flex items-center gap-2">
                <span className="text-sm font-semibold text-slate-700">Calcular precio por ganancia</span>
                <div className="flex gap-1">
                  <button
                    onClick={() => setPriceMode('margin')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${priceMode === 'margin' ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-500'}`}
                  >
                    Por porcentaje
                  </button>
                  <button
                    onClick={() => setPriceMode('manual')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${priceMode === 'manual' ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-500'}`}
                  >
                    Manual
                  </button>
                </div>
              </div>
              {priceMode === 'margin' && (
                <div className="flex items-end gap-2">
                  <Field label="% de ganancia sobre costo" className="flex-1">
                    <Input
                      type="number"
                      step="0.1"
                      value={profitPercent}
                      onChange={(e) => setProfitPercent(e.target.value)}
                      placeholder="Ej. 50"
                    />
                  </Field>
                  <Button onClick={applyProfitPercent} disabled={!form.cost_price}>Calcular precio</Button>
                </div>
              )}
              <div className="mt-3 flex items-center gap-4">
                <div className="flex items-center gap-2 rounded-lg bg-white px-3 py-2">
                  <span className="text-xs text-slate-500">Margen real: </span>
                  <span className={`text-sm font-bold ${computedMargin > 0 ? 'text-emerald-600' : computedMargin < 0 ? 'text-red-600' : 'text-slate-600'}`}>
                    {computedMargin.toFixed(1)}%
                  </span>
                </div>
                {(Number(form.tax_rate ?? 0) > 0 || Number(form.ieps_rate ?? 0) > 0) && (
                  <div className="text-xs text-slate-400">
                    Impuesto incluido: IVA {form.tax_rate ?? 0}%{Number(form.ieps_rate ?? 0) > 0 ? ` + IEPS ${form.ieps_rate}%` : ''}
                  </div>
                )}
              </div>
            </div>
            )}
          </div>

          {/* Package / combo */}
          <div>
            <div className="mb-3 flex items-center gap-2">
              <h3 className="text-sm font-bold uppercase tracking-wide text-slate-500">Paquete / Combo</h3>
              <Select value={form.is_package ? '1' : '0'} onChange={(e) => setForm({ ...form, is_package: e.target.value === '1' })} className="w-32">
                <option value="0">No es combo</option>
                <option value="1">Es un combo</option>
              </Select>
            </div>
            {form.is_package && (
              <div className="space-y-2 rounded-lg border border-blue-200 bg-blue-50/40 p-3">
                {comboItems.map((c, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <Select
                      value={c.product_id}
                      onChange={(e) => setComboItems(comboItems.map((it, i) => (i === idx ? { ...it, product_id: e.target.value } : it)))}
                      className="flex-1"
                    >
                      <option value="">Selecciona producto</option>
                      {products.filter((p) => p.id !== editing?.id && !p.is_package).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                    <Input
                      type="number"
                      step="0.001"
                      min="0"
                      className="w-24"
                      value={c.quantity}
                      onChange={(e) => setComboItems(comboItems.map((it, i) => (i === idx ? { ...it, quantity: e.target.value } : it)))}
                      placeholder="Cant."
                    />
                    <Input
                      type="number"
                      step="0.01"
                      className="w-24"
                      value={c.unit_cost}
                      onChange={(e) => setComboItems(comboItems.map((it, i) => (i === idx ? { ...it, unit_cost: e.target.value } : it)))}
                      placeholder="Costo"
                    />
                    <button onClick={() => setComboItems(comboItems.filter((_, i) => i !== idx))} className="rounded p-2 text-slate-400 hover:bg-red-50 hover:text-red-600">
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
                <Button variant="secondary" onClick={() => setComboItems([...comboItems, { product_id: '', quantity: '1', unit_cost: '0' }])}>
                  <Plus size={14} /> Agregar producto al combo
                </Button>
              </div>
            )}
          </div>

          <Field label="Características / Descripción">
            <Textarea rows={2} value={form.description ?? ''} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>

          <Field label="Foto del producto">
            <div className="space-y-3">
              <ImageUploadPicker
                value={{ file: productPhoto.file, currentUrl: form.image_url || null, removed: false }}
                onChange={(next) => {
                  setProductPhoto({ file: next.file, currentUrl: null, removed: false });
                  if (next.removed) setForm({ ...form, image_url: '' });
                }}
                onError={setError}
                alt={form.name || 'Foto del producto'}
                noun="foto"
              />
              <Input
                value={form.image_url ?? ''}
                onChange={(e) => { setForm({ ...form, image_url: e.target.value }); setProductPhoto({ file: null, currentUrl: null, removed: false }); }}
                placeholder="O pega una URL: https://..."
              />
            </div>
          </Field>

          {!form.is_package && !(form.track_inventory ?? true) && (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-600">Aut (automático): este producto no aparece en inventario y siempre se puede vender.</p>
          )}

          {/* Stock per branch */}
          {!form.is_package && (form.track_inventory ?? true) && (
            <div>
              <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-slate-500">Inventario por sucursal</h3>
              <div className="space-y-3">
                {branches.map((b) => (
                  <div key={b.id} className="flex items-center gap-3 rounded-lg border border-slate-200 p-3">
                    <div className="flex-1 text-sm font-medium text-slate-700">{b.name}</div>
                    <Select className="w-40" value={stockByBranch[b.id]?.location_id ?? ''} onChange={(e) => setStockByBranch({ ...stockByBranch, [b.id]: { ...stockByBranch[b.id], location_id: e.target.value } })}>
                      <option value="">Sin ubicación</option>
                      {locations.filter((l) => l.branch_id === b.id && (l.active || l.id === stockByBranch[b.id]?.location_id)).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </Select>
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-slate-500">Cantidad</label>
                      <Input
                        type="number"
                        step={form.bulk ? '0.001' : '1'}
                        className="w-24"
                        value={stockByBranch[b.id]?.quantity ?? '0'}
                        onChange={(e) => setStockByBranch({ ...stockByBranch, [b.id]: { ...stockByBranch[b.id], quantity: e.target.value } })}
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-slate-500">Mín</label>
                      <Input
                        type="number"
                        step="0.001"
                        className="w-20"
                        value={stockByBranch[b.id]?.min_stock ?? '0'}
                        onChange={(e) => setStockByBranch({ ...stockByBranch, [b.id]: { ...stockByBranch[b.id], min_stock: e.target.value } })}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <Field label="Producto favorito (aparece arriba en POS)">
            <Select value={form.favorite ? '1' : '0'} onChange={(e) => setForm({ ...form, favorite: e.target.value === '1' })}>
              <option value="0">No</option>
              <option value="1">Sí</option>
            </Select>
          </Field>

          <Field label="Acumula puntos (monedero)">
            <Select value={form.acumula_puntos ? '1' : '0'} onChange={(e) => setForm({ ...form, acumula_puntos: e.target.value === '1' })}>
              <option value="1">Sí, acumula 1% en el monedero del cliente</option>
              <option value="0">No acumula puntos</option>
            </Select>
          </Field>

          {editing && (
            <div>
              <h3 className="mb-1 text-sm font-bold uppercase tracking-wide text-slate-500">Presentaciones de venta</h3>
              <p className="mb-3 text-xs text-slate-500">Códigos propios para vender en paquetes. Las piezas se descuentan de este producto.</p>
              <ProductPresentationsEditor productId={editing.id} costPerPiece={Number(form.cost_price ?? 0)} />
            </div>
          )}
          {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancelar</Button>
            <Button onClick={save} disabled={saving}>{saving ? 'Guardando...' : 'Guardar'}</Button>
          </div>
        </div>
        </Card>

        <BarcodeScanner
          open={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onDetect={(code) => {
            if (scannerTarget === 'search') setSearch(code);
            else setForm((prev) => ({ ...prev, [scannerTarget]: code }));
          }}
          title={scannerTarget === 'search' ? 'Escanear producto' : 'Escanear código de barras'}
        />
      </div>
    );
  }

  return (
    <div className="device-page p-6">
      <PageHeader title="Productos e Inventarios" subtitle={`${products.length} productos en catálogo`} />

      {/* Tabs */}
      <div className="mb-5 flex flex-wrap gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 rounded-t-lg px-4 py-2.5 text-sm font-medium transition ${
              tab === t.key ? 'border-b-2 border-emerald-600 text-emerald-700' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'catalog' && (
        <>
          {isOwner && <StockSummaryPanel refreshKey={reportVersion} departments={deptRows} categories={categories} locations={locations} branches={branches} />}
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <SearchInput value={search} onChange={setSearch} className="flex-1" />
            <button type="button" onClick={() => { setScannerTarget('search'); setScannerOpen(true); }} title="Escanear código con la cámara" className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-blue-50 hover:text-blue-700"><ScanLine size={16} /> Escanear</button>
            <Select value={filterDept} onChange={(e) => setFilterDept(e.target.value)} className="sm:w-48">
              <option value="">Todos los departamentos</option>
              {deptRows.map((d) => <option key={d.id} value={d.code}>{d.name}</option>)}
            </Select>
            <Select value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)} className="sm:w-48">
              <option value="">Todas las categorías</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <Select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortOption)} className="sm:w-52">
              <option value="newest">Más recientes primero</option>
              <option value="name_asc">Nombre: A → Z</option>
              <option value="name_desc">Nombre: Z → A</option>
              <option value="price_desc">Mayor precio</option>
              <option value="price_asc">Menor precio</option>
            </Select>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => { setDeptModalOpen(true); setCatError(null); }}><FolderTree size={16} /> Departamentos</Button>
              <Button variant="secondary" onClick={() => { setCatModalOpen(true); setCatError(null); setSelectedCats(new Set()); }}><Layers size={16} /> Categorías</Button>
              <Button variant="secondary" onClick={() => setLocModalOpen(true)}><MapPin size={16} /> Ubicaciones</Button>
              <Button variant="secondary" onClick={() => setMassOpen(true)}><FileSpreadsheet size={16} /> Actualización masiva</Button>
              <Button onClick={openNew}><Plus size={16} /> {hasDraft ? 'Continuar borrador' : 'Nuevo producto'}</Button>
            </div>
          </div>

          {/* Bulk actions bar */}
          {bulkError && <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{bulkError}</div>}
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2">
            <button
              onClick={toggleSelectAll}
              className="text-sm font-medium text-slate-600 hover:text-emerald-600"
            >
              {selectedProducts.size === filtered.length && filtered.length > 0 ? 'Quitar selección' : 'Seleccionar todo'}
            </button>
            {selectedProducts.size > 0 && (
              <span className="text-sm text-slate-500">{selectedProducts.size} seleccionado(s)</span>
            )}
            <div className="flex-1" />
            {selectedProducts.size > 0 && (
              <>
                <Button variant="secondary" onClick={() => void setBulkGranel(true)} disabled={bulkBusy}>
                  {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <Package size={14} />}
                  Marcar como granel
                </Button>
                <Button variant="secondary" onClick={() => void setBulkGranel(false)} disabled={bulkBusy}>
                  {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <Package size={14} />}
                  Quitar granel
                </Button>
                <Button variant="secondary" onClick={() => void setBulkPuntos(true)} disabled={bulkBusy}>
                  {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <Coins size={14} />}
                  Acumula puntos
                </Button>
                <Button variant="secondary" onClick={() => void setBulkPuntos(false)} disabled={bulkBusy}>
                  {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <Coins size={14} />}
                  Sin puntos
                </Button>
                <Button variant="danger" onClick={deleteSelectedProducts} disabled={bulkBusy}>
                  {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  Eliminar {selectedProducts.size} seleccionado(s)
                </Button>
              </>
            )}
            {(filterCategory || filterDept) && (
              <Button variant="danger" onClick={deleteFilteredProducts} disabled={bulkBusy}>
                {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                Borrar por filtro
              </Button>
            )}
            {isOwner && (
              <Button variant="secondary" onClick={openResetStockModal} disabled={bulkBusy}>
                {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <Boxes size={14} />}
                Reiniciar stock a 0
              </Button>
            )}
            <Button variant="danger" onClick={formatAllProducts} disabled={bulkBusy || products.length === 0}>
              {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <AlertTriangle size={14} />}
              Formatear todo ({products.length})
            </Button>
          </div>

          <Card className="overflow-hidden">
            {filtered.length === 0 ? (
              <EmptyState title="Sin productos" description="Agrega tu primer producto al catálogo." icon={<Package size={48} />} />
            ) : (
              <div className="device-desktop-only overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-3 w-10">
                        <input
                          type="checkbox"
                          checked={selectedProducts.size === filtered.length && filtered.length > 0}
                          onChange={toggleSelectAll}
                          className="h-4 w-4 accent-emerald-600"
                        />
                      </th>
                      <th className="px-4 py-3">Producto</th>
                      <th className="px-4 py-3">Depto</th>
                      <th className="px-4 py-3">Categoría</th>
                      <th className="px-4 py-3 text-right">Costo</th>
                      <th className="px-4 py-3 text-right">P. Venta</th>
                      {branches.map((b) => (
                        <Fragment key={b.id}>
                          <th className="px-4 py-3 text-right">Stock {b.name.replace('BIENESTAR ', '')}</th>
                          <th className="px-4 py-3">Ubicación {b.name.replace('BIENESTAR ', '')}</th>
                        </Fragment>
                      ))}
                      <th className="px-4 py-3 text-center">Estado</th>
                      <th className="px-4 py-3"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginated.map((p) => {
                      const stocks = stockMap.get(p.id) ?? {};
                      const combos = comboMap.get(p.id);
                      const isSelected = selectedProducts.has(p.id);
                      return (
                        <tr key={p.id} className={`hover:bg-slate-50/50 ${isSelected ? 'bg-emerald-50/40' : ''}`}>
                          <td className="px-4 py-3">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleProductSelection(p.id)}
                              className="h-4 w-4 accent-emerald-600"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              <div className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-md bg-slate-100">
                                {p.image_url ? <img src={p.image_url} alt="" className="h-full w-full object-cover" /> : <ImageIcon size={14} className="text-slate-400" />}
                              </div>
                              <div>
                                <div className="font-medium text-slate-800">{p.name}</div>
                                <div className="text-xs text-slate-400">
                                  {p.sku ?? 'Sin SKU'} · {p.unit}
                                  {p.barcode && ` · ${p.barcode}`}
                                  {p.is_package && <span className="ml-1 text-blue-500">· Combo</span>}
                                  {p.bulk && <span className="ml-1 text-amber-500">· Granel</span>}
                                  {!p.track_inventory && <span className="ml-1 text-slate-500">· Aut: este producto no aparece en inventario</span>}
                                  {(p.tax_rate > 0 || p.ieps_rate > 0) && (
                                    <span className="ml-1 text-slate-400">· {p.tax_rate > 0 ? `IVA ${p.tax_rate}%` : ''}{p.ieps_rate > 0 ? `${p.tax_rate > 0 ? ' + ' : ''}IEPS ${p.ieps_rate}%` : ''}</span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-slate-600">{deptRows.find((d) => d.code === p.department)?.name ?? p.department ?? '—'}</td>
                          <td className="px-4 py-3 text-slate-600">{p.category?.name ?? '—'}</td>
                          <td className="px-4 py-3 text-right text-slate-600">{p.prices_shared ? formatCurrency(p.cost_price) : <span className="text-xs text-slate-400">Por sucursal</span>}</td>
                          <td className="px-4 py-3 text-right font-semibold text-slate-800">{p.prices_shared ? formatCurrency(p.sale_price) : <span className="text-xs font-normal text-slate-400">Por sucursal</span>}</td>
                          {p.is_package ? (
                            <td colSpan={branches.length * 2} className="px-4 py-3 text-xs text-blue-600">
                              {combos?.length ?? 0} producto(s) en combo
                            </td>
                          ) : branches.map((b) => {
                            const s = stocks[b.id];
                            if (!p.track_inventory) {
                              return [
                                <td key={`${b.id}-stock`} className="px-4 py-3 text-right font-semibold text-slate-500" title="Aut: este producto no aparece en inventario">Aut</td>,
                                <td key={`${b.id}-location`} className="px-4 py-3 text-slate-400">—</td>,
                              ];
                            }
                            const qty = Number(s?.quantity ?? 0);
                            const min = Number(s?.min_stock ?? 0);
                            const low = qty <= min && qty > 0;
                            const out = qty <= 0;
                            return [
                              <td key={`${b.id}-stock`} className="px-4 py-3 text-right">
                                <span className={out ? 'text-red-600 font-semibold' : low ? 'text-amber-600 font-semibold' : 'text-slate-700'}>
                                  {qty}
                                </span>
                                {low && !out && <AlertTriangle size={12} className="inline ml-1 text-amber-500" />}
                              </td>,
                              <td key={`${b.id}-location`} className="px-4 py-3 text-slate-600">{s?.location_id ? locationNameById.get(s.location_id) ?? '—' : '—'}</td>,
                            ];
                          })}
                          <td className="px-4 py-3 text-center">
                            {p.active ? <Badge variant="success">Activo</Badge> : <Badge variant="default">Inactivo</Badge>}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="flex justify-end gap-1">
                              <button onClick={() => toggleFavorite(p)} className={`rounded p-1.5 hover:bg-amber-50 ${p.favorite ? 'text-amber-500' : 'text-slate-300 hover:text-amber-400'}`} title="Favorito">
                                <Star size={15} className={p.favorite ? 'fill-amber-400' : ''} />
                              </button>
                              <button onClick={() => openEdit(p)} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-emerald-600">
                                <Pencil size={15} />
                              </button>
                              <button onClick={() => remove(p)} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600">
                                <Trash2 size={15} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {filtered.length > 0 && (
              <div className="device-mobile-only divide-y divide-slate-100">
                {paginated.map((p) => {
                  const stocks = stockMap.get(p.id) ?? {};
                  const department = deptRows.find((d) => d.code === p.department)?.name ?? p.department ?? 'Sin departamento';
                  const combos = comboMap.get(p.id);
                  const isSelected = selectedProducts.has(p.id);
                  return (
                    <article key={p.id} className={`p-3 ${isSelected ? 'bg-emerald-50/40' : 'bg-white'}`}>
                      <div className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleProductSelection(p.id)}
                          className="mt-1 h-4 w-4 flex-shrink-0 accent-emerald-600"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="break-words text-sm font-semibold leading-5 text-slate-800">{p.name}</div>
                              <div className="mt-0.5 text-xs text-slate-500">{p.sku ?? 'Sin SKU'} · {p.unit}</div>
                            </div>
                            <Badge variant={p.active ? 'success' : 'default'}>{p.active ? 'Activo' : 'Inactivo'}</Badge>
                          </div>
                          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                            <div className="min-w-0"><span className="text-slate-400">Depto: </span><span className="break-words text-slate-700">{department}</span></div>
                            <div className="min-w-0"><span className="text-slate-400">Categoría: </span><span className="break-words text-slate-700">{p.category?.name ?? '—'}</span></div>
                            {p.prices_shared ? (
                              <>
                                <div><span className="text-slate-400">Costo: </span><span className="font-medium text-slate-700">{formatCurrency(p.cost_price)}</span></div>
                                <div><span className="text-slate-400">Venta: </span><span className="font-semibold text-slate-800">{formatCurrency(p.sale_price)}</span></div>
                              </>
                            ) : (
                              <div className="col-span-2 text-slate-500">Precio por sucursal</div>
                            )}
                          </div>
                          <div className="mt-2 space-y-1.5">
                            {p.is_package ? (
                              <span className="inline-block rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-700">{combos?.length ?? 0} en combo</span>
                            ) : !p.track_inventory ? (
                              <div className="rounded-md bg-slate-50 px-2 py-1.5 text-xs text-slate-500"><span className="font-semibold text-slate-600">Aut</span> · Este producto no aparece en inventario</div>
                            ) : branches.map((b) => {
                              const quantity = Number(stocks[b.id]?.quantity ?? 0);
                              const locationId = stocks[b.id]?.location_id;
                              return (
                                <div key={b.id} className="flex items-center justify-between gap-2 rounded-md bg-slate-50 px-2 py-1.5 text-xs">
                                  <span className="min-w-0 truncate font-semibold text-slate-700">{b.name.replace('BIENESTAR ', '')}</span>
                                  <span className="flex min-w-0 items-center gap-2">
                                    <span className="min-w-0 truncate text-slate-500">{(locationId && locationNameById.get(locationId)) || 'Sin ubicación'}</span>
                                    <span className={`rounded px-1.5 py-0.5 font-semibold ${quantity <= 0 ? 'bg-red-50 text-red-600' : 'bg-white text-slate-700'}`}>{quantity}</span>
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                          <div className="mt-2 flex justify-end gap-1 border-t border-slate-100 pt-2">
                            <button onClick={() => toggleFavorite(p)} className={`rounded p-2 hover:bg-amber-50 ${p.favorite ? 'text-amber-500' : 'text-slate-300 hover:text-amber-400'}`} title="Favorito"><Star size={16} className={p.favorite ? 'fill-amber-400' : ''} /></button>
                            <button onClick={() => openEdit(p)} className="rounded p-2 text-slate-400 hover:bg-slate-100 hover:text-emerald-600" title="Editar"><Pencil size={16} /></button>
                            <button onClick={() => remove(p)} className="rounded p-2 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Eliminar"><Trash2 size={16} /></button>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </Card>
          {filtered.length > PAGE_SIZE && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm">
              <span className="text-slate-600">
                Mostrando {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filtered.length)} de {filtered.length} productos
              </span>
              <div className="flex items-center gap-2">
                <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Anterior</Button>
                <span className="px-2 font-medium text-slate-700">Página {page} de {totalPages}</span>
                <Button variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Siguiente</Button>
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'prices' && <PriceManagerPage />}
      {tab === 'kardex' && (
        <KardexHistoryTab
          products={allProducts}
          kardexClient={supabaseKardex}
        />
      )}
      {tab === 'audit' && (
        <AuditTabSection
          products={products}
          branches={branches}
          stockMap={stockMap}
          onReload={load}
        />
      )}
      {tab === 'trash' && <DeletedProductsPage />}
      {tab === 'import-export' && <ImportExportTab products={products} lookupProducts={allProducts} stockRows={stockRows} locations={locations} categories={categories} branches={branches} branchPriceRows={branchPriceRows} onReload={load} />}

      {isOwner && (
        <Modal open={resetStockOpen} onClose={() => { if (!bulkBusy) setResetStockOpen(false); }} title="Reiniciar stock en cero" size="md">
          <div className="space-y-4">
            <p className="text-sm text-slate-600">
              Esta acción pone la existencia (<strong>quantity</strong>) en <strong>0</strong> sin borrar productos del catálogo.
            </p>

            <Field label="¿Qué deseas reiniciar a 0?">
              <Select
                value={resetScope}
                onChange={(e) => {
                  const nextScope = e.target.value as 'all' | 'branch' | 'category' | 'department';
                  setResetScope(nextScope);
                  if (nextScope === 'branch' && !resetBranchId) {
                    setResetBranchId(branches[0]?.id ?? '');
                  }
                  setResetConfirmText('');
                  setBulkError(null);
                }}
              >
                <option value="branch">Una sucursal específica</option>
                <option value="category">Por categoría</option>
                <option value="department">Por departamento</option>
                <option value="all">Todo el stock</option>
              </Select>
            </Field>

            {resetScope === 'branch' && (
              <Field label="Sucursal">
                <Select value={resetBranchId} onChange={(e) => setResetBranchId(e.target.value)}>
                  <option value="">Selecciona una sucursal</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </Select>
              </Field>
            )}

            {resetScope === 'category' && (
              <>
                <Field label="Categoría">
                  <Select value={resetCategoryId} onChange={(e) => setResetCategoryId(e.target.value)}>
                    <option value="">Selecciona una categoría</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Alcance en sucursales">
                  <Select value={resetBranchId} onChange={(e) => setResetBranchId(e.target.value)}>
                    <option value="">Parejo (todas las sucursales)</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>Solo sucursal: {b.name}</option>
                    ))}
                  </Select>
                </Field>
              </>
            )}

            {resetScope === 'department' && (
              <>
                <Field label="Departamento">
                  <Select value={resetDepartmentCode} onChange={(e) => setResetDepartmentCode(e.target.value)}>
                    <option value="">Selecciona un departamento</option>
                    {deptRows.map((d) => (
                      <option key={d.id} value={d.code}>{d.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Alcance en sucursales">
                  <Select value={resetBranchId} onChange={(e) => setResetBranchId(e.target.value)}>
                    <option value="">Parejo (todas las sucursales)</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>Solo sucursal: {b.name}</option>
                    ))}
                  </Select>
                </Field>
              </>
            )}

            {resetScope === 'all' && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-3">
                <Field label="Alcance en sucursales">
                  <Select value={resetBranchId} onChange={(e) => setResetBranchId(e.target.value)}>
                    <option value="">Parejo (TODAS las sucursales)</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>Solo sucursal: {b.name}</option>
                    ))}
                  </Select>
                </Field>
                <div className="text-xs font-semibold text-amber-800">
                  {resetBranchId
                    ? 'Se pondrá en 0 la existencia de TODOS los productos únicamente en la sucursal elegida.'
                    : 'Se pondrá en 0 la existencia de TODOS los productos de forma pareja en TODAS las sucursales.'}
                </div>
                <Field label='Escribe CERO para confirmar'>
                  <Input
                    value={resetConfirmText}
                    onChange={(e) => setResetConfirmText(e.target.value)}
                    placeholder="CERO"
                  />
                </Field>
              </div>
            )}

            {bulkError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                {bulkError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setResetStockOpen(false)} disabled={bulkBusy}>
                Cancelar
              </Button>
              <Button variant="danger" onClick={() => void resetStockToZero()} disabled={bulkBusy}>
                {bulkBusy ? <Loader2 size={15} className="animate-spin" /> : <Boxes size={15} />}
                {bulkBusy ? 'Reiniciando...' : 'Poner stock en 0'}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      <LocationsManager open={locModalOpen} onClose={() => setLocModalOpen(false)} branches={branches} locations={locations} productsByLocation={productsByLocation} onChanged={load} />
      <ProductMassUpdateModal open={massOpen} onClose={() => setMassOpen(false)} products={products} categories={categories} locations={locations} branches={branches} stockRows={stockRows} branchPrices={branchPriceRows} onApplied={load} />

      {/* Categories modal */}
      <Modal open={catModalOpen} onClose={() => setCatModalOpen(false)} title="Categorías" size="lg">
        <div className="space-y-4">
          {/* Add / edit form */}
          <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <ImageUploadPicker value={catLogo} onChange={setCatLogo} onError={setCatError} alt="Logo de la categoría" noun="logo" />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Field label={catForm.id ? 'Código' : 'Código *'} className="sm:w-32">
              <Input value={catForm.code} onChange={(e) => setCatForm({ ...catForm, code: e.target.value.toUpperCase() })} placeholder="Ej. CAT01" />
            </Field>
            <Field label={catForm.id ? 'Editar nombre' : 'Nueva categoría'} className="flex-1">
              <Input value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} placeholder="Nombre" />
            </Field>
            <Field label="Descripción" className="flex-1">
              <Input value={catForm.description} onChange={(e) => setCatForm({ ...catForm, description: e.target.value })} placeholder="Opcional" />
            </Field>
            <div className="flex gap-2">
              {catForm.id && <Button variant="secondary" onClick={openCatNew}>Cancelar edición</Button>}
              <Button onClick={saveCategory} disabled={catSaving}>{catSaving ? 'Guardando...' : catForm.id ? 'Actualizar' : 'Agregar'}</Button>
            </div>
            </div>
          </div>

          {catError && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{catError}</div>}

          {/* Categories list */}
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-700">{categories.length} categoría(s)</span>
            {selectedCats.size > 0 && (
              <Button variant="danger" onClick={deleteSelectedCategories} disabled={catSaving}>
                <Trash2 size={14} /> Eliminar {selectedCats.size} seleccionada(s)
              </Button>
            )}
          </div>
          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {categories.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-slate-400">No hay categorías. Agrega la primera arriba.</div>
            ) : categories.map((c) => {
              const linked = productsByCategory.get(c.id) ?? 0;
              return (
                <div key={c.id} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50/50">
                  <input
                    type="checkbox"
                    checked={selectedCats.has(c.id)}
                    onChange={(e) => setSelectedCats((prev) => {
                      const n = new Set(prev);
                      if (e.target.checked) n.add(c.id); else n.delete(c.id);
                      return n;
                    })}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  <div className="h-9 w-9 flex-shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                    {c.image_url && <img src={c.image_url} alt="" className="h-full w-full object-cover" />}
                  </div>
                  <div className="flex-1">
                    <div className="text-sm font-medium text-slate-700">{c.name}</div>
                    <div className="text-xs text-slate-400">{c.code ?? 'Sin código'}{c.description ? ` · ${c.description}` : ''}</div>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${linked > 0 ? 'bg-amber-50 text-amber-600' : 'bg-slate-100 text-slate-500'}`}>
                    {linked} producto{linked === 1 ? '' : 's'}
                  </span>
                  <button onClick={() => openCatEdit(c)} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-emerald-600" title="Editar nombre">
                    <Pencil size={15} />
                  </button>
                  <button
                    onClick={() => deleteCategory(c.id)}
                    disabled={linked > 0}
                    className={`rounded p-1.5 ${linked > 0 ? 'cursor-not-allowed text-slate-300' : 'text-slate-400 hover:bg-red-50 hover:text-red-600'}`}
                    title={linked > 0 ? 'No se puede eliminar: tiene productos vinculados' : 'Eliminar'}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </Modal>

      {/* Departments modal */}
      <Modal open={deptModalOpen} onClose={() => setDeptModalOpen(false)} title="Departamentos" size="md">
        <div className="space-y-4">
          {/* Add / rename form */}
          <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:flex-row sm:items-end">
            <Field label={deptForm.id ? 'Renombrar departamento' : 'Nuevo departamento'} className="flex-1">
              <Input value={deptForm.name} onChange={(e) => setDeptForm({ ...deptForm, name: e.target.value })} placeholder="Nombre" />
            </Field>
            <div className="flex gap-2">
              {deptForm.id && <Button variant="secondary" onClick={() => setDeptForm({ id: '', code: '', name: '' })}>Cancelar</Button>}
              <Button onClick={saveDepartment} disabled={catSaving}>{catSaving ? 'Guardando...' : deptForm.id ? 'Renombrar' : 'Agregar'}</Button>
            </div>
          </div>

          {catError && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{catError}</div>}

          {/* Departments list */}
          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {deptRows.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-slate-400">No hay departamentos. Agrega el primero arriba.</div>
            ) : deptRows.map((d) => {
              const linked = productsByDepartment.get(d.code) ?? 0;
              return (
                <div key={d.id} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50/50">
                  <div className="flex-1">
                    <div className="text-sm font-medium text-slate-700">{d.name}</div>
                    <div className="text-xs text-slate-400">{d.code}</div>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${linked > 0 ? 'bg-amber-50 text-amber-600' : 'bg-slate-100 text-slate-500'}`}>
                    {linked} producto{linked === 1 ? '' : 's'}
                  </span>
                  <button onClick={() => setDeptForm({ id: d.id, code: d.code, name: d.name })} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-emerald-600" title="Renombrar">
                    <Pencil size={15} />
                  </button>
                  <button
                    onClick={() => deleteDepartment(d)}
                    disabled={linked > 0 || catSaving}
                    className={`rounded p-1.5 ${linked > 0 ? 'cursor-not-allowed text-slate-300' : 'text-slate-400 hover:bg-red-50 hover:text-red-600'}`}
                    title={linked > 0 ? 'No se puede eliminar: tiene productos vinculados' : 'Eliminar'}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </Modal>

      <BarcodeScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetect={(code) => {
          if (scannerTarget === 'search') setSearch(code);
          else setForm((prev) => ({ ...prev, [scannerTarget]: code }));
        }}
        title={scannerTarget === 'search' ? 'Escanear producto' : 'Escanear código de barras'}
      />
    </div>
  );
}

const EXCEL_MAX_CELL_CHARS = 32767;

function sanitizeExcelCell(value: unknown): unknown {
  if (typeof value === 'string' && value.length > EXCEL_MAX_CELL_CHARS) {
    return value.slice(0, EXCEL_MAX_CELL_CHARS);
  }
  return value;
}

function sanitizeExcelMatrix(rows: (string | number)[][]): (string | number)[][] {
  return rows.map((row) => row.map((cell) => sanitizeExcelCell(cell) as string | number));
}

// ─── Import / Export tab ───────────────────────────────────────────────────

type ExportPreview = { type: string; count: number; headers: string[]; rows: (string | number)[][]; filename: string } | null;
type ImportOutcome = { rowIndex: number; name: string; sku: string; barcode: string; result: 'Éxito' | 'Error'; reason: string }; 

function ImportExportTab({ products, lookupProducts, stockRows, locations, categories, branches, branchPriceRows, onReload }: {
  locations: Location[];
  products: Product[];
  lookupProducts: Product[];
  stockRows: ProductStock[];
  categories: Category[];
  branches: Branch[];
  branchPriceRows: ProductBranchPrice[];
  onReload: () => void;
}) {
  const [deptImportMsg, setDeptImportMsg] = useState<string | null>(null);
  const [deptImporting, setDeptImporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [catImporting, setCatImporting] = useState(false);
  const [catMsg, setCatMsg] = useState<string | null>(null);

  // Import preview state
  const [importPreview, setImportPreview] = useState<ImportPreviewRow[] | null>(null);
  const [importMode, setImportMode] = useState<'add-stock' | 'replace'>('replace');
  const [importStep, setImportStep] = useState<'idle' | 'preview' | 'saving' | 'done'>('idle');
  const [importResult, setImportResult] = useState<{ created: number; updated: number; failed: number; depts: number; cats: number; firstError: string | null; outcomes: ImportOutcome[] } | null>(null);

  // Export preview state
  const [exportPreview, setExportPreview] = useState<ExportPreview>(null);
  const [exporting, setExporting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const stockMap = useMemo(() => {
    const m = new Map<string, Record<string, ProductStock>>();
    stockRows.forEach((r) => {
      if (!m.has(r.product_id)) m.set(r.product_id, {});
      m.get(r.product_id)![r.branch_id] = r;
    });
    return m;
  }, [stockRows]);

  const productBySku = useMemo(() => {
    const m = new Map<string, Product>();
    lookupProducts.forEach((p) => { if (p.sku) m.set(p.sku.toLowerCase(), p); });
    return m;
  }, [lookupProducts]);

  const productByBarcode = useMemo(() => {
    const m = new Map<string, Product>();
    lookupProducts.forEach((p) => {
      if (p.barcode) m.set(p.barcode.toLowerCase(), p);
      if (p.barcode_2) m.set(p.barcode_2.toLowerCase(), p);
    });
    return m;
  }, [lookupProducts]);

  // Build dynamic headers for product template (including stock per branch)
  const productTemplateHeaders = useMemo(() => [
    'SKU', 'Código de barras 1', 'Código de barras 2', 'Nombre', 'Descripción', 'URL de foto',
    'departamento', 'categoría', 'Unidad', 'IVA %', 'IEPS %', 'Venta a granel',
    'Control de inventario', 'Activo', 'Favorito', 'Acumula puntos', 'Precios compartidos',
    'PRECIO COMPRA', 'PRECIO VENTA',
    ...branches.flatMap((b) => [`EXISTENCIA ACTUAL ${b.name}`, `MINIMO INVENTARIO ${b.name}`, `UBICACIÓN ${b.name}`]),
  ], [branches]);

  const productTemplateExample = useMemo(() => [
    ['PROD001', '7501000001', '', 'Coca Cola 600ml', 'Refresco de cola 600ml', '', 'Bebidas', 'Refrescos', 'pieza', '16', '0', 'No', 'Sí', 'Sí', 'No', 'Sí', 'Sí', '12', '18', ...branches.flatMap(() => ['100', '10', ''])],
    ['PROD002', '7501000002', '', 'Arroz 1kg', 'Arroz blanco grano largo 1kg', '', 'Abarrotes', 'Granos', 'kg', '0', '0', 'Sí', 'Sí', 'Sí', 'No', 'Sí', 'Sí', '20', '35', ...branches.flatMap(() => ['50', '5', ''])],
  ], [branches]);

  // ─── Export logic ──────────────────────────────────────────────────────
  const buildExportData = (type: string): ExportPreview => {
    if (type === 'products') {
      const headers = [...productTemplateHeaders];
      const rows = products.map((p) => [
        p.sku ?? '', p.barcode ?? '', p.barcode_2 ?? '', p.name, p.description ?? '', p.image_url ?? '',
        p.department ?? '', p.category?.name ?? '', p.unit, Number(p.tax_rate), Number(p.ieps_rate ?? 0),
        p.bulk ? 'Sí' : 'No', p.track_inventory ? 'Sí' : 'No', p.active ? 'Sí' : 'No', p.favorite ? 'Sí' : 'No',
        p.acumula_puntos ? 'Sí' : 'No', p.prices_shared ? 'Sí' : 'No', Number(p.cost_price), Number(p.sale_price),
        ...branches.flatMap((b) => {
          const stock = stockMap.get(p.id)?.[b.id];
          return [Number(stock?.quantity ?? 0), Number(stock?.min_stock ?? 0), locations.find((l) => l.id === stock?.location_id)?.name ?? ''];
        }),
      ]);
      return { type, count: rows.length, headers, rows, filename: 'productos.xlsx' };
    }
    if (type === 'inventory') {
      const headers = ['SKU', 'Código de barras 1', 'Nombre', 'Código de departamento', ...branches.flatMap((b) => [`Existencia_${b.name.replace(/\s+/g, '_')}`, `Mínimo_${b.name.replace(/\s+/g, '_')}`])];
      const rows = products.map((p) => {
        const stocks = stockMap.get(p.id) ?? {};
        return [
          p.sku ?? '', p.barcode ?? '', p.name, p.department ?? '',
          ...branches.flatMap((b) => {
            const s = stockRows.find((r) => r.product_id === p.id && r.branch_id === b.id);
            return [s ? Number(s.quantity) : 0, s ? Number(s.min_stock) : 0];
          }),
        ];
      });
      return { type, count: rows.length, headers, rows, filename: 'inventario.xlsx' };
    }
    if (type === 'prices') {
      const headers = ['SKU', 'Código de barras 1', 'Nombre', 'Precio de costo', 'Precio de venta 1', 'Precio de venta 2', 'Precio de venta 3', 'IVA %', 'IEPS %', 'Precios compartidos', ...branches.flatMap(branchPriceHeaders), 'Margen real %'];
      const rows = products.map((p) => {
        const cost = Number(p.cost_price);
        const sale = Number(p.sale_price);
        const totalTax = Number(p.tax_rate ?? 0) + Number(p.ieps_rate ?? 0);
        const priceNoTax = totalTax > 0 ? sale / (1 + totalTax / 100) : sale;
        const margin = cost > 0 ? ((priceNoTax - cost) / cost * 100).toFixed(1) : '0';
        const branchPriceData = branches.flatMap((b) => {
          const row = branchPriceRows.find((r) => r.product_id === p.id && r.branch_id === b.id);
          if (p.prices_shared) return BRANCH_PRICE_FIELDS.map(() => '');
          return BRANCH_PRICE_FIELDS.map((f) => row ? String(((row as unknown) as Record<string, unknown>)[f.field] ?? '') : '');
        });
        return [p.sku ?? '', p.barcode ?? '', p.name, p.cost_price, p.sale_price, p.price_2, p.price_3, p.tax_rate, p.ieps_rate ?? 0, p.prices_shared ? 'Sí' : 'No', ...branchPriceData, margin];
      });
      return { type, count: rows.length, headers, rows, filename: 'precios.xlsx' };
    }
    if (type === 'categories') {
      const headers = ['Código', 'Nombre', 'Descripción'];
      const rows = categories.map((c) => [c.code ?? '', c.name, c.description ?? '']);
      return { type, count: rows.length, headers, rows, filename: 'categorias.xlsx' };
    }
    return null;
  };

  const showExportPreview = (type: string) => {
    const data = buildExportData(type);
    setExportPreview(data);
  };

  const confirmExport = () => {
    if (!exportPreview) return;
    setExporting(true);
    setTimeout(() => {
      downloadXLSX(exportPreview.filename, [{
        name: exportPreview.type === 'products' ? 'Productos' : exportPreview.type === 'inventory' ? 'Inventario' : exportPreview.type === 'prices' ? 'Precios' : 'Categorías',
        headers: exportPreview.headers,
        rows: sanitizeExcelMatrix(exportPreview.rows),
      }]);
      setExporting(false);
      setExportPreview(null);
    }, 600);
  };

  const exportDepartments = async () => {
    const { data } = await supabase.from('departments').select('*').order('name');
    const depts = (data as Department[]) ?? [];
    downloadXLSX('departamentos.xlsx', [{
      name: 'Departamentos',
      headers: ['Código', 'Nombre'],
      rows: sanitizeExcelMatrix(depts.map((d) => [d.code, d.name])),
    }]);
  };

  // ─── Template downloads ────────────────────────────────────────────────
  const downloadProductTemplate = () => {
    downloadXLSXTemplate('plantilla_productos.xlsx', productTemplateHeaders, productTemplateExample);
  };

  const downloadCategoryTemplate = () => {
    downloadXLSXTemplate('plantilla_categorias.xlsx',
      ['Código', 'Nombre', 'Descripción'],
      [
        ['CAT01', 'Refrescos', 'Bebidas gasificadas'],
        ['CAT02', 'Lácteos', 'Productos derivados de la leche'],
      ]
    );
  };

  const downloadDepartmentTemplate = () => {
    downloadXLSXTemplate('plantilla_departamentos.xlsx',
      ['Código', 'Nombre'],
      [
        ['DEP01', 'Bebidas'],
        ['DEP02', 'Abarrotes'],
      ]
    );
  };

  // ─── Import with preview ───────────────────────────────────────────────
  const handleImportFile = async (file: File) => {
    setImportStep('preview');
    setImportResult(null);
    setMsg(null);
    try {
      let rows: string[][];
      if (file.name.toLowerCase().endsWith('.csv')) {
        const text = await readFileText(file);
        rows = parseCSV(text);
      } else {
        rows = await readSpreadsheet(file);
      }
      if (rows.length < 2) {
        setMsg('El archivo no tiene filas suficientes.');
        setImportStep('idle');
        return;
      }
      let headers = rows[0].map((h) => normalizeImportHeader(h));
      const firstDataRow = rows.find((row) => row.some((cell) => cell.trim() !== '')) ?? [];
      const firstHeader = headers[0] ?? '';
      const firstValue = firstDataRow[0]?.trim() ?? '';
      const secondValue = firstDataRow[1]?.trim() ?? '';
      const hasSkuHeader = headers.includes('sku');
      const hasHiddenSkuColumn = !hasSkuHeader && firstHeader === 'barcode' && (
        firstDataRow.length > headers.length || (!/^\d+$/.test(firstValue) && /^\d+$/.test(secondValue))
      );
      if (hasHiddenSkuColumn) headers = ['sku', ...headers];
      if (!hasSkuHeader && firstHeader === '' && firstValue) headers[0] = 'sku';

      // Identify stock column indices
      const stockColMap: Record<string, { stockIdx: number; minIdx: number }> = {};
      for (const b of branches) {
        const bKey = normalizeImportHeader(b.name);
        const stockKey = `stock_${bKey}`;
        const minKey = `min_stock_${bKey}`;
        const sIdx = headers.indexOf(stockKey);
        const mIdx = headers.indexOf(minKey);
        if (sIdx >= 0 || mIdx >= 0) stockColMap[b.id] = { stockIdx: sIdx, minIdx: mIdx };
      }
      const locColMap: Record<string, number> = {};
      for (const b of branches) {
        const lIdx = headers.indexOf(normalizeImportHeader(locationHeader(b)));
        if (lIdx >= 0) locColMap[b.id] = lIdx;
      }

      const branchPriceColMap: Record<string, Partial<Record<BranchPriceField, number>>> = {};
      for (const b of branches) {
        const cols: Partial<Record<BranchPriceField, number>> = {};
        BRANCH_PRICE_FIELDS.forEach((f, idx) => {
          const colIdx = headers.indexOf(normalizeImportHeader(branchPriceHeaders(b)[idx]));
          if (colIdx >= 0) cols[f.field] = colIdx;
        });
        branchPriceColMap[b.id] = cols;
      }
      const sharedColIdx = headers.indexOf(normalizeImportHeader('Precios compartidos'));

      const previewRows: ImportPreviewRow[] = [];

      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const get = (key: string): string => { const idx = headers.indexOf(key); return idx >= 0 ? (row[idx] ?? '').trim() : ''; };
        const name = get('name');
        if (!name) continue;

        const sku = get('sku');
        const barcode = get('barcode');
        const barcode2 = get('barcode_2');
        const imageUrl = get('image_url');
        const deptCode = get('department_code') || get('department');
        const catCode = get('category_code') || get('category');
        const unitVal = get('unit') || 'pieza';
        const parseNum = (v: string): number => { const n = Number(v.replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
        const parseBool = (v: string): boolean => ['1', 'si', 'sí', 'true', 'verdadero', 'activo'].includes(v.toLowerCase());
        const costPrice = parseNum(get('cost_price'));
        const salePrice = parseNum(get('sale_price'));
        const price2 = parseNum(get('price_2'));
        const price3 = parseNum(get('price_3'));
        const taxRate = parseNum(get('tax_rate'));
        const iepsRate = parseNum(get('ieps_rate'));
        const bulkRaw = get('bulk');
        const bulkVal = bulkRaw ? parseBool(bulkRaw) : ['kg','g','litro','ml','metro'].includes(unitVal.toLowerCase());
        const trackInvVal = get('track_inventory') ? parseBool(get('track_inventory')) : true;
        const activeVal = get('active') ? parseBool(get('active')) : true;
        const favoriteVal = get('favorite') ? parseBool(get('favorite')) : false;
        const acumulaPuntosVal = get('acumula_puntos') ? parseBool(get('acumula_puntos')) : true;
        const description = get('description');
        const productCode = get('code');

        // Determine if product exists
        let existingProduct: Product | undefined;
        if (barcode && productByBarcode.has(barcode.toLowerCase())) {
          existingProduct = productByBarcode.get(barcode.toLowerCase());
        } else if (barcode2 && productByBarcode.has(barcode2.toLowerCase())) {
          existingProduct = productByBarcode.get(barcode2.toLowerCase());
        } else if (sku && productBySku.has(sku.toLowerCase())) {
          existingProduct = productBySku.get(sku.toLowerCase());
        }

        const stockColumns: Record<string, string> = {};
        const minStockColumns: Record<string, string> = {};
        for (const b of branches) {
          const colInfo = stockColMap[b.id];
          if (colInfo) {
            if (colInfo.stockIdx >= 0) stockColumns[b.id] = row[colInfo.stockIdx] ?? '';
            if (colInfo.minIdx >= 0) minStockColumns[b.id] = row[colInfo.minIdx] ?? '';
          }
        }

        const existingStock = existingProduct ? (stockMap.get(existingProduct.id) ?? {}) : undefined;

        let error: string | undefined;
        if (!sku && !barcode && !existingProduct) {
          error = 'Sin SKU ni código de barras';
        }

        const locationIds: Record<string, string | null> = {};
        for (const b of branches) {
          const raw = locColMap[b.id] !== undefined ? (row[locColMap[b.id]] ?? '').trim() : '';
          if (!raw) { locationIds[b.id] = null; continue; }
          const location = locations.find((l) => l.branch_id === b.id && l.name.toLowerCase() === raw.toLowerCase());
          if (!location) error ??= `La ubicación "${raw}" no existe en ${b.name}`;
          locationIds[b.id] = location?.id ?? null;
        }

        const sharedRaw = sharedColIdx >= 0 ? (row[sharedColIdx] ?? '').trim() : '';
        const pricesShared = sharedRaw ? parseBool(sharedRaw) : (existingProduct?.prices_shared ?? true);
        const branchPriceInputs: Record<string, BranchPriceInput> = {};
        let priceError: string | undefined;
        for (const b of branches) {
          const input: BranchPriceInput = {};
          for (const f of BRANCH_PRICE_FIELDS) {
            const colIdx = branchPriceColMap[b.id][f.field];
            const raw = colIdx !== undefined ? (row[colIdx] ?? '').trim() : '';
            if (raw === '') continue;
            const parsed = Number(raw.replace(/\s/g, '').replace(',', '.'));
            if (!Number.isFinite(parsed) || parsed < 0) { priceError ??= `"${f.header} ${b.name}" debe ser un número mayor o igual a cero.`; continue; }
            input[f.field] = parsed;
          }
          if (Object.keys(input).length > 0) {
            branchPriceInputs[b.id] = input;
            if (pricesShared) priceError ??= 'Los precios por sucursal solo aplican cuando "Precios compartidos" es No.';
          }
        }
        error ??= priceError;

        previewRows.push({
          rowIndex: i + 1,
          name,
          sku,
          barcode,
          barcode2,
          imageUrl,
          description,
          productCode,
          department: deptCode,
          category: catCode,
          unit: unitVal,
          costPrice,
          salePrice,
          price2,
          price3,
          taxRate,
          iepsRate,
          bulk: bulkVal,
          trackInventory: trackInvVal,
          active: activeVal,
          favorite: favoriteVal,
          acumulaPuntos: acumulaPuntosVal,
          stockColumns,
          minStockColumns,
          locationIds,
          pricesShared,
          branchPriceInputs,
          status: error ? 'error' : existingProduct ? 'existing' : 'new',
          existingProductId: existingProduct?.id,
          existingStock,
          error,
        });
      }

      setImportPreview(previewRows);
    } catch (err) {
      console.error(err);
      setMsg('Error al leer el archivo. Verifica que sea XLSX o CSV válido.');
      setImportStep('idle');
    }
  };

  const confirmImport = async () => {
    if (!importPreview || importPreview.length === 0) return;
    setImportStep('saving');
    setImportResult(null);

    try {
      const catByCode = new Map(categories.map((c) => [(c.code ?? '').toLowerCase(), c.id]));
      const catByName = new Map(categories.map((c) => [c.name.toLowerCase(), c.id]));

      // Collect all department and category codes for auto-creation
      const deptCodes = new Map<string, string>();
      const catCodes = new Map<string, string>();
      for (const row of importPreview) {
        if (row.department) {
          const code = row.department.toUpperCase();
          if (!deptCodes.has(code)) deptCodes.set(code, code);
        }
        if (row.category) {
          const code = row.category.toUpperCase();
          if (!catCodes.has(code)) catCodes.set(code, code);
        }
      }

      // Auto-create missing departments
      let deptsCreated = 0;
      for (const [code, name] of deptCodes) {
        const { data: existing } = await supabase.from('departments').select('id').eq('code', code).maybeSingle();
        if (!existing) {
          await supabase.from('departments').insert({ code, name });
          deptsCreated++;
        }
      }

      // Auto-create missing categories
      let catsCreated = 0;
      for (const [code, name] of catCodes) {
        if (!catByCode.has(code.toLowerCase()) && !catByName.has(name.toLowerCase())) {
          const { data: newCat } = await supabase.from('categories').insert({ code, name }).select().single();
          if (newCat) { catByCode.set(code.toLowerCase(), (newCat as Category).id); catsCreated++; }
        }
      }

      let created = 0;
      let updated = 0;
      let failed = importPreview.filter((row) => row.status === 'error').length;
      let firstError: string | null = importPreview.find((row) => row.status === 'error')?.error ?? null;
      const outcomes: ImportOutcome[] = importPreview.map((row) => ({ rowIndex: row.rowIndex, name: row.name, sku: row.sku, barcode: row.barcode, result: row.status === 'error' ? 'Error' : 'Éxito', reason: row.error ?? 'Pendiente' }));

      for (const row of importPreview) {
        if (row.status === 'error') continue;

        const deptCode = row.department ? row.department.toUpperCase() : null;
        const catCode = row.category;
        const catId = catCode ? (catByCode.get(catCode.toLowerCase()) ?? catByName.get(catCode.toLowerCase()) ?? null) : null;

        const parseStockVal = (v: string): number => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };

        if (row.status === 'existing' && row.existingProductId) {
          // Update existing product
          const { error: e } = await supabase.from('products').update({
            sku: row.sku || null,
            name: row.name,
            barcode: row.barcode || null,
            barcode_2: row.barcode2 || null,
            image_url: row.imageUrl || null,
            description: row.description || null,
            department: deptCode,
            category_id: catId,
            unit: row.unit || 'pieza',
            cost_price: row.costPrice,
            sale_price: row.salePrice,
            price_2: row.price2,
            price_3: row.price3,
            tax_rate: row.taxRate,
            ieps_rate: row.iepsRate,
            bulk: row.bulk,
            track_inventory: row.trackInventory,
            prices_shared: row.pricesShared,
            acumula_puntos: row.acumulaPuntos,
            active: row.active,
            favorite: row.favorite,
            deleted_at: null,
            deleted_by: null,
          }).eq('id', row.existingProductId);

          if (e) {
            failed++;
            firstError ??= 'No se pudo actualizar un producto. Revisa que el SKU o código de barras no esté duplicado y que tu usuario tenga permiso para editar productos.';
            console.error('product import update failed', e);
            const outcome = outcomes.find((item) => item.rowIndex === row.rowIndex);
            if (outcome) { outcome.result = 'Error'; outcome.reason = e.code === '42501' ? 'Sin permiso para modificar productos' : e.code === '23505' ? 'SKU o código de barras duplicado' : 'Error al actualizar el producto'; }
          } else {
            updated++;
            const outcome = outcomes.find((item) => item.rowIndex === row.rowIndex);
            if (outcome) { outcome.result = 'Éxito'; outcome.reason = 'Producto actualizado'; }
            if (!row.pricesShared) {
              const rows = buildBranchPriceRows(row.existingProductId, branches.map((b) => b.id), { cost_price: row.costPrice, sale_price: row.salePrice, price_2: row.price2, price_3: row.price3 }, branchPriceRows.filter((r) => r.product_id === row.existingProductId), row.branchPriceInputs);
              if (!(await upsertBranchPriceRows(rows))) firstError ??= 'Un producto se actualizó, pero no se pudieron guardar sus precios por sucursal.';
            }
            // Handle stock
            for (const b of branches) {
              const stockVal = row.stockColumns[b.id];
              const locationId = row.locationIds[b.id];
              const hasStock = stockVal !== undefined && stockVal !== '';
              if (!hasStock && !locationId) continue;
              const newQty = hasStock ? parseStockVal(stockVal) : 0;
              const minStockVal = row.minStockColumns[b.id];
              const hasMinStock = minStockVal !== undefined && minStockVal !== '';
              const newMinStock = hasMinStock ? parseStockVal(minStockVal) : 0;
              const existing = stockRows.find((r) => r.product_id === row.existingProductId && r.branch_id === b.id);
              if (existing) {
                const update: { quantity?: number; min_stock?: number; location_id?: string } = {};
                if (hasStock) update.quantity = importMode === 'add-stock' ? Number(existing.quantity) + newQty : newQty;
                if (hasMinStock) update.min_stock = newMinStock;
                if (locationId) update.location_id = locationId;
                const { error: stockError } = await supabase.from('product_stock').update(update).eq('id', existing.id);
                if (stockError) firstError ??= `No se pudo actualizar la existencia de ${row.name} en ${b.name}.`;
              } else {
                const { error: stockError } = await supabase.from('product_stock').insert({ product_id: row.existingProductId, branch_id: b.id, quantity: newQty, min_stock: newMinStock, location_id: locationId });
                if (stockError) firstError ??= `No se pudo guardar la existencia de ${row.name} en ${b.name}.`;
              }
            }
          }
        } else {
          // New product
          const productPayload = {
            sku: row.sku || null,
            barcode: row.barcode || null,
            barcode_2: row.barcode2 || null,
            image_url: row.imageUrl || null,
            description: row.description || null,
            name: row.name,
            department: deptCode,
            category_id: catId,
            unit: row.unit || 'pieza',
            cost_price: row.costPrice,
            sale_price: row.salePrice,
            price_2: row.price2,
            price_3: row.price3,
            tax_rate: row.taxRate,
            ieps_rate: row.iepsRate,
            bulk: row.bulk,
            track_inventory: row.trackInventory,
            prices_shared: row.pricesShared,
            acumula_puntos: row.acumulaPuntos,
            active: row.active,
            favorite: row.favorite,
            deleted_at: null,
            deleted_by: null,
          };
          const productQuery = row.sku
            ? supabase.from('products').upsert(productPayload, { onConflict: 'sku' }).select().maybeSingle()
            : supabase.from('products').insert(productPayload).select().maybeSingle();
          const { data: newProd, error: e } = await productQuery;

          if (e || !newProd) {
            failed++;
            firstError ??= 'No se pudo crear un producto. Revisa que el SKU o código de barras no esté duplicado y que tu usuario tenga permiso para crear productos.';
            console.error('product import insert failed', e);
            const outcome = outcomes.find((item) => item.rowIndex === row.rowIndex);
            if (outcome) { outcome.result = 'Error'; outcome.reason = e?.code === '42501' ? 'Sin permiso para crear productos' : e?.code === '23505' ? 'SKU o código de barras duplicado' : 'Error al crear el producto'; }
          } else {
            created++;
            const outcome = outcomes.find((item) => item.rowIndex === row.rowIndex);
            if (outcome) { outcome.result = 'Éxito'; outcome.reason = 'Producto creado'; }
            if (!row.pricesShared) {
              const rows = buildBranchPriceRows(newProd.id, branches.map((b) => b.id), { cost_price: row.costPrice, sale_price: row.salePrice, price_2: row.price2, price_3: row.price3 }, [], row.branchPriceInputs);
              if (!(await upsertBranchPriceRows(rows))) firstError ??= 'Un producto se creó, pero no se pudieron guardar sus precios por sucursal.';
            }
            for (const b of branches) {
              const stockVal = row.stockColumns[b.id];
              const locationId = row.locationIds[b.id];
              const hasStock = stockVal !== undefined && stockVal !== '';
              const minStockVal = row.minStockColumns[b.id];
              const hasMinStock = minStockVal !== undefined && minStockVal !== '';
              if (!hasStock && !hasMinStock && !locationId) continue;
              const { error: stockError } = await supabase.from('product_stock').insert({ product_id: newProd.id, branch_id: b.id, quantity: hasStock ? parseStockVal(stockVal) : 0, min_stock: hasMinStock ? parseStockVal(minStockVal) : 0, location_id: locationId });
              if (stockError) firstError ??= `No se pudo guardar la existencia de ${row.name} en ${b.name}.`;
            }
          }
        }
      }

      setImportResult({ created, updated, failed, depts: deptsCreated, cats: catsCreated, firstError, outcomes });
      setImportStep('done');
      onReload();
    } catch (err) {
      console.error(err);
      setMsg('Error durante la importación.');
      setImportStep('preview');
    }
  };

  const downloadImportReport = () => {
    if (!importResult) return;
    const headers = ['Fila', 'Nombre', 'SKU', 'Código de barras 1', 'Resultado', 'Motivo'];
    const rows = importResult.outcomes.map((item) => [item.rowIndex, item.name, item.sku, item.barcode, item.result, item.reason]);
    downloadXLSX('resultado_importacion_productos.xlsx', [
      { name: 'Resumen', headers: ['Métrica', 'Cantidad'], rows: [['Creados', importResult.created], ['Actualizados', importResult.updated], ['Errores', importResult.failed], ['Departamentos nuevos', importResult.depts], ['Categorías nuevas', importResult.cats]] },
      { name: 'Todos', headers, rows: sanitizeExcelMatrix(rows) },
      { name: 'Éxitos', headers, rows: sanitizeExcelMatrix(rows.filter((row) => row[4] === 'Éxito')) },
      { name: 'Errores', headers, rows: sanitizeExcelMatrix(rows.filter((row) => row[4] === 'Error')) },
    ]);
  };

  const resetImport = () => {
    setImportPreview(null);
    setImportStep('idle');
    setImportResult(null);
    setMsg(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleCategoryImport = async (file: File) => {
    setCatImporting(true); setCatMsg(null);
    try {
      const text = await readFileText(file);
      const rows = parseCSV(text);
      if (rows.length < 2) { setCatMsg('El archivo no tiene filas suficientes.'); setCatImporting(false); return; }
      const headers = rows[0].map((h) => normalizeImportHeader(h));
      let count = 0;
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const get = (key: string): string => { const idx = headers.indexOf(key); return idx >= 0 ? (row[idx] ?? '').trim() : ''; };
        const name = get('name');
        const code = get('code');
        if (!name) continue;
        const { error } = await supabase.from('categories').insert({ name, code: code || null, description: get('description') || null });
        if (!error) count++;
      }
      setCatMsg(`Importación completa: ${count} categoría(s) agregada(s).`);
      onReload();
    } catch (err) {
      console.error(err);
      setCatMsg('Error al leer el archivo.');
    }
    setCatImporting(false);
  };

  const handleDepartmentImport = async (file: File) => {
    setDeptImporting(true); setDeptImportMsg(null);
    try {
      const text = await readFileText(file);
      const rows = parseCSV(text);
      if (rows.length < 2) { setDeptImportMsg('El archivo no tiene filas suficientes.'); setDeptImporting(false); return; }
      const headers = rows[0].map((h) => normalizeImportHeader(h));
      let count = 0;
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const get = (key: string): string => { const idx = headers.indexOf(key); return idx >= 0 ? (row[idx] ?? '').trim() : ''; };
        const name = get('name');
        const code = get('code');
        if (!name || !code) continue;
        const { error } = await supabase.from('departments').insert({ code: code.toUpperCase(), name });
        if (!error) count++;
      }
      setDeptImportMsg(`Importación completa: ${count} departamento(s) agregado(s).`);
      onReload();
    } catch (err) {
      console.error(err);
      setDeptImportMsg('Error al leer el archivo.');
    }
    setDeptImporting(false);
  };

  const newCount = importPreview?.filter((r) => r.status === 'new').length ?? 0;
  const existingCount = importPreview?.filter((r) => r.status === 'existing').length ?? 0;
  const errorCount = importPreview?.filter((r) => r.status === 'error').length ?? 0;

  return (
    <div className="space-y-6">
      {/* Export Preview Modal */}
      <Modal open={!!exportPreview} onClose={() => setExportPreview(null)} title="Vista previa de exportación" size="xl">
        {exportPreview && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-lg bg-emerald-50 px-4 py-3">
              <FileSpreadsheet size={24} className="text-emerald-600" />
              <div>
                <div className="text-sm font-bold text-slate-800">{exportPreview.count} producto(s) a exportar</div>
                <div className="text-xs text-slate-500">Archivo: {exportPreview.filename}</div>
              </div>
            </div>
            <div className="max-h-96 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-50 text-left font-semibold uppercase text-slate-500">
                  <tr>
                    {exportPreview.headers.map((h, i) => <th key={i} className="px-2 py-2 whitespace-nowrap">{h}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {exportPreview.rows.slice(0, 100).map((r, ri) => (
                    <tr key={ri} className="hover:bg-slate-50/50">
                      {r.map((c, ci) => <td key={ci} className="px-2 py-1.5 whitespace-nowrap text-slate-700">{String(c)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
              {exportPreview.rows.length > 100 && (
                <div className="px-3 py-2 text-center text-xs text-slate-400">... y {exportPreview.rows.length - 100} más</div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setExportPreview(null)}>Cancelar</Button>
              <Button onClick={confirmExport} disabled={exporting}>
                {exporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
                {exporting ? 'Exportando...' : 'Confirmar y exportar'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Import Preview Modal */}
      <Modal open={importStep !== 'idle'} onClose={resetImport} title="Vista previa de importación" size="xl">
        <div className="space-y-4">
          {importStep === 'preview' && importPreview && (
            <>
              {/* Summary */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-lg bg-emerald-50 px-4 py-3 text-center">
                  <div className="text-2xl font-bold text-emerald-700">{newCount}</div>
                  <div className="text-xs font-medium text-emerald-600">Productos nuevos</div>
                </div>
                <div className="rounded-lg bg-amber-50 px-4 py-3 text-center">
                  <div className="text-2xl font-bold text-amber-700">{existingCount}</div>
                  <div className="text-xs font-medium text-amber-600">Ya existen</div>
                </div>
                <div className="rounded-lg bg-red-50 px-4 py-3 text-center">
                  <div className="text-2xl font-bold text-red-700">{errorCount}</div>
                  <div className="text-xs font-medium text-red-600">Con error</div>
                </div>
              </div>

              {existingCount > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
                  <div className="mb-2 text-sm font-semibold text-amber-800">Productos que ya existen — ¿Qué hacer con el stock?</div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setImportMode('add-stock')}
                      className={`rounded-lg px-4 py-2 text-sm font-medium transition ${importMode === 'add-stock' ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                    >
                      Sumar al stock existente
                    </button>
                    <button
                      onClick={() => setImportMode('replace')}
                      className={`rounded-lg px-4 py-2 text-sm font-medium transition ${importMode === 'replace' ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                    >
                      Reemplazar con la nueva cantidad
                    </button>
                  </div>
                </div>
              )}

              {/* Preview table */}
              <div className="max-h-80 overflow-auto rounded-lg border border-slate-200">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-left font-semibold uppercase text-slate-500">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      {productTemplateHeaders.map((header) => <th key={header} className="px-3 py-2 whitespace-nowrap">{header}</th>)}
                      <th className="px-3 py-2 text-center">Resultado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {importPreview.map((row) => (
                      <tr key={row.rowIndex} className="hover:bg-slate-50/50">
                        <td className="px-3 py-2 text-slate-400">{row.rowIndex}</td>
                        {[
                          row.sku, row.barcode, row.barcode2, row.name, row.description, row.imageUrl,
                          row.department, row.category, row.unit, row.taxRate, row.iepsRate,
                          row.bulk ? 'Sí' : 'No', row.trackInventory ? 'Sí' : 'No', row.active ? 'Sí' : 'No', row.favorite ? 'Sí' : 'No',
                          row.acumulaPuntos ? 'Sí' : 'No', row.pricesShared ? 'Sí' : 'No', row.costPrice, row.salePrice,
                          ...branches.flatMap((b) => [row.stockColumns[b.id] ?? '', row.minStockColumns[b.id] ?? '', row.locationIds[b.id] ? locations.find((l) => l.id === row.locationIds[b.id])?.name ?? '' : '']),
                        ].map((value, index) => <td key={index} className="max-w-40 truncate whitespace-nowrap px-3 py-2 text-slate-600">{value === '' || value === null || value === undefined ? '—' : String(value)}</td>)}
                        <td className="px-3 py-2 text-center">
                          {row.status === 'new' && <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700"><CheckCircle2 size={12} /> Nuevo</span>}
                          {row.status === 'existing' && <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700"><AlertTriangle size={12} /> Existe</span>}
                          {row.status === 'error' && <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700"><XCircle size={12} /> {row.error}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={resetImport}>Cancelar</Button>
                <Button onClick={confirmImport} disabled={newCount + existingCount === 0}>
                  <CheckCircle2 size={16} /> Confirmar e importar ({newCount + existingCount})
                </Button>
              </div>
            </>
          )}

          {importStep === 'saving' && (
            <div className="flex flex-col items-center justify-center py-16">
              <Loader2 size={48} className="animate-spin text-emerald-600" />
              <div className="mt-4 text-sm font-medium text-slate-600">Guardando productos...</div>
              <div className="mt-1 text-xs text-slate-400">Por favor espera, no cierres esta ventana.</div>
            </div>
          )}

          {importStep === 'done' && importResult && (
            <div className="flex flex-col items-center justify-center py-12">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100">
                <CheckCircle2 size={36} className="text-emerald-600" />
              </div>
              <div className="mt-4 text-lg font-bold text-slate-800">{importResult.failed > 0 ? 'Importación finalizada con observaciones' : '¡Importación completada con éxito!'}</div>
              {importResult.firstError && <div className="mt-3 max-w-lg rounded-lg bg-amber-50 px-4 py-3 text-center text-sm text-amber-800">{importResult.firstError}</div>}
              <div className="mt-3 flex gap-6">
                <div className="text-center">
                  <div className="text-xl font-bold text-emerald-600">{importResult.created}</div>
                  <div className="text-xs text-slate-500">Creados</div>
                </div>
                <div className="text-center">
                  <div className="text-xl font-bold text-amber-600">{importResult.updated}</div>
                  <div className="text-xs text-slate-500">Actualizados</div>
                </div>
                <div className="text-center">
                  <div className="text-xl font-bold text-red-600">{importResult.failed}</div>
                  <div className="text-xs text-slate-500">Con error</div>
                </div>
                <div className="text-center">
                  <div className="text-xl font-bold text-blue-600">{importResult.depts}</div>
                  <div className="text-xs text-slate-500">Departamentos nuevos</div>
                </div>
                <div className="text-center">
                  <div className="text-xl font-bold text-blue-600">{importResult.cats}</div>
                  <div className="text-xs text-slate-500">Categorías nuevas</div>
                </div>
              </div>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                <Button variant="secondary" onClick={downloadImportReport}><Download size={16} /> Descargar resultado</Button>
                <Button onClick={resetImport}>Cerrar</Button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Export */}
        <Card className="p-6">
          <div className="mb-4 flex items-center gap-2">
            <Download size={20} className="text-emerald-600" />
            <h3 className="text-sm font-bold text-slate-800">Exportar</h3>
          </div>
          <p className="mb-4 text-sm text-slate-500">Revisa los productos antes de exportar en formato Excel (.xlsx).</p>
          <div className="space-y-2">
            <Button variant="secondary" onClick={() => showExportPreview('products')} className="w-full justify-start"><Eye size={16} /> Exportar catálogo de productos</Button>
            <Button variant="secondary" onClick={() => showExportPreview('inventory')} className="w-full justify-start"><Boxes size={16} /> Exportar inventario completo</Button>
            <Button variant="secondary" onClick={() => showExportPreview('prices')} className="w-full justify-start"><Tags size={16} /> Exportar precios y márgenes</Button>
            <Button variant="secondary" onClick={() => showExportPreview('categories')} className="w-full justify-start"><Layers size={16} /> Exportar categorías</Button>
            <Button variant="secondary" onClick={exportDepartments} className="w-full justify-start"><FolderTree size={16} /> Exportar departamentos</Button>
          </div>
        </Card>

        {/* Import */}
        <Card className="p-6">
          <div className="mb-4 flex items-center gap-2">
            <Upload size={20} className="text-blue-600" />
            <h3 className="text-sm font-bold text-slate-800">Importar</h3>
          </div>
          <p className="mb-4 text-sm text-slate-500">Descarga la plantilla en formato XLSX, llénala y súbelo. Verás una vista previa antes de confirmar.</p>
          <div className="space-y-4">
            {/* Products import */}
            <div className="space-y-2 rounded-lg border border-slate-100 p-3">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Productos (con existencias por sucursal)</span>
              <Button variant="secondary" onClick={downloadProductTemplate} className="w-full justify-start"><FileSpreadsheet size={16} /> Descargar plantilla XLSX</Button>
              <label className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 px-4 py-4 text-sm font-medium text-slate-500 transition hover:border-emerald-400 hover:bg-emerald-50/30 hover:text-emerald-600">
                <Upload size={16} />
                Subir XLSX o CSV de productos
                <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImportFile(f); e.target.value = ''; }} />
              </label>
              {msg && <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700">{msg}</div>}
            </div>
            {/* Categories import */}
            <div className="space-y-2 rounded-lg border border-slate-100 p-3">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Categorías</span>
              <Button variant="secondary" onClick={downloadCategoryTemplate} className="w-full justify-start"><FileSpreadsheet size={16} /> Descargar plantilla XLSX</Button>
              <label className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 px-4 py-4 text-sm font-medium text-slate-500 transition hover:border-emerald-400 hover:bg-emerald-50/30 hover:text-emerald-600">
                <Upload size={16} />
                {catImporting ? 'Importando...' : 'Subir CSV de categorías'}
                <input type="file" accept=".csv,text/csv" className="hidden" disabled={catImporting} onChange={(e) => { const f = e.target.files?.[0]; if (f) handleCategoryImport(f); e.target.value = ''; }} />
              </label>
              {catMsg && <div className={`rounded-lg px-3 py-2 text-sm ${catMsg.includes('Error') ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}>{catMsg}</div>}
            </div>
            {/* Departments import */}
            <div className="space-y-2 rounded-lg border border-slate-100 p-3">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Departamentos</span>
              <Button variant="secondary" onClick={downloadDepartmentTemplate} className="w-full justify-start"><FileSpreadsheet size={16} /> Descargar plantilla XLSX</Button>
              <label className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 px-4 py-4 text-sm font-medium text-slate-500 transition hover:border-emerald-400 hover:bg-emerald-50/30 hover:text-emerald-600">
                <Upload size={16} />
                {deptImporting ? 'Importando...' : 'Subir CSV de departamentos'}
                <input type="file" accept=".csv,text/csv" className="hidden" disabled={deptImporting} onChange={(e) => { const f = e.target.files?.[0]; if (f) handleDepartmentImport(f); e.target.value = ''; }} />
              </label>
              {deptImportMsg && <div className={`rounded-lg px-3 py-2 text-sm ${deptImportMsg.includes('Error') ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}>{deptImportMsg}</div>}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
