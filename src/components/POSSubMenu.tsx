import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { formatCurrency } from '@/lib/format';
import { printCashTicket, type CashTicketData } from '@/components/TicketPrint';
import type { Branch, CashMovement, CashRegister, ProductBranchPrice } from '@/lib/types';
import Button from '@/components/Button';
import Modal from '@/components/Modal';
import BarcodeScanner from '@/components/BarcodeScanner';
import { Field, Input } from '@/components/Field';
import { DENOMINATIONS, useCashTurn } from '@/lib/cashTurn';
import { sanitizeFilterValue } from '@/lib/search';
import { PROGRAM_LOGO } from '@/lib/branding';
import { sendCashReportEmail, type CashReportData } from '@/lib/cashReportEmail';
import AuthorizationModal, { type AuthorizationPayload } from '@/components/AuthorizationModal';
import {
  Wallet, Play, ArrowUpCircle, ArrowDownCircle, ScanLine, Camera, MessageSquare,
  Square, Calculator, Printer, X, CheckCircle2, AlertTriangle, CreditCard, Loader2,
  ArrowLeftRight, FileCheck2, Ticket, WalletCards, ImageIcon, Layers,
} from 'lucide-react';


const PARTIAL_DEPARTMENTS = [
  'ALIMENTACION PARA EL BIENESTAR',
  'LECHE PARA EL BIENESTAR',
  'RECARGAS',
] as const;

type PartialDeptName = (typeof PARTIAL_DEPARTMENTS)[number];

interface PartialWithdrawalRecord {
  id?: string;
  department: PartialDeptName;
  suggestedAmount: number;
  withdrawnAmount: number;
  reason: string;
  folio: string;
  createdAt: string;
  status: 'Pendiente' | 'Retirado';
}

function normalizeDeptLabel(raw: string | null | undefined): string {
  return (raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

function resolveBranchCode(branchName: string | null | undefined): string {
  const norm = normalizeDeptLabel(branchName);
  if (norm.includes('280') || norm.includes('OMETEPEC') || norm.includes('ZAPATA')) return '280';
  if (norm.includes('274') || norm.includes('MILPILLAS')) return '274';
  const digits = norm.match(/\b(\d{3})\b/);
  return digits ? digits[1] : '274';
}

function generatePartialWithdrawalFolio(branchName: string | null | undefined): string {
  const branchCode = resolveBranchCode(branchName);
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yy = String(now.getFullYear()).slice(-2);
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const unique3 = String(Math.floor(100 + Math.random() * 900));
  return `RP${branchCode}${dd}${mm}${yy}${hh}${min}${unique3}`;
}

function parsePartialReason(reason: string | null | undefined): PartialWithdrawalRecord | null {
  if (!reason || !reason.startsWith('RETIRO_PARCIAL|')) return null;
  const parts = reason.split('|');
  // Format: RETIRO_PARCIAL|FOLIO|DEPARTAMENTO|SUGERIDO|MOTIVO
  const folio = parts[1] ?? '';
  const deptRaw = parts[2] ?? '';
  const suggested = parseFloat(parts[3] ?? '0') || 0;
  const justification = parts.slice(4).join('|') ?? '';
  const matchedDept = PARTIAL_DEPARTMENTS.find((d) => normalizeDeptLabel(d) === normalizeDeptLabel(deptRaw));
  if (!matchedDept) return null;
  return {
    department: matchedDept,
    suggestedAmount: suggested,
    withdrawnAmount: 0,
    reason: justification,
    folio,
    createdAt: '',
    status: 'Retirado',
  };
}


interface Props {
  onTurnChange?: () => void;
}

const METHOD_KEYS: { key: string; label: string; icon: React.ReactNode; countField?: 'cardCount' | 'transferCount' | 'chequeCount' | 'valeCount' | 'monederoCount' }[] = [
  { key: 'efectivo', label: 'Efectivo', icon: <Wallet size={16} /> },
  { key: 'tarjeta', label: 'Tarjeta (Vouchers)', icon: <CreditCard size={16} />, countField: 'cardCount' },
  { key: 'credito', label: 'Crédito', icon: <CreditCard size={16} /> },
  { key: 'transferencia', label: 'Transferencia', icon: <ArrowLeftRight size={16} />, countField: 'transferCount' },
  { key: 'cheque', label: 'Cheque', icon: <FileCheck2 size={16} />, countField: 'chequeCount' },
  { key: 'vale', label: 'Vales', icon: <Ticket size={16} />, countField: 'valeCount' },
  { key: 'monedero_electronico', label: 'Monedero electrónico', icon: <WalletCards size={16} />, countField: 'monederoCount' },
];

const BILL_DENOMINATIONS = [1000, 500, 200, 100, 50, 20];
const COIN_DENOMINATIONS = [10, 5, 2, 1, 0.5, 0.2, 0.1, 0.01];

function denomTotal(counts: Record<number, string>): number {
  return DENOMINATIONS.reduce((sum, d) => sum + d * (parseInt(counts[d] ?? '0') || 0), 0);
}

function DenominationSection({
  title,
  denominations,
  counts,
  currencySymbol,
  onChange,
}: {
  title: string;
  denominations: number[];
  counts: Record<number, string>;
  currencySymbol: string;
  onChange: (denomination: number, value: string) => void;
}) {
  const subtotal = denominations.reduce((sum, denomination) => sum + denomination * (parseInt(counts[denomination] ?? '0') || 0), 0);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-3">
        <h4 className="text-sm font-bold uppercase tracking-wide text-slate-700">{title}</h4>
        <span className="text-xs font-semibold text-slate-400">Cantidad y subtotal</span>
      </div>
      <div className="space-y-2.5">
        {denominations.map((denomination) => {
          const quantity = parseInt(counts[denomination] ?? '0') || 0;
          return (
            <div key={denomination} className="grid grid-cols-[1fr_88px_1fr] items-center gap-2 rounded-lg bg-slate-50 px-3 py-2">
              <div className="text-sm font-semibold text-slate-700">{formatCurrency(denomination, currencySymbol)}</div>
              <Input
                type="number"
                min="0"
                className="w-full text-center"
                value={counts[denomination] ?? ''}
                onChange={(event) => onChange(denomination, event.target.value)}
                placeholder="0"
                aria-label={`Cantidad de ${formatCurrency(denomination, currencySymbol)}`}
              />
              <div className="text-right text-sm font-medium text-slate-600">{formatCurrency(denomination * quantity, currencySymbol)}</div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex justify-between border-t border-slate-100 pt-3 text-sm">
        <span className="font-medium text-slate-500">Subtotal {title.toLowerCase()}</span>
        <span className="font-bold text-slate-800">{formatCurrency(subtotal, currencySymbol)}</span>
      </div>
    </div>
  );
}

export default function POSSubMenu({ onTurnChange }: Props) {
  const { user, profile, currentBranch, cashBoxes, occupiedBoxes, activeRegister, movements, loadingTurn, turnSummary, openTurn, addMovement, closeTurn } = useCashTurn();
  const { hasPermission } = useAuth();
  const canSeeExpected = hasPermission('view_expected_balance');
  const isAdministrator = hasPermission('settings');
  const [menuOpen, setMenuOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [ticketWidth, setTicketWidth] = useState<'55' | '80'>('80');

  useEffect(() => {
    (async () => {
      const { data } = await supabase.from('settings').select('key, value').eq('key', 'ticket_width').maybeSingle();
      if (data?.value === '55') setTicketWidth('55');
    })();
  }, []);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.key === 'F2') {
        event.preventDefault();
        setPriceOpen(true);
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, []);

  // Open turn
  const [openDenom, setOpenDenom] = useState<Record<number, string>>({});
  const [selectedCashBoxId, setSelectedCashBoxId] = useState('');
  const [savingTurn, setSavingTurn] = useState(false);
  const [openEmailSending, setOpenEmailSending] = useState(false);
  const [turnError, setTurnError] = useState<string | null>(null);
  const [zeroFundWarning, setZeroFundWarning] = useState(false);

  // Movement
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveType, setMoveType] = useState<'ingreso' | 'egreso'>('ingreso');
  const [moveAmount, setMoveAmount] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [moveDenom, setMoveDenom] = useState<Record<number, string>>({});
  const [moveSaving, setMoveSaving] = useState(false);
  const [moveEmailSending, setMoveEmailSending] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);

  // Price checker
  const [priceOpen, setPriceOpen] = useState(false);

  // Comments
  const [commentOpen, setCommentOpen] = useState(false);
  const [comment, setComment] = useState('');

  // Close turn
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeDenom, setCloseDenom] = useState<Record<number, string>>({});
  const [closeMethods, setCloseMethods] = useState<Record<string, string>>({});
  const [closeSaving, setCloseSaving] = useState(false);
  const [closeEmailSending, setCloseEmailSending] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closeConfirm, setCloseConfirm] = useState(false);
  const [closeResult, setCloseResult] = useState<'balanced' | 'shortage' | 'surplus' | null>(null);
  const [closeResultDiff, setCloseResultDiff] = useState(0);
  const [authorizationOpen, setAuthorizationOpen] = useState(false);
  const [authorizationPayload, setAuthorizationPayload] = useState<AuthorizationPayload | null>(null);

  const [partialOpen, setPartialOpen] = useState(false);
  const [partialFromArqueo, setPartialFromArqueo] = useState(false);
  const [partialSuggested, setPartialSuggested] = useState<Record<PartialDeptName, number>>({
    'ALIMENTACION PARA EL BIENESTAR': 0,
    'LECHE PARA EL BIENESTAR': 0,
    'RECARGAS': 0,
  });
  const [partialInputs, setPartialInputs] = useState<Record<PartialDeptName, string>>({
    'ALIMENTACION PARA EL BIENESTAR': '',
    'LECHE PARA EL BIENESTAR': '',
    'RECARGAS': '',
  });
  const [partialReasons, setPartialReasons] = useState<Record<PartialDeptName, string>>({
    'ALIMENTACION PARA EL BIENESTAR': '',
    'LECHE PARA EL BIENESTAR': '',
    'RECARGAS': '',
  });
  const [partialLoading, setPartialLoading] = useState(false);
  const [partialSavingDept,
