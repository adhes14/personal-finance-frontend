import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CalendarCheck2,
  CheckCircle2,
  Info,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useConfirm } from './ConfirmDialogContext';
import { db } from '../db/database';
import { saveLocalRecord, saveLocalRecordsBatch, softDeleteLocalRecord } from '../db/mutations';
import { getMonthLabelFull } from '../domain/annualPlan';
import { formatAmount } from '../domain/decimal';
import {
  buildMonthlyCloseLineItemsV3,
  buildMonthlyCloseRolloverReview,
  buildMonthlyCloseSnapshot,
  buildMonthlyClosingRecordV3,
  buildUpdatedMonthlyClosingSnapshot,
  computeTotalRolledOver,
  detectMonthlyClosingDrift,
  getNextYearMonth,
  indexMonthlyClosingsForYear,
  MONTHLY_CLOSE_SCHEMA_VERSION,
  prepareMonthlyCloseRollovers,
  prepareRevertMonthlyCloseRollovers,
  resolveRolloverDecision,
  type RolloverGroupKey,
  type RolloverLineDecision,
} from '../domain/monthlyClose';
import type { TranslationKey } from '../i18n';
import { useI18n } from '../i18n/I18nContext';
import type {
  Account,
  AnnualPlan,
  Category,
  ExchangeRate,
  MonthlyClosing,
  ReconciliationCheckpoint,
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
  reconciliationCheckpoints?: ReconciliationCheckpoint[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

const ROLLOVER_GROUP_ORDER: RolloverGroupKey[] = [
  'income',
  'expense',
  'investment_outflow',
  'investment_inflow',
  'debt',
];

const ROLLOVER_GROUP_LABEL_KEY: Record<RolloverGroupKey, TranslationKey> = {
  income: 'monthlyClose.groupIncome',
  expense: 'monthlyClose.groupExpense',
  investment_outflow: 'monthlyClose.groupInvOut',
  investment_inflow: 'monthlyClose.groupInvIn',
  debt: 'monthlyClose.groupDebt',
};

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
  reconciliationCheckpoints = [],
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

  const currentClosing = useMemo(
    () => indexMonthlyClosingsForYear(monthlyClosings, year).get(month) ?? null,
    [monthlyClosings, year, month],
  );

  const snapshot = useMemo(
    () =>
      buildMonthlyCloseSnapshot({
        year,
        month,
        accounts,
        transactions,
        baseCurrency,
        exchangeRates,
        reconciliationCheckpoints,
      }),
    [year, month, accounts, transactions, baseCurrency, exchangeRates, reconciliationCheckpoints],
  );

  const drift = useMemo(
    () => detectMonthlyClosingDrift(currentClosing, snapshot),
    [currentClosing, snapshot],
  );

  const rolloverReview = useMemo(
    () =>
      buildMonthlyCloseRolloverReview({
        year,
        month,
        categories,
        annualPlans,
        transactions,
        accounts,
        baseCurrency,
      }),
    [year, month, categories, annualPlans, transactions, accounts, baseCurrency],
  );

  const [decisions, setDecisions] = useState<Record<string, RolloverLineDecision>>({});
  const [extraNote, setExtraNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    const initial: Record<string, RolloverLineDecision> = {};
    for (const line of rolloverReview.lines) {
      initial[line.key] = { action: 'discard', amount: line.pending };
    }
    setDecisions(initial);
    setExtraNote('');
  }, [isOpen, year, month]); // eslint-disable-line react-hooks/exhaustive-deps

  const rolloverTotals = useMemo(
    () => computeTotalRolledOver(rolloverReview.lines, decisions),
    [rolloverReview.lines, decisions],
  );

  const groupedLines = useMemo(() => {
    const map = new Map<RolloverGroupKey, typeof rolloverReview.lines>();
    for (const line of rolloverReview.lines) {
      const list = map.get(line.groupKey) ?? [];
      list.push(line);
      map.set(line.groupKey, list);
    }
    return ROLLOVER_GROUP_ORDER.filter((g) => (map.get(g)?.length ?? 0) > 0).map((groupKey) => ({
      groupKey,
      lines: map.get(groupKey) ?? [],
    }));
  }, [rolloverReview.lines]);

  function applyBulkRollover(action: 'rollover' | 'discard') {
    setDecisions(() => {
      const next: Record<string, RolloverLineDecision> = {};
      for (const line of rolloverReview.lines) {
        next[line.key] = { action, amount: line.pending };
      }
      return next;
    });
  }

  function updateLineDecision(
    key: string,
    patch: Partial<RolloverLineDecision>,
    pending: number,
  ) {
    setDecisions((prev) => {
      const curr = prev[key] ?? { action: 'discard', amount: pending };
      return {
        ...prev,
        [key]: { ...curr, ...patch },
      };
    });
  }

  async function handleRefreshSnapshot(closing: MonthlyClosing) {
    setBusy(true);
    setError(null);
    try {
      const updated = buildUpdatedMonthlyClosingSnapshot(closing, snapshot);
      await saveLocalRecord('monthlyClosings', updated, db);
      onSaved(t('monthlyClose.noticeRefreshed', { month: monthLabel }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('monthlyClose.errCreate'));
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
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const rawItems = buildMonthlyCloseLineItemsV3(rolloverReview.lines, decisions);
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

      const closing = buildMonthlyClosingRecordV3({
        userId: user.id,
        baseCurrency,
        snapshot,
        itemsWithMeta,
        totalRolledOver: rolloverTotals.totalRolledOver,
        note: extraNote,
        nowISO: now,
      });

      await saveLocalRecord('monthlyClosings', closing, db);
      onSaved(
        t('monthlyClose.noticeClosedV3', {
          month: monthLabel,
          net: formatAmount(snapshot.cashflow.netCashflow, 2, baseCurrency),
        }),
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('monthlyClose.errCreate'));
    } finally {
      setBusy(false);
    }
  }

  const cf = snapshot.cashflow;
  const isV3Closing = (currentClosing?.schema_version ?? 2) >= MONTHLY_CLOSE_SCHEMA_VERSION;
  const rolledItems = (currentClosing?.items_json ?? []).filter(
    (it) => Number(it.to_rollover_amount) > 0.005,
  );

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="monthly-close-title"
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, unknown>)}
      className="m-auto w-[min(96vw,50rem)] rounded-2xl border border-slate-800 bg-slate-900 p-0 text-slate-100 shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <CalendarCheck2 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h1 id="monthly-close-title" className="text-base font-semibold text-slate-100">
              {t('monthlyClose.title', { month: monthLabel })}
            </h1>
            <p className="text-xs text-slate-400">{t('monthlyClose.v3Subtitle')}</p>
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

        {/* Closed Month View */}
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

            {drift.hasDrift && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <div>
                    <p className="font-semibold text-amber-100">{t('monthlyClose.driftTitle')}</p>
                    <p className="mt-0.5 text-[11px] text-amber-200/85">
                      {drift.isLegacy
                        ? t('monthlyClose.driftLegacyHint')
                        : t('monthlyClose.driftDetail', {
                            snapNet: formatAmount(drift.snapshotNetResult, 2, baseCurrency),
                            liveNet: formatAmount(drift.liveNetResult, 2, baseCurrency),
                            liveClosing: formatAmount(drift.liveClosingSavings, 2, baseCurrency),
                          })}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRefreshSnapshot(currentClosing)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-60"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('monthlyClose.refreshSnapshotBtn')}
                </button>
              </div>
            )}

            {/* Snapshot KPI Strip */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">{t('monthlyClose.openingSavings')}</p>
                <p className="mt-1 font-mono text-sm font-semibold text-slate-100">
                  {formatAmount(
                    isV3Closing ? (currentClosing.opening_savings ?? '0') : snapshot.openingSavings,
                    2,
                    baseCurrency,
                  )}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">{t('monthlyClose.realNetResult')}</p>
                <p
                  className={`mt-1 font-mono text-sm font-semibold ${
                    Number(currentClosing.net_result) >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {Number(currentClosing.net_result) > 0 ? '+' : ''}
                  {formatAmount(currentClosing.net_result, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3">
                <p className="text-[11px] text-slate-300">{t('monthlyClose.closingSavings')}</p>
                <p className="mt-1 font-mono text-sm font-semibold text-emerald-300">
                  {formatAmount(
                    isV3Closing ? (currentClosing.closing_savings ?? '0') : snapshot.closingSavings,
                    2,
                    baseCurrency,
                  )}
                </p>
              </div>
            </div>

            {isV3Closing && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3 text-xs">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    {t('monthlyClose.operatingFlow')}
                  </p>
                  <div className="mt-2 space-y-1 font-mono">
                    <div className="flex justify-between">
                      <span className="font-sans text-slate-400">{t('chart.income')}</span>
                      <span className="text-emerald-300">
                        +{formatAmount(currentClosing.income_actual ?? '0', 2, baseCurrency)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-sans text-slate-400">{t('chart.expense')}</span>
                      <span className="text-rose-300">
                        −{formatAmount(currentClosing.expense_actual ?? '0', 2, baseCurrency)}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3 text-xs">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    {t('monthlyClose.capitalFlow')}
                  </p>
                  <div className="mt-2 space-y-1 font-mono">
                    <div className="flex justify-between">
                      <span className="font-sans text-slate-400">{t('monthlyClose.debtInflows')}</span>
                      <span className="text-emerald-300">
                        +{formatAmount(currentClosing.debt_inflow_actual ?? '0', 2, baseCurrency)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-sans text-slate-400">{t('monthlyClose.debtOutflows')}</span>
                      <span className="text-rose-300">
                        −{formatAmount(currentClosing.debt_outflow_actual ?? '0', 2, baseCurrency)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-sans text-slate-400">{t('monthlyClose.invInflows')}</span>
                      <span className="text-emerald-300">
                        +{formatAmount(currentClosing.investment_inflow_actual ?? '0', 2, baseCurrency)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-sans text-slate-400">{t('monthlyClose.invOutflows')}</span>
                      <span className="text-rose-300">
                        −{formatAmount(currentClosing.investment_outflow_actual ?? '0', 2, baseCurrency)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {rolledItems.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-slate-300">
                  {t('monthlyClose.rolledToMonth', { next: nextMonthLabel })} (
                  {formatAmount(currentClosing.total_rolled_over, 2, baseCurrency)})
                </p>
                <div className="overflow-x-auto rounded-xl border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 bg-slate-950/70 text-[11px] text-slate-400">
                      <tr>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {t('monthlyClose.colCategory')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {t('monthlyClose.colPlanned')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {t('monthlyClose.colActual')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {t('monthlyClose.colRolled')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {rolledItems.map((item, idx) => (
                        <tr key={`${item.category_id}-${idx}`} className="bg-slate-900/40">
                          <td className="px-3 py-2">
                            <span className="font-medium text-slate-100">{item.category_name}</span>
                            {item.parent_name && (
                              <span className="ml-1.5 text-[10px] text-slate-500">
                                {item.parent_name}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-slate-300">
                            {formatAmount(item.planned_amount, 2)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-slate-200">
                            {formatAmount(item.actual_amount, 2)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold text-sky-300">
                            → {formatAmount(item.to_rollover_amount, 2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {currentClosing.note && (
              <p className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300">
                {currentClosing.note}
              </p>
            )}
          </div>
        ) : (
          /* Open Month Close Form */
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Part A: Real Cashflow & Accumulated Liquid Savings */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">{t('monthlyClose.openingSavings')}</p>
                <p className="mt-1 font-mono text-sm font-semibold text-slate-100">
                  {formatAmount(snapshot.openingSavings, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <p className="text-[11px] text-slate-400">{t('monthlyClose.realNetResult')}</p>
                <p
                  className={`mt-1 font-mono text-sm font-semibold ${
                    cf.netCashflow >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {cf.netCashflow > 0 ? '+' : ''}
                  {formatAmount(cf.netCashflow, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3">
                <p className="text-[11px] text-slate-300">{t('monthlyClose.closingSavings')}</p>
                <p
                  className={`mt-1 font-mono text-sm font-semibold ${
                    snapshot.closingSavings >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {formatAmount(snapshot.closingSavings, 2, baseCurrency)}
                </p>
              </div>
            </div>

            {/* Operating + Capital Cashflow Breakdown */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    {t('monthlyClose.operatingFlow')}
                  </span>
                  <span
                    className={`font-mono text-xs font-semibold ${
                      cf.operatingNet >= 0 ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {cf.operatingNet > 0 ? '+' : ''}
                    {formatAmount(cf.operatingNet, 2, baseCurrency)}
                  </span>
                </div>
                <div className="mt-2 space-y-1 font-mono text-[11px]">
                  <div className="flex justify-between">
                    <span className="font-sans text-slate-400">{t('chart.income')}</span>
                    <span className="text-emerald-300">+{formatAmount(cf.income, 2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-sans text-slate-400">{t('chart.expense')}</span>
                    <span className="text-rose-300">−{formatAmount(cf.expenses, 2)}</span>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    {t('monthlyClose.capitalFlow')}
                  </span>
                  <span
                    className={`font-mono text-xs font-semibold ${
                      cf.capitalNet >= 0 ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    {cf.capitalNet > 0 ? '+' : ''}
                    {formatAmount(cf.capitalNet, 2, baseCurrency)}
                  </span>
                </div>
                <div className="mt-2 space-y-1 font-mono text-[11px]">
                  <div className="flex justify-between">
                    <span className="font-sans text-slate-400">{t('monthlyClose.debtInflows')}</span>
                    <span className="text-emerald-300">+{formatAmount(cf.debtInflows, 2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-sans text-slate-400">{t('monthlyClose.debtOutflows')}</span>
                    <span className="text-rose-300">−{formatAmount(cf.debtOutflows, 2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-sans text-slate-400">{t('monthlyClose.invInflows')}</span>
                    <span className="text-emerald-300">+{formatAmount(cf.investmentInflows, 2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-sans text-slate-400">{t('monthlyClose.invOutflows')}</span>
                    <span className="text-rose-300">−{formatAmount(cf.investmentOutflows, 2)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Reconciliation Status Advisory Banner */}
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                snapshot.reconciliationStatus.allFresh
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
              }`}
            >
              <div className="flex items-center gap-2">
                {snapshot.reconciliationStatus.allFresh ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <Info className="h-4 w-4 shrink-0 text-amber-400" />
                )}
                <span>
                  {snapshot.reconciliationStatus.allFresh
                    ? t('monthlyClose.reconcileFreshHint')
                    : t('monthlyClose.reconcilePendingHint', {
                        pending:
                          snapshot.reconciliationStatus.dueCount +
                          snapshot.reconciliationStatus.neverCount,
                      })}
                </span>
              </div>
              <Link
                to="/reconcile"
                onClick={onClose}
                className="font-semibold underline underline-offset-2 hover:opacity-90"
              >
                {t('monthlyClose.goToReconcile')}
              </Link>
            </div>

            {/* Part B: Independent Planning Rollover to Next Month */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-200">
                    {t('monthlyClose.rolloverSectionTitle', { next: nextMonthLabel })}
                  </h2>
                  <p className="text-[11px] text-slate-400">{t('monthlyClose.rolloverSectionDesc')}</p>
                </div>
                {rolloverReview.lines.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => applyBulkRollover('discard')}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:bg-slate-800"
                    >
                      {t('monthlyClose.bulkDiscardAll')}
                    </button>
                    <button
                      type="button"
                      onClick={() => applyBulkRollover('rollover')}
                      className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/20"
                    >
                      {t('monthlyClose.bulkRolloverAll', { next: nextMonthLabel })}
                    </button>
                  </div>
                )}
              </div>

              {groupedLines.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-4 py-5 text-center text-xs text-slate-400">
                  {t('monthlyClose.noPendingPlanLines')}
                </div>
              ) : (
                <div className="space-y-3">
                  {groupedLines.map(({ groupKey, lines }) => (
                    <div key={groupKey} className="space-y-1.5">
                      <p className="text-[11px] font-semibold text-slate-400">
                        {t(ROLLOVER_GROUP_LABEL_KEY[groupKey])}
                      </p>
                      <div className="space-y-1.5">
                        {lines.map((line) => {
                          const dec = decisions[line.key] ?? {
                            action: 'discard' as const,
                            amount: line.pending,
                          };
                          const resolved = resolveRolloverDecision(line.pending, dec);
                          const isRolling = dec.action === 'rollover';

                          return (
                            <div
                              key={line.key}
                              className="rounded-xl border border-slate-800 bg-slate-950/60 p-3"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-slate-100">
                                    {line.categoryName}
                                    {line.parentName && (
                                      <span className="ml-1.5 text-[11px] font-normal text-slate-500">
                                        {line.parentName}
                                      </span>
                                    )}
                                  </p>
                                  <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                                    {t('monthlyClose.colPlanned')}: {formatAmount(line.planned, 2)} ·{' '}
                                    {t('monthlyClose.colActual')}: {formatAmount(line.actual, 2)} ·{' '}
                                    <span className="text-sky-300">
                                      {t('monthlyClose.pendingLabel')}: {formatAmount(line.pending, 2)}
                                    </span>
                                  </p>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateLineDecision(
                                          line.key,
                                          { action: 'discard' },
                                          line.pending,
                                        )
                                      }
                                      className={`rounded-md px-2.5 py-1 font-medium transition ${
                                        !isRolling
                                          ? 'bg-slate-800 text-slate-100'
                                          : 'text-slate-400 hover:text-slate-200'
                                      }`}
                                    >
                                      {t('monthlyClose.actionDiscard')}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateLineDecision(
                                          line.key,
                                          {
                                            action: 'rollover',
                                            amount:
                                              dec.amount > 0 ? dec.amount : line.pending,
                                          },
                                          line.pending,
                                        )
                                      }
                                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                                        isRolling
                                          ? 'bg-sky-500/20 text-sky-200'
                                          : 'text-slate-400 hover:text-slate-200'
                                      }`}
                                    >
                                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                                      {t('monthlyClose.actionRollover')}
                                    </button>
                                  </div>

                                  {isRolling && (
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      max={line.pending}
                                      aria-label={t('monthlyClose.rolloverAmountAria', {
                                        category: line.categoryName,
                                      })}
                                      value={dec.amount}
                                      onChange={(e) =>
                                        updateLineDecision(
                                          line.key,
                                          {
                                            action: 'rollover',
                                            amount: Math.min(
                                              line.pending,
                                              Math.max(0, Number(e.target.value) || 0),
                                            ),
                                          },
                                          line.pending,
                                        )
                                      }
                                      className="w-24 rounded-lg border border-sky-500/40 bg-slate-900 px-2 py-1 text-right font-mono text-xs text-sky-200 outline-none focus:border-sky-400"
                                    />
                                  )}
                                </div>
                              </div>
                              {isRolling && resolved.toRollover < line.pending - 0.005 && (
                                <p className="mt-1 text-[10px] text-slate-400">
                                  {t('monthlyClose.partialRolloverHint', {
                                    amount: formatAmount(resolved.toRollover, 2, baseCurrency),
                                    next: nextMonthLabel,
                                  })}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Optional Note */}
            <div>
              <label
                htmlFor="monthly-close-note"
                className="mb-1 block text-[11px] font-medium text-slate-300"
              >
                {t('common.noteOptional')}
              </label>
              <input
                id="monthly-close-note"
                type="text"
                value={extraNote}
                onChange={(e) => setExtraNote(e.target.value)}
                placeholder={t('monthlyClose.notePlaceholder')}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            {/* Footer Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3">
              <div className="text-[11px] text-slate-400">
                {rolloverTotals.rolledCount > 0
                  ? t('monthlyClose.footerRolloverSummary', {
                      count: rolloverTotals.rolledCount,
                      amount: formatAmount(rolloverTotals.totalRolledOver, 2, baseCurrency),
                      next: nextMonthLabel,
                    })
                  : t('monthlyClose.footerNoRollover')}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                >
                  <CalendarCheck2 className="h-3.5 w-3.5" />
                  {busy ? t('common.saving') : t('monthlyClose.confirmCloseBtn')}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
