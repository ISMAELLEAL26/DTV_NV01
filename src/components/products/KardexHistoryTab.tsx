import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Product } from '@/lib/types';
import { Card, EmptyState, SearchInput, Spinner, Badge } from '@/components/ui';
import Button from '@/components/Button';
import BarcodeScanner from '@/components/BarcodeScanner';
import { matchesQuery } from '@/lib/search';
import { History, ScanLine, Package, RefreshCw } from 'lucide-react';

interface KardexRow {
  id: string;
  product_id: string;
  product_name: string | null;
  action: 'CREACION' | 'EDICION' | 'AJUSTE_STOCK' | 'ELIMINACION' | string;
  field_name: string | null;
  old_value: string | null;
  new_value: string | null;
  user_id: string | null;
  user_name: string | null;
  notes: string | null;
  created_at: string;
}

type ActionFilter = 'ALL' | 'CREACION' | 'EDICION' | 'AJUSTE_STOCK' | 'ELIMINACION';

const ACTION_LABELS: Record<string, { label: string; variant: 'success' | 'warning' | 'danger' | 'default' }> = {
  CREACION: { label: 'Creación', variant: 'success' },
  EDICION: { label: 'Edición', variant: 'warning' },
  AJUSTE_STOCK: { label: 'Ajuste de stock', variant: 'default' },
  ELIMINACION: { label: 'Eliminación', variant: 'danger' },
};

export default function KardexHistoryTab({
  products,
  kardexClient,
}: {
  products: Product[];
  kardexClient: SupabaseClient | null;
}) {
  const [query, setQuery] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [actionFilter, setActionFilter] = useState<ActionFilter>('ALL');
  const [rows, setRows] = useState<KardexRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  const matchingProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return products
      .filter((p) => matchesQuery(q, p.name, p.sku, p.barcode, p.barcode_2))
      .slice(0, 8);
  }, [products, query]);

  const fetchHistory = useCallback(async (product: Product) => {
    if (!kardexClient) {
      setError('No está configurada la conexión al Kárdex (VITE_KARDEX_SUPABASE_URL / ANON_KEY).');
      return;
    }
    setLoading(true);
    setError(null);
    const { data, error: dbError } = await kardexClient
      .from('product_kardex')
      .select('*')
      .eq('product_id', product.id)
      .order('created_at', { ascending: false })
      .limit(200);

    if (dbError) {
      setError(`No se pudo consultar el Kárdex: ${dbError.message}`);
      setRows([]);
    } else {
      setRows((data as KardexRow[]) ?? []);
    }
    setLoading(false);
  }, [kardexClient]);

  useEffect(() => {
    if (selectedProduct) {
      void fetchHistory(selectedProduct);
    }
  }, [selectedProduct, fetchHistory]);

  const filteredRows = useMemo(() => {
    if (actionFilter === 'ALL') return rows;
    return rows.filter((r) => r.action === actionFilter);
  }, [rows, actionFilter]);

  const counts = useMemo(() => {
    const map: Record<string, number> = {
      CREACION: 0,
      EDICION: 0,
      AJUSTE_STOCK: 0,
      ELIMINACION: 0,
    };
    for (const r of rows) {
      map[r.action] = (map[r.action] ?? 0) + 1;
    }
    return map;
  }, [rows]);

  const handleSelectProduct = (p: Product) => {
    setSelectedProduct(p);
    setQuery(p.name);
    setActionFilter('ALL');
  };

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="mb-2 text-sm font-semibold text-slate-700">
          Buscar o escanear producto para ver su Kárdex
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <SearchInput
            value={query}
            onChange={(val) => {
              setQuery(val);
              if (!val.trim()) setSelectedProduct(null);
            }}
            placeholder="Escanea código de barras o escribe nombre / SKU..."
            className="flex-1"
          />
          <Button variant="secondary" onClick={() => setScannerOpen(true)}>
            <ScanLine size={16} /> Escanear
          </Button>
          {selectedProduct && (
            <Button variant="secondary" onClick={() => void fetchHistory(selectedProduct)} disabled={loading}>
              <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Actualizar
            </Button>
          )}
        </div>

        {query.trim() && matchingProducts.length > 0 && (
          <div className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
            {matchingProducts.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectProduct(p)}
                className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-emerald-50/50"
              >
                <div>
                  <div className="font-medium text-slate-800">{p.name}</div>
                  <div className="text-xs text-slate-400">
                    {p.sku ? `SKU: ${p.sku}` : 'Sin SKU'}
                    {p.barcode ? ` · ${p.barcode}` : ''}
                  </div>
                </div>
                <span className="text-xs font-medium text-emerald-700">Ver historial →</span>
              </button>
            ))}
          </div>
        )}
      </Card>

      {!selectedProduct ? (
        <Card className="p-8">
          <EmptyState
            title="Selecciona o escanea un producto"
            description="Busca un producto por nombre, SKU o código de barras para consultar su historial clasificado."
            icon={<History size={48} />}
          />
        </Card>
      ) : (
        <>
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                  <Package size={20} />
                </div>
                <div>
                  <div className="text-base font-bold text-slate-800">{selectedProduct.name}</div>
                  <div className="text-xs text-slate-500">
                    {selectedProduct.sku ? `SKU: ${selectedProduct.sku}` : 'Sin SKU'}
                    {selectedProduct.barcode ? ` · Código: ${selectedProduct.barcode}` : ''}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(['ALL', 'CREACION', 'EDICION', 'AJUSTE_STOCK', 'ELIMINACION'] as ActionFilter[]).map((key) => {
                  const active = actionFilter === key;
                  const label =
                    key === 'ALL'
                      ? `Todos (${rows.length})`
                      : `${ACTION_LABELS[key]?.label ?? key} (${counts[key] ?? 0})`;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setActionFilter(key)}
                      className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                        active
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </Card>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <Card className="overflow-hidden">
            {loading ? (
              <div className="flex justify-center p-8">
                <Spinner size={28} />
              </div>
            ) : filteredRows.length === 0 ? (
              <EmptyState
                title="Sin movimientos en este filtro"
                description="No hay registros de Kárdex para este producto con la clasificación seleccionada."
                icon={<History size={44} />}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Fecha</th>
                      <th className="px-4 py-3">Clasificación</th>
                      <th className="px-4 py-3">Campo</th>
                      <th className="px-4 py-3">Anterior</th>
                      <th className="px-4 py-3">Nuevo</th>
                      <th className="px-4 py-3">Usuario</th>
                      <th className="px-4 py-3">Notas</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRows.map((r) => {
                      const badge = ACTION_LABELS[r.action] ?? { label: r.action, variant: 'default' as const };
                      return (
                        <tr key={r.id} className="hover:bg-slate-50/60">
                          <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                            {new Date(r.created_at).toLocaleString('es-MX')}
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant={badge.variant}>{badge.label}</Badge>
                          </td>
                          <td className="px-4 py-3 text-slate-700">{r.field_name ?? '—'}</td>
                          <td className="px-4 py-3 text-slate-500">{r.old_value ?? '—'}</td>
                          <td className="px-4 py-3 font-semibold text-slate-800">{r.new_value ?? '—'}</td>
                          <td className="px-4 py-3 text-slate-600">{r.user_name ?? '—'}</td>
                          <td className="px-4 py-3 text-xs text-slate-500">{r.notes ?? '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}

      <BarcodeScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetect={(code) => {
          setQuery(code);
          const match = products.find(
            (p) =>
              p.barcode?.toLowerCase() === code.toLowerCase() ||
              p.barcode_2?.toLowerCase() === code.toLowerCase() ||
              p.sku?.toLowerCase() === code.toLowerCase()
          );
          if (match) setSelectedProduct(match);
        }}
        title="Escanear producto para Kárdex"
      />
    </div>
  );
}
```[cite: 8]

Después de darle **Commit changes...**, recuerda también actualizar **`src/pages/ProductsPage.tsx`** con el contenido de `ProductsPage_2.tsx` (la versión que ya incluye la pestaña **Kárdex** y el import de `KardexHistoryTab`)[cite: 9].
