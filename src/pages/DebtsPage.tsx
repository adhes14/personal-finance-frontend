import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowDownLeft,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Landmark,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { useConfirm } from '../components/ConfirmDialogContext';
import { DebtFormModal } from '../components/DebtFormModal';
import { DebtPaymentModal } from '../components/DebtPaymentModal';
import { db } from '../db/database';
import {
  saveLocalRecordsBatch,
  saveLocalRecordsMultiTable,
  softDeleteTransactionsByIdsAtomically,
} from '../db/mutations';
import { ensureFinancingCostCategories } from '../domain/defaultCategories';
import {
  buildAnnualPlanSyncBatchForDebts,
  buildDebtDeletionWrites,
  buildDisbursementTransaction,
  computeDebtProgress,
  getDebtScheduleLabel,
  type DebtPaymentGroup,
  type DebtProgress,
} from '../domain/debts';
import { convertToBaseCurrency, formatAmount, resolveExchangeRate } from '../domain/decimal';
import {
  computeAccountBalances,
  getCurrentYearMonth,
  getTodayDateInputValue,
  getTransactionBaseAmount,
  getTransactionYearMonth,
  isDualUnitTransfer,
} from '../domain/transactions';
import { useI18n } from '../i18n/I18nContext';
import type { DebtProfile, DebtStatus } from '../types/domain';

type FilterTab = 'all' | DebtStatus;

const STATUS_BADGE: Record<DebtStatus, string> = {
  planned: 'bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-500/30',
  active: 'bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-500/30',
  settled: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30',
};

export function DebtsPage() {
  const { user } = useAuth();
  const { t } = useI18n();
  const confirm = useConfirm();
  const baseCurrency = user?.base_currency ?? 'USD';
  const currentYM = useMemo(() => getCurrentYearMonth(), []);

  const accounts = useLiveQuery(() => db.accounts.filter((a) => a.deleted_at === null).toArray(), [], []);
  const categories = useLiveQuery(() => db.categories.filter((c) => c.deleted_at === null).toArray(), [], []);
  const debtProfiles = useLiveQuery(() => db.debtProfiles.filter((d) => d.deleted_at === null).toArray(), [], []);
  const transactions = useLiveQuery(() => db.transactions.filter((tx) => tx.deleted_at === null).toArray(), [], []);
  const annualPlans = useLiveQuery(() => db.annualPlans.filter((p) => p.deleted_at === null).toArray(), [], []);
  const exchangeRates = useLiveQuery(() => db.exchangeRates.filter((r) => r.deleted_at === null).toArray(), [], []);

  const [filter, setFilter] = useState<FilterTab>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<DebtProfile | null>(null);
  const [paymentModal, setPaymentModal] = useState<{ mode: 'payment' | 'settle'; progress: DebtProgress } | null>(null);
  const [disburseTarget, setDisburseTarget] = useState<DebtProgress | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DebtProgress | null>(null);
  const [disburseDestId, setDisburseDestId] = useState('');
  const [disburseDate, setDisburseDate] = useState(getTodayDateInputValue());
  const [disburseAmount, setDisburseAmount] = useState('');
  const [disburseToAmount, setDisburseToAmount] = useState('');
  const [disburseFx, setDisburseFx] = useState('');
  const [disburseError, setDisburseError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning'; text: string } | null>(null);
  const [overwriteOverrides, setOverwriteOverrides] = useState(false);
  const [busy, setBusy] = useState(false);

  const disburseDialogRef = useRef<HTMLDialogElement | null>(null);
  const deleteDialogRef = useRef<HTMLDialogElement | null>(null);

  const statusLabel = (status: DebtStatus): string => {
    if (status === 'planned') return t('debts.statusPlanned');
    if (status === 'active') return t('debts.statusActive');
    return t('debts.statusSettled');
  };

  useEffect(() => {
    const dialog = disburseDialogRef.current;
    if (!dialog) return;
    if (disburseTarget) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [disburseTarget]);

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    if (deleteTarget) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [deleteTarget]);

  const liveBalances = useMemo(() => computeAccountBalances(accounts, transactions), [accounts, transactions]);

  const assetAccounts = useMemo(
    () =>
      accounts
        .filter((a) => !a.is_archived && (a.type === 'bank' || a.type === 'cash' || a.type === 'savings'))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [accounts],
  );

  const hasFinancingCategories = useMemo(() => {
    const norm = (s: string) => s.trim().toLowerCase();
    const parent = categories.find(
      (c) => c.type === 'expense' && c.parent_id === null && norm(c.name) === 'financing costs',
    );
    if (!parent) return false;
    const hasInt = categories.some((c) => c.parent_id === parent.id && norm(c.name) === 'loan interest');
    const hasIns = categories.some((c) => c.parent_id === parent.id && norm(c.name) === 'debt insurance');
    return hasInt && hasIns;
  }, [categories]);

  const progresses = useMemo(
    () =>
      debtProfiles
        .map((profile) => computeDebtProgress(profile, accounts, transactions, liveBalances))
        .sort((a, b) => {
          const order: Record<DebtStatus, number> = { active: 0, planned: 1, settled: 2 };
          if (order[a.profile.status] !== order[b.profile.status]) {
            return order[a.profile.status] - order[b.profile.status];
          }
          return a.profile.name.localeCompare(b.profile.name);
        }),
    [debtProfiles, accounts, transactions, liveBalances],
  );

  const filteredProgresses = useMemo(
    () => (filter === 'all' ? progresses : progresses.filter((p) => p.profile.status === filter)),
    [progresses, filter],
  );

  const simpleDebtAccounts = useMemo(() => {
    const linkedAccountIds = new Set(debtProfiles.map((p) => p.account_id));
    return accounts
      .filter((a) => a.type === 'debt' && !a.is_archived && !linkedAccountIds.has(a.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [accounts, debtProfiles]);

  const summary = useMemo(() => {
    let remainingTotal = 0;
    let plannedDisbTotal = 0;
    let ytdPrincipal = 0;
    let ytdCost = 0;

    for (const p of progresses) {
      const unit = (p.account?.currency_unit ?? baseCurrency).toUpperCase();
      if (p.profile.status === 'active') {
        const conv = convertToBaseCurrency(p.remainingPrincipal, unit, baseCurrency, exchangeRates);
        if (conv.converted !== null) remainingTotal += conv.converted;
      } else if (p.profile.status === 'planned') {
        const conv = convertToBaseCurrency(p.originalPrincipal, unit, baseCurrency, exchangeRates);
        if (conv.converted !== null) plannedDisbTotal += conv.converted;
      }
    }

    for (const tx of transactions) {
      if (!tx.debt_component) continue;
      const ym = getTransactionYearMonth(tx);
      if (ym.year !== currentYM.year) continue;
      const baseVal = getTransactionBaseAmount(tx);
      if (tx.debt_component === 'principal') ytdPrincipal += baseVal;
      if (tx.debt_component === 'interest' || tx.debt_component === 'insurance') ytdCost += baseVal;
    }

    return { remainingTotal, plannedDisbTotal, ytdPrincipal, ytdCost };
  }, [progresses, transactions, baseCurrency, exchangeRates, currentYM.year]);

  function openDisburseModal(progress: DebtProgress) {
    setDisburseError(null);
    setDisburseTarget(progress);
    setDisburseDestId(
      assetAccounts.find((a) => a.id === progress.profile.disbursement_account_id)?.id ??
        assetAccounts[0]?.id ??
        '',
    );
    setDisburseDate(getTodayDateInputValue());
    setDisburseAmount(progress.originalPrincipal.toFixed(2));
    setDisburseToAmount('');
    setDisburseFx('');
  }

  async function handleConfirmDisbursement(e: FormEvent) {
    e.preventDefault();
    if (!user || !disburseTarget || !disburseTarget.account) return;
    const dest = assetAccounts.find((a) => a.id === disburseDestId);
    if (!dest) {
      setDisburseError(t('debts.errSelectDest'));
      return;
    }
    setBusy(true);
    setDisburseError(null);
    try {
      const built = buildDisbursementTransaction({
        userId: user.id,
        profile: disburseTarget.profile,
        debtAccount: disburseTarget.account,
        destinationAccount: dest,
        amount: disburseAmount,
        toAmount: isDualUnitTransfer(disburseTarget.account, dest) ? disburseToAmount : undefined,
        date: disburseDate,
        manualFrozenRate: disburseFx || undefined,
        baseCurrency,
        exchangeRates,
      });
      if (built.error || !built.transaction || !built.updatedProfile) {
        setDisburseError(built.error ?? t('debts.errBuildDisb'));
        return;
      }

      await saveLocalRecordsMultiTable(
        [
          { table: 'transactions', record: built.transaction },
          { table: 'debtProfiles', record: built.updatedProfile },
        ],
        db,
      );
      setNotice({
        kind: 'info',
        text: t('debts.noticeDisbursed', {
          amount: formatAmount(Number(disburseAmount), 2, disburseTarget.account.currency_unit),
          dest: dest.name,
          name: disburseTarget.profile.name,
        }),
      });
      setDisburseTarget(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncAllToPlan() {
    if (!user) return;
    setBusy(true);
    try {
      const res = buildAnnualPlanSyncBatchForDebts({
        userId: user.id,
        debtProfiles,
        accounts,
        transactions,
        existingPlans: annualPlans,
        baseCurrency,
        exchangeRates,
        overwriteOverrides,
      });
      if (res.records.length > 0) {
        await saveLocalRecordsBatch('annualPlans', res.records, db);
      }
      const parts = [
        t(res.records.length === 1 ? 'debts.noticeSyncedOne' : 'debts.noticeSyncedMany', {
          count: res.records.length,
        }),
      ];
      if (res.skippedOverrides > 0) {
        parts.push(t('debts.noticeSkippedOverrides', { count: res.skippedOverrides }));
      }
      if (res.missingRateUnits.length > 0) {
        parts.push(t('debts.noticeMissingFx', { units: res.missingRateUnits.join(', ') }));
      }
      setNotice({
        kind: res.missingRateUnits.length > 0 ? 'warning' : 'info',
        text: parts.join(' '),
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateFinancingCategories() {
    if (!user) return;
    setBusy(true);
    try {
      const res = await ensureFinancingCostCategories(user.id, categories, db);
      setNotice({
        kind: 'info',
        text:
          res.created.length > 0
            ? t('debts.noticeFinancingCreated')
            : t('debts.noticeFinancingExists'),
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleUndoPaymentGroup(progress: DebtProgress, group: DebtPaymentGroup) {
    const amountStr = formatAmount(group.total, 2, progress.account?.currency_unit);
    const confirmMsg = group.isDisbursement
      ? t('debts.confirmUndoDisbursement', { amount: amountStr, name: progress.profile.name })
      : t('debts.confirmUndoPayment', { amount: amountStr });
    const ok = await confirm({
      title: t('confirm.undoDebtPaymentTitle'),
      message: confirmMsg,
      confirmLabel: t('common.undo'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
    });
    if (!ok) return;

    const txIds = group.transactions.map((tx) => tx.id);
    const extraWrites = [];
    const now = new Date().toISOString();

    if (group.isDisbursement) {
      extraWrites.push({
        table: 'debtProfiles' as const,
        record: { ...progress.profile, status: 'planned' as const, updated_at: now },
      });
    } else if (progress.profile.status === 'settled' && group.principal > 0) {
      extraWrites.push({
        table: 'debtProfiles' as const,
        record: { ...progress.profile, status: 'active' as const, settled_at: null, updated_at: now },
      });
      if (progress.account?.is_archived) {
        extraWrites.push({
          table: 'accounts' as const,
          record: { ...progress.account, is_archived: false, updated_at: now },
        });
      }
    }

    await softDeleteTransactionsByIdsAtomically(txIds, extraWrites, db);
    setNotice({ kind: 'info', text: t('debts.noticeReverted') });
  }

  const deleteTargetTxCount = useMemo(() => {
    if (!deleteTarget) return 0;
    return transactions.filter(
      (tx) => tx.deleted_at === null && tx.debt_profile_id === deleteTarget.profile.id,
    ).length;
  }, [deleteTarget, transactions]);

  async function handleConfirmDebtDelete(mode: 'delete_all' | 'archive') {
    if (!user || !deleteTarget) return;
    setBusy(true);
    try {
      const result = buildDebtDeletionWrites({
        userId: user.id,
        profile: deleteTarget.profile,
        mode,
        accounts,
        categories,
        debtProfiles,
        annualPlans,
        transactions,
        baseCurrency,
        exchangeRates,
        currentYearMonth: currentYM,
      });
      await saveLocalRecordsMultiTable(result.writes, db);

      if (mode === 'archive') {
        setNotice({
          kind: 'info',
          text: t('debts.noticeArchived', {
            name: deleteTarget.profile.name,
            count: result.clearedPlanCount,
          }),
        });
      } else {
        const extras: string[] = [];
        if (result.deletedAccount) extras.push(t('debts.extraAccount'));
        if (result.deletedCategory) extras.push(t('debts.extraSubcategory'));
        if (result.deletedTransactionCount > 0) {
          extras.push(t('debts.extraTxs', { count: result.deletedTransactionCount }));
        }
        if (result.clearedPlanCount > 0) {
          extras.push(t('debts.extraPlanEntries', { count: result.clearedPlanCount }));
        }
        setNotice({
          kind: 'info',
          text:
            extras.length > 0
              ? t('debts.noticeDeletedWithExtras', {
                  name: deleteTarget.profile.name,
                  extras: extras.join(', '),
                })
              : t('debts.noticeDeleted', { name: deleteTarget.profile.name }),
        });
      }
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  }

  const disburseDest = assetAccounts.find((a) => a.id === disburseDestId) ?? null;
  const disburseDual = isDualUnitTransfer(disburseTarget?.account, disburseDest);
  const disburseMissingFx =
    disburseTarget?.account &&
    disburseTarget.account.currency_unit.toUpperCase() !== baseCurrency.toUpperCase() &&
    resolveExchangeRate(disburseTarget.account.currency_unit, baseCurrency, exchangeRates).rate === null;

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold text-slate-100">{t('debts.title')}</h2>
            <p className="mt-1 text-sm text-slate-400">{t('debts.subtitle')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSyncAllToPlan()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-60 sm:flex-none"
            >
              <RefreshCw className="h-3.5 w-3.5 shrink-0" />
              <span>{t('debts.syncToPlan')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingProfile(null);
                setFormOpen(true);
              }}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 sm:flex-none"
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span>{t('debts.newLoan')}</span>
            </button>
          </div>
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
          <div className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/60 p-3 sm:p-4">
            <p className="text-[11px] leading-snug text-slate-400 sm:text-xs">{t('debts.kpiRemaining')}</p>
            <p className="mt-1 truncate font-mono text-base font-semibold text-rose-300 sm:text-lg">
              {formatAmount(summary.remainingTotal, 2, baseCurrency)}
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/60 p-3 sm:p-4">
            <p className="text-[11px] leading-snug text-slate-400 sm:text-xs">{t('debts.kpiPlannedDisb')}</p>
            <p className="mt-1 truncate font-mono text-base font-semibold text-sky-300 sm:text-lg">
              {formatAmount(summary.plannedDisbTotal, 2, baseCurrency)}
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/60 p-3 sm:p-4">
            <p className="text-[11px] leading-snug text-slate-400 sm:text-xs">
              {t('debts.kpiPrincipalPaid', { year: currentYM.year })}
            </p>
            <p className="mt-1 truncate font-mono text-base font-semibold text-emerald-300 sm:text-lg">
              {formatAmount(summary.ytdPrincipal, 2, baseCurrency)}
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/60 p-3 sm:p-4">
            <p className="text-[11px] leading-snug text-slate-400 sm:text-xs">
              {t('debts.kpiInterestIns', { year: currentYM.year })}
            </p>
            <p className="mt-1 truncate font-mono text-base font-semibold text-amber-300 sm:text-lg">
              {formatAmount(summary.ytdCost, 2, baseCurrency)}
            </p>
          </div>
        </div>

        {!hasFinancingCategories && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-amber-300" />
              <span>{t('debts.financingBanner')}</span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCreateFinancingCategories()}
              className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1.5 font-semibold text-amber-100 transition hover:bg-amber-500/30 disabled:opacity-60"
            >
              {t('debts.createCategories')}
            </button>
          </div>
        )}

        {notice && (
          <div
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              notice.kind === 'warning'
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label={t('common.dismissNotice')}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Filter & Sync options */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {(['all', 'planned', 'active', 'settled'] as FilterTab[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  filter === tab
                    ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                    : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-100'
                }`}
              >
                {tab === 'all' ? t('debts.filterAll') : statusLabel(tab)}
              </button>
            ))}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
            <input
              type="checkbox"
              checked={overwriteOverrides}
              onChange={(e) => setOverwriteOverrides(e.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-emerald-500"
            />
            {t('debts.overwriteOverrides')}
          </label>
        </div>

        {/* Debt Profile Cards */}
        {filteredProgresses.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 px-6 py-12 text-center">
            <Landmark className="mx-auto h-8 w-8 text-slate-600" />
            <h3 className="mt-3 text-sm font-semibold text-slate-200">{t('debts.emptyTitle')}</h3>
            <p className="mt-1 text-xs text-slate-400">{t('debts.emptySubtitle')}</p>
            <button
              type="button"
              onClick={() => {
                setEditingProfile(null);
                setFormOpen(true);
              }}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              <Plus className="h-4 w-4" />
              {t('debts.newLoan')}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredProgresses.map((p) => {
              const { profile, account } = p;
              const unit = account?.currency_unit ?? baseCurrency;
              const isExpanded = expandedId === profile.id;
              return (
                <article
                  key={profile.id}
                  className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60"
                >
                  <div className="flex flex-col gap-3 p-4 md:flex-row md:items-start md:justify-between md:gap-4">
                    <div className="w-full min-w-0 space-y-2 md:flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-100">{profile.name}</h3>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${STATUS_BADGE[profile.status]}`}>
                          {statusLabel(profile.status)}
                        </span>
                        <span className="rounded-full border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-300">
                          {getDebtScheduleLabel(profile.schedule_type, profile.annual_interest_rate)}
                        </span>
                        {Number(profile.annual_interest_rate) > 0 && (
                          <span className="font-mono text-[10px] text-amber-300">
                            {t('debts.aprBadge', {
                              rate: Number(profile.annual_interest_rate).toFixed(2),
                            })}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-col gap-1 font-mono text-xs text-slate-300 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-5">
                        <span>
                          {t('debts.owed')}{' '}
                          <strong className={profile.status === 'settled' ? 'text-emerald-300' : 'text-slate-100'}>
                            {formatAmount(p.remainingPrincipal, 2, unit)}
                          </strong>{' '}
                          <span className="text-slate-500">/ {formatAmount(p.originalPrincipal, 2)}</span>
                        </span>
                        {profile.status === 'planned' ? (
                          <span className="inline-flex items-center gap-1 font-sans text-[11px] text-sky-300">
                            <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              {t('debts.expectedDisb', { date: profile.disbursement_date.slice(0, 10) })}
                            </span>
                          </span>
                        ) : p.nextInstallment && profile.status === 'active' ? (
                          <span className="inline-flex flex-wrap items-center gap-1 font-sans text-[11px] text-amber-200">
                            <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                            <span>{t('debts.nextDue', { date: p.nextInstallment.date })}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">
                              {formatAmount(p.nextInstallment.total, 2, unit)}
                            </span>
                          </span>
                        ) : null}
                      </div>

                      <div className="w-full max-w-md space-y-1">
                        <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              profile.status === 'settled' ? 'bg-emerald-400' : 'bg-amber-400'
                            }`}
                            style={{ width: `${p.progressPercent}%` }}
                          />
                        </div>
                        <p className="text-[11px] leading-relaxed text-slate-400 sm:text-[10px] sm:text-slate-500">
                          {t('debts.progressPaid', {
                            pct: Math.round(p.progressPercent),
                            amount: formatAmount(p.principalPaid, 2, unit),
                          })}
                          {(p.interestPaid > 0 || p.insurancePaid > 0) && (
                            <>
                              {t('debts.progressIntIns', {
                                amount: formatAmount(p.interestPaid + p.insurancePaid, 2, unit),
                              })}
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-800/70 pt-3 md:shrink-0 md:border-t-0 md:pt-0">
                      {profile.status === 'planned' && (
                        <button
                          type="button"
                          onClick={() => openDisburseModal(p)}
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                        >
                          <ArrowDownLeft className="h-3.5 w-3.5" />
                          {t('debts.confirmDisbursement')}
                        </button>
                      )}
                      {profile.status === 'active' && (
                        <>
                          <button
                            type="button"
                            onClick={() => setPaymentModal({ mode: 'payment', progress: p })}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 sm:px-3"
                          >
                            <CreditCard className="h-3.5 w-3.5" />
                            {t('debts.pay')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPaymentModal({ mode: 'settle', progress: p })}
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20 sm:px-2.5"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {t('debts.settle')}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : profile.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800 sm:px-2.5"
                      >
                        {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        {t('debts.details')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingProfile(profile);
                          setFormOpen(true);
                        }}
                        aria-label={t('common.editItem', { name: profile.name })}
                        className="ml-auto inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-950 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 md:ml-0"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(p)}
                        aria-label={t('common.deleteItem', { name: profile.name })}
                        className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-950 p-1.5 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="grid gap-5 border-t border-slate-800 bg-slate-950/50 p-4 lg:grid-cols-2">
                      {/* Remaining Schedule */}
                      <div className="min-w-0 space-y-2">
                        <h4 id={`sched-cap-${profile.id}`} className="text-xs font-semibold text-slate-200">
                          {t('debts.remainingSchedule', { count: p.remainingSchedule.length })}
                        </h4>
                        {p.remainingSchedule.length === 0 ? (
                          <p className="text-xs text-slate-500">{t('debts.noRemainingSchedule')}</p>
                        ) : (
                          <div
                            tabIndex={0}
                            role="region"
                            aria-labelledby={`sched-cap-${profile.id}`}
                            className="debt-schedule-container max-h-72 overflow-auto rounded-xl border border-slate-800 bg-slate-950"
                          >
                            <table className="debt-schedule-table w-full border-separate border-spacing-0 text-left font-mono text-[11px]">
                              <thead className="sticky top-0 bg-slate-900 text-slate-400">
                                <tr>
                                  <th className="px-2 py-1.5">#</th>
                                  <th className="px-2 py-1.5">{t('common.date')}</th>
                                  <th className="px-2 py-1.5 text-right">{t('common.principal')}</th>
                                  <th className="px-2 py-1.5 text-right">{t('debts.colIntShort')}</th>
                                  <th className="px-2 py-1.5 text-right">{t('debts.colInsShort')}</th>
                                  <th className="px-2 py-1.5 text-right">{t('common.total')}</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-800/70 text-slate-300">
                                {p.remainingSchedule.map((row) => (
                                  <tr key={row.index}>
                                    <td data-col="index" data-label="#" className="px-2 py-1.5 text-slate-400 sm:text-slate-500">
                                      {row.index}
                                    </td>
                                    <td data-col="date" data-label={t('common.date')} className="px-2 py-1.5 whitespace-nowrap">
                                      {row.date}
                                    </td>
                                    <td data-col="principal" data-label={t('common.principal')} className="px-2 py-1.5 text-right">
                                      {formatAmount(row.principal, 2)}
                                    </td>
                                    <td data-col="interest" data-label={t('common.interest')} className="px-2 py-1.5 text-right text-rose-300/90">
                                      {formatAmount(row.interest, 2)}
                                    </td>
                                    <td data-col="insurance" data-label={t('common.insurance')} className="px-2 py-1.5 text-right text-amber-300/90">
                                      {formatAmount(row.insurance, 2)}
                                    </td>
                                    <td data-col="total" data-label={t('common.total')} className="px-2 py-1.5 text-right font-semibold text-slate-100">
                                      {formatAmount(row.total, 2)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>

                      {/* Grouped Payment History */}
                      <div className="min-w-0 space-y-2">
                        <h4 className="text-xs font-semibold text-slate-200">
                          {t('debts.historyTitle', { count: p.paymentHistory.length })}
                        </h4>
                        {p.paymentHistory.length === 0 ? (
                          <p className="text-xs text-slate-500">{t('debts.noHistory')}</p>
                        ) : (
                          <ul className="max-h-72 space-y-2 overflow-auto">
                            {p.paymentHistory.map((group) => (
                              <li
                                key={group.groupId}
                                className="flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs sm:flex-row sm:items-start sm:justify-between sm:gap-3"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-[11px] text-slate-400">{group.date}</span>
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                        group.isDisbursement
                                          ? 'bg-sky-500/15 text-sky-300'
                                          : 'bg-emerald-500/15 text-emerald-300'
                                      }`}
                                    >
                                      {group.isDisbursement
                                        ? t('debts.disbursementBadge')
                                        : t('debts.paymentBadge')}
                                    </span>
                                  </div>
                                  <p className="text-[11px] leading-relaxed text-slate-300">
                                    {t('common.principal')} {formatAmount(group.principal, 2, unit)}
                                    {!group.isDisbursement && group.interest > 0 && (
                                      <> · {t('common.interest')} {formatAmount(group.interest, 2, unit)}</>
                                    )}
                                    {!group.isDisbursement && group.insurance > 0 && (
                                      <> · {t('common.insurance')} {formatAmount(group.insurance, 2, unit)}</>
                                    )}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void handleUndoPaymentGroup(p, group)}
                                  className="inline-flex shrink-0 items-center justify-center gap-1 self-start rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 sm:px-2 sm:py-1"
                                >
                                  <Undo2 className="h-3 w-3" />
                                  {t('common.undo')}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {/* Simple Debt Accounts (e.g. Credit Cards) */}
        {simpleDebtAccounts.length > 0 && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/40 p-4">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-200">{t('debts.simpleDebtTitle')}</h3>
                <p className="text-xs text-slate-400">{t('debts.simpleDebtSubtitle')}</p>
              </div>
              <Link to="/accounts" className="shrink-0 text-xs font-medium text-emerald-300 hover:text-emerald-200">
                {t('debts.manageInAccounts')}
              </Link>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {simpleDebtAccounts.map((acc) => {
                const bal = liveBalances.get(acc.id) ?? Number(acc.initial_balance);
                return (
                  <div
                    key={acc.id}
                    className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2.5 text-xs"
                  >
                    <span className="truncate font-medium text-slate-200">{acc.name}</span>
                    <span className="shrink-0 font-mono text-rose-300">
                      {formatAmount(bal, acc.precision, acc.currency_unit)}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {/* Create / Edit Debt Modal */}
      <DebtFormModal
        isOpen={formOpen}
        editingProfile={editingProfile}
        accounts={accounts}
        categories={categories}
        debtProfiles={debtProfiles}
        annualPlans={annualPlans}
        transactions={transactions}
        exchangeRates={exchangeRates}
        onClose={() => setFormOpen(false)}
        onSaved={(text) => setNotice({ kind: 'info', text })}
      />

      {/* Unified Payment / Settle Modal */}
      <DebtPaymentModal
        isOpen={Boolean(paymentModal)}
        mode={paymentModal?.mode ?? 'payment'}
        progress={paymentModal?.progress ?? null}
        accounts={accounts}
        categories={categories}
        debtProfiles={debtProfiles}
        annualPlans={annualPlans}
        transactions={transactions}
        exchangeRates={exchangeRates}
        onClose={() => setPaymentModal(null)}
        onSaved={(text) => setNotice({ kind: 'info', text })}
      />

      {/* Confirm Disbursement Modal */}
      <dialog
        ref={disburseDialogRef}
        aria-labelledby="disburse-modal-title"
        onClose={() => {
          if (disburseDialogRef.current) disburseDialogRef.current.returnValue = '';
          setDisburseTarget(null);
        }}
        className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl backdrop:bg-slate-950/75"
      >
        {disburseTarget && disburseTarget.account && (
          <form onSubmit={(e) => void handleConfirmDisbursement(e)} className="space-y-4 p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h1 id="disburse-modal-title" className="text-sm font-semibold text-slate-100">
                  {t('debts.disburseTitle')}
                </h1>
                <p className="text-[11px] text-slate-400">
                  {t('debts.disburseSubtitle', { name: disburseTarget.profile.name })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDisburseTarget(null)}
                aria-label={t('common.closeModal')}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {disburseError && (
              <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {disburseError}
              </div>
            )}

            <div>
              <label htmlFor="disb-dest" className="mb-1 block text-xs font-medium text-slate-300">
                {t('debts.depositInto')}
              </label>
              <select
                id="disb-dest"
                required
                value={disburseDestId}
                onChange={(e) => setDisburseDestId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              >
                {assetAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency_unit})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="disb-date" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('debts.disbursementDate')}
                </label>
                <input
                  id="disb-date"
                  type="date"
                  required
                  value={disburseDate}
                  onChange={(e) => setDisburseDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="disb-amt" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('debts.amountUnit', { unit: disburseTarget.account.currency_unit })}
                </label>
                <input
                  id="disb-amt"
                  type="text"
                  inputMode="decimal"
                  required
                  autoFocus
                  value={disburseAmount}
                  onChange={(e) => setDisburseAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </div>
            </div>

            {disburseDual && disburseDest && (
              <div>
                <label htmlFor="disb-to-amt" className="mb-1 block text-xs font-medium text-amber-200">
                  {t('common.amountReceived', { unit: disburseDest.currency_unit })}
                </label>
                <input
                  id="disb-to-amt"
                  type="text"
                  inputMode="decimal"
                  required
                  value={disburseToAmount}
                  onChange={(e) => setDisburseToAmount(e.target.value)}
                  className="w-full rounded-lg border border-amber-500/40 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </div>
            )}

            {disburseMissingFx && (
              <div>
                <label htmlFor="disb-fx" className="mb-1 block text-xs font-medium text-amber-200">
                  {t('common.fxRatePair', {
                    from: disburseTarget.account.currency_unit,
                    to: baseCurrency,
                  })}
                </label>
                <input
                  id="disb-fx"
                  type="text"
                  inputMode="decimal"
                  required
                  value={disburseFx}
                  onChange={(e) => setDisburseFx(e.target.value)}
                  className="w-full rounded-lg border border-amber-500/40 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDisburseTarget(null)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-300"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60"
              >
                {busy ? t('common.confirming') : t('debts.confirmDisbursement')}
              </button>
            </div>
          </form>
        )}
      </dialog>

      {/* Delete / Archive Debt Modal */}
      <dialog
        ref={deleteDialogRef}
        aria-labelledby="delete-debt-modal-title"
        onClose={() => {
          if (deleteDialogRef.current) deleteDialogRef.current.returnValue = '';
          setDeleteTarget(null);
        }}
        className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl backdrop:bg-slate-950/75"
      >
        {deleteTarget && (
          <div className="space-y-4 p-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h1 id="delete-debt-modal-title" className="text-sm font-semibold text-slate-100">
                  {t('debts.deleteTitle', { name: deleteTarget.profile.name })}
                </h1>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  {deleteTargetTxCount > 0
                    ? t('debts.deleteSubtitleWithTx', { count: deleteTargetTxCount })
                    : t('debts.deleteSubtitleEmpty')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                aria-label={t('common.closeModal')}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <ul className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-300">
              <li>
                • {t('debts.deleteBulletProfile')}{' '}
                <span className="text-slate-100">{deleteTarget.profile.name}</span>
              </li>
              {deleteTarget.account && (
                <li>
                  • {t('debts.deleteBulletAccount')}{' '}
                  <span className="text-slate-100">{deleteTarget.account.name}</span>
                </li>
              )}
              <li>• {t('debts.deleteBulletSubcat')}</li>
              <li>• {t('debts.deleteBulletRecalc')}</li>
              {deleteTargetTxCount > 0 && (
                <li className="text-amber-300">
                  • {t('debts.deleteBulletTxs', { count: deleteTargetTxCount })}
                </li>
              )}
            </ul>

            <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              {deleteTargetTxCount > 0 ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmDebtDelete('archive')}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-60"
                  >
                    {t('debts.archiveKeepHistory')}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmDebtDelete('delete_all')}
                    className="rounded-lg bg-rose-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-rose-400 disabled:opacity-60"
                  >
                    {busy
                      ? t('debts.deleting')
                      : t('debts.deleteAllBtn', { count: deleteTargetTxCount })}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConfirmDebtDelete('delete_all')}
                  className="rounded-lg bg-rose-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-rose-400 disabled:opacity-60"
                >
                  {busy ? t('debts.deleting') : t('debts.deleteLoanBtn')}
                </button>
              )}
            </div>
          </div>
        )}
      </dialog>
    </AppLayout>
  );
}
