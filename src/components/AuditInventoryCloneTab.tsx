import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { saveOperationalNotification } from '@/lib/operationalNotifications';
import type { Product, Category, Location } from '@/lib/types';
import Button from '@/components/Button';
import Modal from '@/components/Modal';
import { Input, Select } from '@/components/Field';
import { PageHeader, SearchInput, Card, EmptyState, Spinner } from '@/components/ui';
import BarcodeScanner from '@/components/BarcodeScanner';
import CategoryInventoryGrid from '@/components/inventory/CategoryInventoryGrid';
import CategoryScopePicker, { type CountScope } from '@/components/inventory/CategoryScopePicker';
import LocationStageHub from '@/components/inventory/LocationStageHub';
import {
  AlertTriangle,
  CheckCircle2,
  Filter,
  XCircle,
  ScanLine,
  Layers,
  RotateCcw,
  Zap,
  Camera,
  Keyboard,
  ArrowRight,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Package,
  ArrowDown,
  ArrowUp,
  Save,
} from 'lucide-react';

interface InventorySession {
  id: string;
  branch_id: string;
  status: 'open' | 'authorization_requested' | 'closed';
  started_at: string;
  authorization_requested_at: string | null;
  completed_at: string | null;
}

interface InventoryCount {
  id: string;
  session_id: string;
  product_id: string;
  branch_id: string;
  theoretical: number;
  physical: number | null;
  difference: number | null;
  affected_by_operation: boolean;
  affected_quantity: number;
  last_operation_at: string | null;
  counted_at: string | null;
}

interface FunctionResponse {
  session?: InventorySession;
  counts?: InventoryCount[];
  error?: string;
  success?: boolean;
}

type InventoryMode = 'scan' | 'category';
type ScanInputMethod = 'camera' | 'reader';
type CountFilter = 'all' | 'positive' | 'negative' | 'affected' | 'matched' | 'pending';

const BACKUP_PREFIX = 'audit_inv_backup_';
const TIMER_PREFIX = 'audit_inv_timer_';
const MAX_RESUME_AGE_MS = 24 * 60 * 60 * 1000;
const UNASSIGNED_STAGE = '__unassigned__';

const COUNT_FILTERS: Array<{ id: CountFilter; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'positive', label: 'Diferencia positiva' },
  { id: 'negative', label: 'Diferencia negativa' },
  { id: 'affected', label: 'Afectados por venta' },
  { id: 'matched', label: 'Cuadrados' },
  { id: 'pending', label: 'Pendientes' },
];

const byProductName = (a: Product, b: Product) =>
  String(a?.name ?? '').localeCompare(String(b?.name ?? ''), 'es');

function toSafeArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function toSafeStringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number') {
      out[k] = String(v);
    }
  }
  return out;
}

function readTimerState(sessionId: string): number {
  if (!sessionId) return 0;
  try {
    const raw = window.localStorage.getItem(`${TIMER_PREFIX}${sessionId}`);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { accumulatedSeconds?: unknown };
    return typeof parsed?.accumulatedSeconds === 'number' &&
      Number.isFinite(parsed.accumulatedSeconds) &&
      parsed.accumulatedSeconds >= 0
      ? Math.floor(parsed.accumulatedSeconds)
      : 0;
  } catch {
    return 0;
  }
}

function writeTimerState(sessionId: string, seconds: number): void {
  if (!sessionId) return;
  try {
    window.localStorage.setItem(
      `${TIMER_PREFIX}${sessionId}`,
      JSON.stringify({
        accumulatedSeconds: Math.max(0, Math.floor(seconds)),
        updatedAt: new Date().toISOString(),
      })
    );
  } catch {
    // ignore
  }
}

function isSessionExpiredForResume(session: InventorySession): boolean {
  const ageMs = Date.now() - new Date(session.started_at || new Date().toISOString()).getTime();
  return !Number.isFinite(ageMs) || ageMs > MAX_RESUME_AGE_MS;
}

function ProductThumb({ product, size = 'md' }: { product: Product; size?: 'sm' | 'md' }) {
  const [imgError, setImgError] = useState(false);
  const row = product as Product & {
    image_url?: string | null;
    photo_url?: string | null;
    image?: string | null;
  };
  const src = row?.image_url ?? row?.photo_url ?? row?.image ?? null;
  const dims = size === 'sm' ? 'h-9 w-9 rounded-lg' : 'h-12 w-12 rounded-xl';

  useEffect(() => {
    setImgError(false);
  }, [src]);

  if (src && !imgError) {
    return (
      <img
        src={src}
        alt={product.name}
        onError={() => setImgError(true)}
        className={`${dims} flex-shrink-0 border border-slate-200 bg-white object-cover`}
      />
    );
  }

  return (
    <div
      className={`${dims} flex flex-shrink-0 items-center justify-center border border-slate-200 bg-slate-100 text-slate-400`}
    >
      <Package size={size === 'sm' ? 16 : 20} />
    </div>
  );
}

export default function AuditInventoryCloneTab({
  branchId,
  products: externalProducts,
}: {
  branchId?: string;
  products?: Product[];
}) {
  const auth = useAuth() as {
    branches?: unknown;
    currentBranch?: { id?: string; name?: string } | null;
    hasPermission?: (perm: string) => boolean;
  };
  const branches = useMemo(
    () => toSafeArray<{ id: string; name: string }>(auth?.branches),
    [auth?.branches]
  );
  const currentBranch = auth?.currentBranch ?? null;
  const hasPermission = useCallback(
    (perm: string) => (typeof auth?.hasPermission === 'function' ? Boolean(auth.hasPermission(perm)) : false),
    [auth]
  );

  const safeExternalProducts = useMemo(() => toSafeArray<Product>(externalProducts), [externalProducts]);
  const [products, setProducts] = useState<Product[]>(safeExternalProducts);
  const [categories, setCategories] = useState<Category[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [stockLocationByProduct, setStockLocationByProduct] = useState>(
    () => new Map()
  );
  const [inventorySession, setInventorySession] = useState<InventorySession | null>(null);
  const [inventoryCounts, setInventoryCounts] = useState<InventoryCount[]>([]);
  const [loading, setLoading] = useState(safeExternalProducts.length === 0);
  const [starting, setStarting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [filterBranch, setFilterBranch] = useState(branchId ?? '');
  const [mode, setMode] = useState<InventoryMode | null>(null);
  const [scanInputMethod, setScanInputMethod] = useState<ScanInputMethod | null>(null);
  const [scanOrder, setScanOrder] = useState<string[]>([]);
  const [headerCollapsed, setHeaderCollapsed] = useState(true);
  const [search, setSearch] = useState('');
  const [filterCat, setFilterCat] = useState('');
  const [scope, setScope] = useState<CountScope | null>(null);
  const [activeStage, setActiveStage] = useState<string | null>(null);
  const [completedStages] = useState<string[]>([]);
  const [categoryIndex, setCategoryIndex] = useState(0);
  const [categoryFinished, setCategoryFinished] = useState(false);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [countFilter, setCountFilter] = useState<CountFilter>('all');
  const [startConfirmOpen, setStartConfirmOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<InventoryMode | null>(null);
  const [pendingSessionForResume, setPendingSessionForResume] = useState<InventorySession | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);

  const [scannedProduct, setScannedProduct] = useState<Product | null>(null);
  const [scanInput, setScanInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const scanRef = useRef<HTMLInputElement | null>(null);
  const qtyInputRef = useRef<HTMLInputElement | null>(null);
  const catQtyInputRef = useRef<HTMLInputElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const topAnchorRef = useRef<HTMLDivElement | null>(null);
  const toastTimer = useRef(0);

  const selectedBranchId = filterBranch || branchId || currentBranch?.id || '';
  const selectedBranch = useMemo(
    () => branches.find((b) => b.id === selectedBranchId) ?? currentBranch,
    [branches, selectedBranchId, currentBranch]
  );

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  useEffect(() => {
    if (safeExternalProducts.length > 0) {
      setProducts(safeExternalProducts);
    }
  }, [safeExternalProducts]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const hasExternal = safeExternalProducts.length > 0;
        const queries: Promise<unknown>[] = [
          supabase.from('categories').select('*').order('name'),
          supabase.from('locations').select('*').eq('active', true).order('name'),
        ];
        if (!hasExternal) {
          queries.unshift(
            supabase
              .from('products')
              .select('*, category:categories(*)')
              .is('deleted_at', null)
              .eq('active', true)
              .eq('track_inventory', true)
              .order('name')
          );
        }
        const results = await Promise.all(queries);
        if (cancelled) return;
        if (!hasExternal) {
          const prodRes = results[0] as { data?: unknown };
          setProducts(toSafeArray<Product>(prodRes?.data));
        }
        const catRes = results[hasExternal ? 0 : 1] as { data?: unknown };
        const locRes = results[hasExternal ? 1 : 2] as { data?: unknown };
        setCategories(toSafeArray<Category>(catRes?.data));
        setLocations(toSafeArray<Location>(locRes?.data));
      } catch {
        if (!cancelled) setError('No se pudieron cargar los datos de inventario.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [safeExternalProducts]);

  useEffect(() => {
    if (!selectedBranchId) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('product_stock')
        .select('product_id, location_id')
        .eq('branch_id', selectedBranchId)
        .not('location_id', 'is', null);
      if (!cancelled) {
        const rows = toSafeArray<{ product_id?: string; location_id?: string }>(data);
        const nextMap = new Map<string, string>();
        for (const r of rows) {
          if (r?.product_id && r?.location_id) {
            nextMap.set(r.product_id, r.location_id);
          }
        }
        setStockLocationByProduct(nextMap);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedBranchId]);

  useEffect(() => {
    if (!inventorySession?.id || inventorySession.status === 'closed' || !timerRunning) return;
    const t = window.setInterval(() => {
      setElapsedSeconds((prev) => {
        const next = prev + 1;
        writeTimerState(inventorySession.id, next);
        return next;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [inventorySession?.id, inventorySession?.status, timerRunning]);

  const formatElapsed = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const hydrateSessionState = useCallback((session: InventorySession, rawRows: unknown) => {
    const rows = toSafeArray<InventoryCount>(rawRows);
    setInventorySession(session);
    setInventoryCounts(rows);

    const dbCounts: Record<string, string> = {};
    for (const r of rows) {
      if (r?.product_id && r?.physical != null) {
        dbCounts[r.product_id] = String(r.physical);
      }
    }

    let mergedCounts = dbCounts;
    let restoredOrder: string[] = [];
    try {
      const rawDraft = window.localStorage.getItem(`audit_inv_draft_${session.id}`);
      if (rawDraft) {
        const parsed = JSON.parse(rawDraft) as { counts?: unknown; scanOrder?: unknown };
        mergedCounts = { ...dbCounts, ...toSafeStringMap(parsed?.counts) };
        restoredOrder = toSafeArray<string>(parsed?.scanOrder).filter((x) => typeof x === 'string');
      }
    } catch {
      // ignore
    }

    const orderSet = new Set<string>([...restoredOrder, ...Object.keys(mergedCounts)]);
    setCounts(mergedCounts);
    setScanOrder(Array.from(orderSet));
    setElapsedSeconds(readTimerState(session.id));
    setTimerRunning(session.status !== 'closed');
  }, []);

  useEffect(() => {
    if (!inventorySession?.id) return;
    try {
      window.localStorage.setItem(
        `audit_inv_draft_${inventorySession.id}`,
        JSON.stringify({ counts, scanOrder })
      );
      if (selectedBranchId && Object.values(counts).some((v) => String(v ?? '').trim() !== '')) {
        window.localStorage.setItem(
          `${BACKUP_PREFIX}${selectedBranchId}`,
          JSON.stringify({ savedAt: new Date().toISOString(), counts })
        );
      }
    } catch {
      // ignore
    }
  }, [inventorySession?.id, selectedBranchId, counts, scanOrder]);

  const startInventory = useCallback(async () => {
    if (!selectedBranchId) {
      setError('Selecciona una sucursal primero.');
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const { data, error: fnError } = await supabase.functions.invoke('authorize-inventory', {
        body: { action: 'start', branchId: selectedBranchId },
      });
      const res = data as FunctionResponse | null;
      if (fnError || !res?.session) {
        setError(res?.error ?? fnError?.message ?? 'No se pudo iniciar la sesión.');
        return;
      }
      hydrateSessionState(res.session, res.counts ?? []);
    } catch {
      setError('Ocurrió un error al iniciar el conteo.');
    } finally {
      setStarting(false);
    }
  }, [selectedBranchId, hydrateSessionState]);

  const exitInventory = useCallback(() => {
    setTimerRunning(false);
    if (inventorySession?.id) writeTimerState(inventorySession.id, elapsedSeconds);
    setMode(null);
    setScanInputMethod(null);
    setScanOrder([]);
    setInventorySession(null);
    setInventoryCounts([]);
    setCounts({});
    setFilterCat('');
    setScope(null);
    setActiveStage(null);
    setCategoryIndex(0);
    setCategoryFinished(false);
    setScannedProduct(null);
    setScanInput('');
    setError(null);
  }, [inventorySession?.id, elapsedSeconds]);

  const selectMode = async (selected: InventoryMode) => {
    setError(null);
    setPendingMode(selected);
    setStartConfirmOpen(true);
    if (!selectedBranchId) return;
    const { data: openSession } = await supabase
      .from('inventory_sessions')
      .select('*')
      .eq('branch_id', selectedBranchId)
      .in('status', ['open', 'authorization_requested'])
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (openSession && !isSessionExpiredForResume(openSession as InventorySession)) {
      setPendingSessionForResume(openSession as InventorySession);
    } else {
      setPendingSessionForResume(null);
    }
  };

  const resumePendingSession = async () => {
    if (!pendingMode || !pendingSessionForResume) return;
    setStarting(true);
    try {
      const { data: rows } = await supabase
        .from('inventory_counts')
        .select('*')
        .eq('session_id', pendingSessionForResume.id);
      setMode(pendingMode);
      setStartConfirmOpen(false);
      setHeaderCollapsed(true);
      hydrateSessionState(pendingSessionForResume, rows ?? []);
    } finally {
      setStarting(false);
    }
  };

  const confirmStartInventory = async () => {
    if (!pendingMode) return;
    setStarting(true);
    try {
      if (pendingSessionForResume?.id) {
        await supabase.functions
          .invoke('authorize-inventory', { body: { action: 'close_all_sessions' } })
          .catch(() => null);
      }
      setMode(pendingMode);
      setScanInputMethod(null);
      setScanOrder([]);
      setCounts({});
      setCategoryIndex(0);
      setCategoryFinished(false);
      setStartConfirmOpen(false);
      setHeaderCollapsed(true);
      await startInventory();
    } finally {
      setStarting(false);
    }
  };

  const safeProducts = useMemo(() => toSafeArray<Product>(products), [products]);
  const safeCategories = useMemo(() => toSafeArray<Category>(categories), [categories]);
  const safeLocations = useMemo(() => toSafeArray<Location>(locations), [locations]);
  const safeCounts = useMemo(() => toSafeArray<InventoryCount>(inventoryCounts), [inventoryCounts]);

  const countMap = useMemo(
    () => new Map(safeCounts.filter((r) => r?.product_id).map((r) => [r.product_id, r])),
    [safeCounts]
  );
  const productById = useMemo(
    () => new Map(safeProducts.filter((p) => p?.id).map((p) => [p.id, p])),
    [safeProducts]
  );

  const categoryProducts = useMemo(
    () =>
      mode === 'category' && filterCat
        ? safeProducts.filter((p) => p.category_id === filterCat).sort(byProductName)
        : [],
    [safeProducts, mode, filterCat]
  );

  const stageDefinitions = useMemo(() => {
    const branchLocations = safeLocations.filter((l) => l.branch_id === selectedBranchId);
    const stages = branchLocations
      .map((l) => ({
        id: l.id,
        name: l.name,
        products: categoryProducts.filter((p) => stockLocationByProduct.get(p.id) === l.id).sort(byProductName),
      }))
      .filter((s) => s.products.length > 0);
    const unassigned = categoryProducts
      .filter((p) => !stockLocationByProduct.has(p.id))
      .sort(byProductName);
    if (unassigned.length > 0) {
      stages.push({ id: UNASSIGNED_STAGE, name: 'Sin ubicación asignada', products: unassigned });
    }
    return stages;
  }, [safeLocations, categoryProducts, stockLocationByProduct, selectedBranchId]);

  const activeLocationId =
    scope === 'location' && activeStage && activeStage !== UNASSIGNED_STAGE ? activeStage : undefined;

  const scannedListProducts = useMemo(() => {
    if (mode !== 'scan') return [];
    const seen = new Set<string>();
    const out: Product[] = [];
    for (const id of scanOrder) {
      if (seen.has(id)) continue;
      if (String(counts[id] ?? '').trim() || countMap.get(id)?.physical != null) {
        const p = productById.get(id);
        if (p) {
          seen.add(id);
          out.push(p);
        }
      }
    }
    return out;
  }, [mode, scanOrder, counts, countMap, productById]);

  const filtered = useMemo(() => {
    if (mode === 'scan') return scannedProduct ? [scannedProduct] : scannedListProducts;
    if (mode === 'category') {
      const inCat = safeProducts.filter((p) => p.category_id === filterCat);
      if (scope !== 'location') return inCat.sort(byProductName);
      return inCat
        .filter((p) => (stockLocationByProduct.get(p.id) ?? UNASSIGNED_STAGE) === activeStage)
        .sort(byProductName);
    }
    return [];
  }, [mode, scannedProduct, scannedListProducts, safeProducts, filterCat, scope, activeStage, stockLocationByProduct]);

  const currentCategoryProduct =
    mode === 'category' && !categoryFinished && filtered.length > 0
      ? filtered[Math.min(Math.max(0, categoryIndex), filtered.length - 1)] ?? null
      : null;

  const getRow = useCallback((id: string) => countMap.get(id), [countMap]);
  const getTheoretical = useCallback((id: string) => Number(getRow(id)?.theoretical ?? 0), [getRow]);
  const isCounted = useCallback(
    (id: string) => counts[id] != null && String(counts[id]).trim() !== '',
    [counts]
  );
  const getPhysical = useCallback((id: string) => Number(counts[id] ?? 0), [counts]);
  const getDifference = useCallback(
    (id: string) => getPhysical(id) - getTheoretical(id),
    [getPhysical, getTheoretical]
  );

  const pendingCount = useMemo(() => filtered.filter((p) => !isCounted(p.id)).length, [filtered, isCounted]);
  const matchedCount = useMemo(
    () => filtered.filter((p) => isCounted(p.id) && getDifference(p.id) === 0).length,
    [filtered, isCounted, getDifference]
  );
  const mismatchCount = useMemo(
    () => filtered.filter((p) => isCounted(p.id) && getDifference(p.id) !== 0).length,
    [filtered, isCounted, getDifference]
  );

  const visibleProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || mode === 'scan') return filtered;
    return filtered.filter(
      (p) =>
        String(p.name ?? '').toLowerCase().includes(q) ||
        String(p.barcode ?? '').toLowerCase().includes(q) ||
        String(p.barcode_2 ?? '').toLowerCase().includes(q) ||
        String(p.sku ?? '').toLowerCase().includes(q)
    );
  }, [filtered, search, mode]);

  const listProducts = useMemo(
    () =>
      visibleProducts.filter((p) => {
        if (countFilter === 'all') return true;
        if (countFilter === 'affected') return Boolean(getRow(p.id)?.affected_by_operation);
        if (countFilter === 'pending') return !isCounted(p.id);
        if (!isCounted(p.id)) return false;
        const d = getDifference(p.id);
        if (countFilter === 'positive') return d > 0;
        if (countFilter === 'negative') return d < 0;
        return d === 0;
      }),
    [visibleProducts, countFilter, getRow, isCounted, getDifference]
  );

  const selectionProductIds = useMemo(() => {
    if (mode === 'scan') {
      const ids = new Set<string>();
      for (const [id, v] of Object.entries(counts)) {
        if (String(v ?? '').trim() !== '') ids.add(id);
      }
      return Array.from(ids);
    }
    return filtered.map((p) => p.id);
  }, [mode, counts, filtered]);

  const savePhysical = async (productId: string, rawValue?: string): Promise<boolean> => {
    const value = String(rawValue ?? counts[productId] ?? '').trim();
    if (!inventorySession || value === '') return false;
    const physical = Number(value);
    if (!Number.isFinite(physical) || physical < 0) {
      setError('La existencia física debe ser un número válido.');
      return false;
    }
    const { data, error: fnError } = await supabase.functions.invoke('authorize-inventory', {
      body: { action: 'save_count', sessionId: inventorySession.id, productId, physical },
    });
    const res = data as FunctionResponse | null;
    if (fnError || res?.error) {
      setError(res?.error ?? 'No se pudo guardar el conteo.');
      return false;
    }
    setScanOrder((prev) => [productId, ...prev.filter((id) => id !== productId)]);
    return true;
  };

  const handleScan = (codeArg?: string) => {
    const code = String(codeArg ?? scanInput).trim().toLowerCase();
    if (!code) return;
    const found = safeProducts.find(
      (p) =>
        String(p.barcode ?? '').toLowerCase() === code ||
        String(p.barcode_2 ?? '').toLowerCase() === code ||
        String(p.sku ?? '').toLowerCase() === code
    );
    if (found) {
      setScannedProduct(found);
      setScanOrder((prev) => [found.id, ...prev.filter((id) => id !== found.id)]);
      setCounts((prev) => {
        if (prev[found.id] != null && String(prev[found.id]).trim() !== '') return prev;
        const existing = countMap.get(found.id);
        return { ...prev, [found.id]: existing?.physical != null ? String(existing.physical) : '' };
      });
      setScanInput('');
      setError(null);
      window.setTimeout(() => qtyInputRef.current?.focus(), 80);
    } else {
      setScannedProduct(null);
      setScanInput('');
      setError('Este producto no existe');
      showToast('Este producto no existe');
    }
  };

  const handleSingleNext = async () => {
    if (!scannedProduct || saving) return;
    const rawVal = String(counts[scannedProduct.id] ?? '').trim();
    if (rawVal === '') {
      setError('Escribe la cantidad física antes de pasar a Siguiente.');
      qtyInputRef.current?.focus();
      return;
    }
    const parsed = Number(rawVal);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError('La cantidad física debe ser un número válido.');
      qtyInputRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    const prod = scannedProduct;
    try {
      const ok = await savePhysical(prod.id, rawVal);
      if (!ok) return;
      setInventoryCounts((prev) =>
        toSafeArray<InventoryCount>(prev).map((r) =>
          r.product_id === prod.id
            ? {
                ...r,
                physical: parsed,
                difference: parsed - getTheoretical(prod.id),
                counted_at: new Date().toISOString(),
              }
            : r
        )
      );
      showToast('Conteo guardado');
      setScannedProduct(null);
      setScanInput('');
      if (scanInputMethod === 'camera') setScannerOpen(true);
      else window.setTimeout(() => scanRef.current?.focus(), 60);
    } finally {
      setSaving(false);
    }
  };

  const handleCategoryNext = async () => {
    if (!currentCategoryProduct || saving) return;
    const rawVal = String(counts[currentCategoryProduct.id] ?? '').trim();
    if (rawVal === '') {
      setError('Escribe la cantidad física antes de pasar a Siguiente.');
      catQtyInputRef.current?.focus();
      return;
    }
    const parsed = Number(rawVal);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError('La cantidad física debe ser un número válido.');
      catQtyInputRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    const prod = currentCategoryProduct;
    try {
      const ok = await savePhysical(prod.id, rawVal);
      if (!ok) return;
      setInventoryCounts((prev) =>
        toSafeArray<InventoryCount>(prev).map((r) =>
          r.product_id === prod.id
            ? {
                ...r,
                physical: parsed,
                difference: parsed - getTheoretical(prod.id),
                counted_at: new Date().toISOString(),
              }
            : r
        )
      );
      if (categoryIndex + 1 < filtered.length) {
        setCategoryIndex((i) => i + 1);
        window.setTimeout(() => catQtyInputRef.current?.focus(), 60);
      } else {
        setCategoryFinished(true);
        showToast('Ya se ha terminado el conteo de esta categoría');
      }
    } finally {
      setSaving(false);
    }
  };

  const autoCountSelection = async () => {
    if (!inventorySession || selectionProductIds.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const { data, error: fnError } = await supabase.functions.invoke('authorize-inventory', {
        body: { action: 'auto_count_all', sessionId: inventorySession.id, productIds: selectionProductIds },
      });
      const res = data as FunctionResponse | null;
      if (fnError || !res?.success) {
        setError(res?.error ?? 'No se pudo auto contar.');
        return;
      }
      const { data: fresh } = await supabase.functions.invoke('authorize-inventory', {
        body: { action: 'get', sessionId: inventorySession.id },
      });
      const freshRes = fresh as FunctionResponse | null;
      const freshCounts = toSafeArray<InventoryCount>(freshRes?.counts);
      if (freshCounts.length > 0) {
        setInventoryCounts(freshCounts);
        const nextCounts: Record<string, string> = {};
        for (const r of freshCounts) {
          if (r?.product_id && r?.physical != null) nextCounts[r.product_id] = String(r.physical);
        }
        setCounts(nextCounts);
      }
      setCategoryFinished(true);
      showToast('Selección contada con existencia del sistema');
    } finally {
      setSaving(false);
    }
  };

  const resetSelection = async () => {
    if (!inventorySession || selectionProductIds.length === 0) return;
    if (!window.confirm('¿Abortar los conteos de esta selección?')) return;
    setSaving(true);
    try {
      await supabase.functions.invoke('authorize-inventory', {
        body: { action: 'reset_selection', sessionId: inventorySession.id, productIds: selectionProductIds },
      });
      const resetSet = new Set(selectionProductIds);
      setCounts((prev) => {
        const next: Record<string, string> = {};
        for (const [id, v] of Object.entries(prev)) {
          if (!resetSet.has(id)) next[id] = v;
        }
        return next;
      });
      setScanOrder((prev) => prev.filter((id) => !resetSet.has(id)));
      showToast('Selección abortada');
    } finally {
      setSaving(false);
    }
  };

  const saveAndAdjustDirect = async () => {
    if (!inventorySession || saving) return;
    const countedIds = selectionProductIds.filter((id) => String(counts[id] ?? '').trim() !== '');
    if (countedIds.length === 0) {
      setError('No hay productos contados para guardar y ajustar.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      for (const id of countedIds) {
        const row = getRow(id);
        const raw = String(counts[id] ?? '').trim();
        if (row?.physical == null || String(row.physical) !== raw) {
          const ok = await savePhysical(id, raw);
          if (!ok) return;
        }
      }

      const { data, error: fnError } = await supabase.functions.invoke('authorize-inventory', {
        body: {
          action: 'apply_authorized',
          sessionId: inventorySession.id,
          mode,
          categoryId: mode === 'category' ? filterCat : undefined,
          locationId: activeLocationId,
          productIds: countedIds,
          skipPending: true,
          autoApprove: true,
        },
      });
      const res = data as FunctionResponse | null;
      if (fnError || res?.error) {
        setError(res?.error ?? fnError?.message ?? 'No se pudo guardar y ajustar el inventario.');
        return;
      }

      const discrepancies = countedIds.filter((id) => getDifference(id) !== 0);
      void saveOperationalNotification({
        type: 'inventory_alert',
        title: 'Inventario guardado y ajustado',
        message: `${countedIds.length} contados · ${discrepancies.length} discrepancias · ${selectedBranch?.name ?? ''}`,
        branchId: selectedBranchId,
        metadata: { sessionId: inventorySession.id, counted: countedIds.length, discrepancies: discrepancies.length },
      });

      try {
        window.localStorage.removeItem(`${BACKUP_PREFIX}${selectedBranchId}`);
        window.localStorage.removeItem(`${TIMER_PREFIX}${inventorySession.id}`);
        window.localStorage.removeItem(`audit_inv_draft_${inventorySession.id}`);
      } catch {
        // ignore
      }

      showToast('Inventario guardado y ajustado en automático');
      exitInventory();
    } catch {
      setError('Error de conexión al guardar y ajustar.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="p-6"><Spinner size={32} /></div>;

  if (mode === 'category' && filterCat && scope === 'location' && !inventorySession) {
    return (
      <LocationStageHub
        categoryName={safeCategories.find((c) => c.id === filterCat)?.name ?? ''}
        stages={stageDefinitions.map((s) => ({
          id: s.id,
          name: s.name,
          total: s.products.length,
          done: completedStages.includes(s.id),
        }))}
        starting={starting}
        error={error}
        onStart={(stageId) => {
          setActiveStage(stageId);
          setCategoryIndex(0);
          setCategoryFinished(false);
          void startInventory();
        }}
        onExit={exitInventory}
      />
    );
  }

  if (!mode || !inventorySession) {
    return (
      <div className="device-page p-3 sm:p-6">
        <PageHeader
          title="Auditoría · Conteo directo"
          subtitle={`${selectedBranch?.name ?? ''} · Guarda y ajusta sin autorización`}
        />
        {error && (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            <AlertTriangle size={18} className="mt-0.5 flex-shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {starting && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800">
            <Spinner size={18} /> Cargando sesión y existencias...
          </div>
        )}
        <div className="mb-6 max-w-xs">
          <Select value={selectedBranchId} onChange={(e) => setFilterBranch(e.target.value)}>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </Select>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col items-center rounded-2xl border-2 border-slate-200 bg-white p-8 text-center">
            <ScanLine size={32} className="mb-3 text-blue-600" />
            <h3 className="text-lg font-bold text-slate-800">Escaneo</h3>
            <p className="mt-1 text-sm text-slate-500">Escanea códigos y guarda/ajusta en automático.</p>
            <Button className="mt-4 w-full" onClick={() => void selectMode('scan')} disabled={starting}>
              Iniciar conteo
            </Button>
          </div>
          <div className="flex flex-col items-center rounded-2xl border-2 border-slate-200 bg-white p-8 text-center">
            <Layers size={32} className="mb-3 text-amber-600" />
            <h3 className="text-lg font-bold text-slate-800">Por Categoría</h3>
            <p className="mt-1 text-sm text-slate-500">Recorre productos en orden alfabético.</p>
            <Button className="mt-4 w-full" onClick={() => void selectMode('category')} disabled={starting}>
              Iniciar conteo
            </Button>
          </div>
        </div>

        <Modal open={startConfirmOpen} onClose={() => setStartConfirmOpen(false)} title="Confirmar conteo" size="sm">
          <div className="space-y-4 text-sm">
            <p>
              Método: <strong>{pendingMode === 'scan' ? 'Escaneo' : 'Por Categoría'}</strong> · Sucursal:{' '}
              <strong>{selectedBranch?.name ?? ''}</strong>
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => setStartConfirmOpen(false)}>Cancelar</Button>
              {pendingSessionForResume && (
                <Button variant="secondary" onClick={() => void resumePendingSession()} disabled={starting}>
                  Continuar pendiente
                </Button>
              )}
              <Button onClick={() => void confirmStartInventory()} disabled={starting}>
                Iniciar nuevo
              </Button>
            </div>
          </div>
        </Modal>
      </div>
    );
  }

  return (
    <div ref={topAnchorRef} className="device-page p-2 sm:p-6 pb-36">
      <div className="mb-2 rounded-xl border border-blue-200 bg-blue-50/90 px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2 w-2 rounded-full bg-blue-600 animate-pulse" />
            <span className="font-mono text-sm font-bold text-blue-900">{formatElapsed(elapsedSeconds)}</span>
            <span className="truncate text-xs text-blue-700">· {selectedBranch?.name ?? ''}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void saveAndAdjustDirect()}
              disabled={saving || inventorySession.status === 'closed'}
              className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Save size={14} />
              {saving ? 'Guardando...' : 'Guardar y ajustar'}
            </button>
            <button
              type="button"
              onClick={() => setHeaderCollapsed((p) => !p)}
              className="flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2 py-1.5 text-xs font-semibold text-blue-800"
            >
              {headerCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>
          </div>
        </div>

        {!headerCollapsed && (
          <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-blue-200/80 pt-2.5">
            <Button variant="secondary" onClick={exitInventory} className="text-xs px-2.5 py-1.5">
              <RotateCcw size={14} /> Salir y pausar reloj
            </Button>
            {mode === 'category' && filterCat && (
              <Button
                variant="secondary"
                onClick={() => { setFilterCat(''); setScope(null); }}
                className="text-xs px-2.5 py-1.5"
              >
                <Layers size={14} /> Cambiar categoría
              </Button>
            )}
            <Button variant="secondary" onClick={() => void resetSelection()} disabled={saving} className="text-xs px-2.5 py-1.5">
              <XCircle size={14} /> Abortar selección
            </Button>
            {pendingCount > 0 && hasPermission('settings') && (
              <Button variant="secondary" onClick={() => void autoCountSelection()} disabled={saving} className="text-xs px-2.5 py-1.5">
                <Zap size={14} /> Auto contar todo
              </Button>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="mb-2.5 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {mode === 'scan' && !scanInputMethod && (
        <Card className="mb-3 p-4">
          <div className="text-sm font-bold text-slate-800">¿Cómo vas a escanear?</div>
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => { setScanInputMethod('camera'); setScannerOpen(true); }}
              className="flex items-center justify-center gap-2 rounded-xl border-2 border-blue-200 bg-blue-50 px-4 py-3 text-sm font-bold text-blue-800"
            >
              <Camera size={18} /> Usar Cámara
            </button>
            <button
              type="button"
              onClick={() => { setScanInputMethod('reader'); window.setTimeout(() => scanRef.current?.focus(), 60); }}
              className="flex items-center justify-center gap-2 rounded-xl border-2 border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-800"
            >
              <Keyboard size={18} /> Usar Lector
            </button>
          </div>
        </Card>
      )}

      {mode === 'scan' && scanInputMethod && (
        <div className="sticky top-1 z-20 mb-2.5 space-y-2">
          {!scannedProduct ? (
            <Card className="p-2">
              <div className="flex items-center gap-2">
                <input
                  ref={scanRef}
                  type="text"
                  inputMode="numeric"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleScan(); } }}
                  placeholder="Escanear o escribir código..."
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  autoFocus={scanInputMethod === 'reader'}
                />
                {scanInputMethod === 'camera' ? (
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white"
                  >
                    Cámara
                  </button>
                ) : (
                  <Button onClick={() => handleScan()} className="px-3 py-2 text-xs">Buscar</Button>
                )}
              </div>
            </Card>
          ) : (
            <Card className="border-2 border-blue-400 bg-white p-2.5 shadow-md">
              <div className="flex items-center gap-2.5">
                <ProductThumb product={scannedProduct} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold text-slate-800">{scannedProduct.name}</div>
                  <div className="text-[11px] text-slate-500">
                    Teórica: <strong>{getTheoretical(scannedProduct.id)}</strong> · Dif:{' '}
                    <strong>{isCounted(scannedProduct.id) ? getDifference(scannedProduct.id) : '—'}</strong>
                  </div>
                </div>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <input
                  ref={qtyInputRef}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step={scannedProduct.bulk ? '0.001' : '1'}
                  value={counts[scannedProduct.id] ?? ''}
                  onChange={(e) => setCounts({ ...counts, [scannedProduct.id]: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void handleSingleNext(); } }}
                  placeholder="Cantidad"
                  className="h-10 w-28 rounded-lg border-2 border-slate-300 px-2.5 text-center text-base font-bold"
                />
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSingleNext()}
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm font-bold text-white"
                >
                  <span>{saving ? 'Guardando...' : 'Siguiente'}</span>
                  <ArrowRight size={16} />
                </button>
              </div>
            </Card>
          )}
        </div>
      )}

      {mode === 'category' && !filterCat ? (
        <CategoryInventoryGrid
          categories={safeCategories}
          products={safeProducts}
          isCounted={isCounted}
          onSelect={(categoryId) => {
            setFilterCat(categoryId);
            setSearch('');
            setScope(null);
            setActiveStage(null);
            setCategoryIndex(0);
            setCategoryFinished(false);
          }}
        />
      ) : mode === 'category' && !scope ? (
        <CategoryScopePicker
          categoryName={safeCategories.find((c) => c.id === filterCat)?.name ?? ''}
          total={categoryProducts.length}
          locationNames={stageDefinitions.filter((s) => s.id !== UNASSIGNED_STAGE).map((s) => s.name)}
          onSelect={(chosen) => { setScope(chosen); setCategoryIndex(0); setCategoryFinished(false); }}
          onBack={() => { setFilterCat(''); setScope(null); }}
        />
      ) : (
        <>
          {mode === 'category' && currentCategoryProduct && !categoryFinished && (
            <Card className="mb-2.5 border-2 border-blue-400 bg-white p-2.5">
              <div className="flex items-center gap-2.5">
                <ProductThumb product={currentCategoryProduct} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold text-slate-800">{currentCategoryProduct.name}</div>
                  <div className="text-[11px] text-slate-500">
                    {categoryIndex + 1}/{filtered.length} · Teórica: <strong>{getTheoretical(currentCategoryProduct.id)}</strong>
                  </div>
                </div>
              </div>
              <div className="mt-2 flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={categoryIndex === 0}
                  onClick={() => setCategoryIndex((i) => Math.max(0, i - 1))}
                  className="flex h-10 items-center gap-1 rounded-lg border px-2.5 text-xs font-bold disabled:opacity-40"
                >
                  <ArrowLeft size={15} /> Anterior
                </button>
                <input
                  ref={catQtyInputRef}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step={currentCategoryProduct.bulk ? '0.001' : '1'}
                  value={counts[currentCategoryProduct.id] ?? ''}
                  onChange={(e) => setCounts({ ...counts, [currentCategoryProduct.id]: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void handleCategoryNext(); } }}
                  placeholder="Cantidad"
                  className="h-10 w-24 rounded-lg border-2 border-slate-300 px-2 text-center text-base font-bold"
                />
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleCategoryNext()}
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-sm font-bold text-white"
                >
                  <span>{saving ? 'Guardando...' : 'Siguiente'}</span>
                  <ArrowRight size={15} />
                </button>
              </div>
            </Card>
          )}

          {mode !== 'scan' && (
            <div className="mb-2.5">
              <SearchInput value={search} onChange={setSearch} placeholder="Buscar producto..." />
            </div>
          )}

          <div className="mb-2.5 flex flex-wrap gap-1.5">
            <span className="rounded-lg bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700">{matchedCount} cuadrados</span>
            <span className="rounded-lg bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">{mismatchCount} discrepancias</span>
            <span className="rounded-lg bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700">{pendingCount} pendientes</span>
          </div>

          <div className="mb-2.5 flex gap-1.5 overflow-x-auto pb-1">
            {COUNT_FILTERS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCountFilter(opt.id)}
                className={`flex-shrink-0 rounded-full border px-2.5 py-1 text-xs font-semibold ${
                  countFilter === opt.id ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div ref={listContainerRef}>
            <Card className="overflow-hidden">
              {listProducts.length === 0 ? (
                <EmptyState title="Sin productos" description="No hay productos para el filtro seleccionado." icon={<Filter size={42} />} />
              ) : (
                <div className="divide-y divide-slate-100">
                  {listProducts.map((p) => {
                    const filled = isCounted(p.id);
                    const diff = getDifference(p.id);
                    return (
                      <div key={p.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <ProductThumb product={p} size="sm" />
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-slate-800">{p.name}</div>
                            <div className="text-slate-500">Teórica: <strong>{getTheoretical(p.id)}</strong></div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <Input
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step={p.bulk ? '0.001' : '1'}
                            className="w-20 text-right"
                            value={counts[p.id] ?? ''}
                            onChange={(e) => setCounts({ ...counts, [p.id]: e.target.value })}
                            onBlur={() => void savePhysical(p.id)}
                            placeholder="0"
                          />
                          <span
                            className={`w-12 text-right font-bold ${
                              !filled
                                ? 'text-amber-600'
                                : diff < 0
                                  ? 'text-red-600'
                                  : diff > 0
                                    ? 'text-emerald-600'
                                    : 'text-slate-600'
                            }`}
                          >
                            {filled ? (diff > 0 ? `+${diff}` : diff) : '—'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>
        </>
      )}

      {listProducts.length >= 4 && (
        <div className="fixed bottom-20 right-3 z-40 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => topAnchorRef.current?.scrollIntoView({ behavior: 'smooth' })}
            className="flex h-10 w-10 items-center justify-center rounded-full border bg-white shadow-md"
          >
            <ArrowUp size={18} />
          </button>
          <button
            type="button"
            onClick={() => listContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-600 text-white shadow-md"
          >
            <ArrowDown size={18} />
          </button>
        </div>
      )}

      <BarcodeScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetect={(code) => { setScanInput(code); handleScan(code); }}
        title="Escanear producto"
      />

      {toast && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white shadow-lg">
          <CheckCircle2 size={18} />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
