import React, { useState } from 'react';
import {
  Menu,
  X,
  MessageSquare,
  RefreshCw,
  Maximize,
  Smartphone,
  Monitor,
  LogOut,
  ShoppingCart,
  Calculator,
  ArrowDownUp,
  History,
  UserPlus,
  ScanBarcode,
  MapPin,
  Banknote,
  CreditCard,
  ArrowLeftRight,
} from 'lucide-react';

interface CartItem {
  id: string;
  name: string;
  price: number;
  qty: number;
}

export const PAYMENT_METHODS = [
  { value: 'efectivo', label: 'Efectivo', icon: Banknote },
  { value: 'tarjeta', label: 'Tarjeta', icon: CreditCard },
  { value: 'transferencia', label: 'Transferencia', icon: ArrowLeftRight },
];

export default function POSPage() {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'mobile' | 'desktop'>('mobile');
  const [searchTerm, setSearchTerm] = useState('');
  const [cart] = useState<CartItem[]>([]);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<string>('efectivo');

  const branchName = '280 - TIENDA COL. EMILIANO ZAPATA';
  const total = cart.reduce((acc, item) => acc + item.price * item.qty, 0);

  const handleOpenRecargas = () => {
    setIsMenuOpen(false);
    console.log('Abrir módulo de Recargas');
  };

  const handleOpenCorte = () => {
    setIsMenuOpen(false);
    console.log('Abrir módulo de Corte de Caja');
  };

  const handleOpenMovimientos = () => {
    setIsMenuOpen(false);
    console.log('Abrir Entradas y Salidas');
  };

  const handleOpenHistorial = () => {
    setIsMenuOpen(false);
    console.log('Abrir Historial de Ventas');
  };

  const handleCheckout = () => {
    console.log('Cobrar total:', total, 'Método:', selectedPaymentMethod);
  };

  return (
    <div className="min-h-[100dvh] h-[100dvh] w-full flex flex-col bg-slate-100 overflow-hidden select-none">
      {/* 1. BARRA SUPERIOR COMPACTA (SIN TEXTO DE SUCURSAL ENCIMADO) */}
      <header className="shrink-0 w-full bg-white border-b border-slate-200 px-2 py-1.5 flex items-center justify-between gap-1 z-30">
        {/* Izquierda: Menú hamburguesa + Logo */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setIsMenuOpen(true)}
            className="p-2 text-slate-700 hover:bg-slate-100 active:bg-slate-200 rounded-lg transition"
            aria-label="Abrir menú"
          >
            <Menu className="w-5 h-5" />
          </button>

          <img
            src="/logo-tienda-bienestar.png"
            alt="Tienda Bienestar"
            className="h-7 w-auto object-contain shrink-0"
          />
        </div>

        {/* Derecha: Acciones compactas, selector de vista, avatar y salir */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            className="p-1.5 text-slate-600 hover:bg-slate-100 border border-slate-200 rounded-lg transition"
            aria-label="Mensajes"
          >
            <MessageSquare className="w-4 h-4" />
          </button>

          <button
            type="button"
            className="p-1.5 text-slate-600 hover:bg-slate-100 border border-slate-200 rounded-lg transition"
            aria-label="Sincronizar"
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              if (!document.fullscreenElement) {
                document.documentElement.requestFullscreen?.().catch(() => {});
              } else {
                document.exitFullscreen?.().catch(() => {});
              }
            }}
            className="p-1.5 text-slate-600 hover:bg-slate-100 border border-slate-200 rounded-lg transition"
            aria-label="Pantalla completa"
          >
            <Maximize className="w-4 h-4" />
          </button>

          {/* Selector compacto Móvil / Escritorio */}
          <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setViewMode('mobile')}
              className={`p-1 rounded-md transition ${
                viewMode === 'mobile'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
              aria-label="Vista móvil"
            >
              <Smartphone className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('desktop')}
              className={`p-1 rounded-md transition ${
                viewMode === 'desktop'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
              aria-label="Vista escritorio"
            >
              <Monitor className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Iniciales usuario */}
          <div className="w-7 h-7 rounded-full bg-emerald-100 text-emerald-700 font-bold text-xs flex items-center justify-center shrink-0">
            IL
          </div>

          {/* Botón salir */}
          <button
            type="button"
            className="p-1.5 text-slate-600 hover:bg-slate-100 border border-slate-200 rounded-lg transition"
            aria-label="Cerrar sesión"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* FRANJA APARTE Y PEQUEÑA PARA LA SUCURSAL */}
      <div className="shrink-0 w-full bg-slate-50 border-b border-slate-200 px-3 py-1 flex items-center justify-between gap-2 text-[11px] text-slate-600">
        <div className="flex items-center gap-1 min-w-0">
          <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span className="truncate">
            Sucursal: <strong className="font-semibold text-slate-800">{branchName}</strong>
          </span>
        </div>
        <span className="text-emerald-600 font-semibold shrink-0">● Activa</span>
      </div>

      {/* 2. ÁREA CENTRAL (CLIENTE + BUSCADOR + CARRITO) */}
      <main
        className={`flex-1 w-full min-h-0 flex flex-col gap-2 px-3 pt-2 pb-2 overflow-hidden ${
          viewMode === 'desktop' ? 'max-w-6xl mx-auto' : 'w-full'
        }`}
      >
        {/* Cliente */}
        <div className="shrink-0 bg-white border border-blue-200 rounded-xl px-3 py-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <UserPlus className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="text-[11px] font-medium text-slate-400 uppercase shrink-0">
              Cliente:
            </span>
            <span className="text-sm font-semibold text-slate-800 truncate">
              Público en General
            </span>
          </div>
          <button
            type="button"
            className="text-xs font-semibold text-blue-600 hover:text-blue-700 shrink-0"
          >
            Cambiar
          </button>
        </div>

        {/* Buscador / Escáner */}
        <div className="shrink-0 flex items-center gap-1.5 bg-white border-2 border-blue-500 rounded-xl pl-3 pr-1.5 py-1.5">
          <ScanBarcode className="w-4 h-4 text-blue-600 shrink-0" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Escanea un código o busca un producto..."
            className="w-full min-w-0 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none bg-transparent"
          />
          <button
            type="button"
            className="p-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg shrink-0 transition"
            aria-label="Escanear código"
          >
            <ScanBarcode className="w-4 h-4" />
          </button>
        </div>

        {/* Carrito con scroll interno */}
        <section className="flex-1 min-h-0 bg-white border border-slate-200 rounded-xl p-3 flex flex-col overflow-hidden">
          <div className="shrink-0 flex items-center justify-between pb-2 border-b border-slate-100">
            <div className="flex items-center gap-1.5 text-sm font-bold text-slate-800">
              <ShoppingCart className="w-4 h-4 text-slate-700" />
              <span>Carrito ({cart.length})</span>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center text-center py-6">
            {cart.length === 0 ? (
              <div className="flex flex-col items-center justify-center text-slate-400">
                <ShoppingCart className="w-10 h-10 mb-2 stroke-[1.75]" />
                <p className="text-sm font-medium text-slate-400">
                  Agrega productos al carrito
                </p>
              </div>
            ) : (
              <ul className="w-full divide-y divide-slate-100 text-left">
                {cart.map((item) => (
                  <li key={item.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium text-slate-800">{item.name}</p>
                      <p className="text-xs text-slate-500">
                        {item.qty} x ${item.price.toFixed(2)}
                      </p>
                    </div>
                    <span className="text-sm font-bold text-slate-800">
                      ${(item.qty * item.price).toFixed(2)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </main>

      {/* 3. BARRA INFERIOR FIJA CON MÉTODOS DE PAGO Y BOTÓN COBRAR PEGADO ABAJO EN CELULAR */}
      <footer className="shrink-0 w-full bg-white border-t border-slate-200 px-3 pt-2 pb-[max(0.625rem,env(safe-area-inset-bottom))] z-20 space-y-2">
        <div className="grid grid-cols-3 gap-1.5">
          {PAYMENT_METHODS.map((method) => {
            const IconComponent = method.icon;
            const active = selectedPaymentMethod === method.value;
            return (
              <button
                key={method.value}
                type="button"
                onClick={() => setSelectedPaymentMethod(method.value)}
                className={`py-1.5 px-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                  active
                    ? 'bg-blue-50 border-blue-500 text-blue-700'
                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                <IconComponent className="w-3.5 h-3.5" />
                <span>{method.label}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={handleCheckout}
          className="w-full bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-bold py-3.5 px-4 rounded-xl shadow-sm flex items-center justify-center gap-2 text-base transition"
        >
          <span>Cobrar</span>
          <span>•</span>
          <span>${total.toFixed(2)}</span>
        </button>
      </footer>

      {/* 4. MENÚ LATERAL (INCLUYE RECARGAS Y CORTE DE CAJA) */}
      {isMenuOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-[1px]"
            onClick={() => setIsMenuOpen(false)}
          />

          <aside className="relative w-72 max-w-[82vw] bg-white h-full shadow-2xl flex flex-col justify-between p-4 z-10">
            <div className="space-y-4 overflow-y-auto">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div>
                  <p className="text-sm font-bold text-slate-800">Menú PDV-DRISRED</p>
                  <p className="text-[11px] text-slate-500 truncate">{branchName}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsMenuOpen(false)}
                  className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg"
                  aria-label="Cerrar menú"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <nav className="space-y-1 text-sm">
                <button
                  type="button"
                  onClick={() => setIsMenuOpen(false)}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-emerald-50 text-emerald-700 font-semibold"
                >
                  <ShoppingCart className="w-4 h-4" />
                  <span>Punto de Venta</span>
                </button>

                {/* RECARGAS DENTRO DEL MENÚ */}
                <button
                  type="button"
                  onClick={handleOpenRecargas}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-slate-700 hover:bg-slate-100 font-medium transition"
                >
                  <Smartphone className="w-4 h-4 text-blue-600" />
                  <span>Recargas</span>
                </button>

                {/* SECCIÓN DE CORTE Y CAJA */}
                <div className="pt-3 mt-2 border-t border-slate-100 space-y-1">
                  <p className="px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Corte y Caja
                  </p>

                  <button
                    type="button"
                    onClick={handleOpenCorte}
                    className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-slate-700 hover:bg-slate-100 font-medium transition"
                  >
                    <Calculator className="w-4 h-4 text-amber-600" />
                    <span>Corte de Caja</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenMovimientos}
                    className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-slate-700 hover:bg-slate-100 font-medium transition"
                  >
                    <ArrowDownUp className="w-4 h-4 text-slate-500" />
                    <span>Entradas y Salidas</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenHistorial}
                    className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-slate-700 hover:bg-slate-100 font-medium transition"
                  >
                    <History className="w-4 h-4 text-slate-500" />
                    <span>Historial de Ventas</span>
                  </button>
                </div>
              </nav>
            </div>

            <div className="pt-3 border-t border-slate-100 text-[11px] text-slate-400 flex items-center justify-between">
              <span>PDV-DRISRED</span>
              <span>Suc. 280</span>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
