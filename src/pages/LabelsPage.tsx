import { useEffect, useState } from 'react';
import { Tag, Scale } from 'lucide-react';
import GranelLabelsTab from '../components/GranelLabelsTab';
import { supabase } from '../lib/supabase';
import type { Product } from '../lib/types';

export default function LabelsPage() {
  const [activeTab, setActiveTab] = useState<'precios' | 'granel'>('granel');
  const [products, setProducts] = useState<Product[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function loadProducts() {
      setLoadingProducts(true);
      try {
        const { data, error } = await supabase
          .from('products')
          .select('*')
          .order('name', { ascending: true });

        if (!error && Array.isArray(data) && !cancelled) {
          setProducts(data as Product[]);
        }
      } catch {
        // Si no carga desde supabase, GranelLabelsTab sigue funcionando con código/nombre manual
      } finally {
        if (!cancelled) {
          setLoadingProducts(false);
        }
      }
    }

    void loadProducts();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">Módulo de Etiquetas</h1>
          <p className="text-xs text-slate-500">
            Cambia entre etiquetas de precios por lote o etiquetas en rollo para granel y pieza (PZ).
          </p>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('precios')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
              activeTab === 'precios'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Tag size={14} />
            Etiquetas de Precios
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('granel')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
              activeTab === 'granel'
                ? 'bg-emerald-700 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Scale size={14} />
            Etiquetas Granel
          </button>
        </div>
      </div>

      {activeTab === 'granel' ? (
        <GranelLabelsTab products={products} />
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          {loadingProducts
            ? 'Cargando catálogo de productos...'
            : 'Pestaña Etiquetas de Precios activa. Si ya tenías tu flujo de lotes aquí, pégalo en el chat y lo integramos en este bloque.'}
        </div>
      )}
    </div>
  );
}
