import React, { useMemo, useState } from 'react';

export type UnidadCompra = 'pieza' | 'caja' | 'granel';
export type TipoImpuesto = 'sin_impuesto' | 'iva_16' | 'ieps_8' | 'iva_16_ieps_8';
export type OperacionTipo = 'pedido' | 'compra';

export interface ReferenciaPrecioProveedor {
  proveedorNombre: string;
  costoUnitarioVigente: number;
  actualizadoEn: string;
  activo: boolean;
}

export interface PartidaOperacion {
  id: string;
  productoId: string;
  sku: string;
  nombre: string;
  unidadCompra: UnidadCompra;
  piezasPorCaja: number;
  cantidad: number;
  costoUnitario: number;
  impuesto: TipoImpuesto;
  referenciaMasBarato?: ReferenciaPrecioProveedor;
}

export interface NotaFaltanteProveedor {
  id: string;
  folioPedido: string;
  proveedorNombre: string;
  fecha: string;
  productoNombre: string;
  cantidadPedida: number;
  motivo: string;
}

export interface RegistroPedido {
  id: string;
  folio: string;
  fecha: string;
  sucursal: string;
  proveedorNombre: string;
  estado: 'abierto' | 'confirmado' | 'recibido';
  partidas: PartidaOperacion[];
  notasFaltantes: NotaFaltanteProveedor[];
}

export interface BorradorAutoguardado {
  tipo: OperacionTipo;
  actualizadoEn: string;
  folio: string;
  proveedorNombre: string;
  partidas: PartidaOperacion[];
}

export function obtenerPiezasTotales(
  partida: Pick<PartidaOperacion, 'unidadCompra' | 'piezasPorCaja' | 'cantidad'>
): number {
  const cant = Number.isFinite(partida.cantidad) && partida.cantidad > 0 ? partida.cantidad : 0;
  if (partida.unidadCompra === 'caja') {
    const porCaja =
      Number.isFinite(partida.piezasPorCaja) && partida.piezasPorCaja > 0
        ? partida.piezasPorCaja
        : 1;
    return cant * porCaja;
  }
  return cant;
}

export function calcularImpuestoMonto(subtotal: number, impuesto: TipoImpuesto): number {
  if (subtotal <= 0) return 0;
  switch (impuesto) {
    case 'iva_16':
      return Number((subtotal * 0.16).toFixed(6));
    case 'ieps_8':
      return Number((subtotal * 0.08).toFixed(6));
    case 'iva_16_ieps_8':
      return Number((subtotal * 0.24).toFixed(6));
    case 'sin_impuesto':
    default:
      return 0;
  }
}

export function calcularTotalesPartida(partida: PartidaOperacion) {
  const piezasTotales = obtenerPiezasTotales(partida);
  const costo =
    Number.isFinite(partida.costoUnitario) && partida.costoUnitario > 0
      ? partida.costoUnitario
      : 0;
  const subtotal = Number((piezasTotales * costo).toFixed(6));
  const impuestos = calcularImpuestoMonto(subtotal, partida.impuesto);
  const total = Number((subtotal + impuestos).toFixed(6));

  return { piezasTotales, subtotal, impuestos, total };
}

export function calcularTotalesLista(partidas: PartidaOperacion[]) {
  return partidas.reduce(
    (acc, partida) => {
      const t = calcularTotalesPartida(partida);
      return {
        piezasTotales: acc.piezasTotales + t.piezasTotales,
        subtotal: Number((acc.subtotal + t.subtotal).toFixed(6)),
        impuestos: Number((acc.impuestos + t.impuestos).toFixed(6)),
        total: Number((acc.total + t.total).toFixed(6)),
      };
    },
    { piezasTotales: 0, subtotal: 0, impuestos: 0, total: 0 }
  );
}

export function evaluarLlegaMasBarato(
  costoActual: number,
  referencia?: ReferenciaPrecioProveedor
) {
  if (!referencia || !referencia.activo) {
    return { aplica: false, ahorroUnitario: 0 };
  }
  const costoRef = Number(referencia.costoUnitarioVigente);
  if (!Number.isFinite(costoRef) || costoRef <= 0 || costoRef >= costoActual) {
    return { aplica: false, ahorroUnitario: 0 };
  }
  const ahorroUnitario = Number((costoActual - costoRef).toFixed(2));
  return { aplica: ahorroUnitario > 0, ahorroUnitario, referencia };
}

const CLAVE_PEDIDO = 'drisred_borrador_pedido_v1';
const CLAVE_COMPRA = 'drisred_borrador_compra_v1';

export function guardarBorradorSeguro(borrador: BorradorAutoguardado): void {
  try {
    const clave = borrador.tipo === 'pedido' ? CLAVE_PEDIDO : CLAVE_COMPRA;
    window.localStorage.setItem(
      clave,
      JSON.stringify({ ...borrador, actualizadoEn: new Date().toISOString() })
    );
  } catch {
    // Evita fallos si localStorage no esta disponible
  }
}

export function leerBorradorSeguro(tipo: OperacionTipo): BorradorAutoguardado | null {
  try {
    const clave = tipo === 'pedido' ? CLAVE_PEDIDO : CLAVE_COMPRA;
    const raw = window.localStorage.getItem(clave);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BorradorAutoguardado;
    return parsed && parsed.tipo === tipo ? parsed : null;
  } catch {
    return null;
  }
}

export function fusionarPartidasEnCompra(
  actuales: PartidaOperacion[],
  entrantes: PartidaOperacion[]
): PartidaOperacion[] {
  const mapa = new Map<string, PartidaOperacion>();

  for (const item of actuales) {
    const clave = item.productoId || item.sku || item.nombre.trim().toUpperCase();
    mapa.set(clave, { ...item });
  }

  for (const entrante of entrantes) {
    const clave = entrante.productoId || entrante.sku || entrante.nombre.trim().toUpperCase();
    const existente = mapa.get(clave);
    if (existente) {
      mapa.set(clave, {
        ...existente,
        cantidad: Number((existente.cantidad + entrante.cantidad).toFixed(4)),
        costoUnitario: entrante.costoUnitario > 0 ? entrante.costoUnitario : existente.costoUnitario,
      });
    } else {
      mapa.set(clave, { ...entrante });
    }
  }

  return Array.from(mapa.values());
}

export interface PurchasesPageProps {
  sucursal?: string;
  pedidosIniciales?: RegistroPedido[];
}

export default function PurchasesPage({
  sucursal = '274-TIENDA BIENESTAR MILPILLAS',
  pedidosIniciales = [],
}: PurchasesPageProps) {
  const [pedidos, setPedidos] = useState<RegistroPedido[]>(pedidosIniciales);
  const [partidasCompra, setPartidasCompra] = useState<PartidaOperacion[]>([]);
  const [pedidoSeleccionadoId, setPedidoSeleccionadoId] = useState<string>('');
  const [pedidoEnRecepcionId, setPedidoEnRecepcionId] = useState<string | null>(null);
  const [partidasRecepcion, setPartidasRecepcion] = useState<PartidaOperacion[]>([]);
  const [notasFaltantes, setNotasFaltantes] = useState<NotaFaltanteProveedor[]>([]);

  const totalesCompra = useMemo(() => calcularTotalesLista(partidasCompra), [partidasCompra]);

  const precargarPedidoSeleccionado = () => {
    const pedido = pedidos.find((p) => p.id === pedidoSeleccionadoId);
    if (!pedido) return;
    setPartidasCompra((prev) => fusionarPartidasEnCompra(prev, pedido.partidas));
  };

  const abrirRecepcion = (pedido: RegistroPedido) => {
    setPedidoEnRecepcionId(pedido.id);
    setPartidasRecepcion([...pedido.partidas]);
  };

  const marcarNoTeniaProveedor = (partidaId: string) => {
    const pedido = pedidos.find((p) => p.id === pedidoEnRecepcionId);
    const item = partidasRecepcion.find((p) => p.id === partidaId);
    if (!item) return;

    const nota: NotaFaltanteProveedor = {
      id: `falt-${Date.now()}-${item.id}`,
      folioPedido: pedido?.folio ?? 'SIN-FOLIO',
      proveedorNombre: pedido?.proveedorNombre ?? 'Proveedor',
      fecha: new Date().toISOString().slice(0, 10),
      productoNombre: item.nombre,
      cantidadPedida: item.cantidad,
      motivo: 'No lo traia el proveedor',
    };

    setNotasFaltantes((prev) => [...prev, nota]);
    setPartidasRecepcion((prev) => prev.filter((p) => p.id !== partidaId));
  };

  const finalizarRevision = (pasarACompra: boolean) => {
    if (!pedidoEnRecepcionId) return;
    setPedidos((prev) =>
      prev.map((p) =>
        p.id === pedidoEnRecepcionId
          ? {
              ...p,
              estado: 'recibido',
              partidas: partidasRecepcion,
              notasFaltantes: [
                ...(p.notasFaltantes ?? []),
                ...notasFaltantes.filter((n) => n.folioPedido === p.folio),
              ],
            }
          : p
      )
    );
    if (pasarACompra) {
      setPartidasCompra((prev) => fusionarPartidasEnCompra(prev, partidasRecepcion));
    }
    setPedidoEnRecepcionId(null);
  };

  return (
    <div className="space-y-4 p-4">
      <div>
        <h2>Compras y Pedidos — {sucursal}</h2>
      </div>

      <div>
        <select
          value={pedidoSeleccionadoId}
          onChange={(e) => setPedidoSeleccionadoId(e.target.value)}
        >
          <option value="">Selecciona un pedido...</option>
          {pedidos.map((ped) => (
            <option key={ped.id} value={ped.id}>
              {ped.folio} — {ped.proveedorNombre}
            </option>
          ))}
        </select>
        <button type="button" onClick={precargarPedidoSeleccionado}>
          Precargar pedido
        </button>
      </div>

      <div>
        <h3>Pedidos ({pedidos.length})</h3>
        {pedidos.map((ped) => (
          <div key={ped.id}>
            <span>
              {ped.folio} — {ped.proveedorNombre} ({ped.estado})
            </span>
            <button type="button" onClick={() => abrirRecepcion(ped)}>
              Ver
            </button>
            <button
              type="button"
              onClick={() => {
                setPedidoSeleccionadoId(ped.id);
                setPartidasCompra((prev) => fusionarPartidasEnCompra(prev, ped.partidas));
              }}
            >
              Precargar
            </button>
            <button type="button" onClick={() => abrirRecepcion(ped)}>
              Recibir
            </button>
          </div>
        ))}
      </div>

      {pedidoEnRecepcionId && (
        <div>
          <h4>Recepcion de pedido</h4>
          {partidasRecepcion.map((item) => {
            const calc = calcularTotalesPartida(item);
            const promo = evaluarLlegaMasBarato(item.costoUnitario, item.referenciaMasBarato);
            return (
              <div key={item.id}>
                <span>
                  {item.nombre} — Cant: {item.cantidad} ({calc.piezasTotales} pzas) — Total: $
                  {calc.total.toFixed(2)}
                </span>
                {promo.aplica && promo.referencia && (
                  <span>
                    Llega mas barato: {promo.referencia.proveedorNombre} a $
                    {promo.referencia.costoUnitarioVigente.toFixed(2)}
                  </span>
                )}
                <button type="button" onClick={() => marcarNoTeniaProveedor(item.id)}>
                  No tenia proveedor
                </button>
              </div>
            );
          })}

          <div>
            <button type="button" onClick={() => finalizarRevision(false)}>
              Finalizar revision
            </button>
            <button type="button" onClick={() => finalizarRevision(true)}>
              Finalizar revision y anadir a compra
            </button>
          </div>
        </div>
      )}

      {notasFaltantes.length > 0 && (
        <div>
          <h4>Notas de faltantes ({notasFaltantes.length})</h4>
          {notasFaltantes.map((n) => (
            <div key={n.id}>
              {n.fecha} — {n.productoNombre} (Pedido: {n.cantidadPedida}) — {n.motivo}
            </div>
          ))}
        </div>
      )}

      <div>
        <h3>Compra actual — Total: ${totalesCompra.total.toFixed(2)}</h3>
        {partidasCompra.map((item) => {
          const calc = calcularTotalesPartida(item);
          return (
            <div key={item.id}>
              {item.nombre} — Cant: {item.cantidad} ({calc.piezasTotales} pzas) — Total: $
              {calc.total.toFixed(2)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
