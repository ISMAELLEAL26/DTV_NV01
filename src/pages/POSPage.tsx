import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useDeviceMode } from '@/lib/deviceMode';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { formatCurrency, generateFolio } from '@/lib/format';
import { PROGRAM_LOGO } from '@/lib/branding';
import { parseGranelQrForCart } from '@/lib/granelQr';
import { printTicket, buildTicketText, buildWhatsAppUrl, generateQrDataUrl, generateTicketPdfBase64, type TicketData } from '@/components/TicketPrint';
import POSSubMenu from '@/components/POSSubMenu';
import PhoneDigitsInput from '@/components/PhoneDigitsInput';
import type { Product, ProductBranchPrice, ProductPresentation, SaleItem, Customer, Ad, BankAccount, WalletSaleResult } from '@/lib/types';
import { effectivePrices } from '@/lib/branchPrices';
import Button from '@/components/Button';
import { SearchInput, Spinner } from '@/components/ui';
import { searchAndRank } from '@/lib/search';
import Modal from '@/components/Modal';
import ExtensionBridgeTest, { type RechargeResult, type RechargeServiceData } from '@/components/ExtensionBridgeTest';
import { Field, Input, Select, Textarea } from '@/components/Field';
import {
  Plus, Minus, Trash2, ShoppingCart, X, Image as ImageIcon,
  CreditCard, Banknote, ArrowLeftRight, Ticket, WalletCards, FileCheck2,
  UserPlus, CheckCircle2, AlertTriangle, ScanLine, Building2, Upload, Landmark,
  Lock, MessageCircle, Mail, Camera,
} from 'lucide-react';

const safeArray = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

interface CartItem extends SaleItem {
  stock: number;
  image_url: string | null;
  sku: string | null;
  tax_rate: number;
  ieps_rate: number;
  bulk: boolean;
  presentation_id: string | null;
  pieces_per_unit: number;
  barcode: string | null;
}

const forceCloseTicketPopup = (popupRef: { current: Window | null }) => {
  const win = popupRef.current;
  if (win) {
    try {
      if (!win.closed) {
        try { win.close(); } catch {}
      }
    } catch {}
  }
  popupRef.current = null;
};

const openAndPrintTicket = (data: TicketData, popupRef: { current: Window | null }) => {
  forceCloseTicketPopup(popupRef);
  const origOpen = window.open;
  const openedWins: Window[] = [];
  window.open = function (...args: Parameters<typeof window.open>) {
    const win = origOpen.apply(window, args);
    if (win) {
      openedWins.push(win);
      popupRef.current = win;
    }
    return win;
  };
  void Promise.resolve(printTicket(data)).finally(() => {
    window.open = origOpen;
    const closeAllOpened = () => {
      for (const w of openedWins) {
        try { w.close(); } catch {}
      }
      if (openedWins.includes(popupRef.current as Window)) {
        popupRef.current = null;
      }
    };
    for (const w of openedWins) {
      try {
        w.addEventListener('afterprint', () => {
          closeAllOpened();
          try { window.focus(); } catch {}
        });
      } catch {}
    }
    const onReturnFocus = () => {
      closeAllOpened();
      window.removeEventListener('focus', onReturnFocus);
    };
    window.addEventListener('focus', onReturnFocus);
    window.setTimeout(() => {
      window.removeEventListener('focus', onReturnFocus);
    }, 15000);
    window.setTimeout(() => {
      closeAllOpened();
      try { window.focus(); } catch {}
    }, 800);
  });
};

const playScanBeep = () => {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-12, ctx.currentTime);
    compressor.knee.setValueAtTime(6, ctx.currentTime);
    compressor.ratio.setValueAtTime(6, ctx.currentTime);
    compressor.attack.setValueAtTime(0.002, ctx.currentTime);
    compressor.release.setValueAtTime(0.05, ctx.currentTime);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.001, ctx.currentTime);
    masterGain.gain.exponentialRampToValueAtTime(0.95, ctx.currentTime + 0.005);
    masterGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.105);

    const oscMain = ctx.createOscillator();
    oscMain.type = 'square';
    oscMain.frequency.setValueAtTime(2450, ctx.currentTime);

    const oscHarmonic = ctx.createOscillator();
    oscHarmonic.type = 'sawtooth';
    oscHarmonic.frequency.setValueAtTime(3680, ctx.currentTime);

    const harmonicGain = ctx.createGain();
    harmonicGain.gain.setValueAtTime(0.45, ctx.currentTime);

    oscMain.connect(masterGain);
    oscHarmonic.connect(harmonicGain);
    harmonicGain.connect(masterGain);

    masterGain.connect(compressor);
    compressor.connect(ctx.destination);

    oscMain.start(ctx.currentTime);
    oscHarmonic.start(ctx.currentTime);
    oscMain.stop(ctx.currentTime + 0.11);
    oscHarmonic.stop(ctx.currentTime + 0.11);

    oscMain.onended = () => {
      void ctx.close().catch(() => {});
    };
  } catch {
    // Ignorar si el navegador bloquea el audio
  }
};

const calculateLineTotal = (quantity: number, unitPrice: number, discount = 0): number => {
  const safeDiscount = Math.min(100, Math.max(0, discount));
  return quantity * unitPrice * (1 - safeDiscount / 100);
};

const cartLineKey = (item: Pick<CartItem, 'product_id' | 'presentation_id'>): string => item.presentation_id ?? item.product_id ?? '';

const piecesInCart = (cart: CartItem[], productId: string, excludeKey?: string): number =>
  safeArray<CartItem>(cart)
    .filter((i) => i.product_id === productId && cartLineKey(i) !== excludeKey)
    .reduce((sum, i) => sum + i.quantity * i.pieces_per_unit, 0);

const PAYMENT_METHODS = [
  { value: 'efectivo', label: 'Efectivo', icon: <Banknote size={17} /> },
  { value: 'tarjeta', label: 'Tarjeta', icon: <CreditCard size={17} /> },
  { value: 'transferencia', label: 'Transferencia', icon: <ArrowLeftRight size={17} /> },
  { value: 'vale', label: 'Vale', icon: <Ticket size={17} /> },
  { value: 'cheque', label: 'Cheque', icon: <FileCheck2 size={17} /> },
  { value: 'credito', label: 'Crédito', icon: <WalletCards size={17} />, requiresCustomer: true },
  { value: 'monedero_electronico', label: 'Monedero electrónico', icon: <WalletCards size={17} />, requiresCustomer: true },
  { value: 'mixto', label: 'Pago mixto', icon: <ArrowLeftRight size={17} /> },
];

let vozActiva = true;

function configurarVozPos(activa: boolean): void {
  vozActiva = activa;
  if (!activa && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignorar
    }
  }
}

function formatearPesosCorto(monto: number): string {
  const num = Number(monto) || 0;
  const esEntero = Math.abs(num - Math.round(num)) < 0.001;
  const textoNum = esEntero ? String(Math.round(num)) : num.toFixed(2).replace('.', ' punto ');
  const unidad = Math.abs(num - 1) < 0.001 ? 'peso' : 'pesos';
  return `${textoNum} ${unidad}`;
}

function hablarPos(frase: string, rate = 1.05): void {
  if (!vozActiva || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    if (synth.paused) synth.resume();
    if (synth.speaking) synth.cancel();

    const utterance = new SpeechSynthesisUtterance(frase);
    utterance.lang = 'es-MX';
    utterance.rate = rate;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    const voces = synth.getVoices ? synth.getVoices() : [];
    const vozEs =
      voces.find((v) => v.lang && v.lang.toLowerCase().includes('es-mx')) ||
      voces.find((v) => v.lang && v.lang.toLowerCase().startsWith('es')) ||
      null;
    if (vozEs) {
      utterance.voice = vozEs;
      if (vozEs.lang) utterance.lang = vozEs.lang;
    }

    window.setTimeout(() => {
      try {
        if (synth.paused) synth.resume();
        synth.speak(utterance);
      } catch {
        // ignorar
      }
    }, 30);
  } catch {
    // ignorar
  }
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  try {
    window.speechSynthesis.getVoices();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', () => {
        try {
          window.speechSynthesis.getVoices();
        } catch {
          // ignorar
        }
      });
    }
  } catch {
    // ignorar
  }
}

function hablarProductoPos(nombreProducto: string, precio: number): void {
  hablarPos(`${nombreProducto.trim()} ${formatearPesosCorto(precio)}`);
}

function hablarTotalPos(total: number): void {
  hablarPos(`Total a pagar ${formatearPesosCorto(total)}`);
}

function hablarPagoPos(recibido: number, cambio = 0): void {
  const base = `Has recibido ${formatearPesosCorto(recibido)}`;
  if (cambio > 0) {
    hablarPos(`${base}, cambio ${formatearPesosCorto(cambio)}`);
  } else {
    hablarPos(base);
  }
}

function hablarGraciasPos(): void {
  hablarPos('Gracias por su compra');
}

export default function POSPage() {
  const { user, profile, currentBranch } = useAuth();
  const { mode } = useDeviceMode();
  const [products, setProducts] = useState<Product[]>([]);
  const [presentations, setPresentations] = useState<ProductPresentation[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [ads, setAds] = useState<Ad[]>([]);
  const [adIndex, setAdIndex] = useState(0);
  const [taxRate, setTaxRate] = useState(0.16);
  const [currencySymbol, setCurrencySymbol] = useState('$');
  const [ticketWidth, setTicketWidth] = useState<'55' | '80'>('80');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [selectedBankAccount, setSelectedBankAccount] = useState<BankAccount | null>(null);
  const [cardType, setCardType] = useState<'debito' | 'credito'>('debito');
  const [cardLast4, setCardLast4] = useState('');
  const [cardBank, setCardBank] = useState('');
  const [authorizationNumber, setAuthorizationNumber] = useState('');
  const [nipMode, setNipMode] = useState<'con_nip' | 'sin_nip'>('con_nip');
  const [noNipName, setNoNipName] = useState('');
  const [noNipAddress, setNoNipAddress] = useState('');
  const [noNipPhone, setNoNipPhone] = useState('');
  const [ticketSigned, setTicketSigned] = useState<'si' | 'no'>('no');
  const [transferOriginBank, setTransferOriginBank] = useState('');
  const [transferConcept, setTransferConcept] = useState('');
  const [transferOriginAccount, setTransferOriginAccount] = useState('');
  const [transferReceipt, setTransferReceipt] = useState<File | null>(null);
  const [paymentMethod, setPaymentMethod] = useState('efectivo');
  const [amountReceived, setAmountReceived] = useState('');
  const [discount, setDiscount] = useState('');
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [customerSearchOpen, setCustomerSearchOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [walletPhone, setWalletPhone] = useState('');
  const [walletError, setWalletError] = useState<string | null>(null);
  const [walletLookupBusy, setWalletLookupBusy] = useState(false);
  const [walletRedeem, setWalletRedeem] = useState('');
  const [saveChangeToWallet, setSaveChangeToWallet] = useState(false);
  const [changeToWallet, setChangeToWallet] = useState('');
  const [walletPinOpen, setWalletPinOpen] = useState(false);
  const [walletPinCode, setWalletPinCode] = useState('');
  const [walletPinSending, setWalletPinSending] = useState(false);
  const [walletPinVerifying, setWalletPinVerifying] = useState(false);
  const [walletPinError, setWalletPinError] = useState<string | null>(null);
  const [walletVerificationId, setWalletVerificationId] = useState<string | null>(null);
  const [mixedMethods, setMixedMethods] = useState<string[]>(['efectivo', 'tarjeta']);
  const [mixedAmounts, setMixedAmounts] = useState<Record<string, string>>({ efectivo: '', tarjeta: '' });
  const [processing, setProcessing] = useState(false);
  const [lastSale, setLastSale] = useState<TicketData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanAlert, setScanAlert] = useState<string | null>(null);
  const [turnChecked, setTurnChecked] = useState(false);
  const [sendEmail, setSendEmail] = useState('');
  const [sendPhone, setSendPhone] = useState('');
  const [sending, setSending] = useState(false);
  const [sendStatus, setSendStatus] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState<string>('');
  const [saleStartedAt, setSaleStartedAt] = useState<number | null>(null);
  const [saleElapsed, setSaleElapsed] = useState(0);
  const [pendingRecharge, setPendingRecharge] = useState<RechargeServiceData | null>(null);
  const [executeRecharge, setExecuteRecharge] = useState<RechargeServiceData | null>(null);
  const [rechargeTransactionId, setRechargeTransactionId] = useState<string | null>(null);
  const [rechargeConfirmation, setRechargeConfirmation] = useState<{ result: RechargeResult; reason: string } | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const ticketPopupRef = useRef<Window | null>(null);
  const realMenuBtnRef = useRef<HTMLDivElement | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraFrameRef = useRef<number | null>(null);
  const cameraDetectedRef = useRef(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const lastScanRef = useRef<{ code: string; time: number } | null>(null);
  const [bulkProduct, setBulkProduct] = useState<Product | null>(null);
  const [selectedCartKey, setSelectedCartKey] = useState<string | null>(null);
  const [bulkQuantity, setBulkQuantity] = useState('1');
  const [bulkAmount, setBulkAmount] = useState('');
  const [allowAdminSellWithoutStock, setAllowAdminSellWithoutStock] = useState(false);
  const [rechargeDepartmentId, setRechargeDepartmentId] = useState('');
  const [rechargeMarginType, setRechargeMarginType] = useState('porcentaje');
  const [rechargeMarginValue, setRechargeMarginValue] = useState(0);
  const [newCustomerOpen, setNewCustomerOpen] = useState(false);
  const [ncName, setNcName] = useState('');
  const [ncPaterno, setNcPaterno] = useState('');
  const [ncMaterno, setNcMaterno] = useState('');
  const [ncPhone, setNcPhone] = useState('');
  const [ncCalle, setNcCalle] = useState('');
  const [ncNumero, setNcNumero] = useState('');
  const [ncColonia, setNcColonia] = useState('');
  const [ncPoblacion, setNcPoblacion] = useState('');
  const [ncMunicipio, setNcMunicipio] = useState('');
  const [ncSaving, setNcSaving] = useState(false);
  const [ncError, setNcError] = useState<string | null>(null);

  const isAdmin = profile?.role?.permissions?.includes('all') ?? false;
  const canSellWithoutStock = isAdmin && allowAdminSellWithoutStock;

  const subMenu = POSSubMenu({ onTurnChange: () => loadProducts() });
  const activeRegister = subMenu.activeRegister;

  useEffect(() => {
    if (!subMenu.loadingTurn && activeRegister && !saleStartedAt && !subMenu.welcomeOpen) {
      setSaleElapsed(0);
      setSaleStartedAt(Date.now());
    }
  }, [subMenu.loadingTurn, activeRegister, saleStartedAt, subMenu.welcomeOpen]);

  const closeSaleCompletedAndFocus = useCallback(() => {
    forceCloseTicketPopup(ticketPopupRef);
    setLastSale(null);
    setSendStatus(null);
    window.setTimeout(() => {
      try { window.focus(); } catch {}
      searchInputRef.current?.focus();
    }, 40);
  }, []);

  useEffect(() => {
    const onAfterPrint = () => {
      forceCloseTicketPopup(ticketPopupRef);
    };
    window.addEventListener('afterprint', onAfterPrint);
    return () => window.removeEventListener('afterprint', onAfterPrint);
  }, []);

  const subtotal = cart.reduce((s, i) => s + i.line_total, 0);
  const discountVal = parseFloat(discount) || 0;
  const total = Math.max(0, subtotal - discountVal);
  const tax = cart.reduce((sum, item) => {
    const rate = (Number(item.tax_rate ?? 0) + Number(item.ieps_rate ?? 0)) / 100;
    return sum + (rate > 0 ? item.line_total - (item.line_total / (1 + rate)) : 0);
  }, 0);
  const received = parseFloat(amountReceived) || 0;
  const walletBalance = Number(selectedCustomer?.saldo_monedero ?? 0);
  const walletRedeemValue = paymentMethod === 'monedero_electronico' || (paymentMethod === 'mixto' && mixedMethods.includes('monedero_electronico'))
    ? Math.min(Math.max(0, parseFloat(walletRedeem) || 0), walletBalance, total)
    : 0;
  const mixedAllocated = paymentMethod === 'mixto'
    ? mixedMethods.reduce((sum, method) => sum + (Number(mixedAmounts[method]) || 0), 0)
    : 0;
  const amountDue = paymentMethod === 'mixto' ? Math.max(0, total - mixedAllocated) : Math.max(0, total - walletRedeemValue);
  const change = paymentMethod === 'efectivo' ? Math.max(0, received - amountDue) : 0;
  const changeToWalletValue = saveChangeToWallet ? Math.min(Math.max(0, Number(changeToWallet) || 0), change) : 0;

  const clearCart = useCallback(() => {
    setCart([]);
    setSelectedCustomer(null);
    setSelectedBankAccount(null);
    setPaymentMethod('efectivo');
    setCardLast4('');
    setCardBank('');
    setAuthorizationNumber('');
    setNipMode('con_nip');
    setNoNipName('');
    setNoNipAddress('');
    setNoNipPhone('');
    setTicketSigned('no');
    setTransferOriginBank('');
    setTransferConcept('');
    setTransferOriginAccount('');
    setTransferReceipt(null);
    setDiscount('');
    setAmountReceived('');
    setWalletPhone('');
    setWalletError(null);
    setWalletRedeem('');
    setSaveChangeToWallet(false);
    setChangeToWallet('');
    setMixedMethods(['efectivo', 'tarjeta']);
    setMixedAmounts({ efectivo: '', tarjeta: '' });
  }, []);

  const startNewSale = useCallback(() => {
    clearCart();
    setError(null);
    setSaleElapsed(0);
    setSaleStartedAt(Date.now());
  }, [clearCart]);

  const [stockMap, setStockMap] = useState<Map<string, number>>(new Map());

  const loadProducts = useCallback(async () => {
    if (!currentBranch) return;
    const allProducts: Product[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from('products')
        .select('*, category:categories(*)')
        .eq('active', true)
        .order('name')
        .range(from, from + 999);
      if (error) { console.error(error); setError('No se pudo completar la operación. Revisa los datos e intenta de nuevo.'); return; }
      allProducts.push(...safeArray<Product>(data));
      if (safeArray(data).length < 1000) break;
    }
    const allStock: { product_id: string; quantity: number }[] = [];
    for (let from = 0; ; from += 1000) {
      const { data: stockPage, error: stockErr } = await supabase
        .from('product_stock')
        .select('product_id, quantity')
        .eq('branch_id', currentBranch.id)
        .range(from, from + 999);
      if (stockErr) {
        console.error(stockErr);
        setError('No se pudo consultar la existencia de esta sucursal.');
        setLoading(false);
        return;
      }
      allStock.push(...safeArray<{ product_id: string; quantity: number }>(stockPage));
      if (safeArray(stockPage).length < 1000) break;
    }
    const sMap = new Map<string, number>();
    allStock.forEach((s) => { sMap.set(s.product_id, Number(s.quantity)); });
    const { data: presentationData, error: presentationErr } = await supabase
      .from('product_presentations')
      .select('*')
      .eq('active', true);
    if (presentationErr) {
      console.error(presentationErr);
      setError('No se pudieron cargar las presentaciones de venta.');
      setLoading(false);
      return;
    }
    const branchPriceRows: ProductBranchPrice[] = [];
    for (let from = 0; ; from += 1000) {
      const { data: pricePage, error: priceErr } = await supabase
        .from('product_branch_prices')
        .select('*')
        .eq('branch_id', currentBranch.id)
        .range(from, from + 999);
      if (priceErr) {
        console.error(priceErr);
        setError('No se pudieron cargar los precios de esta sucursal.');
        setLoading(false);
        return;
      }
      branchPriceRows.push(...safeArray<ProductBranchPrice>(pricePage));
      if (safeArray(pricePage).length < 1000) break;
    }
    const branchPriceByProduct = new Map(branchPriceRows.map((r) => [r.product_id, r]));
    setPresentations(safeArray<ProductPresentation>(presentationData).map((p) => ({ ...p, pieces: Number(p.pieces), sale_price: Number(p.sale_price) })));
    setProducts(allProducts.map((p) => ({ ...p, ...effectivePrices(p, branchPriceByProduct.get(p.id)) })));
    setStockMap(sMap);
    setLoading(false);
  }, [currentBranch]);

  const loadAds = useCallback(async () => {
    const { data } = await supabase
      .from('ads')
      .select('*')
      .eq('active', true)
      .order('sort_order');
    setAds(safeArray<Ad>(data));
  }, []);

  const loadSettings = useCallback(async () => {
    const { data } = await supabase.from('settings').select('key, value');
    const map: Record<string, string> = {};
    safeArray<{ key: string; value: string }>(data).forEach((r) => { map[r.key] = r.value; });
    setTaxRate(parseFloat(map.tax_rate ?? '0.16'));
    setCurrencySymbol(map.currency_symbol ?? '$');
    setTicketWidth(map.ticket_width === '55' ? '55' : '80');
    setAllowAdminSellWithoutStock(map.allow_admin_sell_without_stock === 'true');
    setRechargeDepartmentId(map.recharge_department_id ?? '');
    setRechargeMarginType(map.recharge_margin_type ?? 'porcentaje');
    setRechargeMarginValue(Number(map.recharge_margin_value ?? 0));
  }, []);

  const loadCustomers = useCallback(async () => {
    const { data } = await supabase.from('customers').select('*').order('name').limit(200);
    setCustomers(safeArray<Customer>(data));
  }, []);

  const loadBankAccounts = useCallback(async () => {
    const { data } = await supabase.from('bank_accounts').select('*').eq('active', true).order('bank_name');
    setBankAccounts(safeArray<BankAccount>(data));
  }, []);

  useEffect(() => {
    loadProducts();
    loadAds();
    loadSettings();
    loadCustomers();
    loadBankAccounts();
  }, [loadProducts, loadAds, loadSettings, loadCustomers, loadBankAccounts]);

  return null;
}
