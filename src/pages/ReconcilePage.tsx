import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Plus,
  RotateCcw,
  Scale,
  Trash2,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { getErrorMessage } from '../api/errors';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { useConfirm } from '../components/ConfirmDialogContext';
import { useQuickAdd } from '../components/QuickAddContext';
import { db } from '../db/database';
import {
  saveLocalRecordsMultiTable,
  softDeleteReconciliationAtomically,
  type MultiTableWrite,
} from '../db/mutations';
import { getMonthLabelFull } from '../domain/annualPlan';
import { computeGlobalReconciliationBridge, isLiquidAccountType } from '../domain/cashflow';
import { getAccountTypeLabel } from '../domain/currencies';
import {
  convertToBaseCurrency,
  formatAmount,
  normalizeDecimalString,
  resolveExchangeRate,
} from '../domain/decimal';
import {
  buildBatchMatchedCheckpoints,
  buildReconciliationRecords,
  calculateReconciliationDifference,
  getAutoAdjustmentLabel,
  getAutoAdjustmentType,
  getLatestCheckpointByAccount,
  getReconciliationHealth,
  type ReconciliationHealthStatus,
} from '../domain/reconciliation';
import { computeAccountBalances, getCurrentYearMonth } from '../domain/transactions';
import { useI18n } from '../i18n/I18nContext';
import type { Account, ReconciliationCheckpoint } from '../types/domain';

export function HealthBadge({ status, label }: { status: ReconciliationHealthStatus; label: string }) {
  const styles: Record<ReconciliationHealthStatus, string> = {
    fresh: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    due: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
    overdue: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
    never: 'border-slate-700 bg-slate-800/70 text-slate-400',
  };

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${styles[status]}`}
    >
      {status === 'fresh' ? (
        <CheckCircle2 className="h-3 w-3" />
      ) : status === 'due' || status === 'overdue' ? (
        <AlertTriangle className="h-3 w-3" />
      ) : (
        <Clock className="h-3 w-3" />
      )}
      {label}
    </span>
  );
}

export function ReconcilePage() {
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const baseCurrency = user?.base_currency ?? 'USD';
  const { openCreate } = useQuickAdd();
  const [searchParams, setSearchParams] = useSearchParams();

  const [selectedYM, setSelectedYM] = useState(() => getCurrentYearMonth());
  const [actualInputs, setActualInputs] = useState<Record<string, string>>({});
  const [historyFilter, setHistoryFilter] = useState('all');
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [actualInput, setActualInput] = useState('');
  const [manualRateInput, setManualRateInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const actualInputRef = useRef<HTMLInputElement | null>(null);

  const accounts = useLiveQuery(
    () => db.accounts.filter((a) => a.deleted_at === null).toArray(),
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
  const checkpoints = useLiveQuery(
    () => db.reconciliationCheckpoints.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );

  const activeAccounts = useMemo(
    () =>
      accounts
        .filter((a) => !a.is_archived)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [accounts],
  );
  const nonLiquidAccounts = useMemo(
    () => activeAccounts.filter((a) => !isLiquidAccountType(a.type)),
    [activeAccounts],
  );
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const txById = useMemo(() => new Map(transactions.map((t) => [t.id, t])), [transactions]);
  const liveBalances = useMemo(
    () => computeAccountBalances(accounts, transactions),
    [accounts, transactions],
  );
  const latestCheckpoints = useMemo(
    () => getLatestCheckpointByAccount(checkpoints),
    [checkpoints],
  );

  const bridge = useMemo(
    () =>
      computeGlobalReconciliationBridge({
        year: selectedYM.year,
        month: selectedYM.month,
        accounts,
        transactions,
        baseCurrency,
        exchangeRates,
        actualInputsByAccountId: actualInputs,
      }),
    [selectedYM, accounts, transactions, baseCurrency, exchangeRates, actualInputs],
  );

  // Reset inline liquid balance edits when changing month
  function shiftMonth(delta: number) {
    setActualInputs({});
    setSelectedYM((prev) => {
      const d = new Date(Date.UTC(prev.year, prev.month - 1 + delta, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
    });
  }

  const selectedAccount = selectedAccountId ? (accountById.get(selectedAccountId) ?? null) : null;
  const selectedLiquidRow = selectedAccount
    ? bridge.rows.find((r) => r.account.id === selectedAccount.id) ?? null
    : null;
  const selectedSystemBalance = selectedLiquidRow
    ? selectedLiquidRow.systemBalanceNative
    : selectedAccount
      ? (liveBalances.get(selectedAccount.id) ?? Number(selectedAccount.initial_balance))
      : 0;

  // Open modal if navigated with ?account=<id>
  useEffect(() => {
    const paramId = searchParams.get('account');
    if (!paramId) return;
    const acc = activeAccounts.find((a) => a.id === paramId);
    if (acc) {
      openReconcileModal(acc);
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, activeAccounts.length]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (selectedAccount) {
      if (!dialog.open) {
        dialog.showModal();
      }
      requestAnimationFrame(() => actualInputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [selectedAccount]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) {
        dialog.close();
      }
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  function openReconcileModal(account: Account, prefilledActual?: string) {
    const liquidRow = bridge.rows.find((r) => r.account.id === account.id);
    const sysBal = liquidRow
      ? liquidRow.systemBalanceNative
      : (liveBalances.get(account.id) ?? Number(account.initial_balance));
    setSelectedAccountId(account.id);
    setActualInput(
      prefilledActual !== undefined
        ? prefilledActual
        : normalizeDecimalString(String(sysBal), account.precision),
    );
    setManualRateInput('');
    setNoteInput('');
    setError(null);
  }

  function closeModal() {
    setSelectedAccountId(null);
    setError(null);
  }

  async function handleConfirmBatchLiquid() {
    if (!user) return;
    const matchedItems = bridge.rows
      .filter((r) => r.isMatched && r.actualBalanceNative !== null)
      .map((r) => ({
        account: r.account,
        systemBalance: r.systemBalanceNative,
        actualBalance: r.actualBalanceNative as number,
      }));
    if (matchedItems.length === 0) return;

    setSaving(true);
    try {
      const cps = buildBatchMatchedCheckpoints({
        userId: user.id,
        items: matchedItems,
        note: t('reconcile.batchConfirmNote', {
          month: getMonthLabelFull(selectedYM.month, locale),
          year: selectedYM.year,
        }),
      });
      await saveLocalRecordsMultiTable(
        cps.map((cp) => ({ table: 'reconciliationCheckpoints', record: cp })),
      );
      setActualInputs((prev) => {
        const next = { ...prev };
        for (const it of matchedItems) delete next[it.account.id];
        return next;
      });
      setFeedback(t('reconcile.batchConfirmSuccess', { count: cps.length }));
    } catch (err) {
      setFeedback(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const parsedActual = useMemo(() => {
    if (!selectedAccount || !actualInput.trim()) return null;
    const cleaned = actualInput.trim().replace(/,/g, '');
    const num = Number(cleaned);
    if (!Number.isFinite(num)) return null;
    return num;
  }, [selectedAccount, actualInput]);

  const diffPreview = useMemo(() => {
    if (!selectedAccount || parsedActual === null) return null;
    return calculateReconciliationDifference(
      selectedSystemBalance,
      parsedActual,
      selectedAccount.precision,
    );
  }, [selectedAccount, selectedSystemBalance, parsedActual]);

  const resolvedRateForSelected = useMemo(() => {
    if (!selectedAccount) return null;
    return resolveExchangeRate(selectedAccount.currency_unit, baseCurrency, exchangeRates);
  }, [selectedAccount, baseCurrency, exchangeRates]);

  const needsManualRate =
    selectedAccount !== null &&
    diffPreview !== null &&
    !diffPreview.isZero &&
    resolvedRateForSelected?.rate === null;

  const autoAdjType = selectedAccount ? getAutoAdjustmentType(selectedAccount.type) : 'adjustment';
  const autoAdjLabel = getAutoAdjustmentLabel(autoAdjType);

  const filteredHistory = useMemo(() => {
    return checkpoints
      .filter((cp) => (historyFilter === 'all' ? true : cp.account_id === historyFilter))
      .sort((a, b) => b.reconciled_at.localeCompare(a.reconciled_at));
  }, [checkpoints, historyFilter]);

  async function handleSubmitReconciliation(e: FormEvent, generateAutoAdjustment: boolean) {
    e.preventDefault();
    if (!user || !selectedAccount) return;
    setError(null);
    setSaving(true);

    try {
      const result = buildReconciliationRecords({
        userId: user.id,
        account: selectedAccount,
        systemBalance: selectedSystemBalance,
        actualBalanceInput: actualInput,
        generateAutoAdjustment,
        manualFrozenRate: manualRateInput || undefined,
        note: noteInput,
        baseCurrency,
        exchangeRates,
      });

      if (result.error || !result.checkpoint) {
        setError(result.error ?? t('reconcile.errSave'));
        return;
      }

      const writes: MultiTableWrite[] = [];
      if (result.adjustmentTransaction) {
        writes.push({ table: 'transactions', record: result.adjustmentTransaction });
      }
      writes.push({ table: 'reconciliationCheckpoints', record: result.checkpoint });

      await saveLocalRecordsMultiTable(writes);

      setActualInputs((prev) => {
        const next = { ...prev };
        delete next[selectedAccount.id];
        return next;
      });

      setFeedback(
        result.adjustmentTransaction
          ? t('reconcile.noticeAdjusted', {
              name: selectedAccount.name,
              label: getAutoAdjustmentLabel(
                result.adjustmentTransaction.type === 'valuation' ? 'valuation' : 'adjustment',
              ),
              amount: formatAmount(
                result.adjustmentTransaction.amount,
                selectedAccount.precision,
                selectedAccount.currency_unit,
              ),
            })
          : t('reconcile.noticeMatched', { name: selectedAccount.name }),
      );
      closeModal();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteCheckpoint(cp: ReconciliationCheckpoint) {
    const label = cp.adjustment_transaction_id
      ? t('reconcile.confirmDeleteLinked')
      : t('reconcile.confirmDelete');
    const ok = await confirm({
      title: t('confirm.deleteCheckpointTitle'),
      message: label,
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
    });
    if (!ok) return;
    await softDeleteReconciliationAtomically(cp.id, cp.adjustment_transaction_id);
    setFeedback(t('reconcile.noticeDeleted'));
  }

  const periodLabel = `${getMonthLabelFull(selectedYM.month, locale)} ${selectedYM.year}`;
  const hasEditedAny = Object.keys(actualInputs).length > 0;
  const showAdjustmentsTerm = Math.abs(bridge.cashflow.liquidAdjustments) > 0.005;
  const showFxTerm = bridge.hasForeignCurrency && Math.abs(bridge.fxRevaluation) > 0.005;

  return (
    <AppLayout>
      <div className="space-y-6">
        {/* Header + Month Switcher */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">{t('reconcile.title')}</h2>
            <p className="mt-0.5 text-xs text-slate-400">{t('reconcile.globalSubtitle')}</p>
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
                {periodLabel}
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
              to="/accounts"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300"
            >
              {t('reconcile.manageAccounts')}
            </Link>
          </div>
        </div>

        {feedback && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200"
          >
            <span>{feedback}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label={t('reconcile.dismissMessage')}
              className="rounded p-1 text-emerald-300/80 hover:bg-emerald-500/20 hover:text-emerald-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {bridge.missingRateUnits.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                {t('dashboard.missingRatesPrefix', { base: baseCurrency })}{' '}
                <strong>{bridge.missingRateUnits.join(', ')}</strong>.
              </span>
            </div>
            <Link
              to="/currencies"
              className="font-semibold text-amber-300 underline underline-offset-2 hover:text-amber-200"
            >
              {t('dashboard.addRates')}
            </Link>
          </div>
        )}

        {/* Section 1: Global Liquidity Cuadre (Excel Bridge) */}
        <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                <Wallet className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  {t('reconcile.globalTitle', { period: periodLabel })}
                </h3>
                <p className="text-xs text-slate-400">{t('reconcile.globalBridgeDesc')}</p>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
                bridge.isBalanced
                  ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                  : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
              }`}
            >
              {bridge.isBalanced ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {t('reconcile.statusBalanced')}
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {t('reconcile.statusMismatch')}
                </>
              )}
            </span>
          </div>

          {/* Excel-Style Equation Strip */}
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <p className="text-[11px] text-slate-400">{t('reconcile.openingSavings')}</p>
              <p className="mt-1 font-mono text-base font-semibold text-slate-100">
                {formatAmount(bridge.openingSavings, 2, baseCurrency)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <p className="text-[11px] text-slate-400">{t('reconcile.monthCashflow')}</p>
              <p
                className={`mt-1 font-mono text-base font-semibold ${
                  bridge.cashflow.netCashflow >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {bridge.cashflow.netCashflow > 0 ? '+' : ''}
                {formatAmount(bridge.cashflow.netCashflow, 2, baseCurrency)}
              </p>
              <p className="mt-1 font-mono text-[10px] text-slate-500">
                {t('reconcile.opCapShort', {
                  op: `${bridge.cashflow.operatingNet >= 0 ? '+' : ''}${formatAmount(bridge.cashflow.operatingNet, 0)}`,
                  cap: `${bridge.cashflow.capitalNet >= 0 ? '+' : ''}${formatAmount(bridge.cashflow.capitalNet, 0)}`,
                })}
              </p>
            </div>

            <div className="rounded-xl border border-sky-500/25 bg-sky-500/5 p-3">
              <p className="text-[11px] text-sky-200/80">{t('reconcile.expectedLiquid')}</p>
              <p className="mt-1 font-mono text-base font-semibold text-sky-200">
                {formatAmount(bridge.expectedLiquidBase, 2, baseCurrency)}
              </p>
              {(showAdjustmentsTerm || showFxTerm) && (
                <p className="mt-1 font-mono text-[10px] text-slate-400">
                  {showAdjustmentsTerm &&
                    `${t('reconcile.adjShort')}: ${bridge.cashflow.liquidAdjustments > 0 ? '+' : ''}${formatAmount(bridge.cashflow.liquidAdjustments, 2)}`}
                  {showAdjustmentsTerm && showFxTerm && ' · '}
                  {showFxTerm &&
                    `${t('reconcile.fxShort')}: ${bridge.fxRevaluation > 0 ? '+' : ''}${formatAmount(bridge.fxRevaluation, 2)}`}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <p className="text-[11px] text-slate-400">{t('reconcile.sumActualLiquid')}</p>
              <p className="mt-1 font-mono text-base font-semibold text-slate-100">
                {formatAmount(bridge.totalActualBase, 2, baseCurrency)}
              </p>
            </div>

            <div
              className={`rounded-xl border p-3 ${
                bridge.isBalanced
                  ? 'border-emerald-500/30 bg-emerald-500/10'
                  : 'border-amber-500/40 bg-amber-500/10'
              }`}
            >
              <p className="text-[11px] text-slate-300">{t('reconcile.globalDiff')}</p>
              <p
                className={`mt-1 font-mono text-base font-semibold ${
                  bridge.isBalanced
                    ? 'text-emerald-300'
                    : bridge.globalDifferenceBase > 0
                      ? 'text-sky-300'
                      : 'text-amber-300'
                }`}
              >
                {bridge.globalDifferenceBase > 0 ? '+' : ''}
                {formatAmount(bridge.globalDifferenceBase, 2, baseCurrency)}
              </p>
              <p className="mt-1 text-[10px] text-slate-400">
                {bridge.isBalanced
                  ? t('reconcile.globalMatchedHint')
                  : t('reconcile.globalMismatchHint')}
              </p>
            </div>
          </div>

          {bridge.hasFutureTransactions && (
            <p className="text-[11px] text-slate-400">{t('reconcile.futureTxNote', { period: periodLabel })}</p>
          )}

          {/* Batch Liquid Accounts Table */}
          {bridge.rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 px-6 py-10 text-center">
              <p className="text-sm font-medium text-slate-300">{t('reconcile.emptyLiquidTitle')}</p>
              <p className="mt-1 text-xs text-slate-500">{t('reconcile.emptySubtitle')}</p>
              <Link
                to="/accounts"
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('reconcile.goToAccounts')}
              </Link>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/60">
              <div
                tabIndex={0}
                role="region"
                aria-labelledby="liquid-reconcile-caption"
                className="overflow-x-auto"
              >
                <table className="w-full min-w-[760px] text-left text-xs">
                  <caption id="liquid-reconcile-caption" className="sr-only">
                    {t('reconcile.globalTitle', { period: periodLabel })}
                  </caption>
                  <thead>
                    <tr className="border-b border-slate-800/80 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('common.account')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 text-right font-medium">
                        {t('reconcile.colSystemBalance')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 text-right font-medium">
                        {t('reconcile.colEnterActual')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 text-right font-medium">
                        {t('common.difference')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('reconcile.colLastCheckpoint')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 text-right font-medium">
                        {t('common.action')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {bridge.rows.map((row) => {
                      const acc = row.account;
                      const lastCp = latestCheckpoints.get(acc.id) ?? null;
                      const health = getReconciliationHealth(lastCp?.reconciled_at ?? null);
                      const isEdited = Object.hasOwn(actualInputs, acc.id);
                      const inputValue = isEdited
                        ? actualInputs[acc.id]
                        : normalizeDecimalString(String(row.systemBalanceNative), acc.precision);
                      const isForeign =
                        acc.currency_unit.trim().toUpperCase() !== baseCurrency.trim().toUpperCase();

                      return (
                        <tr
                          key={acc.id}
                          className={`transition ${
                            !row.isMatched ? 'bg-amber-500/8' : 'hover:bg-slate-900/70'
                          }`}
                        >
                          <th scope="row" className="px-4 py-3 text-left font-medium text-slate-100">
                            <div>{acc.name}</div>
                            <div className="text-[10px] font-normal text-slate-500">
                              {getAccountTypeLabel(acc.type, locale)} · {acc.currency_unit.toUpperCase()}
                            </div>
                          </th>
                          <td className="px-4 py-3 text-right font-mono text-slate-300">
                            <div>{formatAmount(row.systemBalanceNative, acc.precision, acc.currency_unit)}</div>
                            {isForeign && row.systemBalanceBase !== null && (
                              <div className="text-[10px] text-slate-500">
                                ≈ {formatAmount(row.systemBalanceBase, 2, baseCurrency)}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label={t('reconcile.actualInputAria', { name: acc.name })}
                                value={inputValue}
                                onChange={(e) =>
                                  setActualInputs((prev) => ({
                                    ...prev,
                                    [acc.id]: e.target.value,
                                  }))
                                }
                                className={`w-32 rounded-lg border px-2.5 py-1.5 text-right font-mono text-xs text-slate-100 outline-none ${
                                  !row.isMatched
                                    ? 'border-amber-500/60 bg-slate-950 focus:border-amber-400'
                                    : 'border-slate-700 bg-slate-950 focus:border-emerald-500'
                                }`}
                              />
                              {isEdited && (
                                <button
                                  type="button"
                                  title={t('reconcile.resetToSystem')}
                                  onClick={() =>
                                    setActualInputs((prev) => {
                                      const next = { ...prev };
                                      delete next[acc.id];
                                      return next;
                                    })
                                  }
                                  className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-semibold">
                            {row.differenceNative === null ? (
                              <span className="text-rose-300">—</span>
                            ) : row.isMatched ? (
                              <span className="text-emerald-300">
                                {formatAmount(0, acc.precision, acc.currency_unit)}
                              </span>
                            ) : (
                              <div>
                                <span
                                  className={
                                    row.differenceNative > 0 ? 'text-sky-300' : 'text-amber-300'
                                  }
                                >
                                  {row.differenceNative > 0 ? '+' : ''}
                                  {formatAmount(row.differenceNative, acc.precision, acc.currency_unit)}
                                </span>
                                {isForeign && row.differenceBase !== null && (
                                  <div className="text-[10px] font-normal text-slate-400">
                                    ≈ {row.differenceBase > 0 ? '+' : ''}
                                    {formatAmount(row.differenceBase, 2, baseCurrency)}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-col items-start gap-1">
                              <HealthBadge status={health.status} label={health.label} />
                              {lastCp && (
                                <span className="font-mono text-[10px] text-slate-500">
                                  {lastCp.reconciled_at.slice(0, 10)}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {!row.isMatched ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openCreate({
                                        defaultType:
                                          row.differenceNative !== null && row.differenceNative > 0
                                            ? 'income'
                                            : 'expense',
                                        defaultAccountId: acc.id,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-semibold text-slate-950 transition hover:bg-emerald-400"
                                  >
                                    <Plus className="h-3 w-3" />
                                    {t('reconcile.addMissingShort')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openReconcileModal(acc, inputValue)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20"
                                  >
                                    <Scale className="h-3 w-3" />
                                    {t('reconcile.adjustFallbackBtn')}
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => openReconcileModal(acc, inputValue)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
                                >
                                  <Scale className="h-3 w-3" />
                                  {t('dashboard.reconcileBtn')}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Batch Confirm Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 bg-slate-900/50 px-4 py-3">
                <div className="text-xs text-slate-400">
                  {bridge.mismatchedAccountIds.length === 0
                    ? t('reconcile.allLiquidMatchedReady', { count: bridge.matchedAccountIds.length })
                    : t('reconcile.partialLiquidMatched', {
                        matched: bridge.matchedAccountIds.length,
                        mismatched: bridge.mismatchedAccountIds.length,
                      })}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {hasEditedAny && (
                    <button
                      type="button"
                      onClick={() => setActualInputs({})}
                      className="rounded-xl border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
                    >
                      {t('reconcile.resetAllInputs')}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={saving || bridge.matchedAccountIds.length === 0}
                    onClick={() => void handleConfirmBatchLiquid()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {t('reconcile.confirmBatchBtn', { count: bridge.matchedAccountIds.length })}
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Section 2: Investments Valuation & Debts Verification */}
        {nonLiquidAccounts.length > 0 && (
          <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/50">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  {t('reconcile.nonLiquidTitle')}
                </h3>
                <p className="text-[11px] text-slate-400">{t('reconcile.nonLiquidSubtitle')}</p>
              </div>
              <span className="text-xs text-slate-500">
                {t('reconcile.accountsCount', { count: nonLiquidAccounts.length })}
              </span>
            </div>

            <div
              tabIndex={0}
              role="region"
              aria-labelledby="nonliquid-reconcile-caption"
              className="overflow-x-auto"
            >
              <table className="w-full min-w-[640px] text-left text-xs">
                <caption id="nonliquid-reconcile-caption" className="sr-only">
                  {t('reconcile.nonLiquidTitle')}
                </caption>
                <thead>
                  <tr className="border-b border-slate-800/80 bg-slate-950/40 text-[11px] uppercase tracking-wider text-slate-400">
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      {t('common.account')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      {t('common.type')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right font-medium">
                      {t('reconcile.colSystemBalance')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right font-medium">
                      {t('reconcile.colBaseEquivalent')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      {t('reconcile.colLastCheckpoint')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right font-medium">
                      {t('common.action')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {nonLiquidAccounts.map((acc) => {
                    const sysBal = liveBalances.get(acc.id) ?? Number(acc.initial_balance);
                    const conv = convertToBaseCurrency(
                      sysBal,
                      acc.currency_unit,
                      baseCurrency,
                      exchangeRates,
                    );
                    const lastCp = latestCheckpoints.get(acc.id) ?? null;
                    const health = getReconciliationHealth(lastCp?.reconciled_at ?? null);
                    const isSameCurrency =
                      acc.currency_unit.trim().toUpperCase() === baseCurrency.trim().toUpperCase();

                    return (
                      <tr key={acc.id} className="transition hover:bg-slate-900/80">
                        <th scope="row" className="px-4 py-3 font-medium text-slate-100">
                          {acc.name}
                        </th>
                        <td className="px-4 py-3 text-slate-400">
                          {getAccountTypeLabel(acc.type, locale)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold text-slate-100">
                          {formatAmount(sysBal, acc.precision, acc.currency_unit)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-slate-400">
                          {isSameCurrency
                            ? '—'
                            : conv.missingRate || conv.converted === null
                              ? t('common.missingRate')
                              : formatAmount(conv.converted, 2, baseCurrency)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-col items-start gap-1">
                            <HealthBadge status={health.status} label={health.label} />
                            {lastCp && (
                              <span className="font-mono text-[10px] text-slate-500">
                                {lastCp.reconciled_at.slice(0, 10)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => openReconcileModal(acc)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/20"
                          >
                            {acc.type === 'investment' ? (
                              <TrendingUp className="h-3.5 w-3.5" />
                            ) : (
                              <Scale className="h-3.5 w-3.5" />
                            )}
                            {acc.type === 'investment'
                              ? t('reconcile.updateValuationBtn')
                              : t('dashboard.reconcileBtn')}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Section 3: Checkpoint History */}
        <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/50">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 px-4 py-3">
            <h3 className="text-sm font-semibold text-slate-100">{t('reconcile.historyTitle')}</h3>
            <select
              aria-label={t('reconcile.filterHistoryAria')}
              value={historyFilter}
              onChange={(e) => setHistoryFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-emerald-500"
            >
              <option value="all">{t('common.allAccounts')}</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>
          </div>

          {filteredHistory.length === 0 ? (
            <div className="px-6 py-10 text-center text-xs text-slate-500">
              {t('reconcile.emptyHistory')}
            </div>
          ) : (
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="checkpoint-history-caption"
              className="overflow-x-auto"
            >
              <table className="w-full min-w-[680px] text-left text-xs">
                <caption id="checkpoint-history-caption" className="sr-only">
                  {t('reconcile.historyTitle')}
                </caption>
                <thead>
                  <tr className="border-b border-slate-800/80 bg-slate-950/40 text-[11px] uppercase tracking-wider text-slate-400">
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      {t('common.date')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      {t('common.account')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right font-medium">
                      {t('reconcile.colSystem')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right font-medium">
                      {t('common.actual')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right font-medium">
                      {t('common.difference')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      {t('common.result')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      {t('common.note')}
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right font-medium">
                      {t('common.delete')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredHistory.map((cp) => {
                    const acc = accountById.get(cp.account_id);
                    const prec = acc?.precision ?? 2;
                    const unit = acc?.currency_unit;
                    const diffNum = Number(cp.difference);
                    const adjTx = cp.adjustment_transaction_id
                      ? txById.get(cp.adjustment_transaction_id)
                      : undefined;
                    const isValuation = adjTx?.type === 'valuation' || acc?.type === 'investment';

                    return (
                      <tr key={cp.id} className="hover:bg-slate-900/70">
                        <td className="px-4 py-2.5 font-mono text-slate-400">
                          {cp.reconciled_at.slice(0, 10)}
                        </td>
                        <th scope="row" className="px-4 py-2.5 font-medium text-slate-100">
                          {acc?.name ?? t('common.deletedAccount')}
                        </th>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-400">
                          {formatAmount(cp.system_balance, prec, unit)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-100">
                          {formatAmount(cp.actual_balance, prec, unit)}
                        </td>
                        <td
                          className={`px-4 py-2.5 text-right font-mono font-semibold ${
                            diffNum === 0
                              ? 'text-emerald-300'
                              : diffNum > 0
                                ? 'text-sky-300'
                                : 'text-amber-300'
                          }`}
                        >
                          {diffNum > 0 ? '+' : ''}
                          {formatAmount(cp.difference, prec, unit)}
                        </td>
                        <td className="px-4 py-2.5">
                          {diffNum === 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                              <CheckCircle2 className="h-2.5 w-2.5" />
                              {t('reconcile.matched')}
                            </span>
                          ) : isValuation ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
                              <TrendingUp className="h-2.5 w-2.5" />
                              {t('txType.valuation')}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                              <Scale className="h-2.5 w-2.5" />
                              {t('txType.adjustment')}
                            </span>
                          )}
                        </td>
                        <td className="max-w-[180px] truncate px-4 py-2.5 text-slate-400">
                          {cp.note || '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeleteCheckpoint(cp)}
                            aria-label={t('reconcile.deleteCheckpointAria')}
                            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Native Modal Dialog for Single-Account Reconciliation / Valuation / Adjustment */}
      <dialog
        ref={dialogRef}
        aria-labelledby="reconcile-dialog-title"
        onClose={closeModal}
        {...({ closedby: 'any' } as Record<string, string>)}
        className="m-auto w-[min(94vw,460px)] rounded-2xl border border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl"
      >
        {selectedAccount && (
          <form
            onSubmit={(e) => void handleSubmitReconciliation(e, !(diffPreview?.isZero ?? true))}
            className="space-y-4 p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h1 id="reconcile-dialog-title" className="text-base font-semibold text-slate-100">
                  {t('reconcile.dialogTitle', { name: selectedAccount.name })}
                </h1>
                <p className="mt-0.5 text-xs text-slate-400">
                  {t('reconcile.dialogSubtitle', {
                    type: getAccountTypeLabel(selectedAccount.type, locale),
                    unit: selectedAccount.currency_unit.toUpperCase(),
                    precision: selectedAccount.precision,
                  })}
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label={t('reconcile.closeDialogAria')}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">{t('reconcile.systemCalculated')}</span>
                <span className="font-mono font-semibold text-slate-100">
                  {formatAmount(
                    selectedSystemBalance,
                    selectedAccount.precision,
                    selectedAccount.currency_unit,
                  )}
                </span>
              </div>
            </div>

            <div>
              <label
                htmlFor="actual-balance-input"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                {t('reconcile.actualLabel', { unit: selectedAccount.currency_unit.toUpperCase() })}
              </label>
              <input
                ref={actualInputRef}
                id="actual-balance-input"
                type="text"
                inputMode="decimal"
                autoFocus
                required
                value={actualInput}
                onChange={(e) => setActualInput(e.target.value)}
                placeholder={normalizeDecimalString('0', selectedAccount.precision)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            {diffPreview && (
              <div
                className={`rounded-xl border p-3 text-xs ${
                  diffPreview.isZero
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span>{t('reconcile.diffFormula')}</span>
                  <span className="font-mono text-sm font-semibold">
                    {diffPreview.difference > 0 ? '+' : ''}
                    {formatAmount(
                      diffPreview.normalizedDifference,
                      selectedAccount.precision,
                      selectedAccount.currency_unit,
                    )}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] opacity-90">
                  {diffPreview.isZero
                    ? t('reconcile.diffMatchedHint')
                    : t('reconcile.diffAdjustmentHint', { label: autoAdjLabel })}
                </p>
              </div>
            )}

            {needsManualRate && (
              <div>
                <label
                  htmlFor="manual-rate-input"
                  className="mb-1.5 block text-xs font-medium text-amber-300"
                >
                  {t('reconcile.freezeRateLabel', {
                    from: selectedAccount.currency_unit.toUpperCase(),
                    to: baseCurrency.toUpperCase(),
                  })}
                </label>
                <input
                  id="manual-rate-input"
                  type="text"
                  inputMode="decimal"
                  required
                  value={manualRateInput}
                  onChange={(e) => setManualRateInput(e.target.value)}
                  placeholder="6.96"
                  className="w-full rounded-xl border border-amber-500/40 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-amber-400"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="reconcile-note-input"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                {t('common.noteOptional')}
              </label>
              <input
                id="reconcile-note-input"
                type="text"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={t('reconcile.notePlaceholder')}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {error}
              </div>
            )}

            <div className="flex flex-col gap-2 pt-1">
              {diffPreview && !diffPreview.isZero && (
                <button
                  type="button"
                  onClick={() => {
                    const targetAccId = selectedAccount.id;
                    closeModal();
                    openCreate({
                      defaultType: diffPreview.difference > 0 ? 'income' : 'expense',
                      defaultAccountId: targetAccId,
                    });
                  }}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/20"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('reconcile.addMissingTx')}
                </button>
              )}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving || parsedActual === null}
                  className={`rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                    diffPreview && !diffPreview.isZero
                      ? 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                      : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                  }`}
                >
                  {saving
                    ? t('common.saving')
                    : diffPreview && !diffPreview.isZero
                      ? t('reconcile.generateAdjBtn')
                      : t('reconcile.confirmBtn')}
                </button>
              </div>
            </div>
          </form>
        )}
      </dialog>
    </AppLayout>
  );
}
