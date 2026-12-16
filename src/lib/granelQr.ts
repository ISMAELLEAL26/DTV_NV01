export interface ParsedGranelQr {
  isGranel: boolean;
  barcode: string;
  grams: number;
  kg: number;
  pieces: number;
  amount: number;
  productName: string;
}

/**
 * Formato compacto:
 *   DQ|COD|GR          -> ej. DQ|2742603|60
 *   DQ|COD|GR|PRECIO   -> ej. DQ|2742603|60|10.00
 *
 * Formato anterior (compatibilidad):
 *   DTVQR]TIPOÑGRANEL]CODÑ2742603]GRÑ60]KGÑ0.06]PZÑ1]PRECIOÑ10.00]PRODÑCHILE GUAJILLO
 */
export function parseGranelQrForCart(rawInput: string): ParsedGranelQr {
  const empty: ParsedGranelQr = {
    isGranel: false,
    barcode: '',
    grams: 0,
    kg: 0,
    pieces: 1,
    amount: 0,
    productName: '',
  };

  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) return empty;

  // 1) Formato compacto con '|'
  if (trimmed.includes('|')) {
    const parts = trimmed.split('|').map((s) => s.trim());
    const prefix = (parts[0] ?? '').toUpperCase();
    if (prefix === 'DQ' || prefix === 'DTVQR') {
      const barcode = parts[1] ?? '';
      const rawQty = Number(parts[2] ?? 0);
      const grams = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
      const kg = grams > 0 ? Number((grams / 1000).toFixed(4)) : 0;
      const rawAmount = Number(parts[3] ?? 0);
      const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? Number(rawAmount.toFixed(2)) : 0;

      if (!barcode && grams <= 0 && amount <= 0) return empty;

      return {
        isGranel: true,
        barcode,
        grams,
        kg,
        pieces: 1,
        amount,
        productName: '',
      };
    }
  }

  // 2) Compatibilidad con el formato largo anterior usando ']' y 'Ñ'
  const upper = trimmed.toUpperCase();
  if (!upper.startsWith('DTVQR]') && !upper.includes('TIPOÑGRANEL')) {
    return empty;
  }

  const map: Record<string, string> = {};
  for (const segment of trimmed.split(']')) {
    const idx = segment.indexOf('Ñ');
    if (idx > 0) {
      const key = segment.slice(0, idx).trim().toUpperCase();
      const val = segment.slice(idx + 1).trim();
      if (key) map[key] = val;
    }
  }

  if ((map.TIPO ?? '').toUpperCase() !== 'GRANEL' && !upper.startsWith('DTVQR]')) {
    return empty;
  }

  const barcode = map.COD ?? '';
  const grams = Number(map.GR ?? 0) || 0;
  const kg = Number(map.KG ?? 0) || (grams > 0 ? Number((grams / 1000).toFixed(4)) : 0);
  const pieces = Number(map.PZ ?? 1) || 1;
  const amount = Number(map.PRECIO ?? 0) || 0;
  const productName = map.PROD ?? '';

  return {
    isGranel: true,
    barcode,
    grams,
    kg,
    pieces,
    amount,
    productName,
  };
}

export function buildCompactGranelQr(params: {
  code: string;
  grams: number;
  fixedAmount?: number;
}): string {
  const cleanCode = String(params.code ?? '').trim();
  const cleanGrams = Math.max(1, Math.round(Number(params.grams) || 0));

  if (
    typeof params.fixedAmount === 'number' &&
    Number.isFinite(params.fixedAmount) &&
    params.fixedAmount > 0
  ) {
    return `DQ|${cleanCode}|${cleanGrams}|${params.fixedAmount.toFixed(2)}`;
  }

  return `DQ|${cleanCode}|${cleanGrams}`;
}
