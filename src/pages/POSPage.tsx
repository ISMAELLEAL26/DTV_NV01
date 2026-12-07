import React, { useState } from 'react';
import {
  Menu,
  ScanLine,
  LogOut,
  UserPlus,
  ShoppingCart,
  MessageSquare,
  Store,
  Smartphone,
  Monitor,
  Tablet,
  Plus,
  SmartphoneNfc,
  ChevronDown,
  ChevronUp,
  X,
} from 'lucide-react';

interface CartItem {
  id: string;
  name: string;
  price: number;
  qty: number;
}

interface POSHeaderAndMobileLayoutProps {
  storeName?: string;
  userInitials?: string;
  shiftId?: string;
  saleTimer?: string;
  selectedClient?: string;
  cart?: CartItem[];
  discount?: number;
  onOpenSidebar?: () => void;
  onOpenChecker?: () => void;
  onLogout?: () => void;
  onSelectClient?: () => void;
  onScanBarcode?: () => void;
  onCheckout?: (total: number) => void;
  onNewSale?: () => void;
  onOpenTopups?: () => void;
}

export default function POSMobileClean({
  storeName = '30-TIENDA',
  userInitials = 'IL',
  shiftId = 'T-20261205-1',
  saleTimer = '00:20',
  selectedClient = 'Público en General',
  cart = [],
  discount = 0,
  onOpenSidebar,
  onOpenChecker,
  onLogout,
  onSelectClient,
  onScanBarcode,
  onCheckout,
  onNewSale,
  onOpenTopups,
}: POSHeaderAndMobileLayoutProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'mobile' | 'desktop' | 'tablet'>('mobile');
  const [showBreakdown, setShowBreakdown] = useState(false);

  const subtotal = cart.reduce((acc, item) => acc + item.price * item.qty, 0);
  const total = Math.max(0, subtotal - discount);

  const formatMoney = (amount: number) =>
    `$${amount.toLocaleString('es-MX', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  return (
    <div className="flex flex-col h-[100dvh] bg-slate-50 text-slate-800 overflow-hidden">
      {/* =========================================================
          1. BARRA SUPERIOR (HEADER) LIMPIA EN MÓVIL
         ========================================================= */}
      <header className="relative z-30 flex items-center justify-between px-2.5 py-2 bg-white border-b border-slate-200 shadow-xs shrink-0">
        {/* Izquierda: Hamburguesa + Logo */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onOpenSidebar}
            className="p-1.5 text-slate-600 hover:bg-slate-100 rounded-lg active:scale-95 transition"
            aria-label="Abrir navegación"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-1.5 truncate">
            {/* Sustituye este bloque por tu <img src="/logo-bienestar.png" ... /> */}
            <div className="flex flex-col leading-none">
              <span className="text-[9px] font-bold text-amber-700 tracking-tight">
                Tienda
              </span>
              <span className="text-sm font-extrabold text-rose-900 tracking-tight">
                Bienestar
              </span>
              <span className="text-[7px] font-bold text-sky-700 tracking-widest uppercase">
                DRISRED
              </span>
            </div>
          </div>
        </div>

        {/* Centro-Derecha en Escritorio (Oculto en celular para evitar encimamientos) */}
        <div className="hidden md:flex items-center gap-2">
          <button
            type="button"
            className="p-2 text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50"
            title="Mensajes / Soporte"
          >
            <MessageSquare className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-slate-700 border border-slate-200 rounded-lg">
            <Store className="w-3.5 h-3.5 text-slate-500" />
            <span>{storeName}</span>
          </div>
          <div className="flex items-center border border-slate-200 rounded-lg p-0.5 bg-slate-50">
            <button
              type="button"
              onClick={() => setViewMode('mobile')}
              className={`p-1.5 rounded-md ${
                viewMode === 'mobile' ? 'bg-blue-600 text-white' : 'text-slate-500'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('desktop')}
              className={`p-1.5 rounded-md ${
                viewMode === 'desktop' ? 'bg-blue-600 text-white' : 'text-slate-500'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('tablet')}
              className={`p-1.5 rounded-md ${
                viewMode === 'tablet' ? 'bg-blue-600 text-white' : 'text-slate-500'
              }`}
            >
              <Tablet className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Derecha: Checador, Menú, Avatar IL y Salir (Visibles en Celular) */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenChecker}
            className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-xs active:scale-95 transition"
          >
            <ScanLine className="w-3.5 h-3.5" />
            <span>Checador</span>
          </button>

          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition active:scale-95 ${
              menuOpen
                ? 'bg-slate-800 text-white border-slate-800'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            Menú
          </button>

          <div className="w-7 h-7 rounded-full bg-emerald-100 text-emerald-700 font-bold text-xs flex items-center justify-center shrink-0">
            {userInitials}
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-slate-100 border border-slate-200 rounded-lg active:scale-95 transition"
            aria-label="Cerrar sesión"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>

        {/* =========================================================
            2. DESPLEGABLE DEL BOTÓN "MENÚ" (CON CONTROLES MOVIDOS)
           ========================================================= */}
        {menuOpen && (
          <div className="absolute right-2.5 top-12 w-72 bg-white border border-slate-200 rounded-xl shadow-xl p-3 z-50 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Opciones de Caja y Vista
              </span>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Info de Turno y Venta (Movidos aquí desde la barra eliminada) */}
            <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2 rounded-lg border border-slate-100 text-xs">
              <div>
                <span className="block text-[10px] text-slate-400 font-medium">Turno activo</span>
                <span className="font-bold text-slate-700">{shiftId}</span>
              </div>
              <div>
                <span className="block text-[10px] text-slate-400 font-medium">Tiempo venta</span>
                <span className="font-bold text-emerald-600">{saleTimer}</span>
              </div>
            </div>

            {/* Acciones rápidas: Nueva Venta y Recargas */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  onNewSale?.();
                  setMenuOpen(false);
                }}
                className="flex items-center justify-center gap-1.5 py-2 px-2.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nueva venta</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onOpenTopups?.();
                  setMenuOpen(false);
                }}
                className="flex items-center justify-center gap-1.5 py-2 px-2.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                <SmartphoneNfc className="w-3.5 h-3.5 text-blue-600" />
                <span>Recargas</span>
              </button>
            </div>

            {/* Tienda / Sucursal y Chat (Movidos desde el header) */}
            <div className="space-y-1.5 pt-1 border-t border-slate-100">
              <button
                type="button"
                className="w-full flex items-center justify-between px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-lg border border-slate-200"
              >
                <span className="flex items-center gap-2">
                  <Store className="w-4 h-4 text-blue-600" />
                  <span>Sucursal: {storeName}</span>
                </span>
                <span className="text-[10px] text-blue-600 font-semibold">Cambiar</span>
              </button>

              <button
                type="button"
                className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-lg border border-slate-200"
              >
                <MessageSquare className="w-4 h-4 text-slate-500" />
                <span>Mensajes / Notas de turno</span>
              </button>
            </div>

            {/* Selector de Vista (Celular / Escritorio / Tablet) */}
            <div className="pt-1 border-t border-slate-100">
              <span className="block text-[10px] font-semibold text-slate-400 uppercase mb-1.5">
                Modo de pantalla
              </span>
              <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setViewMode('mobile')}
                  className={`flex items-center justify-center gap-1 py-1.5 text-[11px] font-semibold rounded-md transition ${
                    viewMode === 'mobile'
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 hover:bg-white/60'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Celular</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('desktop')}
                  className={`flex items-center justify-center gap-1 py-1.5 text-[11px] font-semibold rounded-md transition ${
                    viewMode === 'desktop'
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 hover:bg-white/60'
                  }`}
                >
                  <Monitor className="w-3.5 h-3.5" />
                  <span>PC</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('tablet')}
                  className={`flex items-center justify-center gap-1 py-1.5 text-[11px] font-semibold rounded-md transition ${
                    viewMode === 'tablet'
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 hover:bg-white/60'
                  }`}
                >
                  <Tablet className="w-3.5 h-3.5" />
                  <span>Tablet</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* =========================================================
          BARRA DE TURNO / NUEVA VENTA (SOLO ESCRITORIO - OCULTA EN CELULAR)
         ========================================================= */}
      <div className="hidden md:flex items-center justify-between px-4 py-2 bg-white border-b border-slate-200">
        <div className="flex items-center gap-3 text-xs">
          <span className="px-2.5 py-1 bg-slate-100 rounded-md font-semibold">
            Turno: {shiftId}
          </span>
          <span className="px-2.5 py-1 bg-emerald-50 text-emerald-700 rounded-md font-semibold">
            Venta {saleTimer}
          </span>
          <button
            type="button"
            onClick={onNewSale}
            className="flex items-center gap-1 px-3 py-1 bg-emerald-600 text-white font-semibold rounded-md"
          >
            <Plus className="w-3.5 h-3.5" />
            Nueva venta
          </button>
        </div>
      </div>

      {/* =========================================================
          3. ZONA SUPERIOR COMPACTA: CLIENTE (MÍNIMO) + ESCÁNER
         ========================================================= */}
      <div className="px-2.5 pt-2 pb-1.5 bg-white border-b border-slate-200 space-y-1.5 shrink-0">
        {/* Botón Seleccionar Cliente lo más pequeño y delgado posible */}
        <button
          type="button"
          onClick={onSelectClient}
          className="w-full flex items-center justify-between px-2.5 py-1 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md text-left transition active:scale-[0.99]"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <UserPlus className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="text-[10px] font-semibold text-slate-400 uppercase shrink-0">
              Cliente:
            </span>
            <span className="text-xs font-bold text-slate-700 truncate">
              {selectedClient}
            </span>
          </div>
          <span className="text-[10px] font-semibold text-blue-600 shrink-0 ml-2">
            Cambiar
          </span>
        </button>

        {/* Barra de escaneo / búsqueda de productos */}
        <div className="flex items-center gap-1.5 p-1 bg-white border-2 border-blue-500 rounded-lg shadow-2xs">
          <ScanLine className="w-4 h-4 text-blue-600 ml-1.5 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Escanea un código o busca un producto..."
            className="w-full text-xs sm:text-sm bg-transparent outline-none text-slate-800 placeholder:text-slate-400 py-1"
          />
          <button
            type="button"
            onClick={onScanBarcode}
            className="p-2 bg-blue-600 hover:bg-blue-700 text-white rounded-md shrink-0 active:scale-95 transition"
            aria-label="Escanear con cámara"
          >
            <ScanLine className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* =========================================================
          4. ÁREA PRINCIPAL DEL CARRITO (MAXIMIZADA)
         ========================================================= */}
      <main className="flex-1 overflow-y-auto px-3 py-2 flex flex-col">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
            <ShoppingCart className="w-4 h-4 text-slate-600" />
            <span>Carrito ({cart.reduce((sum, i) => sum + i.qty, 0)})</span>
          </div>
          {cart.length > 0 && (
            <button
              type="button"
              onClick={() => setShowBreakdown((prev) => !prev)}
              className="flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-slate-700"
            >
              <span>Desglose</span>
              {showBreakdown ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>

        {cart.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-400 select-none pb-6">
            <ShoppingCart className="w-12 h-12 stroke-[1.5] mb-2 text-slate-300" />
            <p className="text-sm font-medium text-slate-400">
              Agrega productos al carrito
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {cart.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between bg-white px-3 py-2 rounded-lg border border-slate-200 shadow-2xs"
              >
                <div className="min-w-0 pr-2">
                  <p className="text-xs font-bold text-slate-800 truncate">
                    {item.name}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {item.qty} x {formatMoney(item.price)}
                  </p>
                </div>
                <span className="text-sm font-extrabold text-slate-900 shrink-0">
                  {formatMoney(item.price * item.qty)}
                </span>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* =========================================================
          5. PIE FIJO CON EL TOTAL DE LA COMPRA EN EL BOTÓN PRINCIPAL
         ========================================================= */}
      <footer className="bg-white border-t border-slate-200 px-3 py-2.5 shrink-0 shadow-[0_-2px_10px_rgba(0,0,0,0.03)]">
        {/* Desglose opcional desplegable */}
        {showBreakdown && cart.length > 0 && (
          <div className="mb-2 pb-2 border-b border-slate-100 space-y-1 text-xs">
            <div className="flex justify-between text-slate-500">
              <span>Subtotal</span>
              <span>{formatMoney(subtotal)}</span>
            </div>
            <div className="flex justify-between text-slate-500">
              <span>Descuento</span>
              <span>-{formatMoney(discount)}</span>
            </div>
          </div>
        )}

        {/* Botón Principal con Total de la Compra */}
        <button
          type="button"
          onClick={() => onCheckout?.(total)}
          className={`w-full py-3.5 px-4 rounded-xl font-extrabold text-base sm:text-lg tracking-tight flex items-center justify-center gap-2 transition active:scale-[0.99] shadow-sm ${
            total > 0
              ? 'bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer'
              : 'bg-emerald-500/75 text-white'
          }`}
        >
          <span>Cobrar</span>
          <span>·</span>
          <span className="text-lg sm:text-xl font-black">
            {formatMoney(total)}
          </span>
        </button>
      </footer>
    </div>
  );
}
