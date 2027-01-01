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
import { QuickEmailInput } from '@/components/QuickEmailInput';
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
  Lock, MessageCircle, Mail, Camera, Sparkles,
} from 'lucide-react';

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

interface WelcomeCustomerData {
  customer: Customer;
  storeName: string;
  logoUrl: string;
  emailStatus: 'sending' | 'sent' | 'failed';
  emailError?: string | null;
}

const WELCOME_EMAIL_WEBHOOK_URL =
  (import.meta.env.VITE_WELCOME_EMAIL_WEBHOOK_URL as string | undefined)?.trim() || '';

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
  }
};

const calculateLineTotal = (quantity: number, unitPrice: number, discount = 0): number => {
  const safeDiscount = Math.min(100, Math.max(0, discount));
  return quantity * unitPrice * (1 - safeDiscount / 100);
};

const cartLineKey = (item: Pick<CartItem, 'product_id' | 'presentation_id'>): string => item.presentation_id ?? item.product_id ?? '';

const piecesInCart = (cart: CartItem[], productId: string, excludeKey?: string): number => cart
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
    if (synth.paused) {
      synth.resume();
    }
    if (synth.speaking) {
      synth.cancel();
    }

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
      }
    }, 30);
  } catch {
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
        }
      });
    }
  } catch {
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

function resolveStoreLogoUrl(branchLogoUrl?: string | null): string {
  const raw = (branchLogoUrl || PROGRAM_LOGO || '').trim();
  if (!raw) return `${window.location.origin}${PROGRAM_LOGO}`;
  if (/^https?:\/\//i.test(raw)) return raw;
  return `${window.location.origin}${raw.startsWith('/') ? '' : '/'}${raw}`;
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
  const [ncEmail, setNcEmail] = useState('');
  const [ncCalle, setNcCalle] = useState('');
  const [ncNumero, setNcNumero] = useState('');
  const [ncColonia, setNcColonia] = useState('');
  const [ncPoblacion, setNcPoblacion] = useState('');
  const [ncMunicipio, setNcMunicipio] = useState('');
  const [ncSaving, setNcSaving] = useState(false);
  const [ncError, setNcError] = useState<string | null>(null);
  const [welcomeCustomer, setWelcomeCustomer] = useState<WelcomeCustomerData | null>(null);
  const [resendingWelcome, setResendingWelcome] = useState(false);

  const isAdmin = profile?.role?.permissions?.includes('all') ?? false;
  const canEditCustomer = isAdmin;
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

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !checkoutOpen && !lastSale && !welcomeCustomer) {
        startNewSale();
        return;
      }
      if (event.key !== 'Enter') return;
      if (welcomeCustomer) {
        event.preventDefault();
        event.stopPropagation();
        setWelcomeCustomer(null);
        return;
      }
      if (lastSale) {
        const target = event.target as HTMLElement | null;
        const tagName = target?.tagName?.toUpperCase() ?? '';
        const isSendField = tagName === 'INPUT' || tagName === 'TEXTAREA';
        if (!isSendField) {
          event.preventDefault();
          event.stopPropagation();
          closeSaleCompletedAndFocus();
        }
        return;
      }
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName?.toUpperCase() ?? '';
      const isFormField =
        tagName === 'INPUT' ||
        tagName === 'TEXTAREA' ||
        tagName === 'SELECT' ||
        Boolean(target?.isContentEditable);
      if (isFormField) {
        if (checkoutOpen && tagName === 'INPUT' && (target as HTMLInputElement)?.id !== 'pos-amount-received') {
          event.preventDefault();
          if (!processing && !walletPinSending) void attemptSale();
        } else if (
          !checkoutOpen &&
          activeRegister &&
          cart.length > 0 &&
          (target as HTMLInputElement)?.id === 'pos-search-input' &&
          search.trim() === ''
        ) {
          event.preventDefault();
          event.stopPropagation();
          hablarTotalPos(total);
          setCheckoutOpen(true);
        }
        return;
      }
      event.preventDefault();
      if (checkoutOpen) {
        if (!processing && !walletPinSending) void attemptSale();
        return;
      }
      if (!saleStartedAt) {
        startNewSale();
        return;
      }
      if (cart.length > 0 && activeRegister) {
        hablarTotalPos(total);
        setCheckoutOpen(true);
      }
    };
    window.addEventListener('keydown', handleShortcut, true);
    return () => window.removeEventListener('keydown', handleShortcut, true);
  }, [checkoutOpen, lastSale, welcomeCustomer, processing, walletPinSending, saleStartedAt, cart.length, activeRegister, search, closeSaleCompletedAndFocus]);

  useEffect(() => {
    if (!checkoutOpen) return;
    const timer = window.setTimeout(() => document.getElementById('pos-amount-received')?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, [checkoutOpen, paymentMethod]);

  useEffect(() => {
    if (!saleStartedAt) return;
    const update = () => setSaleElapsed(Math.max(0, Math.floor((Date.now() - saleStartedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [saleStartedAt]);

  useEffect(() => () => {
    if (scanTimerRef.current !== null) window.clearTimeout(scanTimerRef.current);
  }, []);

  useEffect(() => {
    if (!scannerOpen) return;

    let cancelled = false;
    cameraDetectedRef.current = false;
    setCameraError(null);

    const stopCamera = () => {
      if (cameraFrameRef.current !== null) {
        window.cancelAnimationFrame(cameraFrameRef.current);
        cameraFrameRef.current = null;
      }
      if (cameraStreamRef.current) {
        cameraStreamRef.current.getTracks().forEach((t) => t.stop());
        cameraStreamRef.current = null;
      }
    };

    const runCamera = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setCameraError('Este dispositivo no permite acceder a la cámara.');
          return;
        }
        let chosenDeviceId: string | undefined;
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = devices.filter((d) => d.kind === 'videoinput');
          const backCams = videoInputs.filter((d) =>
            /back|rear|environment|trasera|principal|main/i.test(d.label) &&
            !/ultra|wide|gran angular|0\.5|macro|depth/i.test(d.label)
          );
          const candidate = backCams[backCams.length - 1] ?? videoInputs.find((d) => /back|rear|environment|trasera/i.test(d.label)) ?? videoInputs[videoInputs.length - 1];
          if (candidate?.deviceId) {
            chosenDeviceId = candidate.deviceId;
          }
        } catch {
        }

        const videoConstraints: MediaTrackConstraints = chosenDeviceId
          ? {
              deviceId: { exact: chosenDeviceId },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            }
          : {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            };

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
          });
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        cameraStreamRef.current = stream;
        const videoEl = cameraVideoRef.current;
        if (!videoEl) return;
        videoEl.srcObject = stream;
        await videoEl.play();

        const DetectorCtor = (window as unknown as {
          BarcodeDetector?: new (opts?: { formats?: string[] }) => {
            detect: (src: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
          };
        }).BarcodeDetector;

        if (!DetectorCtor) {
          setCameraError('El lector de códigos no es compatible con este navegador.');
          return;
        }

        let detector: InstanceType<NonNullable<typeof DetectorCtor>>;
        try {
          detector = new DetectorCtor({
            formats: ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'codabar', 'itf', 'data_matrix'],
          });
        } catch {
          detector = new DetectorCtor();
        }

        let busy = false;
        const step = async () => {
          if (cancelled || cameraDetectedRef.current) return;
          const el = cameraVideoRef.current;
          if (el && !busy && el.readyState >= 2) {
            busy = true;
            try {
              const list = await detector.detect(el);
              const found = list.find((item) => item.rawValue && item.rawValue.trim())?.rawValue?.trim();
              if (found && !cameraDetectedRef.current) {
                cameraDetectedRef.current = true;
                playScanBeep();
                stopCamera();
                setScannerOpen(false);
                void handleScan(found, true);
                return;
              }
            } catch {
            } finally {
              busy = false;
            }
          }
          if (!cancelled && !cameraDetectedRef.current) {
            cameraFrameRef.current = window.requestAnimationFrame(step);
          }
        };

        cameraFrameRef.current = window.requestAnimationFrame(step);
      } catch {
        if (!cancelled) {
          setCameraError('No se pudo abrir la cámara. Revisa los permisos.');
        }
      }
    };

    void runCamera();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [scannerOpen]);

  useEffect(() => {
    if (!subMenu.loadingTurn && !turnChecked && !subMenu.welcomeOpen) {
      setTurnChecked(true);
      if (!activeRegister) {
        subMenu.setWelcomeOpen(true);
      }
    }
  }, [subMenu.loadingTurn, activeRegister, turnChecked, subMenu.welcomeOpen]);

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
      allProducts.push(...((data as Product[]) ?? []));
      if ((data ?? []).length < 1000) break;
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
      allStock.push(...((stockPage as { product_id: string; quantity: number }[]) ?? []));
      if ((stockPage ?? []).length < 1000) break;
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
      branchPriceRows.push(...((pricePage as ProductBranchPrice[]) ?? []));
      if ((pricePage ?? []).length < 1000) break;
    }
    const branchPriceByProduct = new Map(branchPriceRows.map((r) => [r.product_id, r]));
    setPresentations(((presentationData as ProductPresentation[]) ?? []).map((p) => ({ ...p, pieces: Number(p.pieces), sale_price: Number(p.sale_price) })));
    setProducts(allProducts.map((p) => ({ ...p, ...effectivePrices(p, branchPriceByProduct.get(p.id)) })));
    setStockMap(sMap);
    setLoading(false);
  }, [currentBranch]);

  const [stockMap, setStockMap] = useState>(new Map());

  const loadAds = useCallback(async () => {
    const { data } = await supabase
      .from('ads')
      .select('*')
      .eq('active', true)
      .order('sort_order');
    setAds((data as Ad[]) ?? []);
  }, []);

  const loadSettings = useCallback(async () => {
    const { data } = await supabase.from('settings').select('key, value');
    const map: Record<string, string> = {};
    (data ?? []).forEach((r: { key: string; value: string }) => { map[r.key] = r.value; });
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
    setCustomers((data as Customer[]) ?? []);
  }, []);

  const loadBankAccounts = useCallback(async () => {
    const { data } = await supabase.from('bank_accounts').select('*').eq('active', true).order('bank_name');
    setBankAccounts((data as BankAccount[]) ?? []);
  }, []);

  useEffect(() => {
    loadProducts();
    loadAds();
    loadSettings();
    loadCustomers();
    loadBankAccounts();
  }, [loadProducts, loadAds, loadSettings, loadCustomers, loadBankAccounts]);

  useEffect(() => {
    if (ads.length <= 1) return;
    const t = setInterval(() => setAdIndex((i) => (i + 1) % ads.length), 6000);
    return () => clearInterval(t);
  }, [ads.length]);

  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    if (/^\d{6,14}$/.test(trimmed)) {
      setDebouncedSearch(trimmed);
      return;
    }
    const timer = window.setTimeout(() => setDebouncedSearch(search), 110);
    return () => window.clearTimeout(timer);
  }, [search]);

  const searchEntries = useMemo(() => {
    const query = debouncedSearch.trim();
    if (!query) return [];
    const productEntries = searchAndRank(query, products, (p) => [p.name, p.sku, p.barcode, p.barcode_2])
      .map((product) => ({ key: product.id, product, presentation: null as ProductPresentation | null }));
    const productById = new Map(products.map((p) => [p.id, p]));
    const presentationRows = presentations.flatMap((presentation) => {
      const product = productById.get(presentation.product_id);
      return product ? [{ presentation, product }] : [];
    });
    const presentationEntries = searchAndRank(query, presentationRows, (row) => [row.presentation.name, row.presentation.code, row.product.name])
      .map((row) => ({ key: row.presentation.id, product: row.product, presentation: row.presentation }));
    return [...productEntries, ...presentationEntries];
  }, [products, presentations, debouncedSearch]);

  const getAvailableStock = (product: Product, availableStock = stockMap): number => (
    product.track_inventory ? availableStock.get(product.id) ?? 0 : Number.POSITIVE_INFINITY
  );

  const refreshProductStock = async (productId: string): Promise | null> => {
    if (!currentBranch) return null;
    const { data, error } = await supabase
      .from('product_stock')
      .select('product_id, quantity')
      .eq('product_id', productId)
      .eq('branch_id', currentBranch.id)
      .maybeSingle();
    if (error) {
      console.error(error);
      return null;
    }
    const nextStockMap = new Map(stockMap);
    nextStockMap.set(productId, Number(data?.quantity ?? 0));
    setStockMap(nextStockMap);
    return nextStockMap;
  };

  const focusScanInput = (openKeyboard = true) => {
    if (!openKeyboard) return;
    if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      return;
    }
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
  };

  const addScannedGranelToCart = (
    product: Product,
    grams: number,
    kg: number,
    amount: number,
    availableStock = stockMap,
  ) => {
    const unitLower = String(product.unit ?? '').trim().toLowerCase();
    const isGramsUnit = unitLower === 'g' || unitLower === 'gr' || unitLower === 'gramo' || unitLower === 'gramos';
    const quantity = isGramsUnit
      ? Math.max(0.001, grams > 0 ? grams : Number((kg * 1000).toFixed(3)))
      : Math.max(0.001, kg > 0 ? kg : Number((grams / 1000).toFixed(4)));

    const stock = getAvailableStock(product, availableStock);
    if (quantity > stock && !canSellWithoutStock) {
      const msg = `ALERTA: La cantidad (${quantity}) supera la existencia disponible de ${product.name}.`;
      setScanAlert(msg);
      hablarPos(msg);
      return;
    }

    const safeAmount = amount > 0
      ? Number(amount.toFixed(2))
      : Number((quantity * Number(product.sale_price)).toFixed(2));
    const effectiveUnitPrice = quantity > 0
      ? Number((safeAmount / quantity).toFixed(4))
      : Number(product.sale_price);

    setCart((prev) => {
      const key = product.id;
      const existing = prev.find((item) => cartLineKey(item) === key);
      if (existing) {
        const nextQty = Number((existing.quantity + quantity).toFixed(4));
        const nextTotal = Number((existing.line_total + safeAmount).toFixed(2));
        const nextItem: CartItem = {
          ...existing,
          quantity: nextQty,
          unit_price: nextQty > 0 ? Number((nextTotal / nextQty).toFixed(4)) : existing.unit_price,
          line_total: nextTotal,
        };
        hablarProductoPos(product.name, nextTotal);
        return [nextItem, ...prev.filter((item) => cartLineKey(item) !== key)];
      }

      const newItem: CartItem = {
        product_id: product.id,
        product_name: product.name,
        quantity,
        unit_price: effectiveUnitPrice,
        discount: 0,
        line_total: safeAmount,
        stock,
        image_url: product.image_url,
        sku: product.sku,
        barcode: product.barcode,
        tax_rate: Number(product.tax_rate ?? 0),
        ieps_rate: Number(product.ieps_rate ?? 0),
        bulk: true,
        presentation_id: null,
        pieces_per_unit: 1,
      };
      hablarProductoPos(product.name, safeAmount);
      return [newItem, ...prev];
    });
  };

  const handleScan = async (codeArg?: string, fromCamera = false) => {
    const rawCode = codeArg !== undefined ? codeArg : search;
    if (!rawCode.trim()) return;
    if (lastScanRef.current && lastScanRef.current.code === rawCode && Date.now() - lastScanRef.current.time < 800) {
      setSearch('');
      focusScanInput(!fromCamera);
      return;
    }
    lastScanRef.current = { code: rawCode, time: Date.now() };
    setScanAlert(null);

    const granelData = parseGranelQrForCart(rawCode);
    if (granelData.isGranel) {
      const targetCode = granelData.barcode.trim().toLowerCase();
      let match = products.find(
        (p) =>
          (p.barcode ?? '').trim().toLowerCase() === targetCode ||
          (p.barcode_2 ?? '').trim().toLowerCase() === targetCode ||
          (p.sku ?? '').trim().toLowerCase() === targetCode,
      );

      if (!match && granelData.barcode) {
        const { data: dbProduct } = await supabase
          .from('products')
          .select('*, category:categories(*)')
          .eq('active', true)
          .or(`barcode.eq.${granelData.barcode},barcode_2.eq.${granelData.barcode},sku.eq.${granelData.barcode}`)
          .maybeSingle();

        if (dbProduct && currentBranch) {
          const { data: branchPrice } = await supabase
            .from('product_branch_prices')
            .select('*')
            .eq('product_id', (dbProduct as Product).id)
            .eq('branch_id', currentBranch.id)
            .maybeSingle();
          match = {
            ...(dbProduct as Product),
            ...effectivePrices(dbProduct as Product, (branchPrice as ProductBranchPrice | null) ?? undefined),
          };
          setProducts((prev) => (prev.some((p) => p.id === match!.id) ? prev : [...prev, match!]));
        }
      }

      if (!match) {
        const msg = `ALERTA: Producto a granel no encontrado (${granelData.productName || granelData.barcode}).`;
        setScanAlert(msg);
        hablarPos(msg);
        setSearch('');
        focusScanInput(!fromCamera);
        return;
      }

      const stock = getAvailableStock(match, stockMap);
      if (stock <= 0 && !canSellWithoutStock) {
        const msg = `ALERTA: "${match.name}" sin stock disponible.`;
        setScanAlert(msg);
        hablarPos(msg);
        setSearch('');
        focusScanInput(!fromCamera);
        return;
      }

      if (!fromCamera) playScanBeep();
      addScannedGranelToCart(match, granelData.grams, granelData.kg, granelData.amount, stockMap);
      setSearch('');
      focusScanInput(!fromCamera);
      if (match.track_inventory && !fromCamera) {
        void refreshProductStock(match.id);
      }
      return;
    }

    const presentation = presentations.find((pr) => pr.code === rawCode || pr.code.toLowerCase() === rawCode.toLowerCase()) ?? null;
    let match = presentation
      ? products.find((p) => p.id === presentation.product_id)
      : products.find(
        (p) => p.barcode === rawCode || p.barcode_2 === rawCode || p.sku === rawCode || (p.barcode ?? '').toLowerCase() === rawCode.toLowerCase() || (p.barcode_2 ?? '').toLowerCase() === rawCode.toLowerCase() || (p.sku ?? '').toLowerCase() === rawCode.toLowerCase() || p.name.toLowerCase() === rawCode.toLowerCase()
      );
    if (!match) {
      const { data: dbProduct } = await supabase
        .from('products')
        .select('*, category:categories(*)')
        .eq('active', true)
        .or(`barcode.eq.${rawCode},barcode_2.eq.${rawCode},sku.eq.${rawCode}`)
        .maybeSingle();
      if (dbProduct && currentBranch) {
        const { data: branchPrice } = await supabase
          .from('product_branch_prices')
          .select('*')
          .eq('product_id', (dbProduct as Product).id)
          .eq('branch_id', currentBranch.id)
          .maybeSingle();
        match = { ...(dbProduct as Product), ...effectivePrices(dbProduct as Product, (branchPrice as ProductBranchPrice | null) ?? undefined) };
        setProducts((prev) => {
          if (prev.some((p) => p.id === match!.id)) return prev;
          return [...prev, { ...match!, sale_price: Number(match!.sale_price) }];
        });
      }
    }
    if (!match) {
      const msg = `ALERTA: Producto no encontrado. El código "${rawCode}" no existe.`;
      setScanAlert(msg);
      hablarPos(msg);
      setSearch('');
      focusScanInput(!fromCamera);
      return;
    }
    const stock = getAvailableStock(match, stockMap);
    if (stock <= 0 && !canSellWithoutStock) {
      const msg = `ALERTA: Producto no agregado. "${match.name}" (${rawCode}) sin stock.`;
      setScanAlert(msg);
      hablarPos(msg);
      setSearch('');
      focusScanInput(!fromCamera);
      return;
    }
    if (!fromCamera) playScanBeep();
    addToCart(match, stockMap, presentation);
    setSearch('');
    focusScanInput(!fromCamera);
    if (match.track_inventory && !fromCamera) {
      void refreshProductStock(match.id);
    }
  };

  useEffect(() => {
    if (!activeRegister || scannerOpen || checkoutOpen || lastSale || welcomeCustomer) return;
    if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      return;
    }
    const frame = window.requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [activeRegister, scannerOpen, checkoutOpen, lastSale, welcomeCustomer]);

  const openBulkQuantity = (product: Product) => {
    setBulkProduct(product);
    setBulkQuantity('1');
    setBulkAmount(Number(product.sale_price).toFixed(2));
  };

  const addBulkToCart = () => {
    if (!bulkProduct) return;
    const quantity = Number(bulkQuantity);
    const amount = Number(bulkAmount);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(amount) || amount <= 0) return;
    const stock = getAvailableStock(bulkProduct);
    if (quantity > stock && !canSellWithoutStock) {
      const msg = `ALERTA: La cantidad supera la existencia disponible de ${bulkProduct.name}.`;
      setScanAlert(msg);
      hablarPos(msg);
      return;
    }
    setCart((prev) => {
      const existing = prev.find((item) => cartLineKey(item) === bulkProduct.id);
      const nextQuantity = existing ? existing.quantity + quantity : quantity;
      const nextLineTotal = existing
        ? calculateLineTotal(nextQuantity, existing.unit_price, existing.discount ?? 0)
        : amount;
      const bulkItem: CartItem = existing
        ? { ...existing, quantity: nextQuantity, line_total: nextLineTotal }
        : {
            product_id: bulkProduct.id,
            product_name: bulkProduct.name,
            quantity,
            unit_price: Number(bulkProduct.sale_price),
            discount: 0,
            line_total: amount,
            stock,
            image_url: bulkProduct.image_url,
            sku: bulkProduct.sku,
            barcode: bulkProduct.barcode,
            tax_rate: Number(bulkProduct.tax_rate ?? 0),
            ieps_rate: Number(bulkProduct.ieps_rate ?? 0),
            bulk: true,
            presentation_id: null,
            pieces_per_unit: 1,
          };
      return [bulkItem, ...prev.filter((item) => cartLineKey(item) !== bulkProduct.id)];
    });
    hablarProductoPos(bulkProduct.name, amount);
    setBulkProduct(null);
    setBulkQuantity('1');
    setBulkAmount('');
  };

  const addToCart = (product: Product, availableStock = stockMap, presentation: ProductPresentation | null = null) => {
    if (product.bulk) {
      openBulkQuantity(product);
      return;
    }
    const stock = getAvailableStock(product, availableStock);
    setCart((prev) => {
      const key = presentation?.id ?? product.id;
      const existing = prev.find((i) => cartLineKey(i) === key);
      const qty = existing ? existing.quantity + 1 : 1;
      const pieces = presentation?.pieces ?? 1;
      if (!canSellWithoutStock && piecesInCart(prev, product.id, key) + qty * pieces > stock) return prev;
      const updatedItem: CartItem = existing
        ? { ...existing, quantity: qty, line_total: calculateLineTotal(qty, existing.unit_price, existing.discount ?? 0) }
        : {
            product_id: product.id,
            presentation_id: presentation?.id ?? null,
            pieces_per_unit: pieces,
            product_name: presentation ? `${product.name} - ${presentation.name}` : product.name,
            quantity: 1,
            unit_price: Number(presentation ? presentation.sale_price : product.sale_price),
            discount: 0,
            line_total: Number(presentation ? presentation.sale_price : product.sale_price),
            stock,
            image_url: presentation?.image_url ?? product.image_url,
            sku: product.sku,
            barcode: product.barcode,
            tax_rate: Number(product.tax_rate ?? 0),
            ieps_rate: Number(product.ieps_rate ?? 0),
            bulk: false,
          };
      const others = prev.filter((i) => cartLineKey(i) !== key);
      hablarProductoPos(updatedItem.product_name, updatedItem.line_total);
      return [updatedItem, ...others];
    });
  };

  const changeQty = (lineKey: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((i) => {
          if (cartLineKey(i) !== lineKey) return i;
          const q = i.quantity + delta;
          if (q <= 0) return null;
          if (!canSellWithoutStock && piecesInCart(prev, i.product_id!, lineKey) + q * i.pieces_per_unit > i.stock) return i;
          return { ...i, quantity: q, line_total: calculateLineTotal(q, i.unit_price, i.discount ?? 0) };
        })
        .filter(Boolean) as CartItem[]
    );
  };

  const removeItem = (lineKey: string) => {
    setCart((prev) => prev.filter((i) => cartLineKey(i) !== lineKey));
  };

  const updateItemDiscount = (lineKey: string, value: string) => {
    const nextDiscount = Math.min(100, Math.max(0, Number(value) || 0));
    setCart((prev) => prev.map((item) => cartLineKey(item) === lineKey
      ? { ...item, discount: nextDiscount, line_total: calculateLineTotal(item.quantity, item.unit_price, nextDiscount) }
      : item
    ));
  };

  const startNewSale = () => {
    clearCart();
    setError(null);
    setSaleElapsed(0);
    setSaleStartedAt(Date.now());
  };

  const formatSaleElapsed = (seconds: number): string => {
    const minutes = Math.floor(seconds / 60);
    return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  };

  const clearCart = () => {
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
  };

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

  const beginRechargeCharge = async (service: RechargeServiceData) => {
    if (!currentBranch || !user || !activeRegister) { setError('Abre un turno antes de cobrar una recarga.'); return; }
    if (cart.length > 0) { setError('La recarga debe cobrarse en una venta separada.'); return; }
    const amount = Number(service.amount);
    if (!Number.isFinite(amount) || amount <= 0) { setError('Selecciona un monto válido para la recarga.'); return; }
    setError(null);
    const { data, error: rechargeError } = await supabase.from('recharge_transactions').insert({ branch_id: currentBranch.id, cash_register_id: activeRegister.id, company: service.company, phone: service.phone, amount }).select('id').maybeSingle();
    if (rechargeError || !data) { console.error(rechargeError); setError('No se pudo preparar la recarga. Intenta nuevamente.'); return; }
    const item: CartItem = { product_id: null, product_name: `Recarga ${service.company} · ${service.phone}`, quantity: 1, unit_price: amount, discount: 0, line_total: amount, stock: Number.POSITIVE_INFINITY, image_url: null, sku: service.reference || null, tax_rate: 0, ieps_rate: 0, bulk: false, presentation_id: null, pieces_per_unit: 1, barcode: null };
    setCart([item]);
    setPendingRecharge(service);
    setRechargeTransactionId(data.id as string);
    setCheckoutOpen(true);
  };

  const saveRechargeOutcome = async (success: boolean, result: RechargeResult, reason: string) => {
    if (!pendingRecharge || !rechargeTransactionId || !currentBranch || !user) return;
    const amount = Number(pendingRecharge.amount);
    const configuredMargin = rechargeMarginType === 'fijo' ? rechargeMarginValue : amount * rechargeMarginValue / 100;
    const margin = Math.min(amount, Math.max(0, configuredMargin));
    const saleStatus = success ? 'completada' : 'cancelada';
    const folio = generateFolio('V');
    const paymentDetails: Record<string, string | boolean | null> = { recharge: true, department_id: rechargeDepartmentId || null, company: pendingRecharge.company, phone: pendingRecharge.phone, provider_folio: result.providerFolio ?? null, provider_reference: result.providerReference ? JSON.stringify(result.providerReference) : null, margin_type: rechargeMarginType, margin_value: String(margin), cancellation_reason: success ? null : reason };
    const { data: saleData, error: saleError } = await supabase.from('sales').insert({ branch_id: currentBranch.id, user_id: user.id, customer_id: selectedCustomer?.id ?? null, cash_register_id: activeRegister?.id ?? null, folio, subtotal: amount, tax: 0, discount: 0, total: amount, payment_method: paymentMethod, payment_details: paymentDetails, amount_received: received, change, status: saleStatus, started_at: new Date().toISOString(), completed_at: success ? new Date().toISOString() : null, canceled_at: success ? null : new Date().toISOString(), canceled_by: success ? null : user.id, cancellation_reason: success ? null : reason }).select().maybeSingle();
    if (saleError || !saleData) { console.error(saleError); setError('No se pudo guardar el resultado de la recarga.'); return; }
    const { error: itemError } = await supabase.from('sale_items').insert({ sale_id: saleData.id, product_id: null, product_name: `Recarga ${pendingRecharge.company} · ${pendingRecharge.phone}`, quantity: 1, unit_price: amount, line_total: amount, discount: 0 });
    if (itemError) { console.error(itemError); setError('No se pudo guardar el detalle de la recarga.'); return; }
    const { error: transactionError } = await supabase.from('recharge_transactions').update({ status: success ? 'exitosa' : 'anulada', provider_folio: result.providerFolio ?? null, provider_reference: result.providerReference ?? {}, sale_id: saleData.id, failure_reason: success ? null : reason, confirmed_at: new Date().toISOString() }).eq('id', rechargeTransactionId);
    if (transactionError) { console.error(transactionError); setError('La recarga se guardó, pero no se pudo actualizar su seguimiento.'); return; }
    if (success) {
      const ticketData: TicketData = { branch: currentBranch, logoUrl: PROGRAM_LOGO, ticketWidth, storeName: currentBranch.name, folio, createdAt: new Date().toLocaleString('es-MX'), customerName: selectedCustomer?.name ?? 'Público en General', items: [{ product_name: `Recarga ${pendingRecharge.company}`, sku: pendingRecharge.phone, barcode: null, quantity: 1, unit_price: amount, line_total: amount }], subtotal: amount, tax: 0, discount: 0, total: amount, paymentMethod, amountReceived: received, change, currencySymbol, sellerName: profile?.full_name ?? 'Vendedor', paymentDetails };
      setLastSale(ticketData);
      openAndPrintTicket(ticketData, ticketPopupRef);
      setQrUrl('');
      generateQrDataUrl(buildTicketText(ticketData)).then((url) => setQrUrl(url));
    }
    setRechargeConfirmation(null);
    setPendingRecharge(null);
    setRechargeTransactionId(null);
    setExecuteRecharge(null);
    setProcessing(false);
    setCheckoutOpen(false);
    clearCart();
    if (!success) setError('La recarga quedó anulada y se registró la causa.');
  };

  const handleRechargeResult = (result: RechargeResult) => {
    if (!pendingRecharge) return;
    setExecuteRecharge(null);
    setProcessing(false);
    setRechargeConfirmation({ result, reason: '' });
  };

  const lookupWalletCustomer = async () => {
    const phone = walletPhone.trim();
    if (!/^\d{10}$/.test(phone)) { setWalletError('Escribe un teléfono de 10 dígitos.'); return; }
    setWalletLookupBusy(true);
    setWalletError(null);
    const { data, error } = await supabase.from('customers').select('*').eq('phone', phone).maybeSingle();
    setWalletLookupBusy(false);
    if (error) { console.error(error); setWalletError('No se pudo buscar el cliente. Intenta de nuevo.'); return; }
    if (!data) { setWalletError('No hay ningún cliente con ese teléfono.'); return; }
    const found = data as Customer;
    setSelectedCustomer(found);
    setSendPhone(found.phone ?? '');
    setSendEmail(found.email ?? '');
    setWalletRedeem('');
    setSaveChangeToWallet(false);
    setWalletPhone('');
  };

  const attemptSale = async () => {
    const usesWallet = paymentMethod === 'monedero_electronico' || (paymentMethod === 'mixto' && mixedMethods.includes('monedero_electronico'));
    if (usesWallet && walletRedeemValue > 0) {
      if (!selectedCustomer?.email) {
        setError('El cliente no tiene correo electrónico. No se puede enviar el PIN de autorización.');
        return;
      }
      setError(null);
      setWalletPinSending(true);
      setWalletPinError(null);
      setWalletPinCode('');
      setWalletVerificationId(null);
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const sessionToken = sessionData?.session?.access_token;
        if (!sessionToken) { setError('Sesión no válida.'); setWalletPinSending(false); return; }
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/send-authorization-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
          body: JSON.stringify({
            action: 'send',
            to: selectedCustomer.email,
            customerName: selectedCustomer.name,
            amount: formatCurrency(walletRedeemValue, currencySymbol),
            purpose: 'autorización de compra con monedero',
            storeName: currentBranch?.name ?? 'Tienda',
            logoUrl: `${window.location.origin}${PROGRAM_LOGO}`,
          }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody.error ?? 'No se pudo enviar el PIN');
        }
        const json = await res.json() as { verificationId?: string };
        setWalletVerificationId(json.verificationId ?? null);
        setWalletPinOpen(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'No se pudo enviar el PIN';
        setError(msg);
      } finally {
        setWalletPinSending(false);
      }
      return;
    }
    void completeSale();
  };

  const verifyPinAndComplete = async () => {
    if (!walletVerificationId || !walletPinCode.trim()) { setWalletPinError('Escribe el PIN de 6 dígitos.'); return; }
    setWalletPinVerifying(true);
    setWalletPinError(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const sessionToken = sessionData?.session?.access_token;
      if (!sessionToken) { setWalletPinError('Sesión no válida.'); setWalletPinVerifying(false); return; }
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/send-authorization-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
        body: JSON.stringify({ action: 'verify', verificationId: walletVerificationId, pin: walletPinCode.trim() }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error ?? 'PIN incorrecto');
      }
      setWalletPinOpen(false);
      setWalletPinCode('');
      setWalletVerificationId(null);
      void completeSale();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PIN incorrecto';
      setWalletPinError(msg);
    } finally {
      setWalletPinVerifying(false);
    }
  };

  const completeSale = async () => {
    if (!currentBranch || !user) return;
    if (cart.length === 0) return;
    if (paymentMethod === 'efectivo' && received < amountDue) {
      setError('El monto recibido es menor al total');
      return;
    }
    const requestedChangeToWallet = Number(changeToWallet) || 0;
    if (saveChangeToWallet && (requestedChangeToWallet <= 0 || requestedChangeToWallet > change)) {
      setError('Indica un monto válido, igual o menor al cambio disponible.');
      return;
    }
    if (paymentMethod === 'monedero_electronico' && (!selectedCustomer || walletRedeemValue < total)) {
      setError('Selecciona un cliente con saldo suficiente y usa el saldo necesario para cubrir la venta.');
      return;
    }
    if (paymentMethod === 'mixto') {
      if (mixedMethods.length < 2 || Math.abs(mixedAllocated - total) > 0.01) {
        setError('Selecciona al menos dos métodos y distribuye exactamente el total de la venta.');
        return;
      }
      if (mixedMethods.includes('monedero_electronico') && (!selectedCustomer || walletRedeemValue <= 0 || walletRedeemValue > walletBalance)) {
        setError('El pago mixto con monedero requiere un cliente con saldo suficiente.');
        return;
      }
      if (mixedMethods.includes('efectivo') && (Number(mixedAmounts.efectivo) || 0) <= 0) {
        setError('Indica el importe en efectivo del pago mixto.');
        return;
      }
    }

    const paymentDetails: Record<string, string | boolean | null> = {};
    if (paymentMethod === 'monedero_electronico') {
      paymentDetails.wallet_redeemed = String(walletRedeemValue);
      paymentDetails.wallet_customer = selectedCustomer?.name ?? null;
    }
    if (paymentMethod === 'mixto') {
      paymentDetails.mixed_payments = JSON.stringify(mixedMethods.map((method) => ({ method, amount: Number(mixedAmounts[method]) || 0 })));
    }
    if (paymentMethod === 'tarjeta' || (paymentMethod === 'mixto' && mixedMethods.includes('tarjeta'))) {
      if (!cardLast4.match(/^\d{4}$/) || !cardBank.trim() || !authorizationNumber.trim()) {
        setError('Completa los datos de la tarjeta y la autorización.');
        return;
      }
      if (nipMode === 'sin_nip' && (!noNipName.trim() || !noNipAddress.trim() || !noNipPhone.trim())) {
        setError('Completa los datos del cliente cuando el pago es sin NIP.');
        return;
      }
      paymentDetails.card_type = cardType;
      paymentDetails.card_last4 = cardLast4;
      paymentDetails.card_bank = cardBank.trim();
      paymentDetails.authorization_number = authorizationNumber.trim();
      paymentDetails.nip_mode = nipMode;
      paymentDetails.customer_name = nipMode === 'sin_nip' ? noNipName.trim() : null;
      paymentDetails.customer_address = nipMode === 'sin_nip' ? noNipAddress.trim() : null;
      paymentDetails.customer_phone = nipMode === 'sin_nip' ? noNipPhone.trim() : null;
      paymentDetails.ticket_signed = nipMode === 'sin_nip' ? ticketSigned === 'si' : null;
    }
    if (paymentMethod === 'transferencia' || (paymentMethod === 'mixto' && mixedMethods.includes('transferencia'))) {
      if (!selectedBankAccount || !transferOriginBank.trim() || !transferConcept.trim() || !transferOriginAccount.trim() || !transferReceipt) {
        setError('Completa los datos y adjunta el comprobante de transferencia.');
        return;
      }
      if (transferReceipt.size > 5 * 1024 * 1024 || !['image/jpeg', 'image/png', 'application/pdf'].includes(transferReceipt.type)) {
        setError('El comprobante debe ser JPG, PNG o PDF de máximo 5 MB.');
        return;
      }
      setProcessing(true);
      const receiptPath = `${user.id}/${crypto.randomUUID()}-${transferReceipt.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const { error: uploadError } = await supabase.storage.from('payment-receipts').upload(receiptPath, transferReceipt, { contentType: transferReceipt.type, upsert: false });
      if (uploadError) {
        setError('No se pudo guardar el comprobante.');
        setProcessing(false);
        return;
      }
      paymentDetails.receiving_bank_account_id = selectedBankAccount.id;
      paymentDetails.receiving_bank_name = selectedBankAccount.bank_name;
      paymentDetails.transfer_origin_bank = transferOriginBank.trim();
      paymentDetails.transfer_concept = transferConcept.trim();
      paymentDetails.transfer_origin_account = transferOriginAccount.trim();
      paymentDetails.receipt_path = receiptPath;
    }

    setProcessing(true);
    setError(null);
    if (pendingRecharge) {
      setCheckoutOpen(false);
      setExecuteRecharge({ ...pendingRecharge });
      return;
    }
    const folio = generateFolio('V');
    const finalReceived = paymentMethod === 'mixto'
      ? mixedAllocated
      : paymentMethod === 'monedero_electronico'
      ? walletRedeemValue
      : received;

    const { data: saleData, error: saleErr } = await supabase
      .from('sales')
      .insert({
        branch_id: currentBranch.id,
        user_id: user.id,
        customer_id: selectedCustomer?.id ?? null,
        cash_register_id: activeRegister?.id ?? null,
        folio,
        subtotal,
        tax,
        discount: discountVal,
        total,
        payment_method: paymentMethod,
        payment_details: paymentDetails,
        amount_received: finalReceived,
        change,
        status: 'completada',
        started_at: saleStartedAt ? new Date(saleStartedAt).toISOString() : new Date().toISOString(),
        completed_at: new Date().toISOString(),
      })
      .select()
      .single();
    if (saleErr) { console.error(saleErr); setError('No se pudo completar la operación. Revisa los datos e intenta de nuevo.'); setProcessing(false); return; }

    const items = cart.map((i) => ({
      sale_id: saleData.id,
      product_id: i.product_id,
      presentation_id: i.presentation_id,
      product_name: i.product_name,
      quantity: i.quantity * i.pieces_per_unit,
      unit_price: i.pieces_per_unit === 1 ? i.unit_price : Number((i.unit_price / i.pieces_per_unit).toFixed(4)),
      discount: i.discount ?? 0,
      line_total: i.line_total,
    }));
    const { error: itemsErr } = await supabase.from('sale_items').insert(items);
    if (itemsErr) { console.error(itemsErr); setError('No se pudo completar la operación. Revisa los datos e intenta de nuevo.'); setProcessing(false); return; }

    let walletResult: WalletSaleResult | null = null;
    if (selectedCustomer) {
      const { data: walletData, error: walletErr } = await supabase.rpc('apply_wallet_sale', {
        p_sale_id: saleData.id,
        p_redeem: walletRedeemValue,
        p_change_to_wallet: changeToWalletValue,
      });
      if (walletErr || !walletData) {
        console.error(walletErr);
        await supabase.from('sales').update({ status: 'cancelada', canceled_at: new Date().toISOString(), canceled_by: user.id, cancellation_reason: 'Error al aplicar monedero' }).eq('id', saleData.id);
        setError('No se pudo aplicar el monedero. La venta no se completó; intenta de nuevo.');
        setProcessing(false);
        return;
      }
      walletResult = walletData as WalletSaleResult;
    }

    for (const item of cart) {
      const newQty = Math.max(0, (stockMap.get(item.product_id!) ?? 0) - item.quantity * item.pieces_per_unit);
      await supabase
        .from('product_stock')
        .update({ quantity: newQty })
        .eq('product_id', item.product_id)
        .eq('branch_id', currentBranch.id);
    }

    const ticketData: TicketData = {
      branch: currentBranch,
      logoUrl: PROGRAM_LOGO,
      ticketWidth,
      storeName: currentBranch.name,
      folio,
      createdAt: new Date().toLocaleString('es-MX'),
      customerName: selectedCustomer?.name ?? 'Público en General',
      items: cart.map((item) => ({
        product_name: item.product_name,
        sku: item.sku,
        barcode: item.barcode,
        quantity: item.quantity,
        unit_price: item.unit_price,
        line_total: item.line_total,
      })),
      subtotal,
      tax,
      discount: discountVal,
      total,
      paymentMethod,
      amountReceived: finalReceived,
      change,
      currencySymbol,
      sellerName: profile?.full_name ?? 'Vendedor',
      paymentDetails,
      wallet: walletResult,
    };

    openAndPrintTicket(ticketData, ticketPopupRef);
    setLastSale(ticketData);
    setSaleElapsed(0);
    setSaleStartedAt(Date.now());
    setQrUrl('');
    generateQrDataUrl(buildTicketText(ticketData)).then((url) => setQrUrl(url));
    hablarGraciasPos();
    setProcessing(false);
    setCheckoutOpen(false);
    clearCart();
    loadProducts();
  };

  const availablePaymentMethods = PAYMENT_METHODS.filter(
    (method) => !method.requiresCustomer || selectedCustomer
  );

  const clearSelectedCustomer = () => {
    setSelectedCustomer(null);
    setWalletRedeem('');
    setSaveChangeToWallet(false);
    setChangeToWallet('');
    if (paymentMethod === 'credito') {
      setPaymentMethod('efectivo');
    }
  };

  const generateCustomerCode = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return `CLI-${code}`;
  };

  const updateExistingCustomer = async (
    customerId: string,
    updates: Partial<Pick<Customer, 'name' | 'phone' | 'email' | 'address'>>,
  ) => {
    if (!canEditCustomer) {
      setError('Por seguridad, solo el administrador puede modificar los datos de un cliente ya registrado.');
      return null;
    }
    const { data, error: updErr } = await supabase
      .from('customers')
      .update(updates)
      .eq('id', customerId)
      .select()
      .single();
    if (updErr) {
      console.error(updErr);
      setError('No se pudieron actualizar los datos del cliente.');
      return null;
    }
    const updated = data as Customer;
    setCustomers((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    if (selectedCustomer?.id === updated.id) setSelectedCustomer(updated);
    return updated;
  };

  const postWelcomeEmail = async (
    customer: Customer,
    storeName: string,
    logoUrl: string,
    timeoutMs = 25000,
  ): Promise<{ ok: boolean; error?: string; status?: number }> => {
    if (!customer.email) return { ok: false, error: 'Sin correo registrado.' };

    const code = customer.codigo_cliente ?? 'Asignado en caja';
    const subject = `¡Bienvenido a bordo! Tu número de cliente en ${storeName}: ${code}`;
    const text = [
      `¡Bienvenido a bordo, ${customer.name}!`,
      `Tienda: ${storeName}`,
      `Número de cliente: ${code}`,
      `WhatsApp registrado: ${customer.phone ?? ''}`,
      `Correo registrado: ${customer.email}`,
      `Ya puedes acumular y canjear beneficios en tu monedero electrónico.`,
    ].join('\n');
    const htmlBody = `
      <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:20px;color:#1e293b;font-size:14px;line-height:1.5;">
        <img src="${logoUrl}" alt="${storeName}" style="max-height:56px;margin-bottom:12px;" />
        <h2 style="margin:0 0 10px;color:#0f172a;">¡Bienvenido a bordo, ${customer.name}!</h2>
        <p style="margin:0 0 12px;">Tu registro en <strong>${storeName}</strong> se ha confirmado correctamente.</p>
        <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:14px;text-align:center;font-family:monospace;font-size:20px;font-weight:bold;color:#047857;margin:16px 0;">
          ${code}
        </div>
        <p style="margin:0;font-size:12px;color:#475569;">WhatsApp: ${customer.phone ?? '—'} · Correo: ${customer.email}</p>
      </div>
    `;

    // 1) Prioridad: Webhook de Google Apps Script (VITE_WELCOME_EMAIL_WEBHOOK_URL)
    if (WELCOME_EMAIL_WEBHOOK_URL) {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
      try {
        await fetch(WELCOME_EMAIL_WEBHOOK_URL, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          signal: controller.signal,
          body: JSON.stringify({
            to: customer.email,
            subject,
            text,
            htmlBody,
            folio: code,
            storeName,
            logoUrl,
            welcome: true,
            customerName: customer.name,
            customerCode: customer.codigo_cliente ?? null,
            customerPhone: customer.phone ?? null,
          }),
        });
        return { ok: true, status: 200 };
      } catch (err) {
        console.error('Apps Script welcome email failed:', err);
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        return {
          ok: false,
          error: isAbort
            ? 'Tiempo de espera agotado al contactar Apps Script.'
            : (err instanceof Error ? err.message : 'Error de red al enviar por Apps Script.'),
        };
      } finally {
        window.clearTimeout(timeoutId);
      }
    }

    // 2) Respaldo: Supabase Edge Function si no existe VITE_WELCOME_EMAIL_WEBHOOK_URL
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const sessionToken = sessionData?.session?.access_token;
      const baseUrl = import.meta.env.VITE_SUPABASE_URL;
      if (!sessionToken || !baseUrl) {
        return { ok: false, error: 'Falta VITE_WELCOME_EMAIL_WEBHOOK_URL o sesión de Supabase.' };
      }

      const res = await fetch(`${baseUrl}/functions/v1/send-ticket-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
        signal: controller.signal,
        body: JSON.stringify({
          to: customer.email,
          subject,
          text,
          htmlBody,
          folio: code,
          storeName,
          logoUrl,
          welcome: true,
          customerName: customer.name,
          customerCode: customer.codigo_cliente ?? null,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        return { ok: false, status: res.status, error: body.error ?? `HTTP ${res.status}` };
      }
      return { ok: true, status: res.status };
    } catch (err) {
      console.error('Welcome email failed:', err);
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      return {
        ok: false,
        error: isAbort
          ? 'Tiempo de espera agotado al contactar el servidor de correo.'
          : (err instanceof Error ? err.message : 'Error de red al enviar el correo.'),
      };
    } finally {
      window.clearTimeout(timeoutId);
    }
  };

  const triggerWelcomeEmailInBackground = (
    customer: Customer,
    storeName: string,
    logoUrl: string,
  ) => {
    if (!customer.email) return;
    void (async () => {
      const result = await postWelcomeEmail(customer, storeName, logoUrl, 25000);
      setWelcomeCustomer((prev) =>
        prev && prev.customer.id === customer.id
          ? {
              ...prev,
              emailStatus: result.ok ? 'sent' : 'failed',
              emailError: result.ok ? null : (result.error ?? null),
            }
          : prev,
      );
    })();
  };

  const saveQuickCustomer = async () => {
    setNcError(null);
    const cleanName = ncName.trim();
    const cleanPaterno = ncPaterno.trim();
    const cleanMaterno = ncMaterno.trim();
    const cleanPhone = ncPhone.replace(/\D/g, '');
    const cleanEmail = ncEmail.trim().toLowerCase();

    if (!cleanName) { setNcError('El nombre es obligatorio'); return; }
    if (!cleanPaterno) { setNcError('El apellido paterno es obligatorio'); return; }
    if (cleanPhone.length !== 10) { setNcError('El teléfono debe tener 10 dígitos'); return; }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setNcError('Ingresa un correo electrónico válido');
      return;
    }
    if (!ncCalle.trim() || !ncNumero.trim() || !ncColonia.trim() || !ncMunicipio.trim()) {
      setNcError('Calle, número, colonia y municipio son obligatorios');
      return;
    }

    setNcSaving(true);

    const { data: existingPhone } = await supabase
      .from('customers')
      .select('id')
      .eq('phone', cleanPhone)
      .maybeSingle();
    if (existingPhone) {
      setNcError('Ya existe un cliente registrado con ese número de WhatsApp.');
      setNcSaving(false);
      return;
    }

    const fullName = `${cleanName} ${cleanPaterno}${cleanMaterno ? ' ' + cleanMaterno : ''}`;
    const fullAddress = `${ncCalle.trim()} ${ncNumero.trim()}, ${ncColonia.trim()}${ncPoblacion.trim() ? ', ' + ncPoblacion.trim() : ''}, ${ncMunicipio.trim()}`;
    const code = generateCustomerCode();
    const { data, error: insErr } = await supabase.from('customers').insert({
      name: fullName,
      codigo_cliente: code,
      paterno: cleanPaterno,
      materno: cleanMaterno || null,
      phone: cleanPhone,
      email: cleanEmail,
      address: fullAddress,
      calle: ncCalle.trim(),
      numero_ext: ncNumero.trim(),
      colonia: ncColonia.trim(),
      poblacion: ncPoblacion.trim() || null,
      municipio: ncMunicipio.trim(),
    }).select().maybeSingle();
    if (insErr) {
      console.error(insErr);
      setNcError(insErr.code === '23505'
        ? 'Ya existe un cliente con ese WhatsApp o correo electrónico.'
        : 'No se pudo registrar el cliente. Verifica los datos.');
      setNcSaving(false);
      return;
    }

    const created = data as Customer;
    const storeName = currentBranch?.name ?? 'Tienda Bienestar';
    const logoUrl = resolveStoreLogoUrl((currentBranch as { logo_url?: string | null } | null)?.logo_url);

    setCustomers((prev) => [...prev, created]);
    setSelectedCustomer(created);
    setSendPhone(created.phone ?? '');
    setSendEmail(created.email ?? '');
    setNcName(''); setNcPaterno(''); setNcMaterno(''); setNcPhone(''); setNcEmail('');
    setNcCalle(''); setNcNumero(''); setNcColonia(''); setNcPoblacion(''); setNcMunicipio('');
    setNcSaving(false);
    setNewCustomerOpen(false);
    setCustomerSearchOpen(false);
    setWelcomeCustomer({
      customer: created,
      storeName,
      logoUrl,
      emailStatus: 'sending',
      emailError: null,
    });

    triggerWelcomeEmailInBackground(created, storeName, logoUrl);
  };

  // ... (el resto del JSX de POSPage queda exactamente igual que en tu archivo)
