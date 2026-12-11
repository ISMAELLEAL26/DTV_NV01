====================================================================
MODULOS DE PEDIDOS Y COMPRAS - DRISRED (ARCHIVO TEXTO)
====================================================================

1. CALCULOS POR CAJA/PIEZAS Y PRECIO VIGENTE (calculos.ts)
--------------------------------------------------------------------
export type UnidadCompra = 'pieza' | 'caja' | 'granel';
export type TipoImpuesto = 'sin_impuesto' | 'iva_16' | 'ieps_8' | 'iva_16_ieps_8';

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


2. AUTOGUARDADO SEPARADO DE PEDIDO Y COMPRA (autoguardado.ts)
--------------------------------------------------------------------
import { PartidaOperacion } from './calculos';

export type OperacionTipo = 'pedido' | 'compra';

export interface BorradorAutoguardado {
  tipo: OperacionTipo;
  actualizadoEn: string;
  folio: string;
  proveedorNombre: string;
  partidas: PartidaOperacion[];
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
    // Evita bloquear si el almacenamiento no esta disponible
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


3. RECEPCION EN TIENDA Y FUSION EN COMPRA (Compras.tsx)
--------------------------------------------------------------------
import React, { useState } from 'react';
import { PartidaOperacion, calcularTotalesPartida } from './calculos';

export interface NotaFaltanteProveedor {
  id: string;
  folioPedido: string;
  proveedorNombre: string;
  fecha: string;
  productoNombre: string;
  cantidadPedida: number;
  motivo: string;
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

export const VistaCompraConPrecarga: React.FC<{
  iniciales?: PartidaOperacion[];
  onPrecargarPedido?: () => PartidaOperacion[];
}> = ({ iniciales = [], onPrecargarPedido }) => {
  const [partidas, setPartidas] = useState<PartidaOperacion[]>(iniciales);

  const handlePrecargar = () => {
    if (!onPrecargarPedido) return;
    const traidas = onPrecargarPedido();
    setPartidas((prev) => fusionarPartidasEnCompra(prev, traidas));
  };

  return (
    <div>
      <button type="button" onClick={handlePrecargar}>
        Precargar pedido
      </button>
      {partidas.map((p) => {
        const t = calcularTotalesPartida(p);
        return (
          <div key={p.id}>
            {p.nombre} — Cant: {p.cantidad} ({p.unidadCompra}) — Total: ${t.total.toFixed(2)}
          </div>
        );
      })}
    </div>
  );
};
