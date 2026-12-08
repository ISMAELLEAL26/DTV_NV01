import React, { useState, useEffect } from 'react';
import {
  X,
  Smartphone,
  ShoppingCart,
  Calculator,
  ArrowDownUp,
  History,
  UserPlus,
  ScanBarcode,
  Search,
  UserCheck,
  MoreVertical,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';

interface CartItem {
  id: string;
  name: string;
  price: number;
  qty: number;
}

interface CustomerOption {
  id: string;
  name: string;
  phone?: string | null;
}

interface POSPageProps {
  onNavigate?: (module: string) => void;
  onOpenCashCut?: () => void;
  onOpenRecharges?: () => void;
  onOpenCashMovements?: () => void;
  onOpenSalesHistory?: () => void;
}

export default function POSPage({
  onNavigate,
  onOpenCashCut,
  onOpenRecharges,
  onOpenCashMovements,
  onOpenSalesHistory,
}: POSPageProps) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [cart] = useState<CartItem[]>([]);

  // Estado y modal funcional para Seleccionar Cliente
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerOption | null>(null);
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [loadingCustomers, setLoadingCustomers] = useState(false);

  const total = cart.reduce((acc, item) => acc + item.price * item.qty, 0);

  useEffect(() => {
    if (!isCustomerModalOpen) return;
    let active = true;
    async function fetchCustomers() {
      setLoadingCustomers(true);
      let query = supabase
        .from('customers')
        .select('id, name, phone')
        .order('name', { ascending: true })
        .limit(30);

      const term = customerSearch.trim();
      if (term) {
        query = query.ilike('name', `%${term}%`);
      }

      const { data } = await query;
      if (active) {
        setCustomers((data as CustomerOption[]) ?? []);
        setLoadingCustomers(false);
      }
    }
    fetchCustomers();
    return () => {
      active = false;
    };
  }, [isCustomerModalOpen, customerSearch]);

  const emitPosAction = (action: 'recharges' | 'cash-cut' | 'cash-movements' | 'sales-history') => {
    window.dispatchEvent(new CustomEvent('pos-menu-action', { detail: { action } }));
  };

  const handleOpenRecargas = () => {
    setIsMenuOpen(false);
    if (onOpenRecharges) {
      onOpenRecharges();
      return;
    }
    emitPosAction('recharges');
  };

  const handleOpenCorte = () => {
    setIsMenuOpen(false);
    if (onOpenCashCut) {
      onOpenCashCut();
      return;
    }
    onNavigate?.('cash');
    emitPosAction('cash-cut');
  };

  const handleOpenMovimientos = () => {
    setIsMenuOpen(false);
    if (onOpenCashMovements) {
      onOpenCashMovements();
      return;
    }
    onNavigate?.('cash');
    emitPosAction('cash-movements');
  };

  const handleOpenHistorial = () => {
    setIsMenuOpen(false);
    if (onOpenSalesHistory) {
      onOpenSalesHistory();
      return;
    }
    onNavigate?.('reports');
    emitPosAction('sales-history');
  };

  const handleCheckout = () => {};

  return (
    <div className="h-full min-h-0 w-full flex flex-col bg-slate-100 overflow-hidden select-none">
      {/* ÁREA CENTRAL: CLIENTE ULTRA COMPACTO, BUSCADOR Y CARRITO */}
      <main className="flex-1 w-full min-h-0 flex flex-col gap-1.5 px-2.5 pt-1.5 pb-1.5 overflow-hidden">
        {/* Seleccionar Cliente súper compacto y clickable */}
        <div
          onClick={() => setIsCustomerModalOpen(true)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') setIsCustomerModalOpen(true);
          }}
          className="shrink-0 bg-white border border-blue-200 hover:border-blue-400 active:bg-blue-50/40 rounded-md px-2 py-0.5 flex items-center justify-between gap-1.5 cursor-pointer transition"
        >
          <div className="flex items-center gap-1 min-w-0 leading-tight">
            <UserPlus className="w-3 h-3 text-emerald-600 shrink-0" />
            <span className="text-[9px] font-medium text-slate-400 uppercase shrink-0">
              Cliente:
            </span>
            <span className="text-[11px] font-semibold text-slate-800 truncate">
              {selectedCustomer ? selectedCustomer.name : 'Público en General'}
            </span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsCustomerModalOpen(true);
            }}
            className="text-[10px] font-bold text-blue-600 hover:text-blue-700 px-1.5 py-0.5 rounded hover:bg-blue-50 shrink-0"
          >
            Cambiar
          </button>
        </div>

        {/* Buscador / Escáner */}
        <div className="shrink-0 flex items-center gap-1.5 bg-white border-2 border-blue-500 rounded-xl pl-3 pr-1.5 py-1">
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
            className="p-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg shrink-0 transition"
            aria-label="Escanear código"
          >
            <ScanBarcode className="w-4 h-4" />
          </button>
        </div>

        {/* Carrito que ocupa todo el espacio restante */}
        <section className="flex-1 min-h-0 bg-white border border-slate-200 rounded-xl p-2.5 flex flex-col overflow-hidden">
          <div className="shrink-0 flex items-center justify-between pb-1.5 border-b border-slate-100">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
              <ShoppingCart className="w-3.5 h-3.5 text-slate-700" />
              <span>Carrito ({cart.length})</span>
            </div>
            <button
              type="button"
              onClick={() => setIsMenuOpen(true)}
              className="p-0.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded transition"
              title="Menú de Corte de Caja, Recargas y Movimientos"
              aria-label="Abrir menú de Corte y Caja"
            >
              <MoreVertical className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center text-center py-4">
            {cart.length === 0 ? (
              <div className="flex flex-col items-center justify-center text-slate-400">
                <ShoppingCart className="w-9 h-9 mb-1.5 stroke-[1.75]" />
                <p className="text-xs font-medium text-slate-400">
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

      {/* BOTÓN COBRAR SIEMPRE ANCLADO AL FONDO DEL DISPOSITIVO */}
      <footer className="shrink-0 w-full bg-white border-t border-slate-200 px-2.5 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] z-20">
        <button
          type="button"
          onClick={handleCheckout}
          className="w-full bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-bold py-3 px-4 rounded-xl shadow-sm flex items-center justify-center gap-2 text-base transition"
        >
          <span>Cobrar</span>
          <span>•</span>
          <span>${total.toFixed(2)}</span>
        </button>
      </footer>

      {/* MODAL DE SELECCIÓN DE CLIENTE */}
      {isCustomerModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3">
          <div
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-[1px]"
            onClick={() => setIsCustomerModalOpen(false)}
          />
          <div className="relative z-10 w-full max-w-md bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden flex flex-col max-h-[80dvh]">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-800">Seleccionar Cliente</h3>
              <button
                type="button"
                onClick={() => setIsCustomerModalOpen(false)}
                className="p-1 text-slate-400 hover:bg-slate-100 rounded-lg"
                aria-label="Cerrar selector de cliente"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 border-b border-slate-100">
              <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  placeholder="Buscar cliente por nombre..."
                  autoFocus
                  className="w-full text-sm bg-transparent focus:outline-none text-slate-800"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              <button
                type="button"
                onClick={() => {
                  setSelectedCustomer(null);
                  setIsCustomerModalOpen(false);
                }}
                className={`w-full px-4 py-2.5 text-left flex items-center justify-between text-xs hover:bg-slate-50 ${
                  !selectedCustomer ? 'bg-emerald-50/70 font-bold text-emerald-700' : 'text-slate-700'
                }`}
              >
                <span>Público en General</span>
                {!selectedCustomer && <UserCheck className="w-4 h-4 text-emerald-600" />}
              </button>

              {loadingCustomers ? (
                <div className="py-6 text-center text-xs text-slate-400">Cargando clientes...</div>
              ) : customers.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">No se encontraron clientes</div>
              ) : (
                customers.map((c) => {
                  const isSelected = selectedCustomer?.id === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedCustomer(c);
                        setIsCustomerModalOpen(false);
                      }}
                      className={`w-full px-4 py-2.5 text-left flex items-center justify-between text-xs hover:bg-slate-50 ${
                        isSelected ? 'bg-emerald-50/70 font-bold text-emerald-700' : 'text-slate-700'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{c.name}</p>
                        {c.phone && <p className="text-[10px] text-slate-400">{c.phone}</p>}
                      </div>
                      {isSelected && <UserCheck className="w-4 h-4 text-emerald-600 shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* MENÚ LATERAL CON RECARGAS Y CORTE */}
      {isMenuOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-[1px]"
            onClick={() => setIsMenuOpen(false)}
          />

          <aside className="relative w-72 max-w-[82vw] bg-white h-full shadow-2xl flex flex-col justify-between p-4 z-10">
            <div className="space-y-4 overflow-y-auto">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <p className="text-sm font-bold text-slate-800">Menú PDV-DRISRED</p>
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

                <button
                  type="button"
                  onClick={handleOpenRecargas}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-slate-700 hover:bg-slate-100 font-medium transition"
                >
                  <Smartphone className="w-4 h-4 text-blue-600" />
                  <span>Recargas</span>
                </button>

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
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
