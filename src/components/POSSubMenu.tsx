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
  const [partialSavingDept, setPartialSavingDept] = useState<PartialDeptName | null>(null);
  const [partialError, setPartialError] = useState<string | null>(null);
  const [localPartialRecords, setLocalPartialRecords] = useState<Record<string, PartialWithdrawalRecord>>({});

  const persistedPartials = useMemo(() => {
    const map: Partial<Record<PartialDeptName, PartialWithdrawalRecord>> = {};
    for (const m of movements) {
      const parsed = parsePartialReason(m.reason);
      if (parsed) {
        map[parsed.department] = {
          ...parsed,
          id: m.id,
          withdrawnAmount: Number(m.amount),
          createdAt: m.created_at,
          status: 'Retirado',
        };
      }
    }
    Object.values(localPartialRecords).forEach((rec) => {
      if (!map[rec.department]) {
        map[rec.department] = rec;
      }
    });
    return map;
  }, [movements, localPartialRecords]);

  const loadPartialSuggested = async () => {
    if (!activeRegister) return;
    setPartialLoading(true);
    setPartialError(null);
    try {
      const { data: salesData } = await supabase
        .from('sales')
        .select('id, total, payment_details')
        .eq('cash_register_id', activeRegister.id)
        .eq('status', 'completada');
      const completedSales = (salesData ?? []) as Array<{
        id: string;
        total: number;
        payment_details?: Record<string, string | boolean | null> | null;
      }>;
      const saleIds = completedSales.map((s) => s.id);
      const rechargeIds = new Set(
        completedSales.filter((s) => s.payment_details?.recharge === true).map((s) => s.id)
      );

      let recargasTotal = completedSales
        .filter((s) => rechargeIds.has(s.id))
        .reduce((sum, s) => sum + Number(s.total || 0), 0);
      let alimentacionTotal = 0;
      let lecheTotal = 0;

      if (saleIds.length > 0) {
        const { data: linesData } = await supabase
          .from('sale_items')
          .select('sale_id, line_total, product:products(department)')
          .in('sale_id', saleIds);
        for (const rawLine of (linesData ?? []) as Array<{
          sale_id: string;
          line_total: number;
          product?: { department?: string | null } | Array<{ department?: string | null }> | null;
        }>) {
          if (rechargeIds.has(rawLine.sale_id)) continue;
          const prodObj = Array.isArray(rawLine.product) ? rawLine.product[0] : rawLine.product;
          const deptNorm = normalizeDeptLabel(prodObj?.department);
          const amt = Number(rawLine.line_total || 0);
          if (deptNorm.includes('ALIMENTACION PARA EL BIENESTAR')) {
            alimentacionTotal += amt;
          } else if (deptNorm.includes('LECHE PARA EL BIENESTAR')) {
            lecheTotal += amt;
          } else if (deptNorm.includes('RECARGA')) {
            recargasTotal += amt;
          }
        }
      }

      const nextSuggested: Record<PartialDeptName, number> = {
        'ALIMENTACION PARA EL BIENESTAR': Number(alimentacionTotal.toFixed(2)),
        'LECHE PARA EL BIENESTAR': Number(lecheTotal.toFixed(2)),
        'RECARGAS': Number(recargasTotal.toFixed(2)),
      };
      setPartialSuggested(nextSuggested);
      setPartialInputs((prev) => ({
        'ALIMENTACION PARA EL BIENESTAR': prev['ALIMENTACION PARA EL BIENESTAR'] || nextSuggested['ALIMENTACION PARA EL BIENESTAR'].toFixed(2),
        'LECHE PARA EL BIENESTAR': prev['LECHE PARA EL BIENESTAR'] || nextSuggested['LECHE PARA EL BIENESTAR'].toFixed(2),
        'RECARGAS': prev['RECARGAS'] || nextSuggested['RECARGAS'].toFixed(2),
      }));
    } catch (err) {
      console.error('Error loading partial withdrawal totals:', err);
      setPartialError('No se pudieron calcular las ventas por departamento.');
    } finally {
      setPartialLoading(false);
    }
  };

  const openPartialModal = (fromArqueoFlow = false) => {
    setPartialFromArqueo(fromArqueoFlow);
    setPartialError(null);
    setPartialOpen(true);
    void loadPartialSuggested();
  };

  const printPartialTicket = (record: PartialWithdrawalRecord) => {
    const diffAmt = record.withdrawnAmount - record.suggestedAmount;
    const rows: { label: string; value: string }[] = [
      { label: 'Folio retiro:', value: record.folio },
      { label: 'Turno:', value: activeRegister?.folio ?? '—' },
      { label: 'Cajero:', value: cashierName },
      { label: 'Fecha:', value: record.createdAt ? new Date(record.createdAt).toLocaleString('es-MX') : new Date().toLocaleString('es-MX') },
      { label: 'Departamento:', value: record.department },
      { label: 'Sugerido:', value: formatCurrency(record.suggestedAmount, currencySymbol) },
      { label: 'Retirado:', value: formatCurrency(record.withdrawnAmount, currencySymbol) },
    ];
    if (Math.abs(diffAmt) > 0.009) {
      rows.push({
        label: 'Diferencia:',
        value: `${diffAmt > 0 ? '+' : ''}${formatCurrency(diffAmt, currencySymbol)}`,
      });
    }
    if (record.reason.trim()) {
      rows.push({ label: 'Motivo:', value: record.reason.trim() });
    }
    void printCashTicket(buildCashTicket({
      title: 'RETIRO PARCIAL POR DEPARTAMENTO',
      folio: record.folio,
      qrFolio: record.folio,
      rows,
      resultLabel: 'MONTO RETIRADO',
      resultValue: formatCurrency(record.withdrawnAmount, currencySymbol),
      signatureLine: true,
    }));
  };

  const handleConfirmPartialWithdrawal = async (dept: PartialDeptName) => {
    if (!activeRegister) return;
    setPartialError(null);
    const rawVal = partialInputs[dept];
    if (rawVal === '' || rawVal === null || rawVal === undefined) {
      setPartialError(`Ingresa el monto a retirar para ${dept}.`);
      return;
    }
    const amount = Number(rawVal);
    if (!Number.isFinite(amount) || amount <= 0) {
      setPartialError(`Ingresa un monto mayor a $0.00 para ${dept}.`);
      return;
    }
    const suggested = partialSuggested[dept] ?? 0;
    const hasDifference = Math.abs(amount - suggested) > 0.009;
    const justification = (partialReasons[dept] ?? '').trim();
    if (hasDifference && !justification) {
      setPartialError(`Debes escribir el motivo/justificación para ${dept} porque el retiro (${formatCurrency(amount, currencySymbol)}) es diferente al sugerido (${formatCurrency(suggested, currencySymbol)}).`);
      return;
    }

    setPartialSavingDept(dept);
    try {
      const folio = generatePartialWithdrawalFolio(currentBranch?.name);
      const encodedReason = `RETIRO_PARCIAL|${folio}|${dept}|${suggested.toFixed(2)}|${justification || 'Retiro exacto conforme a venta sugerida'}`;
      await addMovement('egreso', amount, encodedReason, {});
      const createdRecord: PartialWithdrawalRecord = {
        department: dept,
        suggestedAmount: suggested,
        withdrawnAmount: amount,
        reason: justification || 'Retiro exacto conforme a venta sugerida',
        folio,
        createdAt: new Date().toISOString(),
        status: 'Retirado',
      };
      setLocalPartialRecords((prev) => ({ ...prev, [dept]: createdRecord }));
      printPartialTicket(createdRecord);
    } catch (err) {
      setPartialError(err instanceof Error ? err.message : `No se pudo registrar el retiro parcial de ${dept}.`);
    } finally {
      setPartialSavingDept(null);
    }
  };

  const activePartialDepartments = useMemo(
    () =>
      PARTIAL_DEPARTMENTS.filter((dept) => {
        const hasPersisted = Boolean(persistedPartials[dept]);
        const suggestedAmt = partialSuggested[dept] ?? 0;
        return hasPersisted || suggestedAmt > 0.009;
      }),
    [persistedPartials, partialSuggested]
  );

  const allPartialsCompleted = useMemo(
    () => activePartialDepartments.every((dept) => Boolean(persistedPartials[dept])),
    [activePartialDepartments, persistedPartials]
  );

  // Partial withdrawals (Retiros parciales)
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
  const [partialSavingDept, setPartialSavingDept] = useState<PartialDeptName | null>(null);
  const [partialError, setPartialError] = useState<string | null>(null);
  const [localPartialRecords, setLocalPartialRecords] = useState<Record<string, PartialWithdrawalRecord>>({});

  const persistedPartials = useMemo(() => {
    const map: Partial<Record<PartialDeptName, PartialWithdrawalRecord>> = {};
    for (const m of movements) {
      const parsed = parsePartialReason(m.reason);
      if (parsed) {
        map[parsed.department] = {
          ...parsed,
          id: m.id,
          withdrawnAmount: Number(m.amount),
          createdAt: m.created_at,
          status: 'Retirado',
        };
      }
    }
    Object.values(localPartialRecords).forEach((rec) => {
      if (!map[rec.department]) {
        map[rec.department] = rec;
      }
    });
    return map;
  }, [movements, localPartialRecords]);

  const loadPartialSuggested = async () => {
    if (!activeRegister) return;
    setPartialLoading(true);
    setPartialError(null);
    try {
      const { data: salesData } = await supabase
        .from('sales')
        .select('id, total, payment_details')
        .eq('cash_register_id', activeRegister.id)
        .eq('status', 'completada');
      const completedSales = (salesData ?? []) as Array<{
        id: string;
        total: number;
        payment_details?: Record<string, string | boolean | null> | null;
      }>;
      const saleIds = completedSales.map((s) => s.id);
      const rechargeIds = new Set(
        completedSales.filter((s) => s.payment_details?.recharge === true).map((s) => s.id)
      );

      let recargasTotal = completedSales
        .filter((s) => rechargeIds.has(s.id))
        .reduce((sum, s) => sum + Number(s.total || 0), 0);
      let alimentacionTotal = 0;
      let lecheTotal = 0;

      if (saleIds.length > 0) {
        const { data: linesData } = await supabase
          .from('sale_items')
          .select('sale_id, line_total, product:products(department)')
          .in('sale_id', saleIds);
        for (const rawLine of (linesData ?? []) as Array<{
          sale_id: string;
          line_total: number;
          product?: { department?: string | null } | Array<{ department?: string | null }> | null;
        }>) {
          if (rechargeIds.has(rawLine.sale_id)) continue;
          const prodObj = Array.isArray(rawLine.product) ? rawLine.product[0] : rawLine.product;
          const deptNorm = normalizeDeptLabel(prodObj?.department);
          const amt = Number(rawLine.line_total || 0);
          if (deptNorm.includes('ALIMENTACION PARA EL BIENESTAR')) {
            alimentacionTotal += amt;
          } else if (deptNorm.includes('LECHE PARA EL BIENESTAR')) {
            lecheTotal += amt;
          } else if (deptNorm.includes('RECARGA')) {
            recargasTotal += amt;
          }
        }
      }

      const nextSuggested: Record<PartialDeptName, number> = {
        'ALIMENTACION PARA EL BIENESTAR': Number(alimentacionTotal.toFixed(2)),
        'LECHE PARA EL BIENESTAR': Number(lecheTotal.toFixed(2)),
        'RECARGAS': Number(recargasTotal.toFixed(2)),
      };
      setPartialSuggested(nextSuggested);
      setPartialInputs((prev) => ({
        'ALIMENTACION PARA EL BIENESTAR': prev['ALIMENTACION PARA EL BIENESTAR'] || nextSuggested['ALIMENTACION PARA EL BIENESTAR'].toFixed(2),
        'LECHE PARA EL BIENESTAR': prev['LECHE PARA EL BIENESTAR'] || nextSuggested['LECHE PARA EL BIENESTAR'].toFixed(2),
        'RECARGAS': prev['RECARGAS'] || nextSuggested['RECARGAS'].toFixed(2),
      }));
    } catch (err) {
      console.error('Error loading partial withdrawal totals:', err);
      setPartialError('No se pudieron calcular las ventas por departamento.');
    } finally {
      setPartialLoading(false);
    }
  };

  const openPartialModal = (fromArqueoFlow = false) => {
    setPartialFromArqueo(fromArqueoFlow);
    setPartialError(null);
    setPartialOpen(true);
    void loadPartialSuggested();
  };

  const printPartialTicket = (record: PartialWithdrawalRecord) => {
    const diffAmt = record.withdrawnAmount - record.suggestedAmount;
    const rows: { label: string; value: string }[] = [
      { label: 'Folio retiro:', value: record.folio },
      { label: 'Turno:', value: activeRegister?.folio ?? '—' },
      { label: 'Cajero:', value: cashierName },
      { label: 'Fecha:', value: record.createdAt ? new Date(record.createdAt).toLocaleString('es-MX') : new Date().toLocaleString('es-MX') },
      { label: 'Departamento:', value: record.department },
      { label: 'Sugerido:', value: formatCurrency(record.suggestedAmount, currencySymbol) },
      { label: 'Retirado:', value: formatCurrency(record.withdrawnAmount, currencySymbol) },
    ];
    if (Math.abs(diffAmt) > 0.009) {
      rows.push({
        label: 'Diferencia:',
        value: `${diffAmt > 0 ? '+' : ''}${formatCurrency(diffAmt, currencySymbol)}`,
      });
    }
    if (record.reason.trim()) {
      rows.push({ label: 'Motivo:', value: record.reason.trim() });
    }
    void printCashTicket(buildCashTicket({
      title: 'RETIRO PARCIAL POR DEPARTAMENTO',
      folio: record.folio,
      qrFolio: record.folio,
      rows,
      resultLabel: 'MONTO RETIRADO',
      resultValue: formatCurrency(record.withdrawnAmount, currencySymbol),
      signatureLine: true,
    }));
  };

  const handleConfirmPartialWithdrawal = async (dept: PartialDeptName) => {
    if (!activeRegister) return;
    setPartialError(null);
    const rawVal = partialInputs[dept];
    if (rawVal === '' || rawVal === null || rawVal === undefined) {
      setPartialError(`Ingresa el monto a retirar para ${dept} (puede ser 0 si está justificado).`);
      return;
    }
    const amount = Number(rawVal);
    if (!Number.isFinite(amount) || amount < 0) {
      setPartialError(`Monto inválido para ${dept}.`);
      return;
    }
    const suggested = partialSuggested[dept] ?? 0;
    const hasDifference = Math.abs(amount - suggested) > 0.009 || amount === 0;
    const justification = (partialReasons[dept] ?? '').trim();
    if (hasDifference && !justification) {
      setPartialError(`Debes escribir el motivo/justificación para ${dept} porque el retiro (${formatCurrency(amount, currencySymbol)}) es diferente al sugerido (${formatCurrency(suggested, currencySymbol)}) o es en ceros.`);
      return;
    }

    setPartialSavingDept(dept);
    try {
      const folio = generatePartialWithdrawalFolio(currentBranch?.name);
      const encodedReason = `RETIRO_PARCIAL|${folio}|${dept}|${suggested.toFixed(2)}|${justification || 'Retiro exacto conforme a venta sugerida'}`;
      await addMovement('egreso', amount, encodedReason, {});
      const createdRecord: PartialWithdrawalRecord = {
        department: dept,
        suggestedAmount: suggested,
        withdrawnAmount: amount,
        reason: justification || 'Retiro exacto conforme a venta sugerida',
        folio,
        createdAt: new Date().toISOString(),
        status: 'Retirado',
      };
      setLocalPartialRecords((prev) => ({ ...prev, [dept]: createdRecord }));
      printPartialTicket(createdRecord);
    } catch (err) {
      setPartialError(err instanceof Error ? err.message : `No se pudo registrar el retiro parcial de ${dept}.`);
    } finally {
      setPartialSavingDept(null);
    }
  };

  const allPartialsCompleted = useMemo(
    () => PARTIAL_DEPARTMENTS.every((dept) => Boolean(persistedPartials[dept])),
    [persistedPartials]
  );

  const openTotal = useMemo(() => denomTotal(openDenom), [openDenom]);
  const countedCash = useMemo(() => denomTotal(closeDenom), [closeDenom]);
  const expectedCash = turnSummary?.expectedCash ?? 0;
  const diff = countedCash - expectedCash;

  const declaredMethods = useMemo(() => {
    const map: Record<string, number> = {};
    for (const mk of METHOD_KEYS) {
      if (mk.key !== 'efectivo') map[mk.key] = parseFloat(closeMethods[mk.key] ?? '0') || 0;
    }
    return map;
  }, [closeMethods]);
  const totalDeclared = countedCash + Object.values(declaredMethods).reduce((s, v) => s + v, 0);
  const totalSystem = (turnSummary?.totalSales ?? 0) + (turnSummary?.ingresos ?? 0) - (turnSummary?.egresos ?? 0) + (turnSummary?.openingAmount ?? 0);
  const globalDiff = totalDeclared - totalSystem;

  const branch = currentBranch as Branch | null;
  const storeName = currentBranch?.name ?? 'BIENESTAR';
  const currencySymbol = '$';
  const cashierName = profile?.full_name ?? 'Cajero';

  const buildCashTicket = (overrides: Partial<CashTicketData> & { title: string; rows: { label: string; value: string }[] }): CashTicketData => ({
    branch: branch as Branch,
    logoUrl: PROGRAM_LOGO,
    storeName,
    folio: activeRegister?.folio ?? '',
    cashierName,
    createdAt: new Date().toLocaleString('es-MX'),
    currencySymbol,
    ticketWidth,
    ...overrides,
  });

  const handleOpenTurn = async () => {
    if (openTotal === 0 && !zeroFundWarning) {
      setZeroFundWarning(true);
      return;
    }
    setSavingTurn(true);
    setTurnError(null);
    try {
      if (!selectedCashBoxId) throw new Error('Selecciona una caja para iniciar el turno.');
      const openingDenominations = Object.fromEntries(DENOMINATIONS.map((d) => [d, parseInt(openDenom[d] ?? '0') || 0]));
      const reg = await openTurn(selectedCashBoxId, openTotal, openingDenominations);
      if (!branch) throw new Error('No hay sucursal activa para generar el reporte.');
      setOpenEmailSending(true);
      const emailResult = await sendCashReportEmail({
        register: reg,
        branch,
        cashierName,
        movements: [],
        systemTotal: openTotal,
        countedTotal: openTotal,
        difference: 0,
        denominations: DENOMINATIONS.map((d) => ({ denomination: d, quantity: openingDenominations[d] ?? 0, subtotal: d * (openingDenominations[d] ?? 0) })),
        reason: 'opening',
      }, null, `${window.location.origin}${PROGRAM_LOGO}`, storeName);
      if (!emailResult.success) throw new Error(`Turno abierto, pero no se envió el correo: ${emailResult.error ?? 'error de correo'}`);
      void printCashTicket(buildCashTicket({
        title: 'APERTURA DE TURNO',
        rows: [
          { label: 'Folio:', value: reg.folio ?? '' },
          { label: 'Cajero:', value: cashierName },
          { label: 'Fecha:', value: new Date().toLocaleString('es-MX') },
          { label: 'Fondo inicial:', value: formatCurrency(openTotal, currencySymbol) },
        ],
        signatureLine: true,
      }));
      setOpenDenom({});
      setSelectedCashBoxId('');
      setZeroFundWarning(false);
      setWelcomeOpen(false);
      setMenuOpen(false);
      onTurnChange?.();
      window.dispatchEvent(new Event('cash-turn-changed'));
    } catch (e) {
      setTurnError(e instanceof Error ? e.message : 'Error al abrir turno');
    } finally {
      setOpenEmailSending(false);
      setSavingTurn(false);
    }
  };

  const handleMovement = async () => {
    setMoveSaving(true);
    setMoveError(null);
    try {
      const amt = parseFloat(moveAmount);
      if (!amt || amt <= 0) throw new Error('Monto inválido');
      if (!moveReason.trim()) throw new Error('El concepto es obligatorio');
      const reason = moveReason.trim();
      const movement: CashMovement = {
        id: crypto.randomUUID(),
        cash_register_id: activeRegister?.id ?? '',
        type: moveType,
        amount: amt,
        reason,
        sale_id: null,
        created_at: new Date().toISOString(),
      };
      await addMovement(moveType, amt, reason, Object.fromEntries(DENOMINATIONS.map((d) => [d, parseInt(moveDenom[d] ?? '0') || 0])));
      if (!activeRegister || !branch) throw new Error('No hay una caja activa para generar el reporte.');
      setMoveEmailSending(true);
      const reportData: CashReportData = {
        register: activeRegister,
        branch,
        cashierName,
        movements: [...movements, movement],
        systemTotal: (turnSummary?.expectedCash ?? 0) + (moveType === 'ingreso' ? amt : -amt),
        reason: 'movement',
        movement,
      };
      const emailResult = await sendCashReportEmail(reportData, null, `${window.location.origin}${PROGRAM_LOGO}`, storeName);
      setMoveEmailSending(false);
      if (!emailResult.success) throw new Error(`Movimiento guardado, pero no se envió el correo: ${emailResult.error ?? 'error de correo'}`);
      void printCashTicket(buildCashTicket({
        title: moveType === 'ingreso' ? 'ENTRADA DE DINERO' : 'SALIDA DE DINERO',
        rows: [
          { label: 'Concepto:', value: moveReason.trim() },
          { label: 'Monto:', value: `${moveType === 'egreso' ? '-' : ''}${formatCurrency(amt, currencySymbol)}` },
        ],
        signatureLine: true,
      }));
      setMoveOpen(false);
      setMoveAmount(''); setMoveReason(''); setMoveDenom({});
    } catch (e) {
      setMoveError(e instanceof Error ? e.message : 'Error al guardar movimiento');
    } finally {
      setMoveEmailSending(false);
      setMoveSaving(false);
    }
  };

  const handleCloseTurn = async () => {
    setCloseSaving(true);
    setCloseError(null);
    try {
      const methodTotals: Record<string, number> = { efectivo: countedCash };
      for (const mk of METHOD_KEYS) {
        if (mk.key !== 'efectivo') methodTotals[mk.key] = parseFloat(closeMethods[mk.key] ?? '0') || 0;
      }
      const denominationCounts = Object.fromEntries(DENOMINATIONS.map((d) => [d, parseInt(closeDenom[d] ?? '0') || 0]));
      const registerAtClose = activeRegister;
      const movementsAtClose = movements;
      const summaryAtClose = turnSummary;
      await closeTurn(countedCash, denominationCounts, methodTotals);
      const salesByMethod = METHOD_KEYS.map((mk) => ({
        method: mk.key,
        count: mk.key === 'efectivo' ? (summaryAtClose?.cashCount ?? 0) : mk.countField ? ((summaryAtClose as unknown as Record<string, number> | null)?.[mk.countField] ?? 0) : 0,
        total: mk.key === 'efectivo' ? (summaryAtClose?.cashSales ?? 0) : ((summaryAtClose as unknown as Record<string, number> | null)?.[mk.key === 'tarjeta' ? 'cardDebit' : mk.key === 'credito' ? 'cardCredit' : mk.key] ?? 0),
      }));
      const closedRegister = { ...registerAtClose, status: 'cerrada', closing_amount: totalDeclared, expected_amount: totalSystem, difference: globalDiff, closed_at: new Date().toISOString() } as CashRegister;
      if (closedRegister && branch) {
        setCloseEmailSending(true);
        const emailResult = await sendCashReportEmail({
          register: closedRegister,
          branch,
          cashierName,
          movements: movementsAtClose,
          systemTotal: totalSystem,
          countedTotal: totalDeclared,
          difference: globalDiff,
          salesByMethod,
          denominations: DENOMINATIONS.map((d) => ({ denomination: d, quantity: denominationCounts[d] ?? 0, subtotal: d * (denominationCounts[d] ?? 0) })),
          reason: 'cash_cut',
        }, null, `${window.location.origin}${PROGRAM_LOGO}`, storeName);
        if (!emailResult.success) throw new Error(`Corte guardado, pero no se envió el correo: ${emailResult.error ?? 'error de correo'}`);
      }
      const resultLabel = globalDiff === 0 ? 'CAJA CUADRADA' : globalDiff > 0 ? 'SOBRANTE' : 'FALTANTE';
      const methodRows: { label: string; value: string }[] = [];
      for (const mk of METHOD_KEYS) {
        const expected = mk.key === 'efectivo' ? expectedCash : (turnSummary as Record<string, number> | null)?.[mk.key === 'tarjeta' ? 'cardDebit' : mk.key === 'credito' ? 'cardCredit' : mk.key] ?? 0;
        const declared = methodTotals[mk.key] ?? 0;
        const mDiff = declared - expected;
        const countInfo = mk.countField && turnSummary ? ` (${turnSummary[mk.countField]} comprobantes)` : '';
        methodRows.push({ label: `${mk.label}${countInfo}:`, value: `${formatCurrency(declared, currencySymbol)} ${canSeeExpected ? `/ Esp: ${formatCurrency(expected, currencySymbol)} ${mDiff === 0 ? '✓' : mDiff > 0 ? '+' : ''}${mDiff !== 0 ? formatCurrency(Math.abs(mDiff), currencySymbol) : ''}` : ''}` });
      }
      void printCashTicket(buildCashTicket({
        title: 'CORTE DE CAJA',
        rows: [
          { label: 'Folio:', value: activeRegister?.folio ?? '' },
          { label: 'Cajero:', value: cashierName },
          { label: 'Apertura:', value: activeRegister ? new Date(activeRegister.opened_at).toLocaleString('es-MX') : '' },
          { label: 'Cierre:', value: new Date().toLocaleString('es-MX') },
        ],
        sections: [
          {
            heading: 'ARQUEO FISICO EFECTIVO',
            rows: DENOMINATIONS
              .filter((d) => (parseInt(closeDenom[d] ?? '0') || 0) > 0)
              .map((d) => ({ label: `${formatCurrency(d, currencySymbol)} x${parseInt(closeDenom[d] ?? '0') || 0}`, value: formatCurrency(d * (parseInt(closeDenom[d] ?? '0') || 0), currencySymbol) })),
          },
          {
            heading: 'DECLARADO POR METODO',
            rows: methodRows,
          },
          ...(canSeeExpected ? [{
            heading: 'RESUMEN TEORICO',
            rows: [
              { label: 'Fondo inicial:', value: formatCurrency(turnSummary?.openingAmount ?? 0, currencySymbol) },
              { label: 'Ventas efectivo:', value: formatCurrency(turnSummary?.cashSales ?? 0, currencySymbol) },
              { label: 'Tarjeta:', value: formatCurrency(turnSummary?.cardDebit ?? 0, currencySymbol) },
              { label: 'Credito:', value: formatCurrency(turnSummary?.cardCredit ?? 0, currencySymbol) },
              { label: 'Transferencia:', value: formatCurrency(turnSummary?.transfer ?? 0, currencySymbol) },
              { label: 'Cheque:', value: formatCurrency(turnSummary?.cheque ?? 0, currencySymbol) },
              { label: 'Vales:', value: formatCurrency(turnSummary?.vale ?? 0, currencySymbol) },
              { label: 'Monedero:', value: formatCurrency(turnSummary?.monedero ?? 0, currencySymbol) },
              { label: 'Entradas:', value: formatCurrency(turnSummary?.ingresos ?? 0, currencySymbol) },
              { label: 'Salidas:', value: formatCurrency(turnSummary?.egresos ?? 0, currencySymbol) },
              { label: 'Total sistema:', value: formatCurrency(totalSystem, currencySymbol) },
              { label: 'Total declarado:', value: formatCurrency(totalDeclared, currencySymbol) },
            ],
          }] : []),
        ],
        resultLabel,
        resultValue: (globalDiff > 0 ? '+' : '') + formatCurrency(globalDiff, currencySymbol),
        signatureLine: true,
      }));
      setCloseOpen(false);
      setCloseConfirm(false);
      setCloseResult(globalDiff === 0 ? 'balanced' : globalDiff > 0 ? 'surplus' : 'shortage');
      setCloseResultDiff(globalDiff);
      setCloseDenom({}); setCloseMethods({});
      onTurnChange?.();
      window.dispatchEvent(new Event('cash-turn-changed'));
    } catch (e) {
      setCloseError(e instanceof Error ? e.message : 'Error al cerrar turno');
    } finally {
      setCloseEmailSending(false);
      setCloseSaving(false);
    }
  };

  // Auto-show welcome when no active register
  if (!loadingTurn && !activeRegister && !welcomeOpen && !menuOpen) {
    // Trigger welcome modal via the parent — we just expose state
  }

  return {
    menuOpen,
    setMenuOpen,
    welcomeOpen,
    setWelcomeOpen,
    activeRegister,
    loadingTurn,
    menuButton: (
      <button
        onClick={() => setMenuOpen(true)}
        className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 transition"
      >
        <Wallet size={16} /> Menú
      </button>
    ),
    priceButton: (
      <button
        onClick={() => setPriceOpen(true)}
        className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-600 px-3 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
      >
        <ScanLine size={16} /> Checador <span className="hidden sm:inline">F2</span>
      </button>
    ),
    modals: (
      <>
        {/* Submenu */}
        <Modal open={menuOpen} onClose={() => setMenuOpen(false)} title="Menú del Punto de Venta" size="md">
          <div className="space-y-3">
            <div className={`rounded-lg p-3 text-sm ${activeRegister ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
              {activeRegister ? (
                <span>Turno activo: <b>{activeRegister.folio}</b> · Fondo: {formatCurrency(activeRegister.opening_amount, currencySymbol)}</span>
              ) : (
                <span>No hay turno abierto. Debes abrir uno para vender.</span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              {!activeRegister && (
                <Button variant="secondary" onClick={() => { setMenuOpen(false); setWelcomeOpen(true); }}>
                  <Play size={16} /> Abrir turno
                </Button>
              )}
              {activeRegister && (
                <>
                  <Button variant="secondary" onClick={() => { setMenuOpen(false); setMoveOpen(true); }}>
                    <ArrowUpCircle size={16} /> Movimientos
                  </Button>
                  <Button variant="secondary" onClick={() => { setMenuOpen(false); openPartialModal(false); }}>
                    <Layers size={16} /> Retiros parciales
                  </Button>
                  <Button variant="secondary" onClick={() => { setMenuOpen(false); openPartialModal(false); }}>
                    <Layers size={16} /> Retiros parciales
                  </Button>
                  <Button variant="secondary" onClick={() => { setMenuOpen(false); setPriceOpen(true); }}>
                    <ScanLine size={16} /> Checador de precios
                  </Button>
                  <Button variant="secondary" onClick={() => { setMenuOpen(false); setCommentOpen(true); }}>
                    <MessageSquare size={16} /> Comentarios
                  </Button>
                  <Button
                    variant="danger"
                    onClick={() => {
                      setMenuOpen(false);
                      setCloseResult(null);
                      setCloseResultDiff(0);
                      if (isAdministrator) {
                        setCloseOpen(true);
                        return;
                      }
                      setAuthorizationPayload({
                        operationType: 'cash_cut',
                        branchId: currentBranch?.id ?? null,
                        summary: `Corte de caja ${activeRegister.folio ?? '—'}`,
                        payload: {
                          registerId: activeRegister.id,
                          folio: activeRegister.folio,
                          expected: totalSystem,
                        },
                      });
                      setAuthorizationOpen(true);
                    }}
                  >
                    <Square size={16} /> Corte de caja
                  </Button>
                </>
              )}
            </div>

            {activeRegister && movements.length > 0 && (
              <div className="rounded-lg border border-slate-200 p-3">
                <div className="mb-2 text-xs font-semibold uppercase text-slate-500">Movimientos del turno</div>
                <div className="space-y-1">
                  {movements.slice(-5).map((m) => (
                    <div key={m.id} className="flex justify-between text-sm">
                      <span className="text-slate-600">{m.type === 'ingreso' ? 'Entrada' : 'Salida'} · {m.reason ?? '—'}</span>
                      <span className={m.type === 'ingreso' ? 'text-emerald-600 font-medium' : 'text-red-600 font-medium'}>
                        {m.type === 'ingreso' ? '+' : '-'}{formatCurrency(Number(m.amount), currencySymbol)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Modal>

        {/* Welcome / Open turn */}
        <Modal open={welcomeOpen} onClose={() => setWelcomeOpen(false)} title="Apertura de turno" size="md">
          <div className="space-y-4">
            <div className="rounded-lg bg-blue-50 p-4 text-center">
              <div className="text-sm text-slate-600">¡Hola <b>{cashierName}</b>!</div>
              <div className="text-base font-semibold text-[#0b347d]">Bienvenido, vas a iniciar el turno.</div>
            </div>
            <div>
              <div className="mb-2 text-sm font-semibold text-slate-700">Selecciona la caja</div>
              <div className="space-y-2">
                {cashBoxes.map((box) => {
                  const occupiedBy = occupiedBoxes[box.id];
                  const isOccupied = !!occupiedBy;
                  const isSelected = selectedCashBoxId === box.id;
                  return (
                    <button
                      key={box.id}
                      onClick={() => !isOccupied && setSelectedCashBoxId(box.id)}
                      disabled={isOccupied}
                      className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition ${
                        isOccupied
                          ? 'cursor-not-allowed border-red-200 bg-red-50'
                          : isSelected
                            ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-100'
                            : 'border-slate-200 bg-white hover:border-emerald-300 hover:bg-emerald-50/50'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <Wallet size={18} className={isOccupied ? 'text-red-400' : isSelected ? 'text-emerald-600' : 'text-slate-400'} />
                        <span className={`text-sm font-medium ${isOccupied ? 'text-red-700' : 'text-slate-700'}`}>{box.name}</span>
                      </div>
                      {isOccupied
                        ? <span className="text-xs font-medium text-red-600">No disponible · Operada por: {occupiedBy}</span>
                        : isSelected
                          ? <span className="text-xs font-medium text-emerald-600">Seleccionada</span>
                          : <span className="text-xs text-slate-400">Disponible</span>}
                    </button>
                  );
                })}
              </div>
              {cashBoxes.length === 0 && <div className="mt-2 text-xs text-amber-700">No hay cajas activas configuradas para esta sucursal.</div>}
            </div>
            <div>
              <div className="mb-3 text-sm font-semibold text-slate-700">Fondo de caja — Conteo por denominación</div>
              <div className="grid gap-4 md:grid-cols-2">
                <DenominationSection title="Billetes" denominations={BILL_DENOMINATIONS} counts={openDenom} currencySymbol={currencySymbol} onChange={(denomination, value) => setOpenDenom({ ...openDenom, [denomination]: value })} />
                <DenominationSection title="Monedas" denominations={COIN_DENOMINATIONS} counts={openDenom} currencySymbol={currencySymbol} onChange={(denomination, value) => setOpenDenom({ ...openDenom, [denomination]: value })} />
              </div>
            </div>
            <div className="flex justify-between rounded-lg bg-emerald-50 p-4">
              <span className="text-sm font-medium text-slate-700">Total fondo</span>
              <span className="text-lg font-bold text-emerald-600">{formatCurrency(openTotal, currencySymbol)}</span>
            </div>
            {zeroFundWarning && openTotal === 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800">
                De acuerdo con mandar en ceros tu fondo de caja. El turno se abrirá con un fondo inicial de $0.00.
              </div>
            )}
            {turnError && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{turnError}</div>}
            {openEmailSending && <div className="flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white"><Loader2 size={16} className="animate-spin text-emerald-300" /> Enviando correo a gerencia...</div>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => { setWelcomeOpen(false); setZeroFundWarning(false); }} disabled={savingTurn || openEmailSending}>Cancelar</Button>
              <Button onClick={handleOpenTurn} disabled={savingTurn || openEmailSending || !selectedCashBoxId}>{openEmailSending ? 'Enviando correo...' : savingTurn ? 'Abriendo...' : zeroFundWarning && openTotal === 0 ? 'Confirmar apertura en ceros' : 'Abrir e imprimir'}</Button>
            </div>
          </div>
        </Modal>

        {/* Movement */}
        <Modal open={moveOpen} onClose={() => setMoveOpen(false)} title="Movimiento de caja" size="md">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setMoveType('ingreso')} className={`rounded-lg border py-3 text-sm font-medium ${moveType === 'ingreso' ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-200 text-slate-600'}`}>
                <ArrowUpCircle size={18} className="mx-auto mb-1" /> Entrada
              </button>
              <button onClick={() => setMoveType('egreso')} className={`rounded-lg border py-3 text-sm font-medium ${moveType === 'egreso' ? 'border-red-600 bg-red-600 text-white' : 'border-slate-200 text-slate-600'}`}>
                <ArrowDownCircle size={18} className="mx-auto mb-1" /> Salida
              </button>
            </div>
            <Field label="Monto"><Input type="number" step="0.01" value={moveAmount} onChange={(e) => setMoveAmount(e.target.value)} placeholder="0.00" /></Field>
            <Field label="Concepto o comentario (obligatorio)"><Input value={moveReason} onChange={(e) => setMoveReason(e.target.value)} placeholder="Justifica el movimiento" /></Field>
            <div>
              <div className="mb-3 text-sm font-semibold text-slate-700">Conteo por denominación (opcional)</div>
              <div className="grid gap-4 md:grid-cols-2">
                <DenominationSection title="Billetes" denominations={BILL_DENOMINATIONS} counts={moveDenom} currencySymbol={currencySymbol} onChange={(denomination, value) => setMoveDenom({ ...moveDenom, [denomination]: value })} />
                <DenominationSection title="Monedas" denominations={COIN_DENOMINATIONS} counts={moveDenom} currencySymbol={currencySymbol} onChange={(denomination, value) => setMoveDenom({ ...moveDenom, [denomination]: value })} />
              </div>
              <div className="mt-2 flex justify-between rounded-lg bg-slate-50 p-3 text-sm">
                <span className="text-slate-600">Total contado</span>
                <span className="font-bold text-slate-800">{formatCurrency(denomTotal(moveDenom), currencySymbol)}</span>
              </div>
            </div>
            {moveError && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{moveError}</div>}
            {moveEmailSending && <div className="flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white"><Loader2 size={16} className="animate-spin text-emerald-300" /> Enviando correo a gerencia...</div>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setMoveOpen(false)} disabled={moveSaving}>Cancelar</Button>
              <Button onClick={handleMovement} disabled={moveSaving}>{moveSaving ? 'Guardando y enviando correo...' : 'Guardar e imprimir'}</Button>
            </div>
          </div>
        </Modal>

        {/* Price checker */}
        <PriceCheckerModal open={priceOpen} onClose={() => setPriceOpen(false)} />

        {/* Comments */}
        <Modal open={commentOpen} onClose={() => setCommentOpen(false)} title="Comentarios de la venta" size="sm">
          <div className="space-y-4">
            <Field label="Nota o comentario">
              <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={4} className="w-full rounded-lg border border-slate-300 p-3 text-sm focus:border-blue-500 focus:outline-none" placeholder="Agrega una nota a la venta o turno actual..." />
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setCommentOpen(false)}>Cerrar</Button>
              <Button onClick={() => { setCommentOpen(false); }}>Guardar</Button>
            </div>
          </div>
        </Modal>

        <AuthorizationModal
          open={authorizationOpen}
          onClose={() => setAuthorizationOpen(false)}
          payload={authorizationPayload}
          onAuthorized={async () => {
            setAuthorizationOpen(false);
            setCloseOpen(true);
          }}
        />


        {/* Retiros parciales por departamento */}
        <Modal
          open={partialOpen}
          onClose={() => { setPartialOpen(false); setPartialFromArqueo(false); }}
          title="Retiros parciales por departamento"
          size="xl"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
              <div>
                <span className="font-bold text-slate-800">Turno:</span> {activeRegister?.folio ?? '—'} ·{' '}
                <span className="font-bold text-slate-800">Sucursal:</span> {currentBranch?.name ?? '—'} ({resolveBranchCode(currentBranch?.name)})
              </div>
              <div>
                Cada retiro genera un folio único <span className="font-mono font-bold text-slate-800">RP{resolveBranchCode(currentBranch?.name)}...</span> con código QR.
              </div>
            </div>

            {partialLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-500">
                <Loader2 size={18} className="animate-spin text-emerald-600" /> Calculando ventas por departamento...
              </div>
            ) : (
              <div className="space-y-3">
                {PARTIAL_DEPARTMENTS.map((dept) => {
                  const record = persistedPartials[dept];
                  const isDone = Boolean(record);
                  const suggested = record ? record.suggestedAmount : (partialSuggested[dept] ?? 0);
                  const rawInput = partialInputs[dept] ?? '';
                  const numericInput = rawInput === '' ? NaN : Number(rawInput);
                  const diffVal = Number.isFinite(numericInput) ? numericInput - suggested : 0;
                  const needsJustification = !isDone && Number.isFinite(numericInput) && (Math.abs(diffVal) > 0.009 || numericInput === 0);

                  return (
                    <div
                      key={dept}
                      className={`rounded-xl border p-3.5 transition ${
                        isDone
                          ? 'border-emerald-200 bg-emerald-50/40'
                          : needsJustification
                            ? 'border-amber-300 bg-amber-50/40'
                            : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="grid grid-cols-1 items-center gap-3 lg:grid-cols-[1.45fr_1fr_1.05fr_0.85fr_0.75fr]">
                        {/* 1. Departamento */}
                        <div>
                          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Departamento</div>
                          <div className="text-sm font-extrabold text-slate-900">{dept}</div>
                          {isDone && record && (
                            <div className="mt-0.5 font-mono text-[11px] font-bold text-emerald-700">
                              Folio QR: {record.folio}
                            </div>
                          )}
                        </div>

                        {/* 2. Sugerido a retirar */}
                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-center">
                          <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Sugerido a retirar</div>
                          <div className="mt-0.5 text-base font-extrabold text-slate-900">
                            {formatCurrency(suggested, currencySymbol)}
                          </div>
                        </div>

                        {/* 3. Retiro (Ingresa monto) */}
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-1.5">
                          <div className="text-center text-[10px] font-bold uppercase tracking-wide text-slate-500">Retiro</div>
                          {isDone && record ? (
                            <div className="mt-0.5 text-center text-base font-extrabold text-emerald-700">
                              {formatCurrency(record.withdrawnAmount, currencySymbol)}
                            </div>
                          ) : (
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={rawInput}
                              onChange={(e) => setPartialInputs((prev) => ({ ...prev, [dept]: e.target.value }))}
                              placeholder="Ingresa monto"
                              className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-center text-sm font-bold text-slate-900 focus:border-blue-500 focus:outline-none"
                            />
                          )}
                        </div>

                        {/* 4. Botón Retirar / Imprimir */}
                        <div className="flex justify-center">
                          {isDone && record ? (
                            <Button
                              variant="secondary"
                              className="w-full border-emerald-300 bg-emerald-600 text-white hover:bg-emerald-700"
                              onClick={() => printPartialTicket(record)}
                            >
                              <Printer size={15} /> Imprimir
                            </Button>
                          ) : (
                            <Button
                              className="w-full"
                              disabled={partialSavingDept === dept}
                              onClick={() => void handleConfirmPartialWithdrawal(dept)}
                            >
                              {partialSavingDept === dept ? 'Retirando...' : 'Retirar'}
                            </Button>
                          )}
                        </div>

                        {/* 5. Estatus */}
                        <div className="text-center">
                          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Estatus</div>
                          {isDone ? (
                            <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-extrabold text-emerald-800">
                              <CheckCircle2 size={13} /> Retirado
                            </span>
                          ) : (
                            <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">
                              Pendiente
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Alerta y motivo obligatorio cuando difiere del sugerido o es $0.00 */}
                      {needsJustification && (
                        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
                          <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
                            <AlertTriangle size={15} className="shrink-0 text-amber-600" />
                            <span>
                              {numericInput === 0
                                ? 'Alerta: Estás enviando el retiro en $0.00. Justifica el motivo.'
                                : diffVal < 0
                                  ? `Alerta: El monto es menor al sugerido por ${formatCurrency(Math.abs(diffVal), currencySymbol)}. Justifica el motivo.`
                                  : `Alerta: El monto es mayor al sugerido por +${formatCurrency(diffVal, currencySymbol)}. Justifica el motivo.`}
                            </span>
                          </div>
                          <div className="mt-2">
                            <Input
                              value={partialReasons[dept] ?? ''}
                              onChange={(e) => setPartialReasons((prev) => ({ ...prev, [dept]: e.target.value }))}
                              placeholder="Escribe el motivo obligatorio de la diferencia o envío en ceros..."
                            />
                          </div>
                        </div>
                      )}

                      {isDone && record && record.reason && (
                        <div className="mt-2 border-t border-emerald-200/70 pt-1.5 text-xs text-slate-600">
                          <span className="font-semibold text-slate-700">Observación registrada:</span> {record.reason}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {partialError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
                {partialError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
              <Button
                variant="secondary"
                onClick={() => { setPartialOpen(false); setPartialFromArqueo(false); }}
              >
                Cerrar
              </Button>
              {partialFromArqueo && (
                <Button
                  variant="danger"
                  disabled={!allPartialsCompleted}
                  onClick={() => {
                    setPartialOpen(false);
                    setPartialFromArqueo(false);
                    setCloseConfirm(true);
                  }}
                >
                  {allPartialsCompleted ? 'Continuar y confirmar corte' : 'Completa los 3 retiros para confirmar corte'}
                </Button>
              )}
            </div>
          </div>
        </Modal>


        <Modal
          open={partialOpen}
          onClose={() => { setPartialOpen(false); setPartialFromArqueo(false); }}
          title="Retiros parciales por departamento"
          size="xl"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
              <div>
                <span className="font-bold text-slate-800">Turno:</span> {activeRegister?.folio ?? '—'} ·{' '}
                <span className="font-bold text-slate-800">Sucursal:</span> {currentBranch?.name ?? '—'} ({resolveBranchCode(currentBranch?.name)})
              </div>
              <div>
                Los departamentos sin venta muestran <span className="font-semibold text-slate-700">Nada por retirar</span>.
              </div>
            </div>

            {partialLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-500">
                <Loader2 size={18} className="animate-spin text-emerald-600" /> Calculando ventas por departamento...
              </div>
            ) : (
              <div className="space-y-3">
                {PARTIAL_DEPARTMENTS.map((dept) => {
                  const record = persistedPartials[dept];
                  const isDone = Boolean(record);
                  const suggested = record ? record.suggestedAmount : (partialSuggested[dept] ?? 0);
                  const hasNoSaleToWithdraw = !isDone && suggested <= 0.009;
                  const rawInput = partialInputs[dept] ?? '';
                  const numericInput = rawInput === '' ? NaN : Number(rawInput);
                  const diffVal = Number.isFinite(numericInput) ? numericInput - suggested : 0;
                  const needsJustification = !isDone && !hasNoSaleToWithdraw && Number.isFinite(numericInput) && Math.abs(diffVal) > 0.009;

                  if (hasNoSaleToWithdraw) {
                    return (
                      <div
                        key={dept}
                        className="rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3.5 transition"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Departamento</div>
                            <div className="text-sm font-extrabold text-slate-800">{dept}</div>
                          </div>
                          <div className="text-sm font-semibold text-slate-500">
                            Nada por retirar
                          </div>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={dept}
                      className={`rounded-xl border p-3.5 transition ${
                        isDone
                          ? 'border-emerald-200 bg-emerald-50/40'
                          : needsJustification
                            ? 'border-amber-300 bg-amber-50/40'
                            : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="grid grid-cols-1 items-center gap-3 lg:grid-cols-[1.45fr_1fr_1.05fr_0.85fr_0.75fr]">
                        <div>
                          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Departamento</div>
                          <div className="text-sm font-extrabold text-slate-900">{dept}</div>
                          {isDone && record && (
                            <div className="mt-0.5 font-mono text-[11px] font-bold text-emerald-700">
                              Folio QR: {record.folio}
                            </div>
                          )}
                        </div>

                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-center">
                          <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Sugerido a retirar</div>
                          <div className="mt-0.5 text-base font-extrabold text-slate-900">
                            {formatCurrency(suggested, currencySymbol)}
                          </div>
                        </div>

                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-1.5">
                          <div className="text-center text-[10px] font-bold uppercase tracking-wide text-slate-500">Retiro</div>
                          {isDone && record ? (
                            <div className="mt-0.5 text-center text-base font-extrabold text-emerald-700">
                              {formatCurrency(record.withdrawnAmount, currencySymbol)}
                            </div>
                          ) : (
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={rawInput}
                              onChange={(e) => setPartialInputs((prev) => ({ ...prev, [dept]: e.target.value }))}
                              placeholder="Ingresa monto"
                              className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-center text-sm font-bold text-slate-900 focus:border-blue-500 focus:outline-none"
                            />
                          )}
                        </div>

                        <div className="flex justify-center">
                          {isDone && record ? (
                            <Button
                              variant="secondary"
                              className="w-full border-emerald-300 bg-emerald-600 text-white hover:bg-emerald-700"
                              onClick={() => printPartialTicket(record)}
                            >
                              <Printer size={15} /> Imprimir
                            </Button>
                          ) : (
                            <Button
                              className="w-full"
                              disabled={partialSavingDept === dept}
                              onClick={() => void handleConfirmPartialWithdrawal(dept)}
                            >
                              {partialSavingDept === dept ? 'Retirando...' : 'Retirar'}
                            </Button>
                          )}
                        </div>

                        <div className="text-center">
                          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Estatus</div>
                          {isDone ? (
                            <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-extrabold text-emerald-800">
                              <CheckCircle2 size={13} /> Retirado
                            </span>
                          ) : (
                            <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">
                              Pendiente
                            </span>
                          )}
                        </div>
                      </div>

                      {needsJustification && (
                        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
                          <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
                            <AlertTriangle size={15} className="shrink-0 text-amber-600" />
                            <span>
                              {diffVal < 0
                                ? `Alerta: El monto es menor al sugerido por ${formatCurrency(Math.abs(diffVal), currencySymbol)}. Justifica el motivo.`
                                : `Alerta: El monto es mayor al sugerido por +${formatCurrency(diffVal, currencySymbol)}. Justifica el motivo.`}
                            </span>
                          </div>
                          <div className="mt-2">
                            <Input
                              value={partialReasons[dept] ?? ''}
                              onChange={(e) => setPartialReasons((prev) => ({ ...prev, [dept]: e.target.value }))}
                              placeholder="Escribe el motivo obligatorio de la diferencia..."
                            />
                          </div>
                        </div>
                      )}

                      {isDone && record && record.reason && (
                        <div className="mt-2 border-t border-emerald-200/70 pt-1.5 text-xs text-slate-600">
                          <span className="font-semibold text-slate-700">Observación registrada:</span> {record.reason}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {partialError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
                {partialError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
              <Button
                variant="secondary"
                onClick={() => { setPartialOpen(false); setPartialFromArqueo(false); }}
              >
                Cerrar
              </Button>
              {partialFromArqueo && (
                <Button
                  variant="danger"
                  disabled={!allPartialsCompleted}
                  onClick={() => {
                    setPartialOpen(false);
                    setPartialFromArqueo(false);
                    setCloseConfirm(true);
                  }}
                >
                  {allPartialsCompleted ? 'Continuar y confirmar corte' : 'Completa los retiros pendientes para confirmar corte'}
                </Button>
              )}
            </div>
          </div>
        </Modal>

        {/* Close turn — step 1: breakdown */}
        <Modal open={closeOpen && !closeConfirm} onClose={() => setCloseOpen(false)} title="Corte de caja — Arqueo" size="md">
          <div className="space-y-4">
            {!canSeeExpected && (
              <div className="rounded-lg bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700">
                Arqueo ciego: declara lo que físicamente contaste. El sistema validará las diferencias al cerrar.
              </div>
            )}
            {canSeeExpected && (
              <div className="rounded-lg bg-slate-50 p-4">
                <div className="flex justify-between text-sm"><span className="text-slate-600">Efectivo esperado</span><span className="font-bold text-slate-800">{formatCurrency(expectedCash, currencySymbol)}</span></div>
                <div className="flex justify-between text-sm mt-1"><span className="text-slate-600">Total sistema (todos métodos)</span><span className="font-bold text-slate-800">{formatCurrency(totalSystem, currencySymbol)}</span></div>
              </div>
            )}
            <div>
              <div className="mb-3 text-sm font-semibold text-slate-700">Conteo de efectivo por denominaciones</div>
              <div className="grid gap-4 md:grid-cols-2">
                <DenominationSection title="Billetes" denominations={BILL_DENOMINATIONS} counts={closeDenom} currencySymbol={currencySymbol} onChange={(denomination, value) => setCloseDenom({ ...closeDenom, [denomination]: value })} />
                <DenominationSection title="Monedas" denominations={COIN_DENOMINATIONS} counts={closeDenom} currencySymbol={currencySymbol} onChange={(denomination, value) => setCloseDenom({ ...closeDenom, [denomination]: value })} />
              </div>
            </div>
            <div className="flex justify-between rounded-lg bg-emerald-50 p-4">
              <span className="text-sm font-medium text-slate-700">Efectivo contado</span>
              <span className="text-lg font-bold text-emerald-600">{formatCurrency(countedCash, currencySymbol)}</span>
            </div>
            <div>
              <div className="mb-2 text-sm font-semibold text-slate-700">Declaración por método de pago</div>
              <div className="space-y-3">
                {METHOD_KEYS.filter((mk) => mk.key !== 'efectivo').map((mk) => {
                  const expectedVal = (turnSummary as Record<string, number> | null)?.[mk.key === 'tarjeta' ? 'cardDebit' : mk.key === 'credito' ? 'cardCredit' : mk.key] ?? 0;
                  const declared = parseFloat(closeMethods[mk.key] ?? '0') || 0;
                  const mDiff = declared - expectedVal;
                  const voucherCount = mk.countField && turnSummary ? turnSummary[mk.countField] : 0;
                  return (
                    <div key={mk.key} className="rounded-lg border border-slate-200 p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <div className="flex items-center gap-2 text-sm font-medium text-slate-700">{mk.icon} {mk.label}</div>
                        {mk.countField && turnSummary && voucherCount > 0 && (
                          <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-700">
                            {voucherCount} comprobantes esperados
                          </span>
                        )}
                      </div>
                      {mk.countField && turnSummary && voucherCount > 0 && (
                        <div className="mb-2 flex items-center gap-2 text-xs text-slate-500">
                          <span>¿Cuentas con los {voucherCount} vouchers/comprobantes?</span>
                          <label className="flex items-center gap-1 cursor-pointer">
                            <input type="checkbox" checked={closeMethods[`${mk.key}_vouchers_ok`] === '1'} onChange={(e) => setCloseMethods({ ...closeMethods, [`${mk.key}_vouchers_ok`]: e.target.checked ? '1' : '0' })} className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
                            Sí
                          </label>
                        </div>
                      )}
                      <div className="flex items-center gap-2">
                        <Input type="number" step="0.01" className="flex-1" value={closeMethods[mk.key] ?? ''} onChange={(e) => setCloseMethods({ ...closeMethods, [mk.key]: e.target.value })} placeholder="Monto declarado" />
                        {canSeeExpected && (
                          <div className={`text-xs font-semibold ${mDiff === 0 ? 'text-emerald-600' : mDiff > 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                            Esp: {formatCurrency(expectedVal, currencySymbol)}<br />
                            {mDiff === 0 ? '✓' : `${mDiff > 0 ? '+' : ''}${formatCurrency(mDiff, currencySymbol)}`}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-between rounded-lg bg-slate-100 p-4">
              <span className="text-sm font-medium text-slate-700">Total declarado (todos métodos)</span>
              <span className="text-lg font-bold text-slate-800">{formatCurrency(totalDeclared, currencySymbol)}</span>
            </div>
            {canSeeExpected && (
              <div className={`flex items-center justify-between rounded-lg p-4 ${globalDiff === 0 ? 'bg-emerald-50' : 'bg-red-50'}`}>
                <span className="flex items-center gap-2 text-sm font-medium text-slate-700">
                  {globalDiff === 0 ? <CheckCircle2 size={18} className="text-emerald-600" /> : <AlertTriangle size={18} className="text-red-600" />}
                  Diferencia global
                </span>
                <span className={`text-lg font-bold ${globalDiff === 0 ? 'text-emerald-600' : globalDiff > 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                  {globalDiff > 0 ? '+' : ''}{formatCurrency(globalDiff, currencySymbol)}
                </span>
              </div>
            )}
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-slate-800">Retiros parciales por departamento</div>
                  <div className="text-xs text-slate-600">
                    {allPartialsCompleted
                      ? 'Los 3 departamentos ya tienen su retiro parcial registrado con folio QR.'
                      : 'Antes de confirmar el arqueo, registra la salida de Alimentación, Leche y Recargas.'}
                  </div>
                </div>
                <Button variant="secondary" onClick={() => openPartialModal(true)}>
                  <Layers size={15} /> {allPartialsCompleted ? 'Ver / Imprimir retiros' : 'Realizar retiros parciales'}
                </Button>
              </div>
            </div>
            {closeError && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{closeError}</div>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setCloseOpen(false)}>Cancelar</Button>
              <Button
                onClick={() => {
                  if (!allPartialsCompleted) {
                    openPartialModal(true);
                    return;
                  }
                  setCloseConfirm(true);
                }}
              >
                {allPartialsCompleted ? 'Continuar al cierre' : 'Continuar a retiros parciales'}
              </Button>
            </div>
          </div>
        </Modal>

        {/* Close turn — step 2: confirm without revealing the result */}
        <Modal open={closeConfirm} onClose={() => setCloseConfirm(false)} title="Confirmar corte" size="sm">
          <div className="space-y-5">
            <div className="rounded-xl bg-blue-50 p-6 text-center">
              <div className="text-base font-semibold text-slate-800">Hola, {cashierName}</div>
              <div className="mt-2 text-lg font-bold text-[#0b347d]">¿Deseas confirmar tu corte?</div>
              <div className="mt-2 text-sm text-slate-600">Al confirmar, la información quedará guardada y el turno se cerrará.</div>
            </div>
            {closeError && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{closeError}</div>}
            <div className="flex justify-end gap-2">
              {closeEmailSending && <div className="flex w-full items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white"><Loader2 size={16} className="animate-spin text-emerald-300" /> Enviando correo a gerencia...</div>}
              <Button variant="secondary" onClick={() => setCloseConfirm(false)} disabled={closeSaving || closeEmailSending}>No, revisar</Button>
              <Button variant="danger" onClick={handleCloseTurn} disabled={closeSaving || closeEmailSending}>{closeEmailSending ? 'Enviando correo...' : closeSaving ? 'Guardando corte...' : 'Sí, confirmar corte'}</Button>
            </div>
          </div>
        </Modal>

        {/* Close turn — step 3: result shown only after the close is saved */}
        <Modal open={closeResult !== null} onClose={() => setCloseResult(null)} title="Resultado del corte" size="sm">
          {closeResult && (
            <div className="space-y-5">
              <div className={`rounded-xl p-6 text-center ${
                closeResult === 'balanced' ? 'bg-emerald-50 text-emerald-800' : closeResult === 'surplus' ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-800'
              }`}>
                <div className="mb-3 flex justify-center">
                  {closeResult === 'balanced' ? <CheckCircle2 size={42} className="text-emerald-600" /> : <AlertTriangle size={42} className={closeResult === 'surplus' ? 'text-amber-600' : 'text-red-600'} />}
                </div>
                <div className="text-xl font-bold">
                  {closeResult === 'balanced' ? 'CAJA CUADRADA' : closeResult === 'surplus' ? 'CAJA CON SOBRANTE' : 'CAJA CON FALTANTE'}
                </div>
                <div className="mt-2 text-sm">El corte fue guardado correctamente.</div>
                <div className="mt-3 text-2xl font-bold">
                  {closeResultDiff > 0 ? '+' : ''}{formatCurrency(closeResultDiff, currencySymbol)}
                </div>
              </div>
              <div className="flex justify-end">
                <Button onClick={() => setCloseResult(null)}>Entendido</Button>
              </div>
            </div>
          )}
        </Modal>
      </>
    ),
  };
}

type CheckerProduct = { id: string; name: string; sale_price: number; prices_shared: boolean; sku: string | null; barcode: string | null; barcode_2: string | null; image_url: string | null };

// Inline price checker using products search
function PriceCheckerModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { currentBranch } = useAuth();
  const [code, setCode] = useState('');
  const [results, setResults] = useState<CheckerProduct[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<CheckerProduct | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectCode = () => {
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  useEffect(() => {
    if (!open) {
      setCode(''); setResults([]); setSelected(null);
      return;
    }
    selectCode();
  }, [open]);

  const runSearch = async (val: string) => {
    setCode(val);
    setSelected(null);
    const term = sanitizeFilterValue(val);
    if (!term) { setResults([]); selectCode(); return; }
    setSearching(true);
    const { data } = await supabase
      .from('products')
      .select('id, name, sale_price, prices_shared, sku, barcode, barcode_2, image_url')
      .eq('active', true)
      .is('deleted_at', null)
      .or(`barcode.eq.${term},barcode_2.eq.${term},sku.eq.${term},name.ilike.%${term}%`)
      .limit(8);
    const found = (data ?? []) as CheckerProduct[];
    let list = found;
    if (currentBranch && found.length > 0) {
      const { data: branchRows, error: branchError } = await supabase
        .from('product_branch_prices')
        .select('*')
        .eq('branch_id', currentBranch.id)
        .in('product_id', found.map((p) => p.id));
      if (branchError) console.error('branch price lookup failed', branchError);
      const rowByProduct = new Map(((branchRows ?? []) as ProductBranchPrice[]).map((r): [string, ProductBranchPrice] => [r.product_id, r]));
      list = found.map((p) => {
        const row = rowByProduct.get(p.id);
        return { ...p, sale_price: p.prices_shared || !row ? p.sale_price : Number(row.sale_price) };
      });
    }
    setResults(list);
    if (list.length === 1) setSelected(list[0]);
    setSearching(false);
    selectCode();
  };

  const handleInput = (val: string) => {
    setCode(val);
    setSelected(null);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!val.trim()) { setResults([]); return; }
    debounceRef.current = setTimeout(() => runSearch(val), 220);
  };

  return (
    <>
      <Modal open={open} onClose={onClose} title="Checador de precios" size="sm">
      <div className="space-y-4">
        <div className="relative">
          <ScanLine size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-blue-600" />
          <input
            ref={inputRef}
            autoFocus
            type="text"
            value={code}
            onChange={(e) => handleInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (debounceRef.current) clearTimeout(debounceRef.current); runSearch(code); } }}
            placeholder="Escanear, teclear código o nombre..."
            className="w-full rounded-lg border border-slate-300 py-3 pl-10 pr-12 text-sm focus:border-blue-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setCameraOpen(true)}
            title="Escanear con la cámara"
            aria-label="Escanear con la cámara"
            className="absolute right-8 top-1/2 -translate-y-1/2 rounded p-1 text-blue-600 hover:bg-blue-50"
          >
            <Camera size={17} />
          </button>
          {code && (
            <button onClick={() => { setCode(''); setResults([]); setSelected(null); selectCode(); }} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
              <X size={16} />
            </button>
          )}
        </div>

        {/* Lista de resultados aproximados */}
        {code.trim() && !selected && (
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm max-h-[260px] overflow-y-auto">
            {searching ? (
              <div className="px-3 py-4 text-center text-sm text-slate-400">Buscando...</div>
            ) : results.length === 0 ? (
              <div className="px-3 py-4 text-center text-sm text-slate-400">No se encontraron productos</div>
            ) : (
              <>
                <div className="border-b border-slate-100 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Productos encontrados ({results.length})
                </div>
                {results.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => { setSelected(p); setCode(p.name); }}
                    className="flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2.5 text-left transition last:border-0 hover:bg-blue-50"
                  >
                    <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100">
                      {p.image_url ? <img src={p.image_url} alt={p.name} className="h-full w-full object-cover" /> : <ImageIcon size={16} className="text-slate-400" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-slate-800">{p.name}</div>
                      <div className="truncate text-xs text-slate-500">
                        {p.barcode && <>CB: {p.barcode}</>}
                        {p.barcode && p.sku && ' · '}
                        {p.sku && <>SKU: {p.sku}</>}
                      </div>
                    </div>
                    <div className="text-sm font-bold text-emerald-600">{formatCurrency(Number(p.sale_price))}</div>
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        {/* Detalle del producto seleccionado */}
        <div className="rounded-xl border-2 border-slate-200 bg-slate-50 p-6 text-center min-h-[120px] flex flex-col items-center justify-center">
          {selected ? (
            <>
              <div className="text-xs uppercase text-slate-500">Precio</div>
              <div className="text-4xl font-bold text-emerald-600">{formatCurrency(Number(selected.sale_price))}</div>
              <div className="mt-2 text-sm font-medium text-slate-800">{selected.name}</div>
              {selected.barcode && <div className="text-xs text-slate-400">Código de barras: {selected.barcode}</div>}
              {selected.barcode_2 && <div className="text-xs text-slate-400">Código de barras 2: {selected.barcode_2}</div>}
              {selected.sku && <div className="text-xs text-slate-400">SKU: {selected.sku}</div>}
            </>
          ) : !code.trim() ? (
            <div className="text-sm text-slate-400">Escanea o escribe el nombre del producto para ver el precio</div>
          ) : (
            <div className="text-sm text-slate-400">{searching ? 'Buscando...' : 'Selecciona un producto de la lista'}</div>
          )}
        </div>
        <div className="flex justify-end">
          <Button variant="secondary" onClick={onClose}>Cerrar</Button>
        </div>
      </div>
      </Modal>
      <BarcodeScanner
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onDetect={(detectedCode) => {
          if (debounceRef.current) clearTimeout(debounceRef.current);
          void runSearch(detectedCode);
        }}
        title="Escanear precio"
      />
    </>
  );
}
