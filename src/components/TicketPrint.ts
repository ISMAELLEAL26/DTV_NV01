import QRCode from 'qrcode';
import { jsPDF } from 'jspdf';
import type { Branch, WalletSaleResult } from '@/lib/types';

interface TicketItem {
  product_name: string;
  sku: string | null;
  barcode?: string | null;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface TicketData {
  branch: Branch;
  logoUrl: string | null;
  ticketWidth: '55' | '80';
  storeName: string;
  folio: string;
  createdAt: string;
  customerName: string;
  items: TicketItem[];
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  paymentMethod: string;
  amountReceived: number;
  change: number;
  currencySymbol: string;
  sellerName: string;
  registerName?: string | null;
  paymentDetails?: Record<string, string | boolean | null>;
  wallet?: WalletSaleResult | null;
}

const SEP_LINE = '---------------------------------------';

const escapeHtml = (value: string): string =>
  value.replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
  }[character] ?? character));

const moneyClean = (value: number, symbol: string): string => {
  const num = Number(value) || 0;
  const formatted = Number.isInteger(num) ? String(num) : num.toFixed(2);
  return `${symbol}${formatted}`;
};

const resolveRegisterName = (data: TicketData): string => {
  const details = data.paymentDetails;
  const fromDetails =
    (details && (details.cash_register_name || details.register_name || details.caja_name)) || '';
  if (typeof fromDetails === 'string' && fromDetails.trim()) {
    return fromDetails.trim();
  }
  if (data.registerName && data.registerName.trim()) {
    return data.registerName.trim();
  }
  try {
    const raw = window.localStorage.getItem('pos_active_register') || window.localStorage.getItem('pos_register_name') || '';
    if (raw) {
      if (raw.startsWith('{')) {
        const parsed = JSON.parse(raw) as { name?: string; register_name?: string; code?: string };
        const candidate = parsed.name || parsed.register_name || parsed.code || '';
        if (candidate) return String(candidate).trim();
      } else {
        return raw.trim();
      }
    }
  } catch {
    // ignore storage errors
  }
  return 'DTPV-02';
};

const qrMatrix = (text: string): boolean[][] => {
  const qr = QRCode.create(text || 'FOLIO', { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const matrix: boolean[][] = [];
  for (let r = 0; r < size; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < size; c++) {
      row.push(Boolean(data[r * size + c]));
    }
    matrix.push(row);
  }
  return matrix;
};

const folioQrSvg = (folio: string): string => {
  const cleanFolio = (folio || '').trim() || 'SIN-FOLIO';
  const qrPayload = cleanFolio.replace(/-/g, "'");
  const matrix = qrMatrix(qrPayload);
  const count = matrix.length;
  const quiet = 2;
  const totalModules = count + quiet * 2;
  const rects: string[] = [];
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (matrix[r][c]) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`);
      }
    }
  }
  return `<div class="qr-block"><svg class="qr-code" viewBox="0 0 ${totalModules} ${totalModules}" width="84" height="84" shape-rendering="crispEdges" role="img" aria-label="Código QR folio ${escapeHtml(cleanFolio)}"><rect x="0" y="0" width="${totalModules}" height="${totalModules}" fill="#ffffff"/><g fill="#000000">${rects.join('')}</g></svg><div class="qr-folio-label">${escapeHtml(cleanFolio)}</div></div>`;
};

const branchAddress = (branch: Branch): string[] =>
  [
    [branch.street, branch.exterior_number && `No. ${branch.exterior_number}`, branch.interior_number && `Int. ${branch.interior_number}`]
      .filter(Boolean)
      .join(' '),
    [branch.neighborhood, branch.locality, branch.municipality, branch.state, branch.postal_code && `C.P. ${branch.postal_code}`]
      .filter(Boolean)
      .join(', '),
    branch.address ?? '',
  ].filter(Boolean);

export async function generateQrDataUrl(text: string): Promise<string> {
  try {
    return await QRCode.toDataURL(text, { margin: 1, width: 240, color: { dark: '#000000', light: '#ffffff' } });
  } catch {
    return '';
  }
}

function buildPaymentDetailsHtml(data: TicketData): string {
  const details = data.paymentDetails;
  if (!details) return '';
  if (data.paymentMethod === 'mixto' && details.mixed_payments) {
    let rows = '';
    try {
      const payments = JSON.parse(String(details.mixed_payments)) as Array<{ method: string; amount: number }>;
      rows = payments
        .map(
          (payment) =>
            `<div class="row"><span>${escapeHtml(payment.method.replace(/_/g, ' '))}:</span><span>${moneyClean(Number(payment.amount), data.currencySymbol)}</span></div>`
        )
        .join('');
    } catch {
      rows = `<div class="row"><span>Desglose:</span><span>${escapeHtml(String(details.mixed_payments))}</span></div>`;
    }
    return rows ? `<div class="sep-line">${SEP_LINE}</div><div class="center small">Desglose de pago mixto</div>${rows}` : '';
  }
  const lines: string[] = [];
  if (data.paymentMethod === 'tarjeta') {
    lines.push(`<div class="row"><span>Tipo:</span><span>${escapeHtml(details.card_type === 'credito' ? 'Crédito' : 'Débito')}</span></div>`);
    if (details.card_last4) lines.push(`<div class="row"><span>Tarjeta:</span><span>**** ${escapeHtml(String(details.card_last4))}</span></div>`);
    if (details.card_bank) lines.push(`<div class="row"><span>Banco:</span><span>${escapeHtml(String(details.card_bank))}</span></div>`);
    if (details.authorization_number) lines.push(`<div class="row"><span>Aut.:</span><span>${escapeHtml(String(details.authorization_number))}</span></div>`);
    lines.push(`<div class="row"><span>Con NIP:</span><span>${details.nip_mode === 'con_nip' ? 'Sí' : 'No'}</span></div>`);
    if (details.nip_mode === 'sin_nip') {
      if (details.customer_name) lines.push(`<div class="row"><span>Cliente:</span><span>${escapeHtml(String(details.customer_name))}</span></div>`);
      if (details.customer_phone) lines.push(`<div class="row"><span>Tel.:</span><span>${escapeHtml(String(details.customer_phone))}</span></div>`);
      if (details.customer_address) lines.push(`<div>Dom: ${escapeHtml(String(details.customer_address))}</div>`);
      lines.push(`<div class="row"><span>Firmó:</span><span>${details.ticket_signed ? 'Sí' : 'No'}</span></div>`);
    }
  } else if (details.recharge) {
    lines.push(`<div class="row"><span>Recarga:</span><span>${escapeHtml(String(details.company ?? ''))}</span></div>`);
    if (details.phone) lines.push(`<div class="row"><span>Teléfono:</span><span>${escapeHtml(String(details.phone))}</span></div>`);
    if (details.provider_folio) lines.push(`<div class="row"><span>Folio proveedor:</span><span>${escapeHtml(String(details.provider_folio))}</span></div>`);
    if (details.margin_value) lines.push(`<div class="row"><span>Margen:</span><span>${escapeHtml(String(details.margin_value))}</span></div>`);
  } else if (data.paymentMethod === 'transferencia') {
    if (details.receiving_bank_name) lines.push(`<div class="row"><span>Cta. receptora:</span><span>${escapeHtml(String(details.receiving_bank_name))}</span></div>`);
    if (details.transfer_origin_bank) lines.push(`<div class="row"><span>Banco origen:</span><span>${escapeHtml(String(details.transfer_origin_bank))}</span></div>`);
    if (details.transfer_origin_account) lines.push(`<div class="row"><span>Cta. origen:</span><span>${escapeHtml(String(details.transfer_origin_account))}</span></div>`);
    if (details.transfer_concept) lines.push(`<div>Concepto: ${escapeHtml(String(details.transfer_concept))}</div>`);
  }
  return lines.length ? `<div class="sep-line">${SEP_LINE}</div><div class="center small">Detalles de pago</div>${lines.join('')}` : '';
}

function buildWalletHtml(data: TicketData): string {
  const wallet = data.wallet;
  if (!wallet) return '';
  const rows = [
    wallet.redeemed > 0 ? `<div class="row"><span>PAGO MONEDERO:</span><span>-${moneyClean(wallet.redeemed, data.currencySymbol)}</span></div>` : '',
    wallet.change_saved > 0 ? `<div class="row"><span>CAMBIO A MONEDERO:</span><span>${moneyClean(wallet.change_saved, data.currencySymbol)}</span></div>` : '',
    `<div class="row"><span>PUNTOS GANADOS:</span><span>${wallet.points_earned.toFixed(2)} pts</span></div>`,
    `<div class="row"><span>SALDO MONEDERO:</span><span>${moneyClean(wallet.balance, data.currencySymbol)}</span></div>`,
  ];
  return `<div class="sep-line">${SEP_LINE}</div><div class="totals">${rows.join('')}</div>`;
}

function buildTicketBody(data: TicketData): string {
  const paymentLabel =
    data.paymentMethod === 'monedero_electronico'
      ? 'MONEDERO ELECTRONICO'
      : data.paymentMethod === 'mixto'
        ? 'PAGO MIXTO'
        : data.paymentMethod.replace(/_/g, ' ').toUpperCase();

  const registerLabel = resolveRegisterName(data);

  const itemsHtml = data.items
    .map((item) => {
      const clave = (item.barcode || item.sku || '').slice(-4) || '-';
      return `<div class="item-block"><div class="item-desc">${escapeHtml(item.product_name)}</div><div class="item-row"><span class="c-clave">${escapeHtml(clave)}</span><span class="c-cant">${item.quantity}</span><span class="c-precio">${moneyClean(item.unit_price, data.currencySymbol)}</span><span class="c-importe">${moneyClean(item.line_total, data.currencySymbol)}</span></div></div><div class="sep-line">${SEP_LINE}</div>`;
    })
    .join('');

  const addressHtml = branchAddress(data.branch).map((line) => `<div>${escapeHtml(line)}</div>`).join('');
  const logoSource = data.branch?.logo_url || data.logoUrl;
  const logoHtml = logoSource ? `<img class="logo" src="${escapeHtml(logoSource)}" alt="Logotipo" />` : `<div class="center header-logo">Logotipo</div>`;
  const paymentDetailsHtml = buildPaymentDetailsHtml(data);
  const walletHtml = buildWalletHtml(data);
  const discountHtml = data.discount > 0 ? `<div class="row"><span>DESCUENTO:</span><span>-${moneyClean(data.discount, data.currencySymbol)}</span></div>` : '';

  return `<header>${logoHtml}<div class="store-title">${escapeHtml(data.storeName)}</div><div class="store-sub">${addressHtml}${data.branch?.phone ? `<div>${escapeHtml(data.branch.phone)}</div>` : ''}</div></header><div class="sep-line">${SEP_LINE}</div><div class="cols-title">DESCRIPCION</div><div class="cols-header"><span class="c-clave">CLAVE</span><span class="c-cant">CANT</span><span class="c-precio">PREC</span><span class="c-importe">IMP</span></div><div class="sep-line">${SEP_LINE}</div>${itemsHtml}<div class="totals-section">${discountHtml}<div class="total-main"><span>TOTAL, A PAGAR:</span><span>${moneyClean(data.total, data.currencySymbol)}</span></div><div class="payment-method">${escapeHtml(paymentLabel)}</div><div class="payment-line"><span>PAGO CON:</span><span>${moneyClean(data.amountReceived || data.total, data.currencySymbol)}</span></div><div class="payment-line"><span>CAMBIO:</span><span>${moneyClean(data.change, data.currencySymbol)}</span></div></div>${walletHtml}${paymentDetailsHtml}<div class="sep-line">${SEP_LINE}</div><div class="meta-section"><div>${escapeHtml(data.createdAt)}</div><div>F: ${escapeHtml(data.folio)}</div><div>CAJA: ${escapeHtml(registerLabel)}</div><div>Cliente: ${escapeHtml(data.customerName)}</div><div class="attendant">LE ATENDIO: ${escapeHtml(data.sellerName)}</div></div>${folioQrSvg(data.folio)}<div class="thanks-footer">GRACIAS POR SU COMPRA</div><div class="thanks-space-line">&nbsp;</div><div class="thanks-dot-line">.-.</div><div class="ticket-cut-space"></div>`;
}

function buildTicketDocument(data: TicketData): string {
  const width = '46mm';
  const bodyContent = buildTicketBody(data);
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ticket ${escapeHtml(data.folio)}</title><style>
    @page { size: ${width} auto; margin: 0mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; page-break-inside: avoid; }
    html, body { width: 100%; max-width: ${width}; margin: 0; padding: 0; background: #fff; color: #000; }
    body { width: 100%; margin: 0; padding: 1.5mm 2.5mm 2mm 0.5mm; font-family: Arial, Helvetica, sans-serif; font-size: 9.5px; line-height: 1.16; color: #000; -webkit-font-smoothing: none; }
    header { text-align: center; color: #000; }
    .header-logo { font-size: 9.5px; font-weight: 500; margin-bottom: 0.5mm; }
    .logo { display: block; max-width: 100%; max-height: 18mm; margin: 0 auto 0.8mm; object-fit: contain; }
    .store-title { font-size: 10.5px; font-weight: 800; text-transform: uppercase; line-height: 1.15; margin-bottom: 0.5mm; }
    .store-sub { font-size: 9px; font-weight: 500; line-height: 1.15; }
    .sep-line { font-family: 'Courier New', Courier, monospace; font-size: 8px; font-weight: 400; letter-spacing: -0.4px; white-space: nowrap; overflow: hidden; margin: 0.8mm 0; }
    .cols-title { font-size: 9.5px; font-weight: 800; margin-bottom: 0.4mm; }
    .cols-header { display: flex; justify-content: space-between; font-size: 9px; font-weight: 800; }
    .item-block { margin: 0.5mm 0; }
    .item-desc { font-size: 9.5px; font-weight: 700; text-transform: uppercase; word-break: break-word; margin-bottom: 0.3mm; }
    .item-row { display: flex; justify-content: space-between; align-items: baseline; font-size: 9px; }
    .c-clave { width: 22%; font-weight: 400; text-align: left; }
    .c-cant { width: 16%; font-weight: 400; text-align: center; }
    .c-precio { width: 31%; font-weight: 700; text-align: right; }
    .c-importe { width: 31%; font-weight: 400; text-align: right; }
    .totals-section { margin-top: 0.8mm; }
    .total-main { font-size: 11px; font-weight: 800; display: flex; justify-content: space-between; margin-bottom: 0.5mm; }
    .payment-method { font-size: 10px; font-weight: 800; text-transform: uppercase; margin-bottom: 0.5mm; }
    .payment-line { font-size: 10.5px; font-weight: 800; display: flex; justify-content: space-between; margin-bottom: 0.4mm; }
    .row { display: flex; justify-content: space-between; gap: 3px; font-size: 9px; font-weight: 700; margin: 0.4mm 0; }
    .meta-section { margin-top: 0.8mm; font-size: 9px; font-weight: 700; line-height: 1.22; word-break: break-word; }
    .attendant { margin-top: 1mm; font-weight: 800; }
    .center { text-align: center; }
    .small { font-size: 8.5px; font-weight: 700; }
    .qr-block { margin: 1.8mm auto 0.5mm; text-align: center; page-break-inside: avoid; }
    .qr-code { display: block; width: 22mm; height: 22mm; max-width: 100%; margin: 0 auto; }
    .qr-folio-label { margin-top: 0.4mm; font: bold 6.5px 'Courier New', monospace; color: #000; text-align: center; word-break: break-all; }
    .qr-block { margin: 1.8mm auto 0.5mm; text-align: center; page-break-inside: avoid; }
    .qr-code { display: block; width: 22mm; height: 22mm; max-width: 100%; margin: 0 auto; }
    .qr-folio-label { margin-top: 0.4mm; font: bold 6.5px 'Courier New', monospace; color: #000; text-align: center; word-break: break-all; }
    .thanks-footer { margin-top: 2.2mm; margin-bottom: 1mm; font-size: 9.5px; font-weight: 800; text-align: center; text-transform: uppercase; letter-spacing: 0.2px; }
    .thanks-space-line { font-size: 9.5px; line-height: 1.4; }
    .thanks-dot-line { font-size: 9.5px; font-weight: 700; text-align: center; line-height: 1.3; margin-bottom: 0.8mm; }
    .ticket-cut-space { height: 10mm; }
    @media print {
      html, body { width: 100%; max-width: ${width}; margin: 0; }
      .no-print, button { display: none !important; }
    }
  </style></head><body>${bodyContent}</body></html>`;
}

async function silentPrint(html: string): Promise<boolean> {
  const electronAPI = (window as unknown as { electronAPI?: { printTicket: (html: string, options?: { printerName?: string }) => Promise<void> } }).electronAPI;
  if (electronAPI?.printTicket) {
    let savedPrinter = '';
    try { savedPrinter = window.localStorage.getItem('pos_printer_name') ?? ''; } catch { savedPrinter = ''; }
    try {
      await electronAPI.printTicket(html, savedPrinter ? { printerName: savedPrinter } : undefined);
      return true;
    } catch (error) {
      console.error('silentPrint failed', error);
      return false;
    }
  }
  return false;
}

let persistentPrintIframe: HTMLIFrameElement | null = null;

function getOrCreatePrintIframe(): HTMLIFrameElement {
  if (persistentPrintIframe && document.body.contains(persistentPrintIframe)) {
    return persistentPrintIframe;
  }
  const iframe = document.createElement('iframe');
  iframe.id = 'drisred-silent-print-frame';
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.left = '-10000px';
  iframe.style.top = '0';
  iframe.style.width = '200px';
  iframe.style.height = '300px';
  iframe.style.opacity = '0.01';
  iframe.style.pointerEvents = 'none';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  persistentPrintIframe = iframe;
  return iframe;
}

function waitForLogosInDoc(doc: Document, maxWaitMs = 150): Promise<void> {
  const imgs = Array.from(doc.querySelectorAll('img'));
  const pending = imgs.filter((img) => img.src && !img.complete);
  if (pending.length === 0) return Promise.resolve();

  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    let remaining = pending.length;
    const onOneDone = () => {
      remaining -= 1;
      if (remaining <= 0) finish();
    };
    pending.forEach((img) => {
      img.addEventListener('load', onOneDone, { once: true });
      img.addEventListener('error', onOneDone, { once: true });
    });
    window.setTimeout(finish, maxWaitMs);
  });
}

function printHtmlInHiddenIframe(html: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const iframe = getOrCreatePrintIframe();
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) {
      resolve();
      return;
    }

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };

    try {
      win.addEventListener('afterprint', finish, { once: true });
    } catch {}

    doc.open();
    doc.write(html);
    doc.close();

    void waitForLogosInDoc(doc, 160).then(() => {
      window.setTimeout(() => {
        try {
          win.focus();
          win.print();
        } catch {}
        window.setTimeout(finish, 450);
      }, 15);
    });
  });
}

export async function printTicket(data: TicketData): Promise<void> {
  const html = buildTicketDocument(data);
  if (await silentPrint(html)) return;
  await printHtmlInHiddenIframe(html);
}

export async function generateTicketPdfBase64(data: TicketData): Promise<string> {
  const html = buildTicketDocument(data);
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.left = '-9999px';
  iframe.style.top = '0';
  iframe.style.width = '240px';
  iframe.style.height = '600px';
  iframe.style.border = 'none';
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  if (!doc) { document.body.removeChild(iframe); throw new Error('No se pudo crear el documento'); }
  doc.open();
  doc.write(html);
  doc.close();
  await new Promise<void>((resolve) => {
    if (doc.readyState === 'complete') resolve();
    else iframe.addEventListener('load', () => resolve(), { once: true });
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 300));
  const pdf = new jsPDF({ unit: 'mm', format: [46, 297], orientation: 'portrait' });
  const bodyEl = doc.body;
  await pdf.html(bodyEl, {
    callback: () => {},
    x: 1,
    y: 2,
    width: 44,
    windowWidth: 240,
    autoPaging: 'text',
  });
  const base64 = pdf.output('datauristring');
  document.body.removeChild(iframe);
  const commaIndex = base64.indexOf(',');
  return commaIndex >= 0 ? base64.slice(commaIndex + 1) : base64;
}

export function buildTicketText(data: TicketData): string {
  const registerLabel = resolveRegisterName(data);
  const lines: string[] = [];
  lines.push(`*${data.storeName}*`);
  branchAddress(data.branch).forEach((line) => lines.push(line));
  if (data.branch?.phone) lines.push(`Tel: ${data.branch.phone}`);
  lines.push(SEP_LINE);
  lines.push(`Folio: ${data.folio}`);
  lines.push(`Fecha: ${data.createdAt}`);
  lines.push(`CAJA: ${registerLabel}`);
  lines.push(`Vendedor: ${data.sellerName}`);
  lines.push(`Cliente: ${data.customerName}`);
  lines.push(SEP_LINE);
  data.items.forEach((item) => {
    lines.push(item.product_name.toUpperCase());
    lines.push(`${item.quantity} x ${moneyClean(item.unit_price, data.currencySymbol)} = ${moneyClean(item.line_total, data.currencySymbol)}`);
    lines.push(SEP_LINE);
  });
  if (data.discount > 0) lines.push(`DESCUENTO: -${moneyClean(data.discount, data.currencySymbol)}`);
  lines.push(`*TOTAL, A PAGAR: ${moneyClean(data.total, data.currencySymbol)}*`);
  const paymentLabel = data.paymentMethod.replace(/_/g, ' ').toUpperCase();
  lines.push(paymentLabel);
  lines.push(`PAGO CON: ${moneyClean(data.amountReceived || data.total, data.currencySymbol)}`);
  lines.push(`CAMBIO: ${moneyClean(data.change, data.currencySymbol)}`);
  if (data.wallet) {
    if (data.wallet.redeemed > 0) lines.push(`PAGO MONEDERO: -${moneyClean(data.wallet.redeemed, data.currencySymbol)}`);
    if (data.wallet.change_saved > 0) lines.push(`CAMBIO A MONEDERO: ${moneyClean(data.wallet.change_saved, data.currencySymbol)}`);
    lines.push(`PUNTOS GANADOS: ${data.wallet.points_earned.toFixed(2)} pts`);
    lines.push(`SALDO MONEDERO: ${moneyClean(data.wallet.balance, data.currencySymbol)}`);
  }
  lines.push(SEP_LINE);
  lines.push(`LE ATENDIO: ${data.sellerName.toUpperCase()}`);
  lines.push('GRACIAS POR SU COMPRA');
  lines.push('');
  lines.push('.-.');
  return lines.join('\n');
}

export function buildWhatsAppUrl(phone: string, text: string): string {
  const cleanPhone = phone.replace(/\D/g, '');
  const encoded = encodeURIComponent(text);
  return `https://wa.me/${cleanPhone}?text=${encoded}`;
}

export interface CashTicketData {
  branch: Branch;
  logoUrl: string | null;
  storeName: string;
  title: string;
  folio: string;
  qrFolio?: string;
  cashierName: string;
  createdAt: string;
  currencySymbol: string;
  ticketWidth?: '55' | '80';
  rows: { label: string; value: string }[];
  sections?: { heading: string; rows: { label: string; value: string }[] }[];
  resultLabel?: string;
  resultValue?: string;
  resultKind?: 'ok' | 'short' | 'over';
  signatureLine?: boolean;
}

function buildCashTicketDocument(data: CashTicketData): string {
  const width = '46mm';
  const addressHtml = branchAddress(data.branch).map((line) => `<div>${escapeHtml(line)}</div>`).join('');
  const logoSource = data.branch?.logo_url || data.logoUrl;
  const logoHtml = logoSource ? `<img class="logo" src="${escapeHtml(logoSource)}" alt="Logotipo" />` : `<div class="center header-logo">Logotipo</div>`;
  const rowsHtml = data.rows.map((r) => `<div class="row"><span>${escapeHtml(r.label)}</span><span>${escapeHtml(r.value)}</span></div>`).join('');
  const sectionsHtml = (data.sections ?? [])
    .map(
      (s) =>
        `<div class="sep-line">${SEP_LINE}</div><div class="center small">${escapeHtml(s.heading)}</div>${s.rows
          .map((r) => `<div class="row"><span>${escapeHtml(r.label)}</span><span>${escapeHtml(r.value)}</span></div>`)
          .join('')}`
    )
    .join('');
  const resultHtml =
    data.resultLabel && data.resultValue
      ? `<div class="sep-line">${SEP_LINE}</div><div class="row total-main"><span>${escapeHtml(data.resultLabel)}</span><span>${escapeHtml(data.resultValue)}</span></div>`
      : '';
  const qrHtml = data.qrFolio ? folioQrSvg(data.qrFolio) : '';
  const signatureHtml = data.signatureLine
    ? `<div class="sep-line">${SEP_LINE}</div><div style="margin-top:6mm;text-align:center;"><div style="border-top:1px solid #000;width:70%;margin:0 auto;"></div><div class="small" style="margin-top:1mm;">Firma del cajero</div></div>`
    : '';
  const body = `<header>${logoHtml}<div class="store-title">${escapeHtml(data.storeName)}</div><div class="store-sub">${addressHtml}</div></header><div class="sep-line">${SEP_LINE}</div><div class="center small">${escapeHtml(data.title)}</div><div class="sep-line">${SEP_LINE}</div>${rowsHtml}${sectionsHtml}${resultHtml}${qrHtml}${signatureHtml}<div class="thanks-footer">GRACIAS POR SU PREFERENCIA</div><div class="ticket-cut-space"></div>`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(data.title)} ${escapeHtml(data.folio)}</title><style>
    @page { size: ${width} auto; margin: 0mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; page-break-inside: avoid; }
    html, body { width: 100%; max-width: ${width}; margin: 0; padding: 0; background: #fff; color: #000; }
    body { width: 100%; margin: 0; padding: 1.5mm 2.5mm 2mm 0.5mm; font-family: Arial, Helvetica, sans-serif; font-size: 9.5px; line-height: 1.16; color: #000; -webkit-font-smoothing: none; }
    header { text-align: center; color: #000; }
    .header-logo { font-size: 9.5px; font-weight: 500; margin-bottom: 0.5mm; }
    .logo { display: block; max-width: 70%; max-height: 18mm; margin: 0 auto 0.8mm; object-fit: contain; }
    .store-title { font-size: 10.5px; font-weight: 800; text-transform: uppercase; line-height: 1.15; margin-bottom: 0.5mm; }
    .store-sub { font-size: 9px; font-weight: 500; line-height: 1.15; }
    .sep-line { font-family: 'Courier New', Courier, monospace; font-size: 8px; font-weight: 400; letter-spacing: -0.4px; white-space: nowrap; overflow: hidden; margin: 0.8mm 0; }
    .row { display: flex; justify-content: space-between; gap: 3px; font-size: 9px; font-weight: 700; margin: 0.4mm 0; }
    .total-main { font-size: 11px; font-weight: 800; }
    .center { text-align: center; }
    .small { font-size: 8.5px; font-weight: 700; }
    .thanks-footer { margin-top: 2.2mm; margin-bottom: 1mm; font-size: 9.5px; font-weight: 800; text-align: center; text-transform: uppercase; letter-spacing: 0.2px; }
    .ticket-cut-space { height: 10mm; }
    @media print { html, body { width: 100%; max-width: ${width}; margin: 0; } button, .no-print { display: none !important; } }
  </style></head><body>${body}<script>(function(){function p(){try{window.print()}catch(e){}}if(document.readyState==='complete'){setTimeout(p,150)}else{window.addEventListener('load',function(){setTimeout(p,150)})}})();<\/script></body></html>`;
}

export async function printCashTicket(data: CashTicketData): Promise<void> {
  const html = buildCashTicketDocument(data);
  if (await silentPrint(html)) return;
  await printHtmlInHiddenIframe(html);
}
