import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { supabase } from '../lib/supabase';

interface SaleRecord {
  id: string;
  created_at: string;
  total: number;
  iva?: number | null;
  ieps?: number | null;
  profit?: number | null;
  status?: string | null;
}

interface SaleItemRecord {
  id?: string;
  sale_id: string;
  product_name: string;
  quantity: number | string;
  line_total: number | string;
}

interface TopProductRow {
  name: string;
  quantity: number;
  total: number;
}

type PeriodOption = 'day' | 'week' | 'month';

const PAGE_SIZE = 1000;

function getDateRange(period: PeriodOption): { startIso: string; endIso: string; label: string } {
  const now = new Date();
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);

  const start = new Date(now);
  start.setHours(0, 0, 0, 0);

  if (period === 'week') {
    const day = start.getDay();
    const diff = day === 0 ? 6 : day - 1;
    start.setDate(start.getDate() - diff);
  } else if (period === 'month') {
    start.setDate(1);
  }

  return {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
    label: `${start.toLocaleDateString('es-MX')} - ${end.toLocaleDateString('es-MX')}`,
  };
}

async function fetchAllSales(startIso: string, endIso: string): Promise<SaleRecord[]> {
  const allRows: SaleRecord[] = [];
  let from = 0;

  while (true) {
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await supabase
      .from('sales')
      .select('id, created_at, total, iva, ieps, profit, status')
      .gte('created_at', startIso)
      .lte('created_at', endIso)
      .order('created_at', { ascending: false })
      .range(from, to);

    if (error) {
      throw new Error(error.message || 'Error al consultar ventas');
    }

    const batch = Array.isArray(data) ? (data as SaleRecord[]) : [];
    if (batch.length === 0) break;

    allRows.push(...batch);
    if (batch.length < PAGE_SIZE) break;

    from += PAGE_SIZE;
  }

  return allRows;
}

async function fetchSaleItemsForIds(saleIds: string[]): Promise<SaleItemRecord[]> {
  if (!Array.isArray(saleIds) || saleIds.length === 0) {
    return [];
  }

  const chunkSize = 200;
  const allItems: SaleItemRecord[] = [];

  for (let i = 0; i < saleIds.length; i += chunkSize) {
    const idChunk = saleIds.slice(i, i + chunkSize);
    let from = 0;

    while (true) {
      const to = from + PAGE_SIZE - 1;
      const { data, error } = await supabase
        .from('sale_items')
        .select('id, sale_id, product_name, quantity, line_total')
        .in('sale_id', idChunk)
        .range(from, to);

      if (error) {
        throw new Error(error.message || 'Error al consultar partidas de venta');
      }

      const batch = Array.isArray(data) ? (data as SaleItemRecord[]) : [];
      if (batch.length === 0) break;

      allItems.push(...batch);
      if (batch.length < PAGE_SIZE) break;

      from += PAGE_SIZE;
    }
  }

  return allItems;
}

export default function ReportsPage() {
  const [period, setPeriod] = useState<PeriodOption>('month');
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [items, setItems] = useState<SaleItemRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const range = useMemo(() => getDateRange(period), [period]);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);

    try {
      const salesRows = await fetchAllSales(range.startIso, range.endIso);
      const validSales = salesRows.filter((s) => s && s.status !== 'cancelled' && s.status !== 'void');
      const saleIds = validSales.map((s) => s.id).filter(Boolean);

      const itemRows = await fetchSaleItemsForIds(saleIds);

      setSales(validSales);
      setItems(itemRows);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'No se pudo cargar el reporte';
      setErrorMsg(message);
      setSales([]);
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [range.startIso, range.endIso]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const summary = useMemo(() => {
    let totalSales = 0;
    let totalIva = 0;
    let totalIeps = 0;
    let totalProfit = 0;

    for (const row of sales) {
      totalSales += Number(row.total) || 0;
      totalIva += Number(row.iva) || 0;
      totalIeps += Number(row.ieps) || 0;
      totalProfit += Number(row.profit) || 0;
    }

    return {
      transactions: sales.length,
      totalSales,
      totalIva,
      totalIeps,
      totalProfit,
    };
  }, [sales]);

  const topProducts = useMemo<TopProductRow[]>(() => {
    if (!Array.isArray(items) || items.length === 0) {
      return [];
    }

    const totalsByName: Record<string, TopProductRow> = {};

    for (const line of items) {
      const name = String(line.product_name || 'Producto sin nombre').trim();
      const qty = Number(line.quantity) || 0;
      const lineTotal = Number(line.line_total) || 0;

      if (!totalsByName[name]) {
        totalsByName[name] = { name, quantity: 0, total: 0 };
      }
      totalsByName[name].quantity += qty;
      totalsByName[name].total += lineTotal;
    }

    return Object.values(totalsByName)
      .sort((a, b) => b.quantity - a.quantity)
      .slice(0, 25);
  }, [items]);

  const formatMoney = (val: number) =>
    new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(val);

  return (
    <div className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold">Reporte de Ventas</h1>
          <p className="text-sm text-gray-600">Periodo: {range.label}</p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={period}
            onChange={(e) => setPeriod(e.target.value as PeriodOption)}
            className="border rounded px-3 py-1.5 text-sm"
          >
            <option value="day">Día</option>
            <option value="week">Semana</option>
            <option value="month">Mes</option>
          </select>

          <button
            type="button"
            onClick={() => void loadReport()}
            disabled={loading}
            className="bg-emerald-600 text-white px-4 py-1.5 rounded text-sm disabled:opacity-50"
          >
            {loading ? 'Cargando...' : 'Actualizar'}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="border border-red-300 bg-red-50 text-red-700 px-4 py-2 rounded text-sm">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="border rounded p-3">
          <div className="text-xs text-gray-500">Transacciones</div>
          <div className="text-lg font-semibold">{summary.transactions}</div>
        </div>
        <div className="border rounded p-3">
          <div className="text-xs text-gray-500">Ventas totales</div>
          <div className="text-lg font-semibold">{formatMoney(summary.totalSales)}</div>
        </div>
        <div className="border rounded p-3">
          <div className="text-xs text-gray-500">IVA</div>
          <div className="text-lg font-semibold">{formatMoney(summary.totalIva)}</div>
        </div>
        <div className="border rounded p-3">
          <div className="text-xs text-gray-500">IEPS</div>
          <div className="text-lg font-semibold">{formatMoney(summary.totalIeps)}</div>
        </div>
        <div className="border rounded p-3">
          <div className="text-xs text-gray-500">Utilidad</div>
          <div className="text-lg font-semibold">{formatMoney(summary.totalProfit)}</div>
        </div>
      </div>

      <div className="border rounded overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b">
            <tr>
              <th className="text-left p-2">Producto</th>
              <th className="text-right p-2">Cantidad</th>
              <th className="text-right p-2">Importe</th>
            </tr>
          </thead>
          <tbody>
            {topProducts.length === 0 ? (
              <tr>
                <td colSpan={3} className="p-4 text-center text-gray-500">
                  {loading ? 'Consultando registros...' : 'Sin movimientos en el periodo'}
                </td>
              </tr>
            ) : (
              topProducts.map((row) => (
                <tr key={row.name} className="border-b last:border-b-0">
                  <td className="p-2">{row.name}</td>
                  <td className="p-2 text-right">{row.quantity}</td>
                  <td className="p-2 text-right">{formatMoney(row.total)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
