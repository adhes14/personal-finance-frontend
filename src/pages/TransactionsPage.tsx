import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  CalendarCheck2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Layers,
  Pencil,
  Plus,
  Repeat,
  Scale,
  Search,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { useConfirm } from '../components/ConfirmDialogContext';
import { MonthlyCloseModal } from '../components/MonthlyCloseModal';
import { useQuickAdd } from '../components/QuickAddContext';
import { db } from '../db/database';
import { softDeleteLocalRecord } from '../db/mutations';
import { getMonthLabelFull } from '../domain/annualPlan';
import { computeMonthlyLiquidCashflow } from '../domain/cashflow';
import { formatAmount, formatRatePreview } from '../domain/decimal';
import {
  buildMonthlyCloseSnapshot,
  detectMonthlyClosingDrift,
  indexMonthlyClosingsForYear,
} from '../domain/monthlyClose';
import {
  compareTransactionsByRecency,
  formatCategoryPath,
  formatTransactionLoggedTooltip,
  formatTransactionTime,
  getCurrentYearMonth,
  getTransactionBaseAmount,
  getTransactionYearMonth,
  groupTransactions,
  type TransactionGroupBy,
} from '../domain/transactions';
import { useI18n } from '../i18n/I18nContext';
import type { Transaction, TransactionType } from '../types/domain';

type TypeFilter = 'all' | TransactionType;

const GROUP_BY_STORAGE_KEY = 'pf_transactions_group_by';
const VALID_GROUP_BY = new Set<TransactionGroupBy>(['day', 'week', 'category', 'account', 'none']);

function readStoredGroupBy(): TransactionGroupBy {
  try {
    const raw = window.localStorage.getItem(GROUP_BY_STORAGE_KEY) as TransactionGroupBy | null;
    if (raw && VALID_GROUP_BY.has(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return 'day';
}

export function TransactionsPage() {
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const baseCurrency = user?.base_currency ?? 'USD';
  const { openCreate, openEdit } = useQuickAdd();

  const initialYM = getCurrentYearMonth();
  const [selectedYM, setSelectedYM] = useState(initialYM);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [accountFilter, setAccountFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [groupBy, setGroupBy] = useState<TransactionGroupBy>(() => readStoredGroupBy());
  // Tracks explicit per-group open/closed overrides for the current month + grouping mode
  const [groupOverrides, setGroupOverrides] = useState<{
    scope: string;
    openByKey: Record<string, boolean>;
  }>({ scope: '', openByKey: {} });
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const accounts = useLiveQuery(
    () => db.accounts.filter((a) => a.deleted_at === null).toArray(),
    [],
    [],
  );
  const categories = useLiveQuery(
    () => db.categories.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );
  const transactions = useLiveQuery(
    () => db.transactions.filter((t) => t.deleted_at === null).toArray(),
    [],
    [],
  );
  const exchangeRates = useLiveQuery(
    () => db.exchangeRates.filter((r) => r.deleted_at === null).toArray(),
    [],
    [],
  );
  const annualPlans = useLiveQuery(
    () => db.annualPlans.filter((p) => p.deleted_at === null).toArray(),
    [],
    [],
  );
  const monthlyClosings = useLiveQuery(
    () => db.monthlyClosings.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );
  const reconciliationCheckpoints = useLiveQuery(
    () => db.reconciliationCheckpoints.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );

  const currentClosing = useMemo(
    () => indexMonthlyClosingsForYear(monthlyClosings, selectedYM.year).get(selectedYM.month) ?? null,
    [monthlyClosings, selectedYM.year, selectedYM.month],
  );
  const isSelectedMonthClosed = currentClosing !== null;

  const closingDrift = useMemo(() => {
    if (!currentClosing) return null;
    const snap = buildMonthlyCloseSnapshot({
      year: selectedYM.year,
      month: selectedYM.month,
      accounts,
      transactions,
      baseCurrency,
      exchangeRates,
      reconciliationCheckpoints,
    });
    return detectMonthlyClosingDrift(currentClosing, snap);
  }, [
    currentClosing,
    selectedYM.year,
    selectedYM.month,
    accounts,
    transactions,
    baseCurrency,
    exchangeRates,
    reconciliationCheckpoints,
  ]);

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const monthTransactions = useMemo(() => {
    return transactions
      .filter((tx) => {
        const ym = getTransactionYearMonth(tx);
        return ym.year === selectedYM.year && ym.month === selectedYM.month;
      })
      .sort(compareTransactionsByRecency);
  }, [transactions, selectedYM]);

  const monthlySummary = useMemo(
    () =>
      computeMonthlyLiquidCashflow(
        selectedYM.year,
        selectedYM.month,
        accounts,
        transactions,
        baseCurrency,
      ),
    [selectedYM.year, selectedYM.month, accounts, transactions, baseCurrency],
  );

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return monthTransactions.filter((tx) => {
      if (typeFilter !== 'all' && tx.type !== typeFilter) return false;
      if (
        accountFilter !== 'all' &&
        tx.account_id !== accountFilter &&
        tx.to_account_id !== accountFilter
      ) {
        return false;
      }
      if (q) {
        const catPath = formatCategoryPath(tx.category_id, categories).toLowerCase();
        const fromName = accountById.get(tx.account_id)?.name.toLowerCase() ?? '';
        const toName = tx.to_account_id
          ? (accountById.get(tx.to_account_id)?.name.toLowerCase() ?? '')
          : '';
        const note = tx.note.toLowerCase();
        if (!note.includes(q) && !catPath.includes(q) && !fromName.includes(q) && !toName.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [monthTransactions, typeFilter, accountFilter, searchQuery, categories, accountById, locale]);

  const transactionGroups = useMemo(
    () => groupTransactions(filteredTransactions, groupBy, { accounts, categories }),
    [filteredTransactions, groupBy, accounts, categories, locale],
  );

  const viewScope = `${selectedYM.year}-${selectedYM.month}:${groupBy}`;
  const activeOverrides = groupOverrides.scope === viewScope ? groupOverrides.openByKey : {};
  const hasSearchQuery = searchQuery.trim().length > 0;
  const shouldAutoCollapseOlder =
    !hasSearchQuery && filteredTransactions.length > 15 && transactionGroups.length > 3;

  function isGroupOpen(groupKey: string, index: number): boolean {
    if (hasSearchQuery) return true;
    if (Object.hasOwn(activeOverrides, groupKey)) {
      return activeOverrides[groupKey];
    }
    if (shouldAutoCollapseOlder) {
      return index < 3;
    }
    return true;
  }

  const allGroupsOpen =
    transactionGroups.length > 0 &&
    transactionGroups.every((group, index) => isGroupOpen(group.key, index));

  function handleGroupToggle(groupKey: string, open: boolean) {
    setGroupOverrides((prev) => {
      const base = prev.scope === viewScope ? prev.openByKey : {};
      if (base[groupKey] === open) return prev;
      return {
        scope: viewScope,
        openByKey: { ...base, [groupKey]: open },
      };
    });
  }

  function handleToggleAllGroups() {
    const nextOpen = !allGroupsOpen;
    const openByKey: Record<string, boolean> = {};
    for (const group of transactionGroups) {
      openByKey[group.key] = nextOpen;
    }
    setGroupOverrides({ scope: viewScope, openByKey });
  }

  function handleGroupByChange(next: TransactionGroupBy) {
    setGroupBy(next);
    try {
      window.localStorage.setItem(GROUP_BY_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }

  function shiftMonth(delta: number) {
    setSelectedYM((prev) => {
      const d = new Date(Date.UTC(prev.year, prev.month - 1 + delta, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
    });
  }

  async function handleDelete(tx: Transaction) {
    const fromAcc = accountById.get(tx.account_id);
    const amountStr = fromAcc
      ? formatAmount(tx.amount, fromAcc.precision, fromAcc.currency_unit)
      : tx.amount;
    const categoryLabel = tx.category_id ? formatCategoryPath(tx.category_id, categories) : '';
    const label = tx.note.trim() || categoryLabel || fromAcc?.name || t('common.noNote');
    const ok = await confirm({
      title: t('confirm.deleteTransactionTitle'),
      message: t('confirm.deleteTransactionMessage', { label, amount: amountStr }),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
    });
    if (!ok) return;
    await softDeleteLocalRecord('transactions', tx.id);
  }

  const defaultNewDate = `${String(selectedYM.year).padStart(4, '0')}-${String(selectedYM.month).padStart(2, '0')}-01`;
  const selectedMonthName = getMonthLabelFull(selectedYM.month, locale);

  return (
    <AppLayout>
      <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-slate-100">{t('transactions.title')}</h2>
              {isSelectedMonthClosed && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    closingDrift?.hasDrift
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                      : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  }`}
                >
                  <CalendarCheck2 className="h-3 w-3" />
                  {closingDrift?.hasDrift
                    ? t('transactions.closedDriftBadge')
                    : t('transactions.closedBadge')}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-400">{t('transactions.subtitle')}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-xl border border-slate-800 bg-slate-900/80 p-1">
              <button
                type="button"
                onClick={() => shiftMonth(-1)}
                aria-label={t('common.previousMonth')}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-[130px] px-2 text-center text-xs font-semibold text-slate-100">
                {selectedMonthName} {selectedYM.year}
              </span>
              <button
                type="button"
                onClick={() => shiftMonth(1)}
                aria-label={t('common.nextMonth')}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <Link
              to="/recurring"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300"
            >
              <Repeat className="h-3.5 w-3.5" />
              {t('transactions.recurringBatch')}
            </Link>

            <button
              type="button"
              onClick={() => setCloseModalOpen(true)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                closingDrift?.hasDrift
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                  : isSelectedMonthClosed
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300'
              }`}
            >
              <CalendarCheck2 className="h-3.5 w-3.5" />
              {isSelectedMonthClosed ? t('transactions.closingDetails') : t('transactions.closeMonth')}
            </button>

            <button
              type="button"
              onClick={() =>
                openCreate({
                  defaultType: 'expense',
                  defaultDate:
                    selectedYM.year === initialYM.year && selectedYM.month === initialYM.month
                      ? undefined
                      : defaultNewDate,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('transactions.addTransaction')}
            </button>
          </div>
        </div>

        {notice && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label={t('common.dismissNotice')}
              className="opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Monthly Summary Cards */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">{t('transactions.monthIncome')}</p>
            <p className="mt-1 font-mono text-lg font-semibold text-emerald-300">
              {formatAmount(monthlySummary.income, 2, baseCurrency)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">{t('transactions.monthExpenses')}</p>
            <p className="mt-1 font-mono text-lg font-semibold text-rose-300">
              {formatAmount(monthlySummary.expenses, 2, baseCurrency)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">{t('transactions.capitalFlow')}</p>
            <p
              className={`mt-1 font-mono text-lg font-semibold ${
                monthlySummary.capitalNet >= 0 ? 'text-sky-300' : 'text-amber-300'
              }`}
            >
              {monthlySummary.capitalNet > 0 ? '+' : ''}
              {formatAmount(monthlySummary.capitalNet, 2, baseCurrency)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">{t('transactions.netCashflow')}</p>
            <p
              className={`mt-1 font-mono text-lg font-semibold ${
                monthlySummary.netCashflow >= 0 ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {monthlySummary.netCashflow > 0 ? '+' : ''}
              {formatAmount(monthlySummary.netCashflow, 2, baseCurrency)}
            </p>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('transactions.searchPlaceholder')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pr-3 pl-8 text-xs text-slate-100 outline-none focus:border-emerald-500"
            />
          </div>

          <select
            aria-label={t('transactions.filterTypeAria')}
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-emerald-500"
          >
            <option value="all">{t('common.allTypes')}</option>
            <option value="expense">{t('txType.expense')}</option>
            <option value="income">{t('txType.income')}</option>
            <option value="transfer">{t('txType.transfer')}</option>
            <option value="adjustment">{t('txType.adjustment')}</option>
            <option value="valuation">{t('txType.valuation')}</option>
          </select>

          <select
            aria-label={t('transactions.filterAccountAria')}
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-emerald-500"
          >
            <option value="all">{t('common.allAccounts')}</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name}
              </option>
            ))}
          </select>

          <div className="relative inline-flex items-center">
            <Layers className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500" />
            <select
              aria-label={t('transactions.groupByAria')}
              value={groupBy}
              onChange={(e) => handleGroupByChange(e.target.value as TransactionGroupBy)}
              className="rounded-lg border border-slate-700 bg-slate-950 py-1.5 pr-2.5 pl-8 text-xs text-slate-200 outline-none focus:border-emerald-500"
            >
              <option value="day">{t('transactions.groupDay')}</option>
              <option value="week">{t('transactions.groupWeek')}</option>
              <option value="category">{t('transactions.groupCategory')}</option>
              <option value="account">{t('transactions.groupAccount')}</option>
              <option value="none">{t('transactions.groupNone')}</option>
            </select>
          </div>
        </div>

        {/* Ledger */}
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/40">
          {filteredTransactions.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-300">
                {t('transactions.emptyTitle', { month: selectedMonthName, year: selectedYM.year })}
              </p>
              <p className="mt-1 text-xs text-slate-500">{t('transactions.emptySubtitle')}</p>
            </div>
          ) : (() => {
            const renderTransactionRow = (tx: Transaction) => {
              const fromAcc = accountById.get(tx.account_id);
              const toAcc = tx.to_account_id ? accountById.get(tx.to_account_id) : undefined;
              const isTransfer = tx.type === 'transfer';
              const isIncome = tx.type === 'income';
              const isAdjustment = tx.type === 'adjustment';
              const isValuation = tx.type === 'valuation';
              const numericAmount = Number(tx.amount);
              const showBaseEquivalent =
                fromAcc &&
                fromAcc.currency_unit.trim().toUpperCase() !== baseCurrency.trim().toUpperCase();
              const baseAmount = getTransactionBaseAmount(tx);
              const dateLabel = tx.transaction_date.slice(0, 10);
              const timeLabel = formatTransactionTime(tx);
              const loggedTooltip = formatTransactionLoggedTooltip(tx);
              const timestampText =
                groupBy === 'day'
                  ? (timeLabel ?? dateLabel)
                  : timeLabel
                    ? `${dateLabel} ${timeLabel}`
                    : dateLabel;

              return (
                <li
                  key={tx.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition hover:bg-slate-900/80"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        isIncome
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : isTransfer
                            ? 'bg-sky-500/15 text-sky-400'
                            : isAdjustment
                              ? 'bg-amber-500/15 text-amber-400'
                              : isValuation
                                ? 'bg-indigo-500/15 text-indigo-400'
                                : 'bg-rose-500/15 text-rose-400'
                      }`}
                    >
                      {isIncome ? (
                        <ArrowDownLeft className="h-4 w-4" />
                      ) : isTransfer ? (
                        <ArrowLeftRight className="h-4 w-4" />
                      ) : isAdjustment ? (
                        <Scale className="h-4 w-4" />
                      ) : isValuation ? (
                        <TrendingUp className="h-4 w-4" />
                      ) : (
                        <ArrowUpRight className="h-4 w-4" />
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-slate-100">
                          {isAdjustment
                            ? t('transactions.reconciliationAdjustment')
                            : isValuation
                              ? t('transactions.valuationGainLoss')
                              : isTransfer
                                ? tx.category_id
                                  ? formatCategoryPath(tx.category_id, categories)
                                  : t('transactions.neutralTransfer')
                                : formatCategoryPath(tx.category_id, categories)}
                        </span>
                        {(isAdjustment || isValuation) && (
                          <span
                            className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                              isValuation
                                ? 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300'
                                : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                            }`}
                          >
                            {isValuation ? t('txType.valuation') : t('txType.adjustment')}
                          </span>
                        )}
                        {tx.recurring_template_id && (
                          <span
                            title={t('transactions.recurringTitle')}
                            className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-medium text-violet-300"
                          >
                            <Repeat className="h-2.5 w-2.5" />
                            {t('transactions.recurringBadge')}
                          </span>
                        )}
                        {isTransfer && tx.implicit_rate && fromAcc && toAcc && (
                          <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                            1 {toAcc.currency_unit.toUpperCase()} ={' '}
                            {formatRatePreview(Number(tx.implicit_rate))}{' '}
                            {fromAcc.currency_unit.toUpperCase()}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
                        <span
                          title={loggedTooltip}
                          className="font-mono text-[11px] tabular-nums text-slate-500"
                        >
                          {timestampText}
                        </span>
                        <span>
                          {fromAcc?.name ?? t('common.deletedAccount')}
                          {isTransfer && toAcc ? ` → ${toAcc.name}` : ''}
                        </span>
                        {tx.debt_component && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium capitalize text-amber-300">
                            {t('transactions.debtComponent', { component: tx.debt_component })}
                          </span>
                        )}
                        {tx.note && <span className="text-slate-500">· {tx.note}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <p
                        className={`font-mono text-sm font-semibold ${
                          isIncome
                            ? 'text-emerald-300'
                            : isTransfer
                              ? 'text-sky-300'
                              : isAdjustment
                                ? numericAmount >= 0
                                  ? 'text-emerald-300'
                                  : 'text-amber-300'
                                : isValuation
                                  ? numericAmount >= 0
                                    ? 'text-emerald-300'
                                    : 'text-indigo-300'
                                  : 'text-rose-300'
                        }`}
                      >
                        {isIncome
                          ? '+'
                          : isTransfer
                            ? ''
                            : isAdjustment || isValuation
                              ? numericAmount > 0
                                ? '+'
                                : ''
                              : '-'}
                        {formatAmount(
                          tx.amount,
                          fromAcc?.precision ?? 2,
                          fromAcc?.currency_unit,
                        )}
                      </p>
                      {isTransfer &&
                        tx.to_amount !== null &&
                        toAcc &&
                        fromAcc &&
                        toAcc.currency_unit.toUpperCase() !==
                          fromAcc.currency_unit.toUpperCase() && (
                          <p className="font-mono text-[11px] text-emerald-300">
                            +{formatAmount(tx.to_amount, toAcc.precision, toAcc.currency_unit)}
                          </p>
                        )}
                      {showBaseEquivalent && (
                        <p className="font-mono text-[11px] text-slate-500">
                          ≈ {formatAmount(baseAmount, 2, baseCurrency)} {t('transactions.frozenSuffix')}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      {(tx.type === 'income' || tx.type === 'expense' || tx.type === 'transfer') && (
                        <button
                          type="button"
                          onClick={() => openEdit(tx)}
                          aria-label={t('transactions.editAria')}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDelete(tx)}
                        aria-label={t('transactions.deleteAria')}
                        className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </li>
              );
            };

            const txCountLabel = t(
              filteredTransactions.length === 1 ? 'transactions.countOne' : 'transactions.countMany',
              { count: filteredTransactions.length },
            );

            if (groupBy === 'none') {
              return (
                <>
                  <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-950/40 px-4 py-2 text-[11px] text-slate-400">
                    <span>
                      {txCountLabel} · {t('transactions.mostRecentFirst')}
                    </span>
                  </div>
                  <ul className="divide-y divide-slate-800/70">
                    {filteredTransactions.map(renderTransactionRow)}
                  </ul>
                </>
              );
            }

            const groupCountLabel = t(
              transactionGroups.length === 1 ? 'transactions.groupOne' : 'transactions.groupMany',
              { count: transactionGroups.length },
            );

            return (
              <section aria-label={t('transactions.groupedAria')}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/40 px-4 py-2 text-[11px] text-slate-400">
                  <span>
                    {t('transactions.groupedSummary', {
                      txLabel: txCountLabel,
                      groupLabel: groupCountLabel,
                    })}
                  </span>
                  {transactionGroups.length > 1 && (
                    <button
                      type="button"
                      onClick={handleToggleAllGroups}
                      aria-expanded={allGroupsOpen}
                      className="rounded-md px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
                    >
                      {allGroupsOpen ? t('transactions.collapseAll') : t('transactions.expandAll')}
                    </button>
                  )}
                </div>

                <div className="divide-y divide-slate-800">
                  {transactionGroups.map((group, index) => {
                    const open = isGroupOpen(group.key, index);
                    const hasIncome = group.income > 0;
                    const hasExpenses = group.expenses > 0;
                    const hasOnlyTransfers = !hasIncome && !hasExpenses && group.transfers > 0;

                    return (
                      <details
                        key={group.key}
                        open={open}
                        onToggle={(e) => handleGroupToggle(group.key, e.currentTarget.open)}
                        className="tx-group"
                      >
                        <summary className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 bg-slate-950/60 px-4 py-2.5 transition hover:bg-slate-900/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-emerald-500">
                          <span className="flex min-w-0 items-center gap-2">
                            <ChevronDown
                              aria-hidden="true"
                              className="tx-group-chevron h-3.5 w-3.5 shrink-0 text-slate-400"
                            />
                            <span className="truncate text-xs font-semibold text-slate-200">
                              {group.label}
                            </span>
                            {group.sublabel && (
                              <span className="hidden font-mono text-[11px] text-slate-500 sm:inline">
                                {group.sublabel}
                              </span>
                            )}
                            <span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-slate-400">
                              {group.items.length}
                            </span>
                          </span>

                          <span className="flex flex-wrap items-center gap-2 font-mono text-[11px] font-medium tabular-nums">
                            {hasIncome && (
                              <span className="text-emerald-300">
                                +{formatAmount(group.income, 2, baseCurrency)}
                              </span>
                            )}
                            {hasExpenses && (
                              <span className="text-rose-300">
                                -{formatAmount(group.expenses, 2, baseCurrency)}
                              </span>
                            )}
                            {hasOnlyTransfers && (
                              <span className="text-sky-300">
                                {t('transactions.transferSummary', {
                                  amount: formatAmount(group.transfers, 2, baseCurrency),
                                })}
                              </span>
                            )}
                          </span>
                        </summary>

                        <ul className="divide-y divide-slate-800/70 border-t border-slate-800/70">
                          {group.items.map(renderTransactionRow)}
                        </ul>
                      </details>
                    );
                  })}
                </div>
              </section>
            );
          })()}
        </div>
      </div>
      <MonthlyCloseModal
        isOpen={closeModalOpen}
        year={selectedYM.year}
        month={selectedYM.month}
        accounts={accounts}
        categories={categories}
        annualPlans={annualPlans}
        transactions={transactions}
        exchangeRates={exchangeRates}
        monthlyClosings={monthlyClosings}
        reconciliationCheckpoints={reconciliationCheckpoints}
        onClose={() => setCloseModalOpen(false)}
        onSaved={(msg) => setNotice(msg)}
      />
    </AppLayout>
  );
}
