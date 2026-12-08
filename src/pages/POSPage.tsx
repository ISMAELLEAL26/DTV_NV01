import React, { useState } from 'react';
import {
  X,
  Smartphone,
  ShoppingCart,
  Calculator,
  ArrowDownUp,
  History,
  UserPlus,
  ScanBarcode,
} from 'lucide-react';

interface CartItem {
  id: string;
  name: string;
  price: number;
  qty: number;
}

export default function POSPage() {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [cart] = useState<CartItem[]>([]);

  const total = cart.reduce((acc, item) => acc + item.price * item.qty, 0);

  const handleOpenRecargas = () => {
    setIsMenuOpen(false);
  };

  const handleOpenCorte = () => {
    setIsMenuOpen(false);
  };

  const handleOpenMovimientos = () => {
    setIsMenuOpen(false);
  };

  const handleOpenHistorial = () => {
    setIsMenuOpen(false);
  };

  const handleCheckout = () => {};

  return (
    <div className="h-full min-h-0 w-full flex flex-col bg-slate-100 overflow-hidden select-none">
      {/* ÁREA CENTRAL: CLIENTE COMPACTO, BUSCADOR Y CARRITO */}
      <main className="flex-1 w-full min-h-0 flex flex-col gap-1.5 px-2.5 pt-2 pb-1.5 overflow-hidden">
        {/* Seleccionar Cliente + Botón Menú ultra compactos */}
        <div className="shrink-0 bg-white border border-blue-200 rounded-md px-2 py-0.5 flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1 min-w-0">
            <UserPlus className="w-3 h-3 text-emerald-600 shrink-0" />
            <span className="text-[9px] font-semibold text-slate-400 uppercase shrink-0">
              Cliente:
            </span>
            <span className="text-[11px] font-semibold text-slate-800 truncate leading-none">
              Público en General
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              className="text-[10px] font-semibold text-blue-600 hover:text-blue-700 leading-none py-0.5"
            >
              Cambiar
            </button>
            <button
              type="button"
              onClick={() => setIsMenuOpen(true)}
              className="bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white text-[10px] font-bold px-2 py-0.5 rounded leading-none transition"
            >
              Menú
            </button>
          </div>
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
