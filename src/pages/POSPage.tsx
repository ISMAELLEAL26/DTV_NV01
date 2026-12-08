import { type ReactNode } from 'react';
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
import { useState, useEffect } from 'react';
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
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!user) { setActiveBoxName(null); setHasOpenTurn(false); return; }
    let cancelled = false;
    const channel = supabase
      .channel('layout-active-turn')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cash_registers', filter: `user_id=eq.${user.id}` }, () => { loadActiveTurn(); })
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
      const hasTurn = !!row;
      setHasOpenTurn(hasTurn);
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
    loadActiveTurn();
    const onTurnChanged = () => loadActiveTurn();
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

  const initials = (profile?.full_name ?? '?')
    .split(' ')
    .map((s) => s[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <div className="flex h-[100dvh] overflow-hidden bg-slate-50">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] transform flex-col bg-white text-slate-700 shadow-xl transition-transform duration-200 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4">
          <img
            src={PROGRAM_LOGO}
            alt="DRISRED Operadora"
            className="h-11 max-w-[70%] object-contain"
          />
          <button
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
            onClick={() => signOut()}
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

      {/* Main */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* FILA 1: BARRA SUPERIOR LIMPIA */}
        <header className="flex h-11 shrink-0 items-center justify-between gap-1.5 border-b border-slate-200 bg-white px-2.5 lg:h-16 lg:px-6">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              onClick={() => setMobileOpen(true)}
              className="flex-shrink-0 rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:p-2"
              aria-label="Abrir menú"
            >
              <Menu size={20} />
            </button>
            <img
              src={PROGRAM_LOGO}
              alt="DRISRED Operadora"
              className="h-6 w-24 flex-shrink-0 object-contain sm:w-28 lg:h-9 lg:w-auto"
            />
            {hasPermission('sales') && (
              activeBoxName ? (
                <span className="hidden items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-bold uppercase tracking-wide text-white shadow-sm md:inline-flex">
                  <Wallet size={14} /> {isMobile ? activeBoxName : `CAJA: ${activeBoxName}`}
                </span>
              ) : (
                <span className="hidden items-center gap-1.5 rounded-md bg-amber-50 px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-amber-700 md:inline-flex">
                  <Wallet size={14} /> Sin caja
                </span>
              )
            )}
          </div>

          <div className="flex flex-shrink-0 items-center gap-1 sm:gap-2">
            <button
              onClick={() => setOpenChat(true)}
              title="Mensajes"
              aria-label="Mensajes"
              className="relative flex-shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-600 transition hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700 sm:p-2"
            >
              <MessageCircle size={16} />
              {unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold text-white">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>
            <button
              onClick={() => {
                setRefreshing(true);
                window.location.reload();
              }}
              title="Actualizar aplicación"
              aria-label="Actualizar aplicación"
              disabled={refreshing}
              className="flex-shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-600 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-wait disabled:opacity-70 sm:p-2"
            >
              <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
            </button>
            {active === 'pos' && (
              <button
                onClick={toggleFullscreen}
                title={isFullscreen ? 'Salir de pantalla completa (Esc)' : 'Mostrar punto de venta en pantalla completa'}
                aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Mostrar punto de venta en pantalla completa'}
                className="flex-shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-600 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 sm:p-2"
              >
                {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
              </button>
            )}
            <div className="flex flex-shrink-0 items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              <button
                onClick={() => setMode('mobile')}
                title="Modo tableta/móvil"
                aria-label="Modo tableta/móvil"
                className={`rounded-md p-1 transition sm:p-1.5 ${
                  mode === 'mobile' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-500 hover:bg-slate-100'
                }`}
              >
                <Smartphone size={15} />
              </button>
              <button
                onClick={() => setMode('desktop')}
                title="Modo PC horizontal"
                aria-label="Modo PC horizontal"
                className={`rounded-md p-1 transition sm:p-1.5 ${
                  mode === 'desktop' || (mode === 'auto' && !isMobile) ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-500 hover:bg-slate-100'
                }`}
              >
                <Monitor size={15} />
              </button>
              <button
                onClick={() => setMode('vertical')}
                title="Modo PC vertical: publicidad abajo"
                aria-label="Modo PC vertical: publicidad abajo"
                className={`hidden rounded-md p-1 transition sm:block sm:p-1.5 ${
                  mode === 'vertical' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-500 hover:bg-slate-100'
                }`}
              >
                <Monitor size={15} className="rotate-90" />
              </button>
            </div>
            <div className="hidden border-l border-slate-200 pl-3 text-right md:block">
              <div className="text-sm font-bold tabular-nums text-slate-700">{now.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</div>
              <div className="text-[10px] capitalize text-slate-400">{now.toLocaleDateString('es-MX', { weekday: 'short', day: '2-digit', month: 'short' })}</div>
            </div>
            <div className="hidden text-right sm:block">
              <div className="text-sm font-medium text-slate-700">{profile?.full_name}</div>
              <div className="text-xs text-slate-400">{profile?.position ?? profile?.role?.name ?? '—'}</div>
            </div>
            <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-700 sm:h-9 sm:w-9 sm:text-sm">
              {initials}
            </div>
            <button
              onClick={() => signOut()}
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
              className="flex-shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600 sm:p-2"
            >
              <LogOut size={16} />
            </button>
          </div>
        </header>

        {/* FILA 2: MICRO-TIRA DE SUCURSAL Y CAJA (MITAD DE ALTO/ANCHO) */}
        <div className="flex h-[18px] shrink-0 items-center justify-between gap-1.5 border-b border-slate-200/80 bg-slate-100 px-2 text-[9px] leading-none">
          <div className="relative flex min-w-0 items-center">
            <button
              type="button"
              onClick={() => canSwitchBranch && !hasOpenTurn && setBranchOpen((o) => !o)}
              disabled={!canSwitchBranch || hasOpenTurn}
              title={hasOpenTurn ? 'Cierra tu turno (corte de caja) para cambiar de sucursal' : currentBranch?.name}
              className="inline-flex max-w-[165px] sm:max-w-[260px] items-center gap-0.5 rounded bg-white/90 px-1 py-[1px] text-[9px] leading-none text-slate-700 transition disabled:cursor-not-allowed disabled:opacity-85 hover:bg-white"
            >
              <Store size={9} className="flex-shrink-0 text-emerald-600" />
              <span className="truncate font-semibold text-slate-700">
                {currentBranch?.name ?? 'Sucursal'}
              </span>
              {canSwitchBranch && !hasOpenTurn && (
                <ChevronDown size={9} className="flex-shrink-0 text-slate-400" />
              )}
            </button>

            {canSwitchBranch && !hasOpenTurn && branchOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setBranchOpen(false)} />
                <div className="absolute left-0 top-full z-20 mt-1 w-60 max-w-[85vw] rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                  {branches.map((b) => (
                    <button
                      key={b.id}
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
              className={`flex-shrink-0 rounded px-1 py-[1px] text-[8px] font-bold uppercase tracking-tight leading-none ${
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
            <button onClick={() => setFullscreenError(null)} className="font-semibold hover:underline">Cerrar</button>
          </div>
        )}

        <main className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-y-contain">{children}</main>
      </div>
    </div>
  );
}
