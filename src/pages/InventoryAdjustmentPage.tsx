import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { saveOperationalNotification } from '@/lib/operationalNotifications';
import type { Product, Category, Location } from '@/lib/types';
import Button from '@/components/Button';
import Modal from '@/components/Modal';
import { Input, Select } from '@/components/Field';
import { PageHeader, SearchInput, Card, EmptyState, Spinner } from '@/components/ui';
import AuthorizationModal from '@/components/AuthorizationModal';
import BarcodeScanner from '@/components/BarcodeScanner';
import CategoryInventoryGrid from '@/components/inventory/CategoryInventoryGrid';
import CategoryScopePicker, { type CountScope } from '@/components/inventory/CategoryScopePicker';
import LocationStageHub from '@/components/inventory/LocationStageHub';
import AuditWorkspace from '@/components/inventory/AuditWorkspace';
import { AlertTriangle, CheckCircle2, Filter, ShieldAlert, ShieldCheck, SkipForward, XCircle, ScanLine, Layers, RotateCcw, Zap, Camera, Keyboard, ArrowRight, ArrowLeft, ChevronDown, ChevronUp, Package, ArrowDown, ArrowUp } from 'lucide-react';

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
  expiresAt?: string;
  error?: string;
  success?: boolean;
}

type InventoryMode = 'scan' | 'audit_scan' | 'category';
type ScanInputMethod = 'camera' | 'reader';

const BACKUP_PREFIX = 'inv_backup_';
const BACKUP_HISTORY_PREFIX = 'inv_backup_history_';
const TIMER_PREFIX = 'inv_timer_';
const MAX_RESUME_AGE_MS = 24 * 60 * 60 * 1000; // 24 horas: no reanudar inventarios de días anteriores

interface InventoryBackupSnapshot {
  savedAt: string;
  sessionId: string;
  branchId: string;
  mode: InventoryMode | null;
  scanInputMethod: ScanInputMethod | null;
  scanOrder: string[];
  counts: Record<string, string>;
}

interface TimerState {
  accumulatedSeconds: number;
  updatedAt: string;
}

function readTimerState(sessionId: string): number {
  if (!sessionId) return 0;
  try {
    const raw = window.localStorage.getItem(`${TIMER_PREFIX}${sessionId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as TimerState;
      if (typeof parsed.accumulatedSeconds === 'number' && Number.isFinite(parsed.accumulatedSeconds) && parsed.accumulatedSeconds >= 0) {
        return Math.floor(parsed.accumulatedSeconds);
      }
    }
  } catch {
    // ignore
  }
  return 0;
}

function writeTimerState(sessionId: string, seconds: number): void {
  if (!sessionId) return;
  try {
    const clean: TimerState = {
      accumulatedSeconds: Math.max(0, Math.floor(seconds)),
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(`${TIMER_PREFIX}${sessionId}`, JSON.stringify(clean));
  } catch {
    // ignore
  }
}

function isSessionExpiredForResume(session: InventorySession): boolean {
  const refTime = session.started_at || new Date().toISOString();
  const ageMs = Date.now() - new Date(refTime).getTime();
  return !Number.isFinite(ageMs) || ageMs > MAX_RESUME_AGE_MS;
}

function readBackup(branchId: string): InventoryBackupSnapshot | null {
  if (!branchId) return null;
  try {
    const raw = window.localStorage.getItem(`${BACKUP_PREFIX}${branchId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as InventoryBackupSnapshot;
    if (!parsed || typeof parsed !== 'object' || !parsed.counts) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeBackup(branchId: string, snapshot: InventoryBackupSnapshot): void {
  if (!branchId) return;
  try {
    const nonEmpty = Object.entries(snapshot.counts ?? {}).filter(([, v]) => v != null && v.trim() !== '');
    if (nonEmpty.length === 0) return;
    const cleanSnapshot: InventoryBackupSnapshot = {
      ...snapshot,
      counts: Object.fromEntries(nonEmpty),
    };
    window.localStorage.setItem(`${BACKUP_PREFIX}${branchId}`, JSON.stringify(cleanSnapshot));

    const histKey = `${BACKUP_HISTORY_PREFIX}${branchId}`;
    const rawHist = window.localStorage.getItem(histKey);
    const hist: InventoryBackupSnapshot[] = rawHist ? (JSON.parse(rawHist) as InventoryBackupSnapshot[]) : [];
    const last = hist[0];
    if (!last || JSON.stringify(last.counts) !== JSON.stringify(cleanSnapshot.counts)) {
      window.localStorage.setItem(histKey, JSON.stringify([cleanSnapshot, ...hist].slice(0, 5)));
    }
  } catch {
    // ignore storage errors
  }
}

function clearBackup(branchId: string): void {
  if (!branchId) return;
  try {
    window.localStorage.removeItem(`${BACKUP_PREFIX}${branchId}`);
  } catch {
    // ignore
  }
}


async function loadActiveProducts(): Promise<Product[]> {
  const products: Product[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('products').select('*, category:categories(*)').is('deleted_at', null).eq('active', true).eq('track_inventory', true).order('name').range(from, from + 999);
    if (error) throw error;
    products.push(...((data ?? []) as Product[]));
    if ((data ?? []).length < 1000) return products;
  }
}

const UNASSIGNED_STAGE = '__unassigned__';

type CountFilter = 'all' | 'positive' | 'negative' | 'affected' | 'matched' | 'pending';

const COUNT_FILTERS: Array<{ id: CountFilter; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'positive', label: 'Diferencia positiva' },
  { id: 'negative', label: 'Diferencia negativa' },
  { id: 'affected', label: 'Afectados por venta' },
  { id: 'matched', label: 'Cuadrados' },
  { id: 'pending', label: 'Pendientes' },
];

const byProductName = (a: Product, b: Product) => a.name.localeCompare(b.name, 'es');
const isScanMode = (m: InventoryMode | null): boolean => m === 'scan' || m === 'audit_scan';

function ProductThumb({ product, size = 'md' }: { product: Product; size?: 'sm' | 'md' }) {
  const [imgError, setImgError] = useState(false);
  const src = (product as Product & { image_url?: string | null; photo_url?: string | null; image?: string | null }).image_url
    ?? (product as Product & { photo_url?: string | null }).photo_url
    ?? (product as Product & { image?: string | null }).image
    ?? null;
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
    <div className={`${dims} flex flex-shrink-0 items-center justify-center border border-slate-200 bg-slate-100 text-slate-400`}>
      <Package size={size === 'sm' ? 16 : 20} />
    </div>
  );
}

export default function InventoryAdjustmentPage() {
  const { branches, currentBranch, hasPermission } = useAuth();
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [inventorySession, setInventorySession] = useState<InventorySession | null>(null);
  const [inventoryCounts, setInventoryCounts] = useState<InventoryCount[]>([]);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<InventoryMode | null>(null);
  const [scanInputMethod, setScanInputMethod] = useState<ScanInputMethod | null>(null);
  const [scanOrder, setScanOrder] = useState<string[]>([]);
  const [headerCollapsed, setHeaderCollapsed] = useState(true);
  const [search, setSearch] = useState('');
  const [filterCat, setFilterCat] = useState('');
  const [scope, setScope] = useState<CountScope | null>(null);
  const [activeStage, setActiveStage] = useState<string | null>(null);
  const [completedStages, setCompletedStages] = useState<string[]>([]);
  const [categoryIndex, setCategoryIndex] = useState(0);
  const [categoryFinished, setCategoryFinished] = useState(false);
  const [validation, setValidation] = useState<{ status: 'idle' } | { status: 'recount'; count: number } | { status: 'ready'; recounted: boolean }>({ status: 'idle' });
  const [recountPrompt, setRecountPrompt] = useState<string[] | null>(null);
  const [locations, setLocations] = useState<Location[]>([]);
  const [stockLocationByProduct, setStockLocationByProduct] = useState<Map<string, string>>(new Map());
  const [filterBranch, setFilterBranch] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [authorizationOpen, setAuthorizationOpen] = useState(false);
  const [closeWithoutValidation, setCloseWithoutValidation] = useState(false);
  const [countFilter, setCountFilter] = useState<CountFilter>('all');
  const [authError, setAuthError] = useState<string | null>(null);
  const [startConfirmOpen, setStartConfirmOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<InventoryMode | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);

  const [scannedProduct, setScannedProduct] = useState<Product | null>(null);
  const [scanInput, setScanInput] = useState('');
  const scanRef = useRef<HTMLInputElement | null>(null);
  const qtyInputRef = useRef<HTMLInputElement | null>(null);
  const catQtyInputRef = useRef<HTMLInputElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const topAnchorRef = useRef<HTMLDivElement | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const selectedBranchId = filterBranch || currentBranch?.id || '';
  const selectedBranch = useMemo(() => branches.find((branch) => branch.id === selectedBranchId) ?? currentBranch, [branches, selectedBranchId, currentBranch]);

  const [toast, setToast] = useState<string | null>(null);
  const [availableBackup, setAvailableBackup] = useState<InventoryBackupSnapshot | null>(null);
  const [pendingSessionForResume, setPendingSessionForResume] = useState<InventorySession | null>(null);
  const [staleSessionNotice, setStaleSessionNotice] = useState<string | null>(null);
  const toastTimer = useMemo(() => ({ current: 0 as number }), []);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, [toastTimer]);

  // Oculta el encabezado externo "Inventario y Traspasos" cuando hay una sesión activa en móvil
  useEffect(() => {
    const active = Boolean(mode && inventorySession);
    document.body.classList.toggle('inventory-focus-mode', active);
    const styleId = 'inventory-focus-style';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      styleEl.textContent = `
        @media (max-width: 768px) {
          body.inventory-focus-mode main > div > div:first-child:has(h1) {
            display: none !important;
          }
        }
      `;
      document.head.appendChild(styleEl);
    }
    return () => {
      document.body.classList.remove('inventory-focus-mode');
    };
  }, [mode, inventorySession]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [loadedProducts, categoriesRes, locationsRes] = await Promise.all([
        loadActiveProducts(),
        supabase.from('categories').select('*').order('name'),
        supabase.from('locations').select('*').eq('active', true).order('name'),
      ]);
      setProducts(loadedProducts);
      setCategories((categoriesRes.data as Category[]) ?? []);
      setLocations((locationsRes.data as Location[]) ?? []);
    } catch {
      setError('Ocurrió un error al cargar los productos.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!selectedBranchId) return;
    let cancelled = false;
    (async () => {
      const rows: { product_id: string; location_id: string }[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from('product_stock').select('product_id, location_id').eq('branch_id', selectedBranchId).not('location_id', 'is', null).range(from, from + 999);
        if (error) { if (!cancelled) setError('No se pudieron cargar las ubicaciones de la sucursal.'); return; }
        rows.push(...((data ?? []) as { product_id: string; location_id: string }[]));
        if ((data ?? []).length < 1000) break;
      }
      if (!cancelled) setStockLocationByProduct(new Map(rows.map((r) => [r.product_id, r.location_id])));
    })();
    return () => { cancelled = true; };
  }, [selectedBranchId]);

  useEffect(() => {
    if (!inventorySession?.id || inventorySession.status === 'closed' || !timerRunning) return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => {
        const next = prev + 1;
        writeTimerState(inventorySession.id, next);
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [inventorySession?.id, inventorySession?.status, timerRunning]);

  const formatElapsed = (totalSeconds: number): string => {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  };

  const hydrateSessionState = useCallback((session: InventorySession, rows: InventoryCount[], opts?: { resetTimer?: boolean; pauseTimer?: boolean }) => {
    setInventorySession(session);
    setInventoryCounts(rows);
    const dbCounts = Object.fromEntries(
      rows.filter((row) => row.physical != null).map((row) => [row.product_id, String(row.physical)]),
    );
    let mergedCounts = dbCounts;
    let restoredOrder: string[] = [];
    try {
      const rawDraft = window.localStorage.getItem(`inv_draft_${session.id}`);
      if (rawDraft) {
        const parsed = JSON.parse(rawDraft) as { counts?: Record<string, string>; mode?: InventoryMode | null; scanOrder?: string[]; scanInputMethod?: ScanInputMethod | null };
        if (parsed.counts && typeof parsed.counts === 'object') {
          mergedCounts = { ...dbCounts, ...parsed.counts };
        }
        if (parsed.mode) {
          setMode((prev) => prev ?? parsed.mode ?? 'scan');
        }
        if (Array.isArray(parsed.scanOrder)) {
          restoredOrder = parsed.scanOrder;
        }
        if (parsed.scanInputMethod) {
          setScanInputMethod((prev) => prev ?? parsed.scanInputMethod ?? null);
        }
      }
    } catch {
      // ignore storage errors
    }
    const countedFromDb = rows
      .filter((row) => row.physical != null && row.counted_at)
      .sort((a, b) => new Date(b.counted_at!).getTime() - new Date(a.counted_at!).getTime())
      .map((row) => row.product_id);
    const combinedOrder = Array.from(new Set([...restoredOrder, ...countedFromDb, ...Object.keys(mergedCounts).filter((id) => mergedCounts[id]?.trim() !== '')]));
    setScanOrder(combinedOrder);
    setCounts(mergedCounts);
    const savedSec = opts?.resetTimer ? 0 : readTimerState(session.id);
    setElapsedSeconds(savedSec);
    writeTimerState(session.id, savedSec);
    setTimerRunning(opts?.pauseTimer ? false : session.status !== 'closed');
  }, []);

  const restoreFromBackup = useCallback(async () => {
    const branchKey = selectedBranchId || inventorySession?.branch_id || '';
    const snap = readBackup(branchKey) ?? availableBackup;
    if (!snap || !snap.counts) return;
    const entries = Object.entries(snap.counts).filter(([, v]) => v != null && v.trim() !== '');
    if (entries.length === 0) return;

    setCounts((prev) => ({ ...prev, ...snap.counts }));
    if (Array.isArray(snap.scanOrder) && snap.scanOrder.length > 0) {
      setScanOrder((prev) => Array.from(new Set([...snap.scanOrder, ...prev])));
    }
    if (snap.mode) {
      setMode((prev) => prev ?? snap.mode ?? 'scan');
    }
    if (snap.scanInputMethod) {
      setScanInputMethod((prev) => prev ?? snap.scanInputMethod ?? null);
    }

    if (inventorySession?.id && inventorySession.status !== 'closed') {
      setSaving(true);
      setError(null);
      let synced = 0;
      try {
        for (const [productId, rawVal] of entries) {
          const num = Number(rawVal);
          if (!Number.isFinite(num) || num < 0) continue;
          const { error: fnErr } = await supabase.functions.invoke('authorize-inventory', {
            body: { action: 'save_count', sessionId: inventorySession.id, productId, physical: num },
          });
          if (!fnErr) synced += 1;
        }
        await reloadInventoryCounts(inventorySession.id);
        showToast(`Respaldo restaurado (${entries.length} conteos; ${synced} sincronizados)`);
      } catch {
        showToast(`Respaldo cargado localmente (${entries.length} conteos)`);
      } finally {
        setSaving(false);
      }
    } else {
      showToast(`Respaldo cargado localmente (${entries.length} conteos)`);
    }
  }, [selectedBranchId, inventorySession?.id, inventorySession?.branch_id, inventorySession?.status, availableBackup, showToast]);

  useEffect(() => {
    if (!inventorySession?.id) return;
    const snapshot: InventoryBackupSnapshot = {
      savedAt: new Date().toISOString(),
      sessionId: inventorySession.id,
      branchId: selectedBranchId || inventorySession.branch_id,
      mode,
      scanInputMethod,
      scanOrder,
      counts,
    };
    try {
      window.localStorage.setItem(
        `inv_draft_${inventorySession.id}`,
        JSON.stringify({ counts, mode, scanOrder, scanInputMethod }),
      );
    } catch {
      // ignore storage errors
    }
    const targetBranch = selectedBranchId || inventorySession.branch_id;
    if (targetBranch) {
      writeBackup(targetBranch, snapshot);
      if (Object.values(counts).some((v) => v != null && v.trim() !== '')) {
        setAvailableBackup(snapshot);
      }
    }
  }, [inventorySession?.id, inventorySession?.branch_id, selectedBranchId, counts, mode, scanOrder, scanInputMethod]);

  useEffect(() => {
    if (!selectedBranchId || products.length === 0) return;
    let cancelled = false;
    setPendingSessionForResume(null);
    setStaleSessionNotice(null);
    (async () => {
      try {
        const { data: openSession, error: sessError } = await supabase
          .from('inventory_sessions')
          .select('*')
          .eq('branch_id', selectedBranchId)
          .in('status', ['open', 'authorization_requested'])
          .order('started_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (cancelled || sessError || !openSession) return;
        const sess = openSession as InventorySession;
        if (isSessionExpiredForResume(sess)) {
          setPendingSessionForResume(null);
          setStaleSessionNotice('Hay un inventario abierto de hace más de 24 horas. Por seguridad no se permite reanudarlo; se iniciará un inventario nuevo.');
          return;
        }
        setPendingSessionForResume(sess);
      } catch {
        // silent fallback; user can start manually
      }
    })();
    return () => { cancelled = true; };
  }, [selectedBranchId, products.length]);

  const startInventory = useCallback(async () => {
    if (!selectedBranchId) {
      setError('Selecciona una sucursal primero.');
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const { data, error: fnError } = await supabase.functions.invoke('authorize-inventory', { body: { action: 'start', branchId: selectedBranchId } });
      const response = data as FunctionResponse | null;
      if (fnError || !response?.session) {
        setError(response?.error ?? fnError?.message ?? 'No se pudo iniciar la sesión de inventario. Verifica tu conexión e intenta de nuevo.');
      } else {
        setAuthorizationOpen(false);
        hydrateSessionState(response.session, response.counts ?? []);
      }
    } catch {
      setError('Ocurrió un error al iniciar el inventario.');
    } finally {
      setStarting(false);
    }
  }, [selectedBranchId, hydrateSessionState]);

  const restartInventorySession = useCallback(async () => {
    if (!selectedBranchId) return;
    setTimerRunning(false);
    setSaving(true);
    setError(null);
    try {
      if (inventorySession?.id) {
        try {
          window.localStorage.removeItem(`${TIMER_PREFIX}${inventorySession.id}`);
          window.localStorage.removeItem(`inv_draft_${inventorySession.id}`);
        } catch { /* ignore */ }
      }
      if (pendingSessionForResume?.id) {
        try {
          window.localStorage.removeItem(`${TIMER_PREFIX}${pendingSessionForResume.id}`);
          window.localStorage.removeItem(`inv_draft_${pendingSessionForResume.id}`);
        } catch { /* ignore */ }
      }
      clearBackup(selectedBranchId);
      setAvailableBackup(null);
      setPendingSessionForResume(null);
      setCounts({});
      setScanOrder([]);
      setElapsedSeconds(0);
      writeTimerState(inventorySession?.id ?? '', 0);

      await supabase.functions.invoke('authorize-inventory', { body: { action: 'close_all_sessions' } }).catch(() => null);
      const { data, error: fnError } = await supabase.functions.invoke('authorize-inventory', { body: { action: 'start', branchId: selectedBranchId } });
      const response = data as FunctionResponse | null;
      if (fnError || !response?.session) {
        setError(response?.error ?? fnError?.message ?? 'No se pudo reiniciar el inventario.');
        return;
      }
      writeTimerState(response.session.id, 0);
      hydrateSessionState(response.session, response.counts ?? [], { resetTimer: true, pauseTimer: false });
      setElapsedSeconds(0);
      setTimerRunning(true);
      showToast('Inventario reiniciado desde cero (00:00:00)');
    } catch {
      setError('No se pudo reiniciar el inventario.');
    } finally {
      setSaving(false);
    }
  }, [selectedBranchId, inventorySession?.id, pendingSessionForResume?.id, hydrateSessionState, showToast]);

  const exitInventory = useCallback(() => {
    setTimerRunning(false);
    if (inventorySession?.id) {
      writeTimerState(inventorySession.id, elapsedSeconds);
      try { window.localStorage.removeItem(`inv_draft_${inventorySession.id}`); } catch { /* ignore */ }
    }
    setMode(null);
    setScanInputMethod(null);
    setScanOrder([]);
    setInventorySession(null);
    setTimerRunning(false);
    setElapsedSeconds(0);
    setInventoryCounts([]);
    setCounts({});
    setFilterCat('');
    setScope(null);
    setActiveStage(null);
    setCompletedStages([]);
    setCategoryIndex(0);
    setCategoryFinished(false);
    setValidation({ status: 'idle' });
    setSearch('');
    setScannedProduct(null);
    setScanInput('');
    setError(null);
  }, [inventorySession?.id, elapsedSeconds]);

  const selectMode = async (selected: InventoryMode) => {
    setError(null);
    setPendingMode(selected);
    setStartConfirmOpen(true);
    if (selectedBranchId && !pendingSessionForResume) {
      try {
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
        }
      } catch {
        // ignore
      }
    }
  };

  const resumePendingSession = async () => {
    if (!pendingMode || !pendingSessionForResume) return;
    if (isSessionExpiredForResume(pendingSessionForResume)) {
      setPendingSessionForResume(null);
      setStaleSessionNotice('Este inventario ya tiene más de 24 horas y no se puede reanudar. Inicia uno nuevo.');
      setStartConfirmOpen(false);
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const { data: countRows } = await supabase
        .from('inventory_counts')
        .select('*')
        .eq('session_id', pendingSessionForResume.id);
      const rows = (countRows as InventoryCount[]) ?? [];
      setMode(pendingMode);
      if (isScanMode(pendingMode)) {
        setScanInputMethod(null);
        setScanOrder([]);
      }
      setCategoryIndex(0);
      setCategoryFinished(false);
      setScannedProduct(null);
      setScanInput('');
      setStartConfirmOpen(false);
      setHeaderCollapsed(true);
      hydrateSessionState(pendingSessionForResume, rows);
      setTimerRunning(true);
      showToast('Inventario pendiente reanudado desde donde quedó el tiempo');
    } catch {
      setError('No se pudo reanudar el inventario pendiente.');
    } finally {
      setStarting(false);
    }
  };

  const confirmStartInventory = async () => {
    if (!pendingMode) return;
    setStarting(true);
    setError(null);
    try {
      if (pendingSessionForResume?.id) {
        await supabase.functions.invoke('authorize-inventory', { body: { action: 'close_all_sessions' } }).catch(() => null);
        try {
          window.localStorage.removeItem(`${TIMER_PREFIX}${pendingSessionForResume.id}`);
          window.localStorage.removeItem(`inv_draft_${pendingSessionForResume.id}`);
        } catch { /* ignore */ }
        setPendingSessionForResume(null);
      }
      clearBackup(selectedBranchId);
      setAvailableBackup(null);
      setMode(pendingMode);
      if (isScanMode(pendingMode)) {
        setScanInputMethod(null);
        setScanOrder([]);
      }
      setCategoryIndex(0);
      setCategoryFinished(false);
      setCounts({});
      setScannedProduct(null);
      setScanInput('');
      setElapsedSeconds(0);
      setStartConfirmOpen(false);
      setHeaderCollapsed(true);
      await startInventory();
      setElapsedSeconds(0);
      setTimerRunning(true);
    } finally {
      setStarting(false);
    }
  };

  const chooseScanMethod = (method: ScanInputMethod) => {
    setScanInputMethod(method);
    setScannedProduct(null);
    setScanInput('');
    setError(null);
    if (method === 'camera') {
      setScannerOpen(true);
    } else {
      window.setTimeout(() => scanRef.current?.focus(), 60);
    }
  };

  const countMap = useMemo(() => new Map(inventoryCounts.map((row) => [row.product_id, row])), [inventoryCounts]);

  const categoryProducts = useMemo(() => (mode === 'category' && filterCat ? products.filter((product) => product.category_id === filterCat).sort(byProductName) : []), [products, mode, filterCat]);

  const stageDefinitions = useMemo(() => {
    const branchLocations = locations.filter((location) => location.branch_id === selectedBranchId);
    const stages = branchLocations
      .map((location) => ({ id: location.id, name: location.name, products: categoryProducts.filter((product) => stockLocationByProduct.get(product.id) === location.id).sort(byProductName) }))
      .filter((stage) => stage.products.length > 0);
    const unassigned = categoryProducts.filter((product) => !stockLocationByProduct.has(product.id)).sort(byProductName);
    if (unassigned.length > 0) stages.push({ id: UNASSIGNED_STAGE, name: 'Sin ubicación asignada', products: unassigned });
    return stages;
  }, [locations, categoryProducts, stockLocationByProduct, selectedBranchId]);

  const activeLocationId = scope === 'location' && activeStage && activeStage !== UNASSIGNED_STAGE ? activeStage : undefined;

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const scannedListProducts = useMemo(() => {
    if (!isScanMode(mode)) return [];
    const seen = new Set<string>();
    const ordered: Product[] = [];
    for (const id of scanOrder) {
      if (seen.has(id)) continue;
      const val = counts[id];
      const row = countMap.get(id);
      if ((val != null && val.trim() !== '') || row?.physical != null) {
        const prod = productById.get(id);
        if (prod) {
          seen.add(id);
          ordered.push(prod);
        }
      }
    }
    for (const [id, val] of Object.entries(counts)) {
      if (!seen.has(id) && val != null && val.trim() !== '') {
        const prod = productById.get(id);
        if (prod) {
          seen.add(id);
          ordered.push(prod);
        }
      }
    }
    for (const row of inventoryCounts) {
      if (!seen.has(row.product_id) && row.physical != null) {
        const prod = productById.get(row.product_id);
        if (prod) {
          seen.add(row.product_id);
          ordered.push(prod);
        }
      }
    }
    return ordered;
  }, [mode, scanOrder, counts, countMap, inventoryCounts, productById]);

  const filtered = useMemo(() => {
    if (isScanMode(mode)) {
      if (scannedProduct) return [scannedProduct];
      return scannedListProducts;
    }
    if (mode === 'category') {
      const inCategory = products.filter((product) => product.category_id === filterCat);
      if (scope !== 'location') return inCategory.sort(byProductName);
      return inCategory.filter((product) => (stockLocationByProduct.get(product.id) ?? UNASSIGNED_STAGE) === activeStage).sort(byProductName);
    }
    return [];
  }, [products, mode, scannedProduct, scannedListProducts, filterCat, scope, activeStage, stockLocationByProduct]);

  useEffect(() => {
    if (mode !== 'category') return;
    if (filtered.length === 0) {
      setCategoryIndex(0);
      setCategoryFinished(false);
      return;
    }
    setCategoryIndex((prev) => Math.min(Math.max(0, prev), filtered.length - 1));
  }, [mode, filtered.length, filterCat, activeStage]);

  const currentCategoryProduct = mode === 'category' && !categoryFinished && filtered.length > 0
    ? filtered[Math.min(Math.max(0, categoryIndex), filtered.length - 1)] ?? null
    : null;

  const getRow = (productId: string): InventoryCount | undefined => countMap.get(productId);
  const getTheoretical = (productId: string): number => getRow(productId)?.theoretical ?? 0;
  const isCounted = (productId: string): boolean => counts[productId] != null && counts[productId].trim() !== '';
  const getPhysical = (productId: string): number => Number(counts[productId] ?? 0);
  const getDifference = (productId: string): number => getPhysical(productId) - getTheoretical(productId);

  const pendingCount = useMemo(() => filtered.filter((product) => !isCounted(product.id)).length, [filtered, counts]);
  const affectedCount = useMemo(() => inventoryCounts.filter((row) => row.affected_by_operation && filtered.some((product) => product.id === row.product_id)).length, [inventoryCounts, filtered]);
  const affectedProducts = useMemo(() => {
    const affectedIds = new Set(inventoryCounts.filter((row) => row.affected_by_operation).map((row) => row.product_id));
    return products.filter((product) => affectedIds.has(product.id)).sort(byProductName);
  }, [inventoryCounts, products]);
  const matchedCount = useMemo(() => filtered.filter((product) => isCounted(product.id) && getDifference(product.id) === 0).length, [filtered, counts]);
  const mismatchCount = useMemo(() => filtered.filter((product) => isCounted(product.id) && getDifference(product.id) !== 0).length, [filtered, counts]);

  const visibleProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || isScanMode(mode)) return filtered;
    return filtered.filter((product) =>
      product.name.toLowerCase().includes(q) ||
      (product.barcode ?? '').toLowerCase().includes(q) ||
      (product.barcode_2 ?? '').toLowerCase().includes(q) ||
      (product.sku ?? '').toLowerCase().includes(q)
    );
  }, [filtered, search, mode]);

  const listProducts = useMemo(() => visibleProducts.filter((product) => {
    if (countFilter === 'all') return true;
    if (countFilter === 'affected') return Boolean(getRow(product.id)?.affected_by_operation);
    if (countFilter === 'pending') return !isCounted(product.id);
    if (!isCounted(product.id)) return false;
    const difference = getDifference(product.id);
    if (countFilter === 'positive') return difference > 0;
    if (countFilter === 'negative') return difference < 0;
    return difference === 0;
  }), [visibleProducts, countFilter, counts, inventoryCounts]);

  const filteredScannedList = useMemo(() => {
    return scannedListProducts.filter((product) => {
      if (countFilter === 'all') return true;
      if (countFilter === 'affected') return Boolean(getRow(product.id)?.affected_by_operation);
      if (countFilter === 'pending') return !isCounted(product.id);
      if (!isCounted(product.id)) return false;
      const difference = getDifference(product.id);
      if (countFilter === 'positive') return difference > 0;
      if (countFilter === 'negative') return difference < 0;
      return difference === 0;
    });
  }, [scannedListProducts, countFilter, counts, inventoryCounts]);

  useEffect(() => {
    const totalItems = isScanMode(mode) ? filteredScannedList.length : listProducts.length;
    setShowScrollBottom(totalItems >= 4);
  }, [mode, filteredScannedList.length, listProducts.length]);

  const scannedProductIds = useMemo(() => {
    if (!isScanMode(mode)) return null;
    const ids = new Set<string>();
    for (const id of Object.keys(counts)) {
      if (counts[id].trim() !== '') ids.add(id);
    }
    return ids.size > 0 ? Array.from(ids) : null;
  }, [mode, counts]);

  const resetSelection = async () => {
    if (!inventorySession) return;
    const selectionIds = isScanMode(mode) ? scannedProductIds ?? [] : filtered.map((product) => product.id);
    if (selectionIds.length === 0) return;
    const selectionName = isScanMode(mode) ? 'los productos escaneados' : `la selección de ${categories.find((category) => category.id === filterCat)?.name ?? 'esta categoría'}`;
    if (!window.confirm(`¿Abortar ${selectionName}? Solo se borrarán los conteos de estos productos; los demás conteos se conservan.`)) return;
    setSaving(true);
    setError(null);
    try {
      const { data, error: functionError } = await supabase.functions.invoke('authorize-inventory', { body: { action: 'reset_selection', sessionId: inventorySession.id, productIds: selectionIds } });
      const response = data as FunctionResponse | null;
      if (functionError || !response?.success) {
        setError(response?.error ?? functionError?.message ?? 'No se pudo abortar la selección.');
        return;
      }
      const resetIds = new Set(selectionIds);
      setCounts((previous) => {
        const next = { ...previous };
        for (const id of resetIds) delete next[id];
        return next;
      });
      setScanOrder((prev) => prev.filter((id) => !resetIds.has(id)));
      setInventoryCounts((previous) => previous.map((row) => (resetIds.has(row.product_id) ? { ...row, physical: null, difference: null, counted_at: null, affected_by_operation: false, affected_quantity: 0, last_operation_at: null } : row)));
      setCategoryIndex(0);
      setCategoryFinished(false);
      setValidation({ status: 'idle' });
      setScannedProduct(null);
      setScanInput('');
      setCountFilter('all');
      setScope(null);
      setActiveStage(null);
      showToast('Selección abortada. Los demás conteos se conservan.');
    } catch {
      setError('No se pudo abortar la selección. Revisa tu conexión.');
    } finally {
      setSaving(false);
    }
  };

  const savePhysical = async (productId: string, rawValue?: string): Promise<boolean> => {
    const value = (rawValue ?? counts[productId] ?? '').trim();
    if (!inventorySession || value === '') return false;
    const physical = Number(value);
    if (!Number.isFinite(physical) || physical < 0) {
      setError('La existencia física debe ser un número válido.');
      return false;
    }
    try {
      const { data, error: functionError } = await supabase.functions.invoke('authorize-inventory', {
        body: { action: 'save_count', sessionId: inventorySession.id, productId, physical },
      });
      const response = data as FunctionResponse | null;
      if (functionError || response?.error) {
        setError(response?.error ?? 'No se pudo guardar el conteo.');
        return false;
      }
      setScanOrder((prev) => [productId, ...prev.filter((id) => id !== productId)]);
      showToast('Conteo guardado');
      setValidation((previous) => (previous.status === 'ready' ? { status: 'idle' } : previous));
      return true;
    } catch {
      setError('No se pudo guardar el conteo. Revisa tu conexión.');
      return false;
    }
  };

  const handleSingleNext = async () => {
    if (!scannedProduct || saving) return;
    const rawVal = (counts[scannedProduct.id] ?? '').trim();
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
    const currentProd = scannedProduct;
    try {
      await savePhysical(currentProd.id, rawVal);
      setScanOrder((prev) => [currentProd.id, ...prev.filter((id) => id !== currentProd.id)]);
      setInventoryCounts((previous) =>
        previous.map((row) =>
          row.product_id === currentProd.id
            ? { ...row, physical: parsed, difference: parsed - getTheoretical(currentProd.id), counted_at: new Date().toISOString() }
            : row,
        ),
      );
      setScannedProduct(null);
      setScanInput('');
      if (scanInputMethod === 'camera') {
        setScannerOpen(true);
      } else {
        window.setTimeout(() => scanRef.current?.focus(), 60);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCategoryPrevious = () => {
    if (saving || filtered.length === 0) return;
    setError(null);
    if (categoryFinished) {
      setCategoryFinished(false);
      setCategoryIndex(Math.max(0, filtered.length - 1));
      window.setTimeout(() => catQtyInputRef.current?.focus(), 60);
      return;
    }
    if (categoryIndex > 0) {
      setCategoryIndex((prev) => prev - 1);
      window.setTimeout(() => catQtyInputRef.current?.focus(), 60);
    }
  };

  const handleCategoryNext = async () => {
    if (!currentCategoryProduct || saving) return;
    const rawVal = (counts[currentCategoryProduct.id] ?? '').trim();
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
      await savePhysical(prod.id, rawVal);
      setInventoryCounts((previous) =>
        previous.map((row) =>
          row.product_id === prod.id
            ? { ...row, physical: parsed, difference: parsed - getTheoretical(prod.id), affected_by_operation: false, affected_quantity: 0, counted_at: new Date().toISOString() }
            : row,
        ),
      );
      if (categoryIndex + 1 < filtered.length) {
        setCategoryIndex((prev) => prev + 1);
        window.setTimeout(() => catQtyInputRef.current?.focus(), 60);
      } else {
        setCategoryFinished(true);
        showToast('Ya se ha terminado el conteo de esta categoría');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleScan = (codeArg?: string) => {
    const code = (codeArg ?? scanInput).trim().toLowerCase();
    if (!code) return;
    const found = products.find((product) =>
      (product.barcode ?? '').toLowerCase() === code ||
      (product.barcode_2 ?? '').toLowerCase() === code ||
      (product.sku ?? '').toLowerCase() === code
    );
    if (found) {
      setScannedProduct(found);
      setScanOrder((prev) => [found.id, ...prev.filter((id) => id !== found.id)]);
      setCounts((prev) => {
        if (prev[found.id] != null && prev[found.id].trim() !== '') return prev;
        const existingRow = countMap.get(found.id);
        return { ...prev, [found.id]: existingRow?.physical != null ? String(existingRow.physical) : '' };
      });
      setScanInput('');
      setError(null);
      window.setTimeout(() => qtyInputRef.current?.focus(), 80);
    } else {
      setScannedProduct(null);
      setScanInput('');
      setError('Este producto no existe');
      showToast('Este producto no existe');
      if (scanInputMethod === 'camera') {
        setScannerOpen(true);
      } else {
        window.setTimeout(() => scanRef.current?.focus(), 60);
      }
    }
  };

  const recordInventoryNotification = () => {
    const countedRows = inventoryCounts.filter((row) => isCounted(row.product_id));
    const discrepancies = countedRows.filter((row) => getDifference(row.product_id) !== 0);
    const message = `${countedRows.length} productos contados | ${discrepancies.length} discrepancias | Sucursal: ${selectedBranch?.name ?? '—'}`;
    void saveOperationalNotification({
      type: 'inventory_alert',
      title: 'Inventario autorizado y guardado',
      message,
      branchId: selectedBranchId,
      metadata: {
        sessionId: inventorySession?.id ?? null,
        counted: countedRows.length,
        discrepancies: discrepancies.length,
        discrepancyProducts: discrepancies.map((row) => ({ productId: row.product_id, difference: getDifference(row.product_id) })),
      },
    }).then((saved) => {
      if (!saved) showToast('Inventario guardado; no se pudo registrar la notificación.');
    });
  };

  const closeAllOpenSessions = async () => {
    if (!window.confirm('¿Cerrar todos los inventarios abiertos de todas las sucursales? Se borrarán sus conteos en proceso.')) return;
    setSaving(true);
    setError(null);
    try {
      const { data, error: functionError } = await supabase.functions.invoke('authorize-inventory', { body: { action: 'close_all_sessions' } });
      const response = data as (FunctionResponse & { cancelled?: number }) | null;
      if (functionError || !response?.success) {
        setError(response?.error ?? functionError?.message ?? 'No se pudieron cerrar los inventarios abiertos.');
        return;
      }
      exitInventory();
      showToast(`Se cerraron ${response.cancelled ?? 0} inventario(s) abierto(s).`);
    } catch {
      setError('No se pudieron cerrar los inventarios abiertos. Revisa tu conexión.');
    } finally {
      setSaving(false);
    }
  };

  const reloadInventoryCounts = async (sessionId: string) => {
    const { data, error: fnError } = await supabase.functions.invoke('authorize-inventory', { body: { action: 'get', sessionId } });
    const response = data as FunctionResponse | null;
    if (fnError || !response?.session || !Array.isArray(response.counts)) throw new Error(response?.error ?? 'No se pudo actualizar el inventario.');
    const rows = response.counts;
    setInventoryCounts(rows);
    setCounts(Object.fromEntries(rows.filter((row) => row.physical != null).map((row) => [row.product_id, String(row.physical)])));
  };

  const autoCountSelection = async () => {
    if (!inventorySession) return;
    if (!window.confirm(`Se marcarán ${selectionProductIds.length} producto(s) como contados con la existencia actual del sistema. ¿Continuar?`)) return;
    setSaving(true);
    setError(null);
    try {
      const { data, error: fnError } = await supabase.functions.invoke('authorize-inventory', { body: { action: 'auto_count_all', sessionId: inventorySession.id, productIds: selectionProductIds } });
      const response = data as FunctionResponse | null;
      if (fnError || !response?.success) {
        setError(response?.error ?? 'No se pudo contar la selección automáticamente.');
        return;
      }
      await reloadInventoryCounts(inventorySession.id);
      setCategoryFinished(true);
      showToast('Selección contada con la existencia del sistema');
    } catch (caughtError) {
      setError(caughtError instanceof Error && caughtError.message ? caughtError.message : 'No se pudo contar la selección. Revisa tu conexión.');
    } finally {
      setSaving(false);
    }
  };

  const startCloseWithoutValidation = async () => {
    if (!inventorySession) return;
    const countedIds = selectionProductIds.filter((id) => (counts[id] ?? '').trim() !== '');
    if (countedIds.length === 0) {
      setError('No hay productos contados para guardar.');
      return;
    }
    const msg = pendingCount > 0
      ? `Se guardarán los ${countedIds.length} producto(s) contados y se omitirán ${pendingCount} pendiente(s), sin validar afectaciones por venta. Se pedirá el token de autorización.`
      : `Se guardarán los ${countedIds.length} producto(s) contados sin validar afectaciones por venta. Se pedirá el token de autorización.`;
    if (!window.confirm(msg)) return;
    setSaving(true);
    setError(null);
    try {
      const unsavedIds = countedIds.filter((id) => getRow(id)?.physical == null || String(getRow(id)?.physical) !== counts[id].trim());
      for (const id of unsavedIds) {
        if (!(await savePhysical(id, counts[id]))) return;
      }
      setAuthError(null);
      setCloseWithoutValidation(true);
      setAuthorizationOpen(true);
    } finally {
      setSaving(false);
    }
  };

  const requestAuthorization = () => {
    if (!inventorySession) return;
    setAuthError(null);
    setAuthorizationOpen(true);
  };

  const validateSelection = async () => {
    if (!inventorySession) return;
    if (pendingCount > 0) {
      setError(`Faltan ${pendingCount} producto(s) por contar. Completa el conteo antes de validar.`);
      setValidation({ status: 'idle' });
      return;
    }
    setError(null);
    setAuthError(null);
    const checkedIds = isScanMode(mode) ? scannedProductIds ?? [] : filtered.map((product) => product.id);
    setSaving(true);
    try {
      const unsavedIds = checkedIds.filter((id) => getRow(id)?.physical == null && (counts[id] ?? '').trim() !== '');
      for (const id of unsavedIds) {
        if (!(await savePhysical(id, counts[id]))) return;
      }
      const { data, error: functionError } = await supabase.functions.invoke('authorize-inventory', {
        body: { action: 'check_affected', sessionId: inventorySession.id, productIds: checkedIds },
      });
      const response = data as { success?: boolean; affectedProductIds?: string[]; error?: string } | null;
      if (functionError || !response || response.error || !Array.isArray(response.affectedProductIds)) {
        setError(response?.error ?? functionError?.message ?? 'No se pudo verificar las ventas durante el conteo.');
        return;
      }
      const affectedSet = new Set(response.affectedProductIds);
      const checkedSet = new Set(checkedIds);
      setInventoryCounts((previous) => previous.map((row) => (checkedSet.has(row.product_id) ? { ...row, affected_by_operation: affectedSet.has(row.product_id) } : row)));
      if (affectedSet.size > 0) {
        setRecountPrompt(Array.from(affectedSet));
        return;
      }
      setValidation({ status: 'ready', recounted: validation.status === 'recount' });
    } finally {
      setSaving(false);
    }
  };

  const startRecount = (affectedIds: string[]) => {
    const affectedSet = new Set(affectedIds);
    setRecountPrompt(null);
    setCounts((previous) => {
      const next = { ...previous };
      for (const id of affectedSet) delete next[id];
      return next;
    });
    if (mode === 'category') {
      const firstAffectedIdx = filtered.findIndex((p) => affectedSet.has(p.id));
      setCategoryFinished(false);
      setCategoryIndex(firstAffectedIdx >= 0 ? firstAffectedIdx : 0);
    }
    setValidation({ status: 'recount', count: affectedSet.size });
  };

  useEffect(() => {
    if (validation.status === 'recount' && pendingCount === 0 && !saving) void validateSelection();
  }, [validation.status, pendingCount]);

  const selectionProductIds = isScanMode(mode) ? scannedProductIds ?? [] : filtered.map((product) => product.id);

  const authorizationPayload = useMemo(() => {
    if (!inventorySession) return null;
    const countedRows = inventoryCounts.filter((row) => isCounted(row.product_id));
    const discrepancies = countedRows.filter((row) => getDifference(row.product_id) !== 0);
    const summary = `${countedRows.length} productos contados · ${discrepancies.length} discrepancias · ${selectedBranch?.name ?? 'Sucursal'}${closeWithoutValidation ? ` · Cierre sin validar (${pendingCount} omitidos)` : ''}`;
    const items = filtered.map((product) => ({
      productId: product.id,
      name: product.name,
      theoretical: getTheoretical(product.id),
      physical: getPhysical(product.id),
      difference: getDifference(product.id),
    }));
    return {
      operationType: 'inventory' as const,
      branchId: inventorySession.branch_id,
      summary,
      payload: {
        sessionId: inventorySession.id,
        mode,
        categoryId: mode === 'category' ? filterCat : undefined,
        locationId: activeLocationId,
        productIds: selectionProductIds,
        items,
      },
    };
  }, [inventorySession, inventoryCounts, filtered, mode, filterCat, activeLocationId, scannedProductIds, selectedBranch, selectionProductIds, closeWithoutValidation, pendingCount]);

  const applyAuthorized = async (authRequest: { id: string }) => {
    if (!inventorySession) return;
    setSaving(true);
    setAuthError(null);
    try {
      const { data, error: functionError } = await supabase.functions.invoke('authorize-inventory', {
        body: {
          action: 'apply_authorized',
          sessionId: inventorySession.id,
          authorizationId: authRequest.id,
          mode,
          categoryId: mode === 'category' ? filterCat : undefined,
          locationId: activeLocationId,
          productIds: selectionProductIds,
          skipPending: closeWithoutValidation,
        },
      });
      const response = data as (FunctionResponse & { affectedProductIds?: string[] }) | null;
      if (functionError || response?.error) {
        const message = response?.error ?? functionError?.message ?? 'No se pudo aplicar el inventario autorizado.';
        const affectedIds = new Set(response?.affectedProductIds ?? []);
        if (affectedIds.size > 0) {
          setInventoryCounts((previous) => previous.map((row) => (affectedIds.has(row.product_id) ? { ...row, affected_by_operation: true } : row)));
        }
        setAuthError(message);
        throw new Error(message);
      } else {
        setAuthorizationOpen(false);
        setCloseWithoutValidation(false);
        setValidation({ status: 'idle' });
        recordInventoryNotification();
        if (scope === 'location' && activeStage) {
          const nextCompleted = [...completedStages, activeStage];
          setCompletedStages(nextCompleted);
          setInventorySession(null);
          setInventoryCounts([]);
          setCounts({});
          setTimerRunning(false);
          setActiveStage(null);
          setCategoryIndex(0);
          setCategoryFinished(false);
          if (stageDefinitions.every((stage) => nextCompleted.includes(stage.id))) {
            clearBackup(selectedBranchId || inventorySession.branch_id);
          setAvailableBackup(null);
          try { window.localStorage.removeItem(`${TIMER_PREFIX}${inventorySession.id}`); } catch { /* ignore */ }
          showToast(closeWithoutValidation ? 'Inventario actualizado con éxito' : 'Inventario guardado con éxito');
            exitInventory();
          } else {
            showToast('Ubicación guardada. Elige la siguiente ubicación para continuar.');
          }
        } else {
          clearBackup(selectedBranchId || inventorySession.branch_id);
          setAvailableBackup(null);
          try { window.localStorage.removeItem(`${TIMER_PREFIX}${inventorySession.id}`); } catch { /* ignore */ }
          showToast(closeWithoutValidation ? 'Inventario actualizado con éxito' : 'Inventario guardado con éxito');
          exitInventory();
        }
      }
    } catch (caughtError) {
      const message = caughtError instanceof Error && caughtError.message ? caughtError.message : 'No se pudo aplicar el inventario autorizado. Revisa tu conexión e intenta de nuevo.';
      setAuthError(message);
      throw new Error(message);
    } finally {
      setSaving(false);
    }
  };

  const scrollToTop = () => {
    topAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const scrollToBottom = () => {
    if (listContainerRef.current) {
      listContainerRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
  };

  if (mode === 'category' && filterCat && scope === 'location' && !inventorySession) {
    return (
      <LocationStageHub
        categoryName={categories.find((category) => category.id === filterCat)?.name ?? ''}
        stages={stageDefinitions.map((stage) => ({ id: stage.id, name: stage.name, total: stage.products.length, done: completedStages.includes(stage.id) }))}
        starting={starting}
        error={error}
        onStart={(stageId) => { setActiveStage(stageId); setCategoryIndex(0); setCategoryFinished(false); void startInventory(); }}
        onExit={exitInventory}
      />
    );
  }

  if (!mode || !inventorySession) {
    return (
      <div className="device-page p-3 sm:p-6">
        <PageHeader
          title="Ajuste de Inventario"
          subtitle={`${selectedBranch?.name ?? ''} · Selecciona el método de conteo`}
          actions={hasPermission('settings') ? <Button variant="secondary" onClick={() => void closeAllOpenSessions()} disabled={saving}><ShieldAlert size={16} /> Cerrar todos los inventarios abiertos</Button> : undefined}
        />

        {error && <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-700"><AlertTriangle size={18} className="mt-0.5 flex-shrink-0 text-red-600" /><span>{error}</span></div>}
        {starting && <div className="mb-4 flex items-center gap-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-blue-800"><Spinner size={18} /> Preparando el inventario y cargando existencias...</div>}

        <div className="mb-6 max-w-xs">
          <Select value={filterBranch} onChange={(event) => setFilterBranch(event.target.value)}>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </Select>
        </div>

        {staleSessionNotice && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            <AlertTriangle size={18} className="mt-0.5 flex-shrink-0 text-red-600" />
            <span>{staleSessionNotice}</span>
          </div>
        )}

        {availableBackup && Object.keys(availableBackup.counts ?? {}).length > 0 && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <div>
              <div className="font-bold">Respaldo automático encontrado ({Object.keys(availableBackup.counts).length} conteos)</div>
              <div className="text-xs text-amber-800">
                Guardado: {new Date(availableBackup.savedAt).toLocaleString('es-MX')} · Inicia o reanuda una sesión y presiona restaurar para recuperarlos.
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                onClick={() => void restoreFromBackup()}
                disabled={saving}
                className="border-amber-400 bg-white text-amber-900 hover:bg-amber-100"
              >
                <RotateCcw size={15} /> Restaurar respaldo
              </Button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="group flex flex-col items-center rounded-2xl border-2 border-slate-200 bg-white p-8 text-center transition hover:border-blue-400 hover:shadow-lg">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-blue-50 text-blue-600 transition group-hover:bg-blue-100">
              <ScanLine size={32} />
            </div>
            <h3 className="text-lg font-bold text-slate-800">Escaneo</h3>
            <p className="mt-2 text-sm text-slate-500">Escanea o captura el código de barras de cada producto para contarlo individualmente, igual que en la pantalla de venta.</p>
            <Button className="mt-4 w-full" onClick={() => selectMode('scan')} disabled={starting}>Iniciar conteo</Button>
          </div>

          <div className="flex flex-col items-center rounded-2xl border-2 border-slate-200 bg-white p-8 text-center transition hover:border-amber-400 hover:shadow-lg">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-amber-50 text-amber-600">
              <Layers size={32} />
            </div>
            <h3 className="text-lg font-bold text-slate-800">Por Categoría</h3>
            <p className="mt-2 text-sm text-slate-500">Recorre la categoría en orden alfabético producto por producto con botones Anterior y Siguiente.</p>
            <Button className="mt-4 w-full" onClick={() => selectMode('category')} disabled={starting}>
              Iniciar conteo
            </Button>
          </div>

          <div className="group flex flex-col items-center rounded-2xl border-2 border-slate-200 bg-white p-8 text-center transition hover:border-emerald-400 hover:shadow-lg">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 transition group-hover:bg-emerald-100">
              <ScanLine size={32} />
            </div>
            <h3 className="text-lg font-bold text-slate-800">Auditoría</h3>
            <p className="mt-2 text-sm text-slate-500">Escanea o captura el código de barras de cada producto para contarlo individualmente, igual que en la pantalla de venta.</p>
            <Button className="mt-4 w-full" onClick={() => selectMode('audit_scan')} disabled={starting}>Iniciar conteo</Button>
          </div>
        </div>

        <Modal open={startConfirmOpen} onClose={() => setStartConfirmOpen(false)} title="Confirmar inicio de inventario" size="sm">
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              {pendingSessionForResume ? (
                <>
                  <p className="font-bold">Ya existe un inventario pendiente en esta sucursal.</p>
                  <p className="mt-1.5 text-xs text-amber-800">
                    Iniciado: {new Date(pendingSessionForResume.started_at).toLocaleString('es-MX')} · Tiempo guardado: <strong className="font-mono">{formatElapsed(readTimerState(pendingSessionForResume.id))}</strong>.
                  </p>
                  <p className="mt-2">¿Deseas continuar con el inventario pendiente o iniciar uno nuevo?</p>
                </>
              ) : (
                <>
                  <p className="font-semibold">¿Deseas iniciar el inventario en este momento?</p>
                  <p className="mt-2">El cronómetro comenzará al aceptar y se pausará si sales, reanudándose desde donde quedó al continuar.</p>
                </>
              )}
              <p className="mt-2 font-medium">Método: {pendingMode === 'audit_scan' ? 'Auditoría' : pendingMode === 'scan' ? 'Escaneo' : 'Por Categoría'}</p>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => setStartConfirmOpen(false)}>Cancelar</Button>
              {pendingSessionForResume && (
                <>
                  <Button
                    variant="secondary"
                    onClick={() => void resumePendingSession()}
                    disabled={starting}
                    className="border-emerald-400 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                  >
                    Continuar pendiente
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => { setStartConfirmOpen(false); void restartInventorySession(); }}
                    disabled={starting}
                    className="border-red-300 bg-red-50 text-red-800 hover:bg-red-100"
                  >
                    Reiniciar inventario
                  </Button>
                </>
              )}
              {!pendingSessionForResume && (
                <Button onClick={() => void confirmStartInventory()} disabled={starting}>
                  Sí, iniciar inventario
                </Button>
              )}
            </div>
          </div>
        </Modal>
      </div>
    );
  }

  const activeCatName = categories.find((c) => c.id === filterCat)?.name ?? 'Categoría';

  if (mode === 'audit_scan' && inventorySession) {
    return (
      <AuditWorkspace
        session={inventorySession}
        branchId={selectedBranchId}
        branchName={selectedBranch?.name ?? 'Sucursal'}
        products={products}
        locations={locations}
        stockLocationByProduct={stockLocationByProduct}
        inventoryCounts={inventoryCounts}
        counts={counts}
        setCounts={setCounts}
        scanOrder={scanOrder}
        setScanOrder={setScanOrder}
        elapsedFormatted={formatElapsed(elapsedSeconds)}
        saving={saving}
        onSavePhysical={savePhysical}
        onValidate={validateSelection}
        onAuthorize={requestAuthorization}
        onExit={exitInventory}
        onRestart={restartInventorySession}
        onToast={showToast}
      />
    );
  }

  return (
    <div ref={topAnchorRef} className="device-page p-2 sm:p-6 pb-36">
      {/* Barra compacta superior con cronómetro, botón principal y desplegable de opciones */}
      <div className="mb-2 rounded-xl border border-blue-200 bg-blue-50/90 px-2.5 py-2 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2 w-2 flex-shrink-0 animate-pulse rounded-full bg-blue-600" />
            <span className="font-mono text-sm sm:text-base font-bold text-blue-900">{formatElapsed(elapsedSeconds)}</span>
            <span className="truncate text-xs font-medium text-blue-700">
              · {isScanMode(mode)
                ? (scanInputMethod === 'camera' ? 'Cámara' : scanInputMethod === 'reader' ? 'Lector' : (mode === 'audit_scan' ? 'Auditoría' : 'Escaneo'))
                : filterCat ? `${activeCatName} (${filtered.length})` : 'Por categoría'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            {validation.status === 'ready' ? (
              <button
                type="button"
                onClick={requestAuthorization}
                disabled={saving || inventorySession?.status === 'closed'}
                className="flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <ShieldCheck size={14} />
                Autorizar
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void validateSelection()}
                disabled={saving || inventorySession?.status === 'closed' || (mode === 'category' && !filterCat)}
                className="flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <CheckCircle2 size={14} />
                {saving ? 'Validando...' : 'Validar'}
              </button>
            )}

            {hasPermission('settings') && (
              <button
                type="button"
                onClick={() => void startCloseWithoutValidation()}
                disabled={saving || inventorySession?.status === 'closed' || filtered.length === pendingCount || (mode === 'category' && !filterCat)}
                className="flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-amber-600 disabled:opacity-50"
                title="Guardar lo contado sin validar afectaciones por venta"
              >
                <SkipForward size={14} />
                Guardar sin validar
              </button>
            )}

            <button
              type="button"
              onClick={() => setHeaderCollapsed((prev) => !prev)}
              className="flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100"
              title={headerCollapsed ? 'Mostrar opciones de inventario' : 'Ocultar opciones de inventario'}
            >
              <span>{headerCollapsed ? 'Opciones' : 'Ocultar'}</span>
              {headerCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>
          </div>
        </div>

        {!headerCollapsed && (
          <div className="mt-2.5 border-t border-blue-200/80 pt-2.5 space-y-2">
            <div className="text-xs text-slate-600">
              <strong className="text-slate-800">Ajuste de Inventario</strong> · {selectedBranch?.name ?? ''}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button variant="secondary" onClick={exitInventory} className="text-xs px-2.5 py-1.5">
                <RotateCcw size={14} /> Salir y pausar reloj
              </Button>
              <Button
                variant="secondary"
                onClick={() => void restartInventorySession()}
                disabled={saving}
                className="text-xs px-2.5 py-1.5 border-red-300 bg-red-50 text-red-800 hover:bg-red-100"
              >
                <RotateCcw size={14} /> Reiniciar inventario (00:00:00)
              </Button>
              {mode === 'category' && filterCat && (
                <Button
                  variant="secondary"
                  onClick={() => { setFilterCat(''); setScope(null); setActiveStage(null); setCategoryIndex(0); setCategoryFinished(false); }}
                  className="text-xs px-2.5 py-1.5"
                >
                  <Layers size={14} /> Cambiar categoría
                </Button>
              )}
              <Button
                variant="secondary"
                onClick={() => void resetSelection()}
                disabled={saving || (isScanMode(mode) ? !scannedProductIds : filtered.length === 0)}
                className="text-xs px-2.5 py-1.5"
              >
                <XCircle size={14} /> Abortar selección
              </Button>
              {pendingCount > 0 && hasPermission('settings') && (
                <Button
                  variant="secondary"
                  onClick={() => void autoCountSelection()}
                  disabled={saving || inventorySession?.status === 'closed'}
                  className="text-xs px-2.5 py-1.5"
                >
                  <Zap size={14} /> {saving ? 'Contando...' : 'Auto contar todo'}
                </Button>
              )}
              {hasPermission('settings') && (
                <Button
                  variant="secondary"
                  onClick={() => void startCloseWithoutValidation()}
                  disabled={saving || inventorySession?.status === 'closed' || filtered.length === pendingCount || (mode === 'category' && !filterCat)}
                  className="text-xs px-2.5 py-1.5 border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                >
                  <SkipForward size={14} /> Guardar sin validar
                </Button>
              )}
              {availableBackup && Object.keys(availableBackup.counts ?? {}).length > 0 && (
                <Button
                  variant="secondary"
                  onClick={() => void restoreFromBackup()}
                  disabled={saving || inventorySession?.status === 'closed'}
                  className="text-xs px-2.5 py-1.5 border-blue-300 bg-blue-50 text-blue-900 hover:bg-blue-100"
                >
                  <RotateCcw size={14} /> Restaurar respaldo ({Object.keys(availableBackup.counts).length})
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      <Modal open={recountPrompt !== null} onClose={() => setRecountPrompt(null)} title="Productos afectados por venta" size="sm">
        <div className="space-y-4">
          <p className="text-sm text-slate-700">Hay <span className="font-semibold">{recountPrompt?.length ?? 0}</span> producto(s) vendidos durante el conteo. ¿Deseas reiniciar el reconteo de esos productos?</p>
          <p className="text-xs text-slate-500">Te llevará directo a los productos afectados para volver a contarlos. Al terminar, presiona "Validar".</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRecountPrompt(null)}>Más tarde</Button>
            <Button onClick={() => startRecount(recountPrompt ?? [])}>Reiniciar reconteo</Button>
          </div>
        </div>
      </Modal>

      {error && <div className="mb-2.5 flex items-start gap-2 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs sm:text-sm text-red-700"><AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-red-600" /><span>{error}</span></div>}

      {validation.status === 'recount' && (
        <div className="mb-2.5 flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs sm:text-sm text-blue-800"><AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-blue-600" /><span>Hay {validation.count} producto(s) afectados por venta durante el conteo. Vuelve a contar solo esos productos y, al terminar, presiona "Validar".</span></div>
      )}
      {validation.status === 'ready' && (
        <div className="mb-2.5 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs sm:text-sm text-emerald-800"><CheckCircle2 size={16} className="mt-0.5 flex-shrink-0 text-emerald-600" /><span>{validation.recounted ? 'Reconteo terminado con éxito. Ya puedes presionar "Autorizar".' : 'Validación exitosa: todo está contado y sin afectaciones por venta. Ya puedes presionar "Autorizar".'}</span></div>
      )}

      {affectedProducts.length > 0 && (
        <div className="mb-2.5 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs sm:text-sm text-blue-800">
          <div className="mb-1 flex items-center gap-2 font-semibold"><AlertTriangle size={16} className="text-blue-600" />Producto con afectación por venta ({affectedProducts.length})</div>
          <p className="mb-2 text-xs text-blue-700">Estos productos se vendieron durante el conteo. Vuelve a contarlos y, al terminar, presiona "Autorizar" otra vez.</p>
          <ul className="max-h-36 space-y-1 overflow-y-auto">
            {affectedProducts.map((product) => (
              <li key={product.id} className="flex items-center justify-between gap-3">
                <span className="min-w-0 break-words">{product.name}</span>
                <span className="flex-shrink-0 font-mono text-xs text-blue-700">{product.barcode ?? product.sku ?? ''}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {isScanMode(mode) && !scanInputMethod && (
        <Card className="mb-3 p-4">
          <div className="text-sm font-bold text-slate-800">¿Cómo vas a escanear este conteo?</div>
          <p className="mt-1 text-xs text-slate-500">Elige tu forma de escaneo para que el botón <strong>Siguiente</strong> regrese directo a la cámara o al cursor del lector.</p>
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => chooseScanMethod('camera')}
              className="flex items-center justify-center gap-2 rounded-xl border-2 border-blue-200 bg-blue-50/70 px-4 py-3 text-sm font-bold text-blue-800 transition hover:border-blue-500 hover:bg-blue-100"
            >
              <Camera size={18} />
              Usar Cámara
            </button>
            <button
              type="button"
              onClick={() => chooseScanMethod('reader')}
              className="flex items-center justify-center gap-2 rounded-xl border-2 border-emerald-200 bg-emerald-50/70 px-4 py-3 text-sm font-bold text-emerald-800 transition hover:border-emerald-500 hover:bg-emerald-100"
            >
              <Keyboard size={18} />
              Usar Lector
            </button>
          </div>
        </Card>
      )}

      {isScanMode(mode) && scanInputMethod && (
        <div className="sticky top-1 z-20 mb-2.5 space-y-2">
          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-[11px] shadow-xs backdrop-blur-xs">
            <span className="font-semibold text-slate-700">
              Modo: <span className="text-blue-700">{scanInputMethod === 'camera' ? 'Cámara' : 'Lector'}</span>
            </span>
            <button
              type="button"
              onClick={() => { setScanInputMethod(null); setScannedProduct(null); }}
              className="font-semibold text-blue-600 underline"
            >
              Cambiar Cámara / Lector
            </button>
          </div>

          {!scannedProduct && (
            <Card className="p-2 shadow-sm">
              <div className="flex items-center gap-2">
                <input
                  ref={scanRef}
                  type="text"
                  inputMode="numeric"
                  value={scanInput}
                  onChange={(event) => setScanInput(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); handleScan(); } }}
                  placeholder={scanInputMethod === 'camera' ? 'Código detectado o escribe...' : 'Escanear o escribir código...'}
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                  autoFocus={scanInputMethod === 'reader'}
                  disabled={saving || inventorySession?.status === 'closed'}
                />
                {scanInputMethod === 'camera' ? (
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    disabled={saving || inventorySession?.status === 'closed'}
                    className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Camera size={16} />
                    Cámara
                  </button>
                ) : (
                  <Button onClick={() => handleScan()} disabled={saving || inventorySession?.status === 'closed'} className="px-3 py-2 text-xs">
                    Buscar
                  </Button>
                )}
              </div>
            </Card>
          )}

          {scannedProduct && (
            <Card className="border-2 border-blue-400 bg-white p-2.5 shadow-md">
              <div className="flex items-center gap-2.5">
                <ProductThumb product={scannedProduct} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold text-slate-800">{scannedProduct.name}</div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                    <span className="font-mono font-semibold text-blue-700">{scannedProduct.barcode ?? scannedProduct.barcode_2 ?? scannedProduct.sku ?? 'Sin código'}</span>
                    <span>·</span>
                    <span>Teórica: <strong>{getTheoretical(scannedProduct.id)}</strong></span>
                    <span>·</span>
                    <span>
                      Dif:{' '}
                      <strong className={!isCounted(scannedProduct.id) ? 'text-amber-600' : getDifference(scannedProduct.id) < 0 ? 'text-red-600' : getDifference(scannedProduct.id) > 0 ? 'text-emerald-600' : 'text-slate-700'}>
                        {isCounted(scannedProduct.id) ? (getDifference(scannedProduct.id) > 0 ? `+${getDifference(scannedProduct.id)}` : getDifference(scannedProduct.id)) : '—'}
                      </strong>
                    </span>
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
                  onChange={(event) => setCounts({ ...counts, [scannedProduct.id]: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void handleSingleNext();
                    }
                  }}
                  placeholder="Cantidad"
                  disabled={saving || inventorySession?.status === 'closed'}
                  className="h-10 w-28 rounded-lg border-2 border-slate-300 px-2.5 text-center text-base font-bold text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={saving || inventorySession?.status === 'closed'}
                  onClick={() => void handleSingleNext()}
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50"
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
          categories={categories}
          products={products}
          isCounted={isCounted}
          onSelect={(categoryId) => { setFilterCat(categoryId); setSearch(''); setScope(null); setActiveStage(null); setCategoryIndex(0); setCategoryFinished(false); }}
        />
      ) : mode === 'category' && !scope ? (
        <CategoryScopePicker
          categoryName={categories.find((category) => category.id === filterCat)?.name ?? ''}
          total={categoryProducts.length}
          locationNames={stageDefinitions.filter((stage) => stage.id !== UNASSIGNED_STAGE).map((stage) => stage.name)}
          onSelect={(chosen) => { setScope(chosen); setCategoryIndex(0); setCategoryFinished(false); }}
          onBack={() => { setFilterCat(''); setScope(null); setActiveStage(null); setCategoryIndex(0); setCategoryFinished(false); }}
        />
      ) : (
      <>
      {mode === 'category' && (
        <div className="sticky top-1 z-20 mb-2.5 space-y-2">
          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-[11px] shadow-xs backdrop-blur-xs">
            <span className="truncate font-semibold text-slate-700">
              Categoría: <span className="text-amber-700">{activeCatName}</span> · <span className="font-mono">{filtered.length > 0 ? `${Math.min(categoryIndex + 1, filtered.length)}/${filtered.length}` : '0/0'}</span>
            </span>
            <button
              type="button"
              onClick={() => { setFilterCat(''); setScope(null); setActiveStage(null); setCategoryIndex(0); setCategoryFinished(false); }}
              className="flex-shrink-0 font-semibold text-blue-600 underline"
            >
              Cambiar categoría
            </button>
          </div>

          {scope === 'location' && stageDefinitions.length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto pb-0.5">
              {stageDefinitions.map((stage) => {
                const isActive = activeStage === stage.id;
                const stageCounted = completedStages.includes(stage.id)
                  ? stage.products.length
                  : stage.products.filter((p) => isCounted(p.id)).length;
                return (
                  <button
                    key={stage.id}
                    type="button"
                    onClick={() => { setActiveStage(stage.id); setCategoryIndex(0); setCategoryFinished(false); }}
                    className={`flex-shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${isActive ? 'border-amber-600 bg-amber-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-amber-300'}`}
                  >
                    {stage.name} ({stageCounted}/{stage.products.length})
                  </button>
                );
              })}
            </div>
          )}

          {categoryFinished ? (
            <Card className="border-2 border-emerald-400 bg-emerald-50/90 p-3 shadow-md">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 size={24} className="flex-shrink-0 text-emerald-600" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-emerald-900">Ya se ha terminado el conteo de esta categoría</div>
                  <div className="text-xs text-emerald-700">
                    {filtered.filter((p) => isCounted(p.id)).length} de {filtered.length} productos contados. Puedes revisar la lista o presionar Validar / Autorizar.
                  </div>
                </div>
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCategoryPrevious}
                  className="flex h-9 items-center justify-center gap-1 rounded-lg border border-emerald-300 bg-white px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                >
                  <ArrowLeft size={14} />
                  Anterior
                </button>
                <button
                  type="button"
                  onClick={() => { setCategoryFinished(false); setCategoryIndex(0); }}
                  className="flex h-9 flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700"
                >
                  Volver al inicio de la lista
                </button>
              </div>
            </Card>
          ) : currentCategoryProduct ? (
            <Card className="border-2 border-blue-400 bg-white p-2.5 shadow-md">
              <div className="flex items-center gap-2.5">
                <ProductThumb product={currentCategoryProduct} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="flex-shrink-0 rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      #{categoryIndex + 1}
                    </span>
                    <div className="truncate text-sm font-bold text-slate-800">{currentCategoryProduct.name}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                    <span className="font-mono font-semibold text-blue-700">{currentCategoryProduct.barcode ?? currentCategoryProduct.barcode_2 ?? currentCategoryProduct.sku ?? 'Sin código'}</span>
                    <span>·</span>
                    <span>Teórica: <strong>{getTheoretical(currentCategoryProduct.id)}</strong></span>
                    <span>·</span>
                    <span>
                      Dif:{' '}
                      <strong className={!isCounted(currentCategoryProduct.id) ? 'text-amber-600' : getDifference(currentCategoryProduct.id) < 0 ? 'text-red-600' : getDifference(currentCategoryProduct.id) > 0 ? 'text-emerald-600' : 'text-slate-700'}>
                        {isCounted(currentCategoryProduct.id) ? (getDifference(currentCategoryProduct.id) > 0 ? `+${getDifference(currentCategoryProduct.id)}` : getDifference(currentCategoryProduct.id)) : '—'}
                      </strong>
                    </span>
                  </div>
                </div>
              </div>

              <div className="mt-2 flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={saving || categoryIndex === 0 || inventorySession?.status === 'closed'}
                  onClick={handleCategoryPrevious}
                  className="flex h-10 items-center justify-center gap-1 rounded-lg border-2 border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-700 transition hover:border-blue-500 hover:bg-blue-50 disabled:opacity-40"
                >
                  <ArrowLeft size={15} />
                  Anterior
                </button>
                <input
                  ref={catQtyInputRef}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step={currentCategoryProduct.bulk ? '0.001' : '1'}
                  value={counts[currentCategoryProduct.id] ?? ''}
                  onChange={(event) => setCounts({ ...counts, [currentCategoryProduct.id]: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void handleCategoryNext();
                    }
                  }}
                  placeholder="Cantidad"
                  disabled={saving || inventorySession?.status === 'closed'}
                  className="h-10 w-24 rounded-lg border-2 border-slate-300 px-2 text-center text-base font-bold text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={saving || inventorySession?.status === 'closed'}
                  onClick={() => void handleCategoryNext()}
                  className="flex h-10 flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-3 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  <span>{saving ? 'Guardando...' : 'Siguiente'}</span>
                  <ArrowRight size={15} />
                </button>
              </div>
            </Card>
          ) : null}
        </div>
      )}

      {!isScanMode(mode) && (
        <div className="mb-2.5">
          <SearchInput value={search} onChange={setSearch} placeholder="Buscar producto en la categoría..." />
        </div>
      )}

      <div className="mb-2.5 flex flex-wrap gap-1.5">
        <div className="flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 text-xs"><CheckCircle2 size={13} className="text-emerald-600" /><span className="font-semibold text-emerald-700">{matchedCount}</span><span className="text-slate-500">cuadrados</span></div>
        <div className="flex items-center gap-1 rounded-lg bg-red-50 px-2 py-1 text-xs"><XCircle size={13} className="text-red-600" /><span className="font-semibold text-red-700">{mismatchCount}</span><span className="text-slate-500">discrepancias</span></div>
        <div className="flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-1 text-xs"><AlertTriangle size={13} className="text-amber-600" /><span className="font-semibold text-amber-700">{pendingCount}</span><span className="text-slate-500">pendientes</span></div>
        {affectedCount > 0 && <div className="flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-xs"><AlertTriangle size={13} className="text-blue-600" /><span className="font-semibold text-blue-700">{affectedCount}</span><span className="text-slate-500">afectados</span></div>}
      </div>

      {filtered.length > 0 && (
        <div className="mb-2.5 flex gap-1.5 overflow-x-auto pb-1">
          {COUNT_FILTERS.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setCountFilter(option.id)}
              className={`flex-shrink-0 rounded-full border px-2.5 py-1 text-xs font-semibold transition ${countFilter === option.id ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700'}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}

      <div ref={listContainerRef}>
        {isScanMode(mode) && filteredScannedList.length > 0 && (
          <Card className="mb-4 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-bold uppercase tracking-wide text-slate-600">
              <span>Últimos escaneados ({filteredScannedList.length})</span>
              <span className="text-[10px] font-semibold text-blue-600">Más reciente arriba</span>
            </div>
            <div className="max-h-[55vh] overflow-y-auto divide-y divide-slate-100 overscroll-contain">
              {filteredScannedList.map((item, idx) => {
                const filled = isCounted(item.id);
                const diff = getDifference(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setScannedProduct(item);
                      scrollToTop();
                      window.setTimeout(() => qtyInputRef.current?.focus(), 120);
                    }}
                    className={`flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-slate-50 ${idx === 0 ? 'bg-blue-50/40' : ''}`}
                  >
                    <ProductThumb product={item} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {idx === 0 && <span className="flex-shrink-0 rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-bold text-white">ÚLTIMO</span>}
                        <span className="truncate text-xs font-semibold text-slate-800">{item.name}</span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {item.barcode ?? item.barcode_2 ?? item.sku ?? 'Sin código'} · Teórica: {getTheoretical(item.id)}
                      </div>
                    </div>
                    <div className="flex-shrink-0 text-right text-xs">
                      <div className="font-bold text-slate-900">Física: {filled ? counts[item.id] : '—'}</div>
                      <div className={`text-[11px] font-semibold ${!filled ? 'text-amber-600' : diff < 0 ? 'text-red-600' : diff > 0 ? 'text-emerald-600' : 'text-emerald-700'}`}>
                        {filled ? (diff > 0 ? `+${diff}` : diff) : 'Pendiente'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </Card>
        )}

        {mode === 'category' && (
          <Card className="mb-4 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-bold uppercase tracking-wide text-slate-600">
              <span>Lista de categoría · Orden alfabético ({listProducts.length})</span>
              <span className="text-[10px] font-semibold text-amber-700">A → Z</span>
            </div>

            {listProducts.length === 0 ? (
              <EmptyState
                title="Sin productos"
                description="No hay productos para el filtro seleccionado."
                icon={<Filter size={48} />}
              />
            ) : (
              <>
                <div className="device-desktop-only hidden overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Producto</th>
                        <th className="px-4 py-3">Código de barras</th>
                        <th className="px-4 py-3 text-right">Existencia teórica</th>
                        <th className="px-4 py-3 text-right">Existencia física</th>
                        <th className="px-4 py-3 text-right">Diferencia</th>
                        <th className="px-4 py-3 text-center">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {listProducts.map((product) => {
                        const idxInCat = filtered.findIndex((p) => p.id === product.id);
                        const isCurrent = !categoryFinished && idxInCat === categoryIndex;
                        const filled = isCounted(product.id);
                        const difference = getDifference(product.id);
                        return (
                          <tr
                            key={product.id}
                            onClick={() => {
                              if (idxInCat >= 0) {
                                setCategoryFinished(false);
                                setCategoryIndex(idxInCat);
                                scrollToTop();
                              }
                            }}
                            className={`cursor-pointer ${isCurrent ? 'bg-blue-50/70' : difference < 0 ? 'bg-red-50/30' : difference > 0 ? 'bg-emerald-50/30' : ''}`}
                          >
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2.5">
                                <ProductThumb product={product} size="sm" />
                                <div>
                                  <div className="flex items-center gap-1.5">
                                    {isCurrent && <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-bold text-white">ACTUAL</span>}
                                    <span className="font-medium text-slate-800">{product.name}</span>
                                  </div>
                                  <div className="text-xs text-slate-400">{product.sku ?? 'Sin SKU'} · {product.unit}</div>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-600">{product.barcode ?? product.barcode_2 ?? 'Sin código'}</td>
                            <td className="px-4 py-3 text-right font-medium text-slate-700">{getTheoretical(product.id)}</td>
                            <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                              <Input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step={product.bulk ? '0.001' : '1'}
                                className="w-24 text-right"
                                value={counts[product.id] ?? ''}
                                onChange={(event) => setCounts({ ...counts, [product.id]: event.target.value })}
                                onBlur={() => savePhysical(product.id)}
                                placeholder="0"
                                disabled={inventorySession?.status === 'closed'}
                              />
                            </td>
                            <td className={`px-4 py-3 text-right font-semibold ${!filled ? 'text-amber-600' : difference < 0 ? 'text-red-600' : difference > 0 ? 'text-emerald-600' : 'text-slate-600'}`}>
                              {filled ? (difference > 0 ? '+' : '') + difference : 'Pendiente'}
                            </td>
                            <td className="px-4 py-3 text-center text-xs font-medium">
                              {isCurrent ? (
                                <span className="rounded bg-blue-100 px-2 py-0.5 font-bold text-blue-700">Conteo actual</span>
                              ) : filled ? (
                                <span className="rounded bg-emerald-100 px-2 py-0.5 font-bold text-emerald-700">Contado</span>
                              ) : (
                                <span className="rounded bg-amber-100 px-2 py-0.5 font-bold text-amber-700">Pendiente</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="device-mobile-only hidden max-h-[60vh] overflow-y-auto divide-y divide-slate-100 overscroll-contain">
                  {listProducts.map((product) => {
                    const idxInCat = filtered.findIndex((p) => p.id === product.id);
                    const isCurrent = !categoryFinished && idxInCat === categoryIndex;
                    const filled = isCounted(product.id);
                    const difference = getDifference(product.id);

                    return (
                      <article
                        key={product.id}
                        onClick={() => {
                          if (idxInCat >= 0) {
                            setCategoryFinished(false);
                            setCategoryIndex(idxInCat);
                            scrollToTop();
                            window.setTimeout(() => catQtyInputRef.current?.focus(), 100);
                          }
                        }}
                        className={`p-3 cursor-pointer ${isCurrent ? 'bg-blue-50/70' : difference < 0 ? 'bg-red-50/30' : difference > 0 ? 'bg-emerald-50/30' : 'bg-white'}`}
                      >
                        <div className="flex items-start gap-2.5">
                          <ProductThumb product={product} size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  {isCurrent && (
                                    <span className="flex-shrink-0 rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                      ACTUAL
                                    </span>
                                  )}
                                  <div className="break-words text-sm font-semibold leading-5 text-slate-800">{product.name}</div>
                                </div>
                                <div className="mt-0.5 text-xs text-slate-500">{product.department ?? 'Sin departamento'} · {product.sku ?? 'Sin SKU'} · {product.unit}</div>
                                <div className="mt-1 font-mono text-xs text-blue-700">Código: {product.barcode ?? product.barcode_2 ?? 'Sin código'}</div>
                              </div>

                              <div className="flex-shrink-0 text-right">
                                {isCurrent ? (
                                  <span className="inline-block rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-bold text-blue-700">
                                    Conteo actual
                                  </span>
                                ) : filled ? (
                                  <span className="inline-block rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                                    Contado
                                  </span>
                                ) : (
                                  <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-700">
                                    Pendiente
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="mt-2 space-y-2 text-xs" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-between border-t border-slate-100 pt-2">
                            <span className="text-slate-400">Existencia teórica</span>
                            <span className="font-semibold text-slate-700">{getTheoretical(product.id)}</span>
                          </div>
                          <label className="flex items-center justify-between gap-3">
                            <span className="text-slate-400">Existencia física</span>
                            <Input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step={product.bulk ? '0.001' : '1'}
                              className="h-9 w-28 text-right"
                              value={counts[product.id] ?? ''}
                              onChange={(event) => setCounts({ ...counts, [product.id]: event.target.value })}
                              onBlur={() => savePhysical(product.id)}
                              placeholder="0"
                              disabled={saving || inventorySession?.status === 'closed'}
                            />
                          </label>
                          <div className="flex items-center justify-between">
                            <span className="text-slate-400">Diferencia</span>
                            <span className={`font-semibold ${!filled ? 'text-amber-600' : difference < 0 ? 'text-red-600' : difference > 0 ? 'text-emerald-600' : 'text-emerald-700'}`}>
                              {filled ? (difference > 0 ? '+' : '') + difference : 'Pendiente'}
                            </span>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </Card>
        )}
      </div>
      </>
      )}

      {pendingCount > 0 && <div className="mb-6 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800"><AlertTriangle size={18} className="mt-0.5 flex-shrink-0 text-amber-600" /><span>Faltan {pendingCount} producto(s) por contar antes de poder cerrar el inventario.</span></div>}
      {authError && <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-700"><AlertTriangle size={18} className="mt-0.5 flex-shrink-0 text-red-600" /><span>{authError}</span></div>}

      {/* Botones flotantes rápidos para desplazarse arriba/abajo en la lista */}
      {showScrollBottom && (
        <div className="fixed bottom-20 right-3 z-40 flex flex-col gap-2">
          <button
            type="button"
            onClick={scrollToTop}
            aria-label="Ir arriba"
            title="Subir al inicio"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-300 bg-white/95 text-slate-700 shadow-md backdrop-blur-xs transition hover:bg-blue-50 hover:text-blue-700 active:scale-95"
          >
            <ArrowUp size={18} />
          </button>
          <button
            type="button"
            onClick={scrollToBottom}
            aria-label="Ir abajo"
            title="Bajar al final de la lista"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-blue-300 bg-blue-600 text-white shadow-md transition hover:bg-blue-700 active:scale-95"
          >
            <ArrowDown size={18} />
          </button>
        </div>
      )}

      <AuthorizationModal
        open={authorizationOpen}
        onClose={() => { setAuthorizationOpen(false); setCloseWithoutValidation(false); }}
        payload={authorizationPayload}
        onAuthorized={applyAuthorized}
        onRequestCreated={() => setTimerRunning(false)}
      />

      {toast && <div className="fixed bottom-6 right-6 z-50 flex items-center gap-3 rounded-xl bg-emerald-600 px-5 py-3 text-white shadow-lg shadow-emerald-600/20 animate-in fade-in slide-in-from-bottom-2 duration-300"><CheckCircle2 size={20} className="flex-shrink-0" /><span className="font-medium">{toast}</span></div>}

      <BarcodeScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetect={(code) => { setScanInput(code); handleScan(code); }}
        title="Escanear producto"
      />
    </div>
  );
}
