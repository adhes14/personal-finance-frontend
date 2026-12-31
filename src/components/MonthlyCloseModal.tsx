import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  CalendarCheck2,
  CheckCircle2,
  Info,
  PiggyBank,
  RotateCcw,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useConfirm } from './ConfirmDialogContext';
import { db } from '../db/database';
import { saveLocalRecord, saveLocalRecordsBatch, softDeleteLocalRecord } from '../db/mutations';
import { getMonthLabelFull } from '../domain/annualPlan';
import { formatAmount, normalizeDecimalString, resolveExchangeRate } from '../domain/decimal';
import {
  buildMonthlyCloseLineItems,
  buildMonthlyCloseBudgetReview,
  buildMonthlyCloseTransaction,
  computeAccumulatedBudgetSavings,
  computeMonthlyCloseSummary,
  computeMonthlyCloseTotals,
  computeReservedSavingsByAccount,
  getDefaultCloseDate,
  getNextYearMonth,
  parseMonthlyCloseNote,
  prepareMonthlyCloseRollovers,
  prepareRevertMonthlyCloseRollovers,
  resolveSurplusSplit,
  type MonthlyCloseMode,
  type SurplusLineDecision,
} from '../domain/monthlyClose';
import {
  buildCategorySelectOptions,
  computeAccountBalances,
  isDualUnitTransfer,
  toDateInputValue,
} from '../domain/transactions';
import { useI18n } from '../i18n/I18nContext';
import type {
  Account,
  AnnualPlan,
  Category,
  ExchangeRate,
  MonthlyClosing,
  Transaction,
} from '../types/domain';

interface MonthlyCloseModalProps {
  isOpen: boolean;
  year: number;
  month: number; // 1..12
  accounts: Account[];
  categories: Category[];
  annualPlans: AnnualPlan[];
  transactions: Transaction[];
  exchangeRates: ExchangeRate[];
  monthlyClosings: MonthlyClosing[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function MonthlyCloseModal({
  isOpen,
  year,
  month,
  accounts,
  categories,
  annualPlans,
  transactions,
  exchangeRates,
  monthlyClosings,
  onClose,
  onSaved,
}: MonthlyCloseModalProps) {
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const baseCurrency = user?.base_currency ?? 'USD';
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const monthLabel = `${getMonthLabelFull(month, locale)} ${year}`;
  const nextPeriod = useMemo(() => getNextYearMonth(year, month), [year, month]);
  const nextMonthLabel = `${getMonthLabelFull(nextPeriod.month, locale)} ${nextPeriod.year}`;

  const bankCashAccounts = useMemo(
    () =>
      accounts
        .filter(
          (a) =>
            a.deleted_at === null &&
            !a.is_archived &&
            (a.type === 'bank' || a.type === 'cash'),
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
    [accounts],
  );

  const savingsAccounts = useMemo(
    () =>
      accounts
        .filter((a) => a.deleted_at === null && !a.is_archived && a.type === 'savings')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [accounts],
  );

  const savingsCategoryOptions = useMemo(
    () => buildCategorySelectOptions(categories, 'savings'),
    [categories],
  );

  const summary = useMemo(
    () => computeMonthlyCloseSummary(year, month, categories, transactions),
    [year, month, categories, transactions],
  );

  const review = useMemo(
    () => buildMonthlyCloseBudgetReview(year, month, categories, annualPlans, transactions),
    [year, month, categories, annualPlans, transactions],
  );

  const accumulation = useMemo(
    () => computeAccumulatedBudgetSavings(monthlyClosings, year, month),
    [monthlyClosings, year, month],
  );

  const liveBalances = useMemo(
    () => computeAccountBalances(accounts, transactions),
    [accounts, transactions],
  );

  const reservedByAcc = useMemo(
    () => computeReservedSavingsByAccount(accounts, categories, transactions),
    [accounts, categories, transactions],
  );

  const [decisions, setDecisions] = useState<Record<string, SurplusLineDecision>>({});
  const [recordSavingsTx, setRecordSavingsTx] = useState(false);
  const [mode, setMode] = useState<MonthlyCloseMode>('reserve_same_account');
  const [bankAccountId, setBankAccountId] = useState('');
  const [savingsAccountId, setSavingsAccountId] = useState('');
  const [savingsCategoryId, setSavingsCategoryId] = useState('');
  const [amount, setAmount] = useState('');
  const [amountTouched, setAmountTouched] = useState(false);
  const [toAmount, setToAmount] = useState('');
  const [date, setDate] = useState('');
  const [manualRate, setManualRate] = useState('');
  const [extraNote, setExtraNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const totals = useMemo(
    () => computeMonthlyCloseTotals(review.lines, decisions),
    [review.lines, decisions],
  );

  const direction: 'surplus' | 'deficit' = totals.netResult >= 0 ? 'surplus' : 'deficit';
  const projectedAccumulated = Math.round((accumulation.previousAccumulated + totals.netResult) * 100) / 100;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    const initialDecisions: Record<string, SurplusLineDecision> = {};
    for (const line of review.lines) {
      if (line.status === 'underspent') {
        initialDecisions[line.categoryId] = {
          action: 'savings',
          toSavingsAmount: Math.round(line.variance * 100) / 100,
        };
      }
    }
    setDecisions(initialDecisions);
    setRecordSavingsTx(false);
    setMode('reserve_same_account');
    setBankAccountId(bankCashAccounts[0]?.id ?? '');
    setSavingsAccountId(savingsAccounts[0]?.id ?? '');
    const defaultSavCat =
      savingsCategoryOptions.find((o) => o.label.toLowerCase().includes('general savings')) ??
      savingsCategoryOptions[0];
    setSavingsCategoryId(defaultSavCat?.id ?? '');
    setAmountTouched(false);
    setToAmount('');
    setDate(getDefaultCloseDate(year, month));
    setManualRate('');
    setExtraNote('');
  }, [isOpen, year, month]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isOpen || amountTouched) return;
    const suggestedAbs = Math.abs(totals.netResult);
    setAmount(suggestedAbs > 0.005 ? suggestedAbs.toFixed(2) : '');
  }, [isOpen, totals.netResult, amountTouched]);

  const bankAccount = bankCashAccounts.find((a) => a.id === bankAccountId) ?? null;
  const savingsAccount = savingsAccounts.find((a) => a.id === savingsAccountId) ?? null;

  const effectiveFromAcc =
    mode === 'transfer_savings_account' && direction === 'deficit' ? savingsAccount : bankAccount;
  const effectiveToAcc =
    mode === 'transfer_savings_account'
      ? direction === 'surplus'
        ? savingsAccount
        : bankAccount
      : bankAccount;

  const dualUnit =
    mode === 'transfer_savings_account' && isDualUnitTransfer(effectiveFromAcc, effectiveToAcc);

  const missingBaseRate = useMemo(() => {
    if (!effectiveFromAcc) return false;
    const fromUnit = effectiveFromAcc.currency_unit.toUpperCase();
    const base = baseCurrency.toUpperCase();
    if (fromUnit === base) return false;
    if (dualUnit && effectiveToAcc?.currency_unit.toUpperCase() === base) return false;
    return resolveExchangeRate(fromUnit, base, exchangeRates).rate === null;
  }, [effectiveFromAcc, effectiveToAcc, dualUnit, baseCurrency, exchangeRates]);

  const selectedReserved = bankAccount ? (reservedByAcc.get(bankAccount.id) ?? 0) : 0;
  const selectedBankBalance = bankAccount ? (liveBalances.get(bankAccount.id) ?? 0) : 0;

  function applyBulkSurplusAction(action: 'savings' | 'rollover') {
    setDecisions((prev) => {
      const next = { ...prev };
      for (const line of review.lines) {
        if (line.status === 'underspent') {
          next[line.categoryId] = {
            action,
            toSavingsAmount: action === 'savings' ? Math.round(line.variance * 100) / 100 : 0,
          };
        }
      }
      return next;
    });
  }

  function setLineDecision(categoryId: string, patch: Partial<SurplusLineDecision>, surplus: number) {
    setDecisions((prev) => {
      const current = prev[categoryId] ?? { action: 'savings', toSavingsAmount: surplus };
      return {
        ...prev,
        [categoryId]: {
          ...current,
          ...patch,
        },
      };
    });
  }

  async function handleUndoLegacyClose(tx: Transaction) {
    const ok = await confirm({
      title: t('confirm.undoMonthlyCloseTitle'),
      message: t('confirm.undoMonthlyCloseMessage', { month: monthLabel }),
      confirmLabel: t('common.undo'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await softDeleteLocalRecord('transactions', tx.id, db);
      onSaved(t('monthlyClose.noticeRemoved', { month: monthLabel }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('monthlyClose.errUndo'));
    } finally {
      setBusy(false);
    }
  }

  async function handleReopenClosing(closing: MonthlyClosing) {
    const ok = await confirm({
      title: t('monthlyClose.reopenConfirmTitle'),
      message: t('monthlyClose.reopenConfirmMessage', { month: monthLabel }),
      confirmLabel: t('monthlyClose.reopenButton'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
    });
    if (!ok) return;

    setBusy(true);
    setError(null);
    try {
      const { plansToSave, planIdsToSoftDelete } = prepareRevertMonthlyCloseRollovers(
        closing,
        annualPlans,
      );
      if (plansToSave.length > 0) {
        await saveLocalRecordsBatch('annualPlans', plansToSave, db);
      }
      for (const planId of planIdsToSoftDelete) {
        await softDeleteLocalRecord('annualPlans', planId, db);
      }
      if (closing.savings_transaction_id) {
        await softDeleteLocalRecord('transactions', closing.savings_transaction_id, db);
      }
      await softDeleteLocalRecord('monthlyClosings', closing.id, db);
      onSaved(t('monthlyClose.noticeReopened', { month: monthLabel }));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('monthlyClose.errUndo'));
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setError(null);

    if (recordSavingsTx) {
      if (!bankAccount) {
        setError(t('monthlyClose.errNeedBank'));
        return;
      }
      if (mode === 'transfer_savings_account' && !savingsAccount) {
        setError(t('monthlyClose.errNeedSavings'));
        return;
      }
    }

    setBusy(true);
    try {
      let savingsTxId: string | null = null;
      if (recordSavingsTx && bankAccount) {
        const built = buildMonthlyCloseTransaction({
          userId: user.id,
          year,
          month,
          direction,
          mode,
          bankAccount,
          savingsAccount: mode === 'transfer_savings_account' ? savingsAccount : null,
          savingsCategoryId: direction === 'surplus' ? savingsCategoryId : null,
          amount,
          toAmount: dualUnit ? toAmount : undefined,
          date,
          note: extraNote,
          manualFrozenRate: manualRate || undefined,
          baseCurrency,
          exchangeRates,
        });
        if (built.error || !built.transaction) {
          setError(built.error ?? t('monthlyClose.errCreate'));
          setBusy(false);
          return;
        }
        await saveLocalRecord('transactions', built.transaction, db);
        savingsTxId = built.transaction.id;
      }

      const now = new Date().toISOString();
      const rawItems = buildMonthlyCloseLineItems(review.lines, decisions);
      const { plansToSave, itemsWithMeta } = prepareMonthlyCloseRollovers(
        user.id,
        year,
        month,
        rawItems,
        annualPlans,
        now,
      );

      if (plansToSave.length > 0) {
        await saveLocalRecordsBatch('annualPlans', plansToSave, db);
      }

      const closing: MonthlyClosing = {
        id: crypto.randomUUID(),
        user_id: user.id,
        year,
        month,
        base_currency: baseCurrency,
        total_saved_from_budget: normalizeDecimalString(totals.totalSavedFromBudget.toFixed(2), 2),
        total_rolled_over: normalizeDecimalString(totals.totalRolledOver.toFixed(2), 2),
        total_drawn_from_savings: normalizeDecimalString(totals.totalDrawnFromSavings.toFixed(2), 2),
        net_result: normalizeDecimalString(totals.netResult.toFixed(2), 2),
        items_json: itemsWithMeta,
        savings_transaction_id: savingsTxId,
        note: extraNote.trim(),
        closed_at: now,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };

      await saveLocalRecord('monthlyClosings', closing, db);
      onSaved(
        t('monthlyClose.noticeClosedV2', {
          month: monthLabel,
          net: formatAmount(totals.netResult, 2, baseCurrency),
        }),
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('monthlyClose.errCreate'));
    } finally {
      setBusy(false);
    }
  }

  const currentClosing = accumulation.currentClosing;
  const hasUnderspent = review.lines.some((l) => l.status === 'underspent');

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="monthly-close-title"
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, unknown>)}
      className="m-auto w-[min(96vw,48rem)] rounded-2xl border border-slate-800 bg-slate-900 p-0 text-slate-100 shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <CalendarCheck2 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 id="monthly-close-title" className="text-base font-semibold text-slate-100">
              {t('monthlyClose.title', { month: monthLabel })}
            </h2>
            <p className="text-xs text-slate-400">{t('monthlyClose.v2Subtitle')}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.closeModal')}
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="max-h-[82vh] space-y-4 overflow-y-auto p-5">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {error}
          </div>
        )}

        {/* Closed Month Summary View */}
        {currentClosing ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
              <div className="flex items-center gap-2 text-xs text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>
                  {t('monthlyClose.alreadyClosedBanner', {
                    date: new Date(currentClosing.closed_at).toLocaleDateString(),
                  })}
                </span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReopenClosing(currentClosing)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-60"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                {t('monthlyClose.reopenButton')}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">{t('monthlyClose.savedFromBudget')}</p>
                <p className="mt-1 font-mono text-sm font-semibold text-emerald-300">
                  +{formatAmount(currentClosing.total_saved_from_budget, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">
                  {t('monthlyClose.rolledToMonth', { next: nextMonthLabel })}
                </p>
                <p className="mt-1 font-mono text-sm font-semibold text-sky-300">
                  {formatAmount(currentClosing.total_rolled_over, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">{t('monthlyClose.drawnFromSavings')}</p>
                <p className="mt-1 font-mono text-sm font-semibold text-rose-300">
                  -{formatAmount(currentClosing.total_drawn_from_savings, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">{t('monthlyClose.accumulatedAfter')}</p>
                <p
                  className={`mt-1 font-mono text-sm font-semibold ${
                    accumulation.previousAccumulated + Number(currentClosing.net_result) >= 0
                      ? 'text-emerald-300'
                      : 'text-rose-300'
                  }`}
                >
                  {formatAmount(
                    accumulation.previousAccumulated + Number(currentClosing.net_result),
                    2,
                    baseCurrency,
                  )}
                </p>
              </div>
            </div>

            {currentClosing.items_json.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 bg-slate-950/70 text-[11px] text-slate-400">
                    <tr>
                      <th className="px-3 py-2 font-medium">{t('monthlyClose.colCategory')}</th>
                      <th className="px-3 py-2 text-right font-medium">{t('monthlyClose.colPlanned')}</th>
                      <th className="px-3 py-2 text-right font-medium">{t('monthlyClose.colActual')}</th>
                      <th className="px-3 py-2 text-right font-medium">{t('monthlyClose.colOutcome')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {currentClosing.items_json.map((item) => (
                      <tr key={item.category_id} className="bg-slate-900/40">
                        <td className="px-3 py-2">
                          <span className="font-medium text-slate-100">{item.category_name}</span>
                          {item.parent_name && (
                            <span className="ml-1.5 text-[10px] text-slate-500">{item.parent_name}</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-300">
                          {formatAmount(item.planned_amount, 2)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-200">
                          {formatAmount(item.actual_amount, 2)}
                        </td>
                        <td className="px-3 py-2 text-right text-[11px]">
                          {item.status === 'overspent' ? (
                            <span className="font-mono text-rose-300">
                              {t('monthlyClose.fromSavingsBadge', {
                                amount: formatAmount(item.from_savings_amount, 2),
                              })}
                            </span>
                          ) : item.status === 'underspent' ? (
                            <span className="text-slate-300">
                              {Number(item.to_savings_amount) > 0 && (
                                <span className="font-mono text-emerald-300">
                                  {t('monthlyClose.toSavingsBadge', {
                                    amount: formatAmount(item.to_savings_amount, 2),
                                  })}
                                </span>
                              )}
                              {Number(item.to_savings_amount) > 0 && Number(item.to_rollover_amount) > 0 && ' · '}
                              {Number(item.to_rollover_amount) > 0 && (
                                <span className="font-mono text-sky-300">
                                  {t('monthlyClose.toRolloverBadge', {
                                    amount: formatAmount(item.to_rollover_amount, 2),
                                  })}
                                </span>
                              )}
                            </span>
                          ) : (
                            <span className="text-slate-500">{t('monthlyClose.onBudget')}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {currentClosing.note && (
              <p className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300">
                {currentClosing.note}
              </p>
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Cumulative KPI Strip */}
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">{t('monthlyClose.previousAccumulated')}</p>
                <p
                  className={`mt-1 font-mono text-sm font-semibold ${
                    accumulation.previousAccumulated >= 0 ? 'text-slate-100' : 'text-rose-300'
                  }`}
                >
                  {formatAmount(accumulation.previousAccumulated, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">{t('monthlyClose.netThisMonth')}</p>
                <p
                  className={`mt-1 font-mono text-sm font-semibold ${
                    totals.netResult >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {totals.netResult > 0 ? '+' : ''}
                  {formatAmount(totals.netResult, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3">
                <p className="text-[11px] text-slate-300">{t('monthlyClose.accumulatedAfter')}</p>
                <p
                  className={`mt-1 font-mono text-sm font-semibold ${
                    projectedAccumulated >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {formatAmount(projectedAccumulated, 2, baseCurrency)}
                </p>
              </div>
            </div>

            {/* Informative Income & Goals Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/40 px-3.5 py-2 text-[11px] text-slate-400">
              <span>
                {t('monthlyClose.refIncome')}:{' '}
                <strong className="font-mono text-emerald-300">
                  {formatAmount(review.reference.incomeActual, 2, baseCurrency)}
                </strong>{' '}
                / <span className="font-mono">{formatAmount(review.reference.incomePlanned, 2, baseCurrency)}</span>
              </span>
              <span>
                {t('monthlyClose.refGoals')}:{' '}
                <strong className="font-mono text-sky-300">
                  {formatAmount(review.reference.goalsActual, 2, baseCurrency)}
                </strong>{' '}
                / <span className="font-mono">{formatAmount(review.reference.goalsPlanned, 2, baseCurrency)}</span>
              </span>
            </div>

            {/* Category-by-Category Expense Review */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                  {t('monthlyClose.reviewTitle')}
                </h3>
                {hasUnderspent && (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => applyBulkSurplusAction('savings')}
                      className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/20"
                    >
                      {t('monthlyClose.bulkAllSavings')}
                    </button>
                    <button
                      type="button"
                      onClick={() => applyBulkSurplusAction('rollover')}
                      className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/20"
                    >
                      {t('monthlyClose.bulkAllRollover', { next: nextMonthLabel })}
                    </button>
                  </div>
                )}
              </div>

              {review.lines.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-4 py-6 text-center text-xs text-slate-400">
                  {t('monthlyClose.noExpenseLines')}
                </div>
              ) : (
                <div className="space-y-2">
                  {review.lines.map((line) => {
                    const decision = decisions[line.categoryId] ?? {
                      action: 'savings' as const,
                      toSavingsAmount: Math.round(line.variance * 100) / 100,
                    };
                    const split =
                      line.status === 'underspent'
                        ? resolveSurplusSplit(line.variance, decision)
                        : null;

                    return (
                      <div
                        key={line.categoryId}
                        className="rounded-xl border border-slate-800 bg-slate-950/60 p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-100">
                              {line.categoryName}
                              {line.parentName && (
                                <span className="ml-1.5 font-normal text-[11px] text-slate-500">
                                  {line.parentName}
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                              {t('monthlyClose.colPlanned')}: {formatAmount(line.planned, 2)} ·{' '}
                              {t('monthlyClose.colActual')}: {formatAmount(line.actual, 2)}
                            </p>
                          </div>

                          {line.status === 'overspent' && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 font-mono text-[11px] font-medium text-rose-300">
                              <TrendingDown className="h-3 w-3" aria-hidden="true" />
                              {t('monthlyClose.fromSavingsBadge', {
                                amount: formatAmount(Math.abs(line.variance), 2),
                              })}
                            </span>
                          )}

                          {line.status === 'exact' && (
                            <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-400">
                              {t('monthlyClose.onBudget')}
                            </span>
                          )}

                          {line.status === 'underspent' && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] font-medium text-emerald-300">
                              <TrendingUp className="h-3 w-3" aria-hidden="true" />
                              +{formatAmount(line.variance, 2)}
                            </span>
                          )}
                        </div>

                        {line.status === 'underspent' && split && (
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5">
                            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
                              <button
                                type="button"
                                onClick={() =>
                                  setLineDecision(
                                    line.categoryId,
                                    { action: 'savings', toSavingsAmount: Math.round(line.variance * 100) / 100 },
                                    line.variance,
                                  )
                                }
                                className={`rounded-md px-2.5 py-1 font-medium transition ${
                                  split.action === 'savings'
                                    ? 'bg-emerald-500/20 text-emerald-200'
                                    : 'text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                {t('monthlyClose.actionSavings')}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setLineDecision(
                                    line.categoryId,
                                    { action: 'rollover', toSavingsAmount: 0 },
                                    line.variance,
                                  )
                                }
                                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                                  split.action === 'rollover'
                                    ? 'bg-sky-500/20 text-sky-200'
                                    : 'text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                <ArrowRight className="h-3 w-3" aria-hidden="true" />
                                {t('monthlyClose.actionRollover')}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setLineDecision(
                                    line.categoryId,
                                    {
                                      action: 'split',
                                      toSavingsAmount:
                                        split.action === 'split'
                                          ? split.toSavings
                                          : Math.round((line.variance / 2) * 100) / 100,
                                    },
                                    line.variance,
                                  )
                                }
                                className={`rounded-md px-2.5 py-1 font-medium transition ${
                                  split.action === 'split'
                                    ? 'bg-violet-500/20 text-violet-200'
                                    : 'text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                {t('monthlyClose.actionSplit')}
                              </button>
                            </div>

                            {split.action === 'split' && (
                              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                <label className="flex items-center gap-1.5 text-slate-400">
                                  <span>{t('monthlyClose.splitSavingsLabel')}</span>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    max={line.variance.toFixed(2)}
                                    value={split.toSavings}
                                    onChange={(e) => {
                                      const v = Number(e.target.value);
                                      setLineDecision(
                                        line.categoryId,
                                        { action: 'split', toSavingsAmount: Number.isFinite(v) ? v : 0 },
                                        line.variance,
                                      );
                                    }}
                                    className="w-24 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-right font-mono text-emerald-300 outline-none focus:border-emerald-500"
                                  />
                                </label>
                                <span className="font-mono text-sky-300">
                                  → {nextMonthLabel}: {formatAmount(split.toRollover, 2)}
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Totals Breakdown */}
            <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 sm:grid-cols-4">
              <div>
                <p className="text-[11px] text-slate-400">{t('monthlyClose.savedFromBudget')}</p>
                <p className="mt-0.5 font-mono text-xs font-semibold text-emerald-300">
                  +{formatAmount(totals.totalSavedFromBudget, 2, baseCurrency)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">
                  {t('monthlyClose.rolledToMonth', { next: nextMonthLabel })}
                </p>
                <p className="mt-0.5 font-mono text-xs font-semibold text-sky-300">
                  {formatAmount(totals.totalRolledOver, 2, baseCurrency)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">{t('monthlyClose.drawnFromSavings')}</p>
                <p className="mt-0.5 font-mono text-xs font-semibold text-rose-300">
                  -{formatAmount(totals.totalDrawnFromSavings, 2, baseCurrency)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">{t('monthlyClose.netThisMonth')}</p>
                <p
                  className={`mt-0.5 font-mono text-xs font-semibold ${
                    totals.netResult >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {totals.netResult > 0 ? '+' : ''}
                  {formatAmount(totals.netResult, 2, baseCurrency)}
                </p>
              </div>
            </div>

            {/* Optional Real Savings Account Movement */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5">
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-200">
                <input
                  type="checkbox"
                  checked={recordSavingsTx}
                  onChange={(e) => setRecordSavingsTx(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-emerald-500"
                />
                <PiggyBank className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                <span>{t('monthlyClose.recordSavingsTxToggle')}</span>
              </label>

              {recordSavingsTx && (
                <div className="mt-3 space-y-3 border-t border-slate-800 pt-3">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setMode('reserve_same_account')}
                      className={`rounded-lg border px-3 py-2 text-left text-[11px] transition ${
                        mode === 'reserve_same_account'
                          ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
                          : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <p className="font-semibold">{t('monthlyClose.modeReserveTitle')}</p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode('transfer_savings_account')}
                      className={`rounded-lg border px-3 py-2 text-left text-[11px] transition ${
                        mode === 'transfer_savings_account'
                          ? 'border-sky-500/50 bg-sky-500/10 text-sky-200'
                          : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <p className="font-semibold">{t('monthlyClose.modeTransferTitle')}</p>
                    </button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="mc-bank" className="mb-1 block text-[11px] font-medium text-slate-300">
                        {t('monthlyClose.bankAccount')}
                      </label>
                      <select
                        id="mc-bank"
                        value={bankAccountId}
                        onChange={(e) => setBankAccountId(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                      >
                        {bankCashAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name} ({acc.currency_unit})
                          </option>
                        ))}
                      </select>
                      {bankAccount && (
                        <p className="mt-1 text-[10px] text-slate-500">
                          {formatAmount(selectedBankBalance, bankAccount.precision, bankAccount.currency_unit)} ·{' '}
                          {t('accounts.reserved')} {formatAmount(selectedReserved, bankAccount.precision)}
                        </p>
                      )}
                    </div>

                    {mode === 'transfer_savings_account' && (
                      <div>
                        <label htmlFor="mc-savings" className="mb-1 block text-[11px] font-medium text-slate-300">
                          {t('monthlyClose.savingsAccount')}
                        </label>
                        <select
                          id="mc-savings"
                          value={savingsAccountId}
                          onChange={(e) => setSavingsAccountId(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                        >
                          {savingsAccounts.length === 0 ? (
                            <option value="">{t('monthlyClose.noSavingsAccount')}</option>
                          ) : (
                            savingsAccounts.map((acc) => (
                              <option key={acc.id} value={acc.id}>
                                {acc.name} ({acc.currency_unit})
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    )}

                    {direction === 'surplus' && (
                      <div>
                        <label htmlFor="mc-cat" className="mb-1 block text-[11px] font-medium text-slate-300">
                          {t('monthlyClose.savingsCategory')}
                        </label>
                        <select
                          id="mc-cat"
                          value={savingsCategoryId}
                          onChange={(e) => setSavingsCategoryId(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                        >
                          {savingsCategoryOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div>
                      <label htmlFor="mc-amount" className="mb-1 block text-[11px] font-medium text-slate-300">
                        {t('common.amount')} ({effectiveFromAcc?.currency_unit ?? baseCurrency})
                      </label>
                      <input
                        id="mc-amount"
                        type="text"
                        inputMode="decimal"
                        value={amount}
                        onChange={(e) => {
                          setAmountTouched(true);
                          setAmount(e.target.value);
                        }}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-xs text-slate-100 outline-none focus:border-emerald-500"
                      />
                    </div>

                    {dualUnit && effectiveToAcc && (
                      <div>
                        <label htmlFor="mc-to-amount" className="mb-1 block text-[11px] font-medium text-slate-300">
                          {t('recurring.receivedPlaceholder', { unit: effectiveToAcc.currency_unit })}
                        </label>
                        <input
                          id="mc-to-amount"
                          type="text"
                          inputMode="decimal"
                          value={toAmount}
                          onChange={(e) => setToAmount(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-xs text-slate-100 outline-none focus:border-emerald-500"
                        />
                      </div>
                    )}

                    <div>
                      <label htmlFor="mc-date" className="mb-1 block text-[11px] font-medium text-slate-300">
                        {t('common.date')}
                      </label>
                      <input
                        id="mc-date"
                        type="date"
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                      />
                    </div>

                    {missingBaseRate && (
                      <div>
                        <label htmlFor="mc-fx" className="mb-1 block text-[11px] font-medium text-amber-300">
                          {t('common.fxRatePair', {
                            from: effectiveFromAcc?.currency_unit ?? '',
                            to: baseCurrency,
                          })}
                        </label>
                        <input
                          id="mc-fx"
                          type="text"
                          inputMode="decimal"
                          value={manualRate}
                          onChange={(e) => setManualRate(e.target.value)}
                          className="w-full rounded-lg border border-amber-500/40 bg-slate-950 px-2.5 py-2 font-mono text-xs text-slate-100 outline-none focus:border-amber-400"
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div>
              <label htmlFor="mc-note" className="mb-1 block text-[11px] font-medium text-slate-300">
                {t('common.noteOptional')}
              </label>
              <input
                id="mc-note"
                type="text"
                maxLength={240}
                value={extraNote}
                onChange={(e) => setExtraNote(e.target.value)}
                placeholder={t('monthlyClose.notePlaceholder')}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-800 pt-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
              >
                <CalendarCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
                {busy ? t('common.saving') : t('monthlyClose.confirmCloseButton')}
              </button>
            </div>
          </form>
        )}

        {/* Legacy transaction-based close entries (if any exist) */}
        {summary.existingCloses.length > 0 && (
          <div className="space-y-2 border-t border-slate-800 pt-3">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
              <Info className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('monthlyClose.legacyClosesTitle')}</span>
            </div>
            {summary.existingCloses.map((tx) => {
              const parsed = parseMonthlyCloseNote(tx.note);
              return (
                <div
                  key={tx.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                >
                  <div>
                    <p className="font-mono text-slate-200">{formatAmount(tx.amount, 2)}</p>
                    <p className="text-[11px] text-slate-500">
                      {toDateInputValue(tx.transaction_date)} · {parsed?.extraNote || parsed?.kind || tx.note}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleUndoLegacyClose(tx)}
                    className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-400"
                    title={t('common.undo')}
                    aria-label={t('common.undo')}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </dialog>
  );
}
