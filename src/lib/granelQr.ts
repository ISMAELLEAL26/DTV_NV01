export interface GranelScanCartData {
  isGranel: boolean;
  barcode: string;
  grams: number;
  kg: number;
  amount: number;
  productName: string;
}

export function parseGranelQrForCart(rawScan: string): GranelScanCartData {
  const cleaned = String(rawScan ?? '')
    .trim()
    .replace(/\]/g, '|')
    .replace(/[Ññ]/g, ':');

  if (!cleaned.startsWith('DTVQR|')) {
    return {
      isGranel: false,
      barcode: cleaned,
      grams: 0,
      kg: 0,
      amount: 0,
      productName: '',
    };
  }

  const fields: Record<string, string> = {};
  for (const segment of cleaned.split('|')) {
    const colonIndex = segment.indexOf(':');
    if (colonIndex > 0) {
      const key = segment.slice(0, colonIndex).trim().toUpperCase();
      const val = segment.slice(colonIndex + 1).trim();
      fields[key] = val;
    }
  }

  if (fields.TIPO !== 'GRANEL') {
    return {
      isGranel: false,
      barcode: fields.COD ?? cleaned,
      grams: 0,
      kg: 0,
      amount: 0,
      productName: fields.PROD ?? '',
    };
  }

  const grams = Math.max(0, Number(fields.GR) || 0);
  const kg =
    fields.KG !== undefined && fields.KG !== ''
      ? Math.max(0, Number(fields.KG) || 0)
      : Number((grams / 1000).toFixed(4));
  const amount = Math.max(0, Number(fields.PRECIO) || 0);

  return {
    isGranel: true,
    barcode: fields.COD ?? '',
    grams,
    kg,
    amount,
    productName: fields.PROD ?? '',
  };
}
