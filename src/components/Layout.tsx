import { type ReactNode, useState, useEffect } from 'react';
import { useAuth } from '@/lib/auth';
import { useChat } from '@/lib/chat';
import { useDeviceMode } from '@/lib/deviceMode';
import {
  ShoppingCart, Package, Users, UserCog, Clock, BarChart3, TrendingUp,
  Wallet, ClipboardList, Settings, LogOut, Store, ChevronDown,
  ClipboardCheck, Smartphone, Monitor, Menu, Maximize, Minimize,
  ShieldCheck, History, Truck, Calculator, RefreshCw, Boxes, Image as ImageIcon,
  MessageCircle, Tags,
} from 'lucide-react';
import { PROGRAM_LOGO } from '@/lib/branding';
import { supabase } from '@/lib/supabase';

export type ModuleKey =
  | 'pos' | 'products' | 'customers' | 'users' | 'attendance'
  | 'reports' | 'advanced-stats' | 'cash' | 'purchases' | 'supplier-orders' | 'payroll'
  | 'queries' | 'settings' | 'advertising' | 'authorizations' | 'inventory-history' | 'suppliers' | 'inventory-transfers' | 'labels';

interface NavItem {
  key: ModuleKey;
  label: string;
  icon: ReactNode;
  permission: string;
}

const navItems: NavItem[] = [
  { key: 'pos', label: 'Punto de Venta', icon: <ShoppingCart size={18} />, permission: 'sales' },
  { key: 'products', label: 'Productos', icon: <Package size={18} />, permission: 'products' },
  { key: 'labels', label: 'Etiquetas', icon: <Tags size={18} />, permission: 'products' },
  { key: 'customers', label: 'Clientes', icon: <Users size={18} />, permission: 'customers' },
  { key: 'purchases', label: 'Compras', icon: <ClipboardList size={18} />, permission: 'purchases' },
  { key: 'supplier-orders', label: 'Pedidos a Proveedor', icon: <ClipboardCheck size={18} />, permission: 'purchases' },
  { key: 'suppliers', label: 'Proveedores', icon: <Truck size={18} />, permission: 'purchases' },
  { key: 'inventory-transfers', label: 'Inventario y Traspasos', icon: <Boxes size={18} />, permission: 'products' },
  { key: 'cash', label: 'Arqueo de Cajas', icon: <Wallet size={18} />, permission: 'cash_balance' },
  { key: 'attendance', label: 'Asistencia', icon: <Clock size={18} />, permission: 'attendance' },
  { key: 'payroll', label: 'Nómina', icon: <Calculator size={18} />, permission: 'settings' },
  { key: 'users', label: 'Usuarios y Roles', icon: <UserCog size={18} />, permission: 'settings' },
  { key: 'reports', label: 'Reportes', icon: <BarChart3 size={18} />, permission: 'reports' },
  { key: 'advanced-stats', label: 'Estadísticas Avanzadas', icon: <TrendingUp size={18} />, permission: 'queries' },
  { key: 'queries', label: 'Consultas', icon: <Store size={18} />, permission: 'queries' },
  { key: 'authorizations', label: 'Centro de Autorizaciones', icon: <ShieldCheck size={18} />, permission: 'settings' },
  { key: 'inventory-history', label: 'Historial de Inventarios', icon: <History size={18} />, permission: 'reports' },
  { key: 'advertising', label: 'Publicidad', icon: <ImageIcon size={18} />, permission: 'settings' },
  { key: 'settings', label: 'Configuración', icon: <Settings size={18} />, permission: 'settings' },
];

interface LayoutProps {
  active: ModuleKey;
  onNavigate: (k: ModuleKey) => void;
  children: ReactNode;
}

export default function Layout({ active, onNavigate, children }: LayoutProps) {
  const { user, profile, branches, currentBranch, setCurrentBranchId, signOut, hasPermission, canSwitchBranch } = useAuth();
  const { unreadCount, setOpenChat } = useChat();
  const { mode, isMobile, setMode } = useDeviceMode();
  const [branchOpen, setBranchOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [activeBoxName, setActiveBoxName] = useState<string | null>(null);
  const [hasOpenTurn, setHasOpenTurn] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [avatarLoadError, setAvatarLoadError] = useState(false);
  const [now, setNow] = useState(() => new Date());

  const profileRecord = (profile ?? {}) as Record<string, unknown>;
  const userRecord = (user?.user_metadata ?? {}) as Record<string, unknown>;
  const rawAvatarUrl =
    profileRecord.avatar_url ??
    profileRecord.photo_url ??
    profileRecord.image_url ??
    profileRecord.picture ??
    userRecord.avatar_url ??
    userRecord.photo_url ??
    userRecord.picture ??
    null;
  const avatarUrl = typeof rawAvatarUrl === 'string' && rawAvatarUrl.trim().length > 0 ? rawAvatarUrl.trim() : null;

  useEffect(() => {
    setAvatarLoadError(false);
  }, [avatarUrl]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!user) { setActiveBoxName(null); setHasOpenTurn(false); return; }
    let cancelled = false;
    const channel = supabase
      .channel('layout-active-turn')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cash_registers', filter: `user_id=eq.${user.id}` }, () => { void loadActiveTurn(); })
      .subscribe();
    async function loadActiveTurn() {
      const { data } = await supabase
        .from('cash_registers')
        .select('id, status, cash_box_id')
        .eq('user_id', user!.id)
        .eq('status', 'abierta')
        .order('opened_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (cancelled) return;
      const row = data as { id: string; status: string; cash_box_id: string | null } | null;
      setHasOpenTurn(Boolean(row));
      if (row?.cash_box_id) {
        const { data: box } = await supabase
          .from('cash_boxes')
          .select('name')
          .eq('id', row.cash_box_id)
          .maybeSingle();
        if (!cancelled) setActiveBoxName((box as { name: string } | null)?.name ?? null);
      } else {
        setActiveBoxName(null);
      }
    }
    void loadActiveTurn();
    const onTurnChanged = () => { void loadActiveTurn(); };
    window.addEventListener('cash-turn-changed', onTurnChanged);
    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
      window.removeEventListener('cash-turn-changed', onTurnChanged);
    };
  }, [user]);

  useEffect(() => {
    const handleFullscreenChange = () => setIsFullscreen(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const toggleFullscreen = async () => {
    setFullscreenError(null);
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      setFullscreenError('El navegador bloqueó la pantalla completa. Usa el menú del navegador para activarla.');
    }
  };

  const fullName = typeof profile?.full_name === 'string' && profile.full_name.trim()
    ? profile.full_name.trim()
    : '?';
  const initials = fullName
    .split(/\s+/)
    .map((s) => s[0] ?? '')
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <div className="flex h-[100dvh] overflow-hidden bg-slate-50">
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] transform flex-col bg-white text-slate-700 shadow-xl transition-transform duration-200 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4">
          <img src={PROGRAM_LOGO} alt="DRISRED Operadora" className="h-11 max-w-[70%] object-contain" />
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Cerrar menú"
          >
            <ChevronDown size={20} className="rotate-90" />
          </button>
        </div>
        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-3">
          {navItems.filter((item) => hasPermission(item.permission)).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => { onNavigate(item.key); setMobileOpen(false); }}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-3 text-sm font-medium transition ${
                active === item.key
                  ? 'bg-blue-50 text-[#0b347d] shadow-sm'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-[#0b347d]'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="border-t border-slate-200 p-3">
          <div className="mb-2 px-3 text-center text-[10px] font-semibold uppercase tracking-wide text-slate-400">Versión: VERSION-LEAL-2601</div>
          <button
            type="button"
            onClick={() => void signOut()}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-sm font-medium text-slate-600 hover:bg-slate-50 hover:text-[#0b347d] transition"
          >
            <LogOut size={18} />
            <span>Cerrar sesión</span>
          </button>
        </div>
      </aside>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/40 backdrop-blur-[2px]"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-9 w-full shrink-0 items-center justify-between gap-1 border-b border-slate-200 bg-white px-1.5 lg:h-12 lg:px-4">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="flex-shrink-0 rounded p-1 text-slate-600 hover:bg-slate-100 lg:p-1.5"
              aria-label="Abrir menú"
            >
              <Menu size={16} />
            </button>
            <img src={PROGRAM_LOGO} alt="DRISRED Operadora" className="h-5 w-16 flex-shrink-0 object-contain sm:w-20 lg:h-7 lg:w-auto" />
            {hasPermission('sales') && (
              activeBoxName ? (
                <span className="hidden items-center gap-1 rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-tight text-white md:inline-flex">
                  <Wallet size={11} /> {isMobile ? activeBoxName : `CAJA: ${activeBoxName}`}
                </span>
              ) : (
                <span className="hidden items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-tight text-amber-700 md:inline-flex">
                  <Wallet size={11} /> Sin caja
                </span>
              )
            )}
          </div>

          <div className="flex flex-shrink-0 items-center gap-0.5 sm:gap-1">
            <button
              type="button"
              onClick={() => setOpenChat(true)}
              title="Mensajes"
              aria-label="Mensajes"
              className="relative flex-shrink-0 rounded border border-slate-200/80 bg-slate-50 p-1 text-slate-600 transition hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700"
            >
              <MessageCircle size={13} />
              {unreadCount > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-3 min-w-3 items-center justify-center rounded-full bg-emerald-500 px-0.5 text-[8px] font-bold text-white">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setRefreshing(true);
                window.location.reload();
              }}
              title="Actualizar aplicación"
              aria-label="Actualizar aplicación"
              disabled={refreshing}
              className="flex-shrink-0 rounded border border-slate-200/80 bg-slate-50 p-1 text-slate-600 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-wait disabled:opacity-70"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
            </button>
            {active === 'pos' && (
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                title={isFullscreen ? 'Salir de pantalla completa (Esc)' : 'Mostrar punto de venta en pantalla completa'}
                aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Mostrar punto de venta en pantalla completa'}
                className="flex-shrink-0 rounded border border-slate-200/80 bg-slate-50 p-1 text-slate-600 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
              >
                {isFullscreen ? <Minimize size={13} /> : <Maximize size={13} />}
              </button>
            )}
            <div className="flex flex-shrink-0 items-center rounded border border-slate-200/80 bg-slate-50 p-[1px]">
              <button
                type="button"
                onClick={() => setMode('mobile')}
                title="Modo tableta/móvil"
                aria-label="Modo tableta/móvil"
                className={`rounded-[3px] p-0.5 transition ${
                  mode === 'mobile' ? 'bg-blue-600 text-white' : 'text-slate-500 hover:bg-slate-100'
                }`}
              >
                <Smartphone size={12} />
              </button>
              <button
                type="button"
                onClick={() => setMode('desktop')}
                title="Modo PC horizontal"
                aria-label="Modo PC horizontal"
                className={`rounded-[3px] p-0.5 transition ${
                  mode === 'desktop' || (mode === 'auto' && !isMobile) ? 'bg-blue-600 text-white' : 'text-slate-500 hover:bg-slate-100'
                }`}
              >
                <Monitor size={12} />
              </button>
              <button
                type="button"
                onClick={() => setMode('vertical')}
                title="Modo PC vertical: publicidad abajo"
                aria-label="Modo PC vertical: publicidad abajo"
                className={`hidden rounded-[3px] p-0.5 transition sm:block ${
                  mode === 'vertical' ? 'bg-blue-600 text-white' : 'text-slate-500 hover:bg-slate-100'
                }`}
              >
                <Monitor size={12} className="rotate-90" />
              </button>
            </div>
            <div className="hidden border-l border-slate-200 pl-2 text-right md:block">
              <div className="text-xs font-bold tabular-nums leading-tight text-slate-700">{now.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</div>
              <div className="text-[9px] capitalize leading-tight text-slate-400">{now.toLocaleDateString('es-MX', { weekday: 'short', day: '2-digit', month: 'short' })}</div>
            </div>
            <div className="hidden text-right sm:block">
              <div className="text-xs font-medium leading-tight text-slate-700">{profile?.full_name}</div>
              <div className="text-[10px] leading-tight text-slate-400">{profile?.position ?? profile?.role?.name ?? '—'}</div>
            </div>
            <div className="flex h-6 w-6 flex-shrink-0 items-center justify-center overflow-hidden rounded-full bg-emerald-100 text-[10px] font-semibold text-emerald-700 sm:h-7 sm:w-7 sm:text-xs">
              {avatarUrl && !avatarLoadError ? (
                <img
                  src={avatarUrl}
                  alt={fullName}
                  onError={() => setAvatarLoadError(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                initials
              )}
            </div>
            <button
              type="button"
              onClick={() => void signOut()}
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
              className="flex-shrink-0 rounded border border-slate-200/80 bg-slate-50 p-1 text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600"
            >
              <LogOut size={13} />
            </button>
          </div>
        </header>

        <div className="flex h-3.5 shrink-0 items-center justify-between gap-1 px-2 text-[8px] leading-none">
          <div className="relative flex min-w-0 items-center">
            <button
              type="button"
              onClick={() => canSwitchBranch && !hasOpenTurn && setBranchOpen((o) => !o)}
              disabled={!canSwitchBranch || hasOpenTurn}
              title={hasOpenTurn ? 'Cierra tu turno (corte de caja) para cambiar de sucursal' : currentBranch?.name}
              className="inline-flex h-3 min-w-0 max-w-full items-center gap-0.5 bg-transparent p-0 text-[8px] font-bold uppercase tracking-tight leading-none text-slate-700 transition disabled:cursor-not-allowed disabled:opacity-90"
            >
              <Store size={8} className="flex-shrink-0 text-emerald-600" />
              <span className="truncate leading-none">{currentBranch?.name ?? 'Sucursal'}</span>
              {canSwitchBranch && !hasOpenTurn && <ChevronDown size={8} className="flex-shrink-0 text-slate-400" />}
            </button>

            {canSwitchBranch && !hasOpenTurn && branchOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setBranchOpen(false)} />
                <div className="absolute left-0 top-full z-20 mt-0.5 w-60 max-w-[85vw] rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                  {branches.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => { setCurrentBranchId(b.id); setBranchOpen(false); }}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] transition ${
                        b.id === currentBranch?.id
                          ? 'bg-emerald-50 font-semibold text-emerald-700'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Store size={12} className="flex-shrink-0" />
                      <span className="truncate">{b.name}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          {hasPermission('sales') && (
            <span
              className={`inline-flex h-3 flex-shrink-0 items-center rounded-[2px] px-1 text-[7.5px] font-bold uppercase tracking-tight leading-none ${
                activeBoxName
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {activeBoxName ? activeBoxName : 'Sin caja'}
            </span>
          )}
        </div>

        {fullscreenError && active === 'pos' && (
          <div className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
            <span>{fullscreenError}</span>
            <button type="button" onClick={() => setFullscreenError(null)} className="font-semibold hover:underline">Cerrar</button>
          </div>
        )}

        <main className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-y-contain">{children}</main>
      </div>
    </div>
  );
}
