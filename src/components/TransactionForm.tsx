import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, ArrowLeftRight, Info } from 'lucide-react';
import { getErrorMessage } from '../api/errors';
import { db } from '../db/database';
import { saveLocalRecord } from '../db/mutations';
import type { QuickAddFormState } from '../domain/aiQuickAdd';
import { getMonthLabelShort } from '../domain/annualPlan';
import { getCategoryTypeLabel } from '../domain/currencies';
import { formatAmount, formatDecimalForInput, formatRatePreview } from '../domain/decimal';
import {
  buildGroupedAccountOptions,
  buildGroupedCategoryOptions,
  calculateImplicitRate,
  computeAccountBalances,
  computeCategoryMonthRemaining,
  getCurrentYearMonth,
  getTodayDateInputValue,
  getTransferCategoryContext,
  isDualUnitTransfer,
  resolveFrozenRateForTransaction,
  toDateInputValue,
  validateAndBuildTransaction,
} from '../domain/transactions';
import type { TranslationKey } from '../i18n';
import { useI18n } from '../i18n/I18nContext';
import type { Account, AnnualPlan, Category, CategoryType, ExchangeRate, Transaction } from '../types/domain';
import { AccountCombobox } from './AccountCombobox';
import { CategoryCombobox } from './CategoryCombobox';
import type { QuickAddDefaultType } from './QuickAddContext';

export const LAST_ACCOUNT_STORAGE_KEY = 'pf_last_quick_add_account';

const TYPE_OPTIONS: Array<{
  value: QuickAddDefaultType;
  labelKey: TranslationKey;
  activeClass: string;
}> = [
  {
    value: 'expense',
    labelKey: 'txType.expense',
    activeClass: 'bg-rose-500/20 text-rose-300 ring-1 ring-inset ring-rose-500/40',
  },
  {
    value: 'income',
    labelKey: 'txType.income',
    activeClass: 'bg-emerald-500/20 text-emerald-300 ring-1 ring-inset ring-emerald-500/40',
  },
  {
    value: 'transfer',
    labelKey: 'txType.transfer',
    activeClass: 'bg-sky-500/20 text-sky-300 ring-1 ring-inset ring-sky-500/40',
  },
];

export interface TransactionFormProps {
  userId: string;
  baseCurrency: string;
  accounts: Account[];
  categories: Category[];
  exchangeRates: ExchangeRate[];
  transactions: Transaction[];
  annualPlans: AnnualPlan[];
  editingTransaction?: Transaction | null;
  defaultType?: QuickAddDefaultType;
  defaultDate?: string;
  defaultAccountId?: string;
  initialDraft?: QuickAddFormState | null;
  resetSignal?: string | number;
  autoFocusAmount?: boolean;
  submitLabel: string;
  secondaryLabel: string;
  onSecondaryAction: () => void;
  onSaved: (record: Transaction) => void;
}

export function TransactionForm({
  userId,
  baseCurrency,
  accounts,
  categories,
  exchangeRates,
  transactions,
  annualPlans,
  editingTransaction = null,
  defaultType = 'expense',
  defaultDate,
  defaultAccountId,
  initialDraft = null,
  resetSignal,
  autoFocusAmount = false,
  submitLabel,
  secondaryLabel,
  onSecondaryAction,
  onSaved,
}: TransactionFormProps) {
  const { t, locale } = useI18n();
  const fieldPrefix = useId();
  const amountInputRef = useRef<HTMLInputElement | null>(null);

  const accountBalances = useMemo(
    () => computeAccountBalances(accounts, transactions),
    [accounts, transactions],
  );

  const activeAccounts = useMemo(() => {
    const includedIds = new Set<string>();
    if (editingTransaction) {
      includedIds.add(editingTransaction.account_id);
      if (editingTransaction.to_account_id) includedIds.add(editingTransaction.to_account_id);
    }
    return accounts
      .filter((a) => !a.is_archived || includedIds.has(a.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [accounts, editingTransaction]);

  const [type, setType] = useState<QuickAddDefaultType>(initialDraft?.type ?? defaultType);
  const [accountId, setAccountId] = useState(initialDraft?.accountId ?? '');
  const [toAccountId, setToAccountId] = useState(initialDraft?.toAccountId ?? '');
  const [categoryId, setCategoryId] = useState(initialDraft?.categoryId ?? '');
  const [amount, setAmount] = useState(initialDraft?.amount ?? '');
  const [toAmount, setToAmount] = useState(initialDraft?.toAmount ?? '');
  const [manualFrozenRate, setManualFrozenRate] = useState('');
  const [transactionDate, setTransactionDate] = useState(
    initialDraft?.transactionDate ?? defaultDate ?? getTodayDateInputValue(),
  );
  const [note, setNote] = useState(initialDraft?.note ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Initialize or reset form state
  useEffect(() => {
    setError(null);
    setSaving(false);

    if (initialDraft) {
      setType(initialDraft.type);
      setAccountId(initialDraft.accountId);
      setToAccountId(initialDraft.toAccountId);
      setCategoryId(initialDraft.categoryId);
      setAmount(initialDraft.amount);
      setToAmount(initialDraft.toAmount);
      setManualFrozenRate('');
      setTransactionDate(initialDraft.transactionDate || getTodayDateInputValue());
      setNote(initialDraft.note);
      if (autoFocusAmount) {
        requestAnimationFrame(() => amountInputRef.current?.focus());
      }
      return;
    }

    if (editingTransaction) {
      const txType: QuickAddDefaultType =
        editingTransaction.type === 'income' || editingTransaction.type === 'transfer'
          ? editingTransaction.type
          : 'expense';
      const editFromAcc = accounts.find((a) => a.id === editingTransaction.account_id);
      const editToAcc = editingTransaction.to_account_id
        ? accounts.find((a) => a.id === editingTransaction.to_account_id)
        : undefined;
      setType(txType);
      setAccountId(editingTransaction.account_id);
      setToAccountId(editingTransaction.to_account_id ?? '');
      setCategoryId(editingTransaction.category_id ?? '');
      setAmount(formatDecimalForInput(editingTransaction.amount, editFromAcc?.precision));
      setToAmount(
        editingTransaction.to_amount
          ? formatDecimalForInput(editingTransaction.to_amount, editToAcc?.precision)
          : '',
      );
      setManualFrozenRate(formatDecimalForInput(editingTransaction.frozen_exchange_rate, 8));
      setTransactionDate(toDateInputValue(editingTransaction.transaction_date));
      setNote(editingTransaction.note);
      if (autoFocusAmount) {
        requestAnimationFrame(() => amountInputRef.current?.focus());
      }
      return;
    }

    const storedAccId =
      typeof window !== 'undefined' ? window.localStorage.getItem(LAST_ACCOUNT_STORAGE_KEY) : null;
    const initialSourceOptions = buildGroupedAccountOptions(activeAccounts, {
      excludeTypes: defaultType === 'expense' ? ['investment'] : undefined,
    }).flatMap((g) => g.options);
    const defaultFrom =
      initialSourceOptions.find((a) => a.id === defaultAccountId)?.id ??
      initialSourceOptions.find((a) => a.id === storedAccId)?.id ??
      initialSourceOptions[0]?.id ??
      '';
    const defaultTo = activeAccounts.find((a) => a.id !== defaultFrom)?.id ?? '';

    setType(defaultType);
    setAccountId(defaultFrom);
    setToAccountId(defaultTo);
    setCategoryId('');
    setAmount('');
    setToAmount('');
    setManualFrozenRate('');
    setTransactionDate(defaultDate ?? getTodayDateInputValue());
    setNote('');
    if (autoFocusAmount) {
      requestAnimationFrame(() => amountInputRef.current?.focus());
    }
  }, [
    resetSignal,
    initialDraft,
    editingTransaction,
    defaultType,
    defaultDate,
    defaultAccountId,
    activeAccounts.length,
    autoFocusAmount,
  ]);

  const sourceAccountGroups = useMemo(() => {
    const includeIds: string[] = [];
    if (editingTransaction?.account_id) includeIds.push(editingTransaction.account_id);
    return buildGroupedAccountOptions(accounts, {
      includeIds,
      excludeTypes: type === 'expense' ? ['investment'] : undefined,
    });
  }, [accounts, editingTransaction?.account_id, type, locale]);

  const sourceAccountOptions = useMemo(
    () => sourceAccountGroups.flatMap((g) => g.options),
    [sourceAccountGroups],
  );

  // If switching to expense (or accounts change) leaves an invalid source account selected, fall back to the first eligible option
  useEffect(() => {
    if (sourceAccountOptions.length === 0) return;
    if (!accountId || !sourceAccountOptions.some((opt) => opt.id === accountId)) {
      setAccountId(sourceAccountOptions[0].id);
      setManualFrozenRate('');
    }
  }, [sourceAccountOptions, accountId]);

  const fromAccount = useMemo(
    () => activeAccounts.find((a) => a.id === accountId) ?? null,
    [activeAccounts, accountId],
  );
  const toAccount = useMemo(
    () => activeAccounts.find((a) => a.id === toAccountId) ?? null,
    [activeAccounts, toAccountId],
  );

  const destinationAccountGroups = useMemo(() => {
    const includeIds: string[] = [];
    if (editingTransaction?.to_account_id) includeIds.push(editingTransaction.to_account_id);
    return buildGroupedAccountOptions(accounts, {
      includeIds,
      excludeIds: accountId ? [accountId] : undefined,
    });
  }, [accounts, editingTransaction?.to_account_id, accountId, locale]);

  const destinationOptions = useMemo(
    () => destinationAccountGroups.flatMap((g) => g.options),
    [destinationAccountGroups],
  );

  // Keep destination distinct from source when switching to transfer or changing source
  useEffect(() => {
    if (type !== 'transfer') return;
    if (!toAccountId || toAccountId === accountId) {
      const next = destinationOptions[0];
      setToAccountId(next?.id ?? '');
    }
  }, [type, accountId, toAccountId, destinationOptions]);

  const monthlyClosings = useLiveQuery(
    () => db.monthlyClosings.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );

  const dualUnit = type === 'transfer' && isDualUnitTransfer(fromAccount, toAccount);
  const transferCategoryCtx =
    type === 'transfer' ? getTransferCategoryContext(fromAccount, toAccount) : null;
  const goalCategoryType: CategoryType | null = transferCategoryCtx?.categoryType ?? null;

  const categoryTypeNeeded: CategoryType | null =
    type === 'transfer' ? goalCategoryType : type;

  const categoryGroups = useMemo(() => {
    if (!categoryTypeNeeded) return [];
    const includeArchived = editingTransaction?.category_id ? [editingTransaction.category_id] : [];
    return buildGroupedCategoryOptions(categories, categoryTypeNeeded, includeArchived);
  }, [categories, categoryTypeNeeded, editingTransaction?.category_id]);

  const categoryOptions = useMemo(
    () => categoryGroups.flatMap((g) => g.options),
    [categoryGroups],
  );

  // Reset category if it no longer belongs to the selected type
  useEffect(() => {
    if (!categoryTypeNeeded) {
      if (categoryId) setCategoryId('');
      return;
    }
    if (categoryId && !categoryOptions.some((o) => o.id === categoryId)) {
      setCategoryId('');
    }
  }, [categoryTypeNeeded, categoryOptions, categoryId]);

  const selectedCategoryPeriod = useMemo(() => {
    const match = /^(\d{4})-(\d{2})/.exec(transactionDate.trim());
    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      if (Number.isFinite(year) && Number.isFinite(month) && month >= 1 && month <= 12) {
        return { year, month };
      }
    }
    return getCurrentYearMonth();
  }, [transactionDate]);

  const isSelectedPeriodClosed = useMemo(
    () =>
      monthlyClosings.some(
        (c) =>
          c.year === selectedCategoryPeriod.year && c.month === selectedCategoryPeriod.month,
      ),
    [monthlyClosings, selectedCategoryPeriod.year, selectedCategoryPeriod.month],
  );

  const categoryRemaining = useMemo(() => {
    if (!categoryId || !categoryTypeNeeded) return null;
    return computeCategoryMonthRemaining({
      categoryId,
      year: selectedCategoryPeriod.year,
      month: selectedCategoryPeriod.month,
      annualPlans,
      transactions,
      flowDirection: transferCategoryCtx?.direction === 'inflow' ? 'inflow' : 'default',
      accounts,
    });
  }, [
    categoryId,
    categoryTypeNeeded,
    selectedCategoryPeriod,
    annualPlans,
    transactions,
    transferCategoryCtx?.direction,
    accounts,
  ]);

  const categoryRemainingPeriodLabel = `${getMonthLabelShort(selectedCategoryPeriod.month, locale)} ${selectedCategoryPeriod.year}`;

  const implicitRatePreview = useMemo(() => {
    if (!dualUnit) return null;
    const raw = calculateImplicitRate(amount, toAmount);
    return raw ? Number(raw) : null;
  }, [dualUnit, amount, toAmount]);

  const frozenRateResolution = useMemo(() => {
    if (!fromAccount) return null;
    return resolveFrozenRateForTransaction({
      type,
      fromAccount,
      toAccount,
      amount,
      toAmount: dualUnit ? toAmount : null,
      baseCurrency,
      exchangeRates,
    });
  }, [fromAccount, toAccount, type, amount, toAmount, dualUnit, baseCurrency, exchangeRates]);

  const showFrozenRateField =
    fromAccount !== null &&
    fromAccount.currency_unit.trim().toUpperCase() !== baseCurrency.trim().toUpperCase();

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const buildResult = validateAndBuildTransaction(
      {
        userId,
        type,
        accountId,
        toAccountId: type === 'transfer' ? toAccountId : null,
        categoryId: categoryTypeNeeded ? categoryId || null : null,
        amount,
        toAmount: dualUnit ? toAmount : null,
        frozenExchangeRate: manualFrozenRate.trim() ? manualFrozenRate.trim() : null,
        transactionDate,
        note,
        existing: editingTransaction ?? undefined,
      },
      {
        accounts,
        categories,
        exchangeRates,
        baseCurrency,
      },
    );

    if (buildResult.error || !buildResult.record) {
      setError(buildResult.error ?? t('quickAdd.saveFailed'));
      return;
    }

    setSaving(true);
    try {
      await saveLocalRecord('transactions', buildResult.record);
      try {
        window.localStorage.setItem(LAST_ACCOUNT_STORAGE_KEY, buildResult.record.account_id);
      } catch {
        // ignore storage quota errors
      }
      onSaved(buildResult.record);
    } catch (err) {
      setError(getErrorMessage(err, t('quickAdd.saveError')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Segmented Transaction Type */}
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
        {TYPE_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => {
              setType(opt.value);
              setError(null);
            }}
            className={`rounded-lg py-2 text-xs font-semibold transition ${
              type === opt.value
                ? opt.activeClass
                : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
            }`}
          >
            {t(opt.labelKey)}
          </button>
        ))}
      </div>

      {/* Primary Amount + Account */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${fieldPrefix}-amount`} className="mb-1 block text-xs font-medium text-slate-300">
            {type === 'transfer' ? t('quickAdd.amountSent') : t('common.amount')}
            {fromAccount && (
              <span className="ml-1 font-mono text-[11px] text-slate-400">
                ({fromAccount.currency_unit.toUpperCase()})
              </span>
            )}
          </label>
          <input
            ref={amountInputRef}
            id={`${fieldPrefix}-amount`}
            type="text"
            inputMode="decimal"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={
              fromAccount && fromAccount.precision > 0
                ? `0.${'0'.repeat(Math.min(fromAccount.precision, 8))}`
                : '0'
            }
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-base font-semibold text-slate-100 outline-none focus:border-emerald-500"
          />
        </div>

        <div>
          <label htmlFor={`${fieldPrefix}-account`} className="mb-1 block text-xs font-medium text-slate-300">
            {type === 'transfer' ? t('quickAdd.fromAccount') : t('common.account')}
          </label>
          <AccountCombobox
            id={`${fieldPrefix}-account`}
            required
            groups={sourceAccountGroups}
            value={accountId}
            onChange={(nextId) => {
              setAccountId(nextId);
              setManualFrozenRate('');
            }}
            placeholder={t('quickAdd.selectAccount')}
          />
          {fromAccount && (
            <p className="mt-1 flex items-center justify-between gap-2 px-0.5 text-[11px] text-slate-400">
              <span>{t('common.balance')}</span>
              <span className="font-mono tabular-nums text-slate-300">
                {formatAmount(
                  accountBalances.get(fromAccount.id) ?? 0,
                  fromAccount.precision,
                  fromAccount.currency_unit,
                )}
              </span>
            </p>
          )}
        </div>
      </div>

      {/* Transfer Destination */}
      {type === 'transfer' && (
        <div className="space-y-3 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3">
          <div>
            <label
              htmlFor={`${fieldPrefix}-to-account`}
              className="mb-1 block text-xs font-medium text-slate-300"
            >
              {t('quickAdd.toAccount')}
            </label>
            {destinationOptions.length === 0 ? (
              <p className="text-xs text-amber-300">{t('quickAdd.addSecondAccount')}</p>
            ) : (
              <>
                <AccountCombobox
                  id={`${fieldPrefix}-to-account`}
                  required
                  groups={destinationAccountGroups}
                  value={toAccountId}
                  onChange={(nextId) => {
                    setToAccountId(nextId);
                    setManualFrozenRate('');
                  }}
                  placeholder={t('quickAdd.selectAccount')}
                />
                {toAccount && (
                  <p className="mt-1 flex items-center justify-between gap-2 px-0.5 text-[11px] text-slate-400">
                    <span>{t('common.balance')}</span>
                    <span className="font-mono tabular-nums text-slate-300">
                      {formatAmount(
                        accountBalances.get(toAccount.id) ?? 0,
                        toAccount.precision,
                        toAccount.currency_unit,
                      )}
                    </span>
                  </p>
                )}
              </>
            )}
          </div>

          {dualUnit && toAccount && fromAccount && (
            <div className="space-y-2">
              <div>
                <label
                  htmlFor={`${fieldPrefix}-to-amount`}
                  className="mb-1 block text-xs font-medium text-sky-300"
                >
                  {t('common.amountReceived', { unit: toAccount.currency_unit.toUpperCase() })}
                </label>
                <input
                  id={`${fieldPrefix}-to-amount`}
                  type="text"
                  inputMode="decimal"
                  required
                  value={toAmount}
                  onChange={(e) => setToAmount(e.target.value)}
                  placeholder={
                    toAccount.precision > 0
                      ? `0.${'0'.repeat(Math.min(toAccount.precision, 8))}`
                      : '0'
                  }
                  className="w-full rounded-lg border border-sky-500/40 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-sky-400"
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-sky-500/20 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
                <span className="inline-flex items-center gap-1.5">
                  <ArrowLeftRight className="h-3.5 w-3.5 text-sky-400" />
                  {t('quickAdd.implicitRate')}
                </span>
                <span className="font-mono font-semibold">
                  {implicitRatePreview
                    ? `1 ${toAccount.currency_unit.toUpperCase()} = ${formatRatePreview(implicitRatePreview)} ${fromAccount.currency_unit.toUpperCase()}`
                    : '—'}
                </span>
              </div>
            </div>
          )}

          {goalCategoryType && toAccount && transferCategoryCtx ? (
            <div>
              <label
                htmlFor={`${fieldPrefix}-goal-category`}
                className="mb-1 flex flex-wrap items-center justify-between gap-1 text-xs font-medium text-slate-300"
              >
                <span>
                  {t('quickAdd.goalCategory')}{' '}
                  <span className="text-slate-500">
                    {t('quickAdd.goalCategoryMeta', {
                      opt: t('common.optional'),
                      type: getCategoryTypeLabel(goalCategoryType, locale),
                    })}
                  </span>
                </span>
                {transferCategoryCtx.categoryType === 'investment' && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      transferCategoryCtx.direction === 'inflow'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-sky-500/15 text-sky-300'
                    }`}
                  >
                    {transferCategoryCtx.direction === 'inflow'
                      ? t('quickAdd.invInflowBadge')
                      : t('quickAdd.invOutflowBadge')}
                  </span>
                )}
              </label>
              <CategoryCombobox
                id={`${fieldPrefix}-goal-category`}
                groups={categoryGroups}
                value={categoryId}
                onChange={setCategoryId}
                allowEmpty
                emptyLabel={t('quickAdd.noGoalLink')}
                placeholder={t('quickAdd.noGoalLink')}
              />
              {categoryRemaining && (
                <p className="mt-1 flex items-center justify-between gap-2 px-0.5 text-[11px] text-slate-400">
                  <span>{t('quickAdd.categoryRemaining', { period: categoryRemainingPeriodLabel })}</span>
                  {!categoryRemaining.hasPlan && categoryRemaining.actual === 0 ? (
                    <span className="text-slate-500">{t('common.noPlan')}</span>
                  ) : (
                    <span
                      className={`font-mono tabular-nums ${
                        categoryRemaining.remaining < 0
                          ? 'text-rose-400'
                          : categoryRemaining.remaining > 0
                            ? 'text-emerald-400'
                            : 'text-slate-300'
                      }`}
                    >
                      {formatAmount(categoryRemaining.remaining, 2, baseCurrency)}
                    </span>
                  )}
                </p>
              )}
            </div>
          ) : (
            <p className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Info className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              {t('quickAdd.neutralTransferHint')}
            </p>
          )}
        </div>
      )}

      {isSelectedPeriodClosed && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span>{t('quickAdd.closedMonthWarning', { period: categoryRemainingPeriodLabel })}</span>
        </div>
      )}

      {/* Category for Income / Expense */}
      {type !== 'transfer' && (
        <div>
          <label htmlFor={`${fieldPrefix}-category`} className="mb-1 block text-xs font-medium text-slate-300">
            {t('common.category')}
          </label>
          <CategoryCombobox
            id={`${fieldPrefix}-category`}
            required
            groups={categoryGroups}
            value={categoryId}
            onChange={setCategoryId}
            placeholder={t('quickAdd.selectCategoryType', { type: getCategoryTypeLabel(type, locale).toLowerCase() })}
          />
          {categoryRemaining && (
            <p className="mt-1 flex items-center justify-between gap-2 px-0.5 text-[11px] text-slate-400">
              <span>{t('quickAdd.categoryRemaining', { period: categoryRemainingPeriodLabel })}</span>
              {!categoryRemaining.hasPlan && categoryRemaining.actual === 0 ? (
                <span className="text-slate-500">{t('common.noPlan')}</span>
              ) : (
                <span
                  className={`font-mono tabular-nums ${
                    categoryRemaining.remaining < 0
                      ? 'text-rose-400'
                      : categoryRemaining.remaining > 0
                        ? 'text-emerald-400'
                        : 'text-slate-300'
                  }`}
                >
                  {formatAmount(categoryRemaining.remaining, 2, baseCurrency)}
                </span>
              )}
            </p>
          )}
          {categoryOptions.length === 0 && (
            <p className="mt-1 text-[11px] text-amber-300">
              {t('quickAdd.noCategoriesForType', { type: getCategoryTypeLabel(type, locale).toLowerCase() })}
            </p>
          )}
        </div>
      )}

      {/* Frozen Historical Exchange Rate (for non-base accounts) */}
      {showFrozenRateField && fromAccount && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`${fieldPrefix}-frozen-rate`}
              className="text-xs font-medium text-slate-300"
            >
              {t('quickAdd.frozenRateLabel', {
                from: fromAccount.currency_unit.toUpperCase(),
                to: baseCurrency.toUpperCase(),
              })}
            </label>
            {frozenRateResolution?.rate && !manualFrozenRate && (
              <span className="text-[11px] text-emerald-400">
                {frozenRateResolution.source === 'indirect' &&
                frozenRateResolution.path &&
                frozenRateResolution.path.length > 2
                  ? t('quickAdd.autoRateIndirect', {
                      rate: formatRatePreview(Number(frozenRateResolution.rate)),
                      path: frozenRateResolution.path.slice(1, -1).join(' → '),
                    })
                  : t('quickAdd.autoRate', {
                      rate: formatRatePreview(Number(frozenRateResolution.rate)),
                    })}
              </span>
            )}
          </div>
          <input
            id={`${fieldPrefix}-frozen-rate`}
            type="text"
            inputMode="decimal"
            value={manualFrozenRate}
            onChange={(e) => setManualFrozenRate(e.target.value)}
            placeholder={
              frozenRateResolution?.rate
                ? t('quickAdd.autoFrozenPlaceholder', { rate: frozenRateResolution.rate })
                : t('quickAdd.enterRatePlaceholder')
            }
            className={`mt-1.5 w-full rounded-lg border bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-emerald-500 ${
              !frozenRateResolution?.rate && !manualFrozenRate
                ? 'border-amber-500/50'
                : 'border-slate-700'
            }`}
          />
          {!frozenRateResolution?.rate && !manualFrozenRate ? (
            <p className="mt-1 text-[11px] text-amber-300">
              {t('quickAdd.missingFrozenRate', {
                from: fromAccount.currency_unit.toUpperCase(),
                to: baseCurrency.toUpperCase(),
              })}
            </p>
          ) : (
            <p className="mt-1 text-[11px] text-slate-500">{t('quickAdd.frozenRateHint')}</p>
          )}
        </div>
      )}

      {/* Date + Note */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${fieldPrefix}-date`} className="mb-1 block text-xs font-medium text-slate-300">
            {t('common.date')}
          </label>
          <input
            id={`${fieldPrefix}-date`}
            type="date"
            required
            value={transactionDate}
            onChange={(e) => setTransactionDate(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
          />
        </div>

        <div>
          <label htmlFor={`${fieldPrefix}-note`} className="mb-1 block text-xs font-medium text-slate-300">
            {t('common.note')} <span className="text-slate-500">({t('common.optional')})</span>
          </label>
          <input
            id={`${fieldPrefix}-note`}
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('quickAdd.notePlaceholder')}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onSecondaryAction}
          disabled={saving}
          className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800 disabled:opacity-60"
        >
          {secondaryLabel}
        </button>
        <button
          type="submit"
          disabled={saving || (type === 'transfer' && destinationOptions.length === 0)}
          className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
        >
          {saving ? t('common.saving') : submitLabel}
        </button>
      </div>
    </form>
  );
}
