import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CalendarCheck2, Info, Trash2, X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useConfirm } from './ConfirmDialogContext';
import { db } from '../db/database';
import { saveLocalRecord, softDeleteLocalRecord } from '../db/mutations';
import { getMonthLabelFull } from '../domain/annualPlan';
import { formatAmount, resolveExchangeRate } from '../domain/decimal';
import {
  buildMonthlyCloseTransaction,
  computeMonthlyCloseSummary,
  computeReservedSavingsByAccount,
  getDefaultCloseDate,
  parseMonthlyCloseNote,
  type MonthlyCloseMode,
} from '../domain/monthlyClose';
import {
  buildCategorySelectOptions,
  computeAccountBalances,
  isDualUnitTransfer,
  toDateInputValue,
} from '../domain/transactions';
import { useI18n } from '../i18n/I18nContext';
import type { Account, Category, ExchangeRate, Transaction } from '../types/domain';

interface MonthlyCloseModalProps {
  isOpen: boolean;
  year: number;
  month: number; // 1..12
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  exchangeRates: ExchangeRate[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function MonthlyCloseModal({
  isOpen,
  year,
  month,
  accounts,
  categories,
  transactions,
  exchangeRates,
  onClose,
  onSaved,
}: MonthlyCloseModalProps) {
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const baseCurrency = user?.base_currency ?? 'USD';
  const dialogRef = useRef<HTMLDialogElement | null>(null);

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

  const liveBalances = useMemo(
    () => computeAccountBalances(accounts, transactions),
    [accounts, transactions],
  );

  const reservedByAcc = useMemo(
    () => computeReservedSavingsByAccount(accounts, categories, transactions),
    [accounts, categories, transactions],
  );

  const direction: 'surplus' | 'deficit' = summary.unallocatedNet >= 0 ? 'surplus' : 'deficit';

  const [mode, setMode] = useState<MonthlyCloseMode>('reserve_same_account');
  const [bankAccountId, setBankAccountId] = useState('');
  const [savingsAccountId, setSavingsAccountId] = useState('');
  const [savingsCategoryId, setSavingsCategoryId] = useState('');
  const [amount, setAmount] = useState('');
  const [toAmount, setToAmount] = useState('');
  const [date, setDate] = useState('');
  const [manualRate, setManualRate] = useState('');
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
    if (!isOpen) return;
    setError(null);
    setMode('reserve_same_account');
    setBankAccountId(bankCashAccounts[0]?.id ?? '');
    setSavingsAccountId(savingsAccounts[0]?.id ?? '');

    const defaultSavCat =
      savingsCategoryOptions.find((o) => o.label.toLowerCase().includes('general savings')) ??
      savingsCategoryOptions[0];
    setSavingsCategoryId(defaultSavCat?.id ?? '');

    const suggestedAbs = Math.abs(summary.unallocatedNet);
    setAmount(suggestedAbs > 0.005 ? suggestedAbs.toFixed(2) : '');
    setToAmount('');
    setDate(getDefaultCloseDate(year, month));
    setManualRate('');
    setExtraNote('');
  }, [
    isOpen,
    year,
    month,
    summary.unallocatedNet,
    bankCashAccounts,
    savingsAccounts,
    savingsCategoryOptions,
  ]);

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

  const monthLabel = `${getMonthLabelFull(month, locale)} ${year}`;
  const selectedReserved = bankAccount ? (reservedByAcc.get(bankAccount.id) ?? 0) : 0;
  const selectedBankBalance = bankAccount ? (liveBalances.get(bankAccount.id) ?? 0) : 0;

  async function handleUndoClose(tx: Transaction) {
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

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    if (!bankAccount) {
      setError(t('monthlyClose.errNeedBank'));
      return;
    }
    if (mode === 'transfer_savings_account' && !savingsAccount) {
      setError(t('monthlyClose.errNeedSavings'));
      return;
    }

    setBusy(true);
    setError(null);
    try {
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
        return;
      }

      await saveLocalRecord('transactions', built.transaction, db);
      const amtStr = formatAmount(
        amount,
        effectiveFromAcc?.precision ?? 2,
        effectiveFromAcc?.currency_unit,
      );
      const msgKey =
        direction === 'surplus'
          ? mode === 'reserve_same_account'
            ? 'monthlyClose.noticeClosedSurplusReserve'
            : 'monthlyClose.noticeClosedSurplusTransfer'
          : mode === 'reserve_same_account'
            ? 'monthlyClose.noticeClosedDeficitReserve'
            : 'monthlyClose.noticeClosedDeficitTransfer';
      onSaved(t(msgKey, { month: monthLabel, amount: amtStr }));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('monthlyClose.errSave'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="monthly-close-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      className="m-auto w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl backdrop:bg-slate-950/75"
    >
      <div className="flex max-h-[88vh] flex-col">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300">
              <CalendarCheck2 className="h-4 w-4" />
            </div>
            <div>
              <h1 id="monthly-close-modal-title" className="text-sm font-semibold text-slate-100">
                {t('monthlyClose.title', { month: monthLabel })}
              </h1>
              <p className="text-[11px] text-slate-400">{t('monthlyClose.subtitle')}</p>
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

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Month Summary */}
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3 sm:grid-cols-4">
            <div>
              <p className="text-[10px] uppercase tracking-wider text-slate-500">
                {t('dashboard.tabIncome')}
              </p>
              <p className="mt-0.5 font-mono text-xs font-semibold text-emerald-300">
                {formatAmount(summary.income, 2, baseCurrency)}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-slate-500">
                {t('dashboard.tabExpenses')}
              </p>
              <p className="mt-0.5 font-mono text-xs font-semibold text-rose-300">
                {formatAmount(summary.expenses, 2, baseCurrency)}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-slate-500">
                {t('monthlyClose.goals')}
              </p>
              <p className="mt-0.5 font-mono text-xs font-semibold text-sky-300">
                {formatAmount(summary.goalsTotal, 2, baseCurrency)}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-slate-500">
                {t('monthlyClose.unallocated')}
              </p>
              <p
                className={`mt-0.5 font-mono text-xs font-semibold ${
                  summary.unallocatedNet >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {summary.unallocatedNet > 0 ? '+' : ''}
                {formatAmount(summary.unallocatedNet, 2, baseCurrency)}
              </p>
            </div>
          </div>

          {/* Already closed warning */}
          {summary.existingCloses.length > 0 && (
            <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">
              <p className="font-semibold">
                {t(
                  summary.existingCloses.length === 1
                    ? 'monthlyClose.alreadyClosedOne'
                    : 'monthlyClose.alreadyClosedMany',
                  { count: summary.existingCloses.length },
                )}
              </p>
              <ul className="space-y-1.5">
                {summary.existingCloses.map((tx) => {
                  const parsed = parseMonthlyCloseNote(tx.note);
                  const acc = accounts.find((a) => a.id === tx.account_id);
                  return (
                    <li
                      key={tx.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-slate-950/60 px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-100">
                          {parsed?.kind === 'reserve_surplus' && t('monthlyClose.kindReserveSurplus')}
                          {parsed?.kind === 'transfer_surplus' && t('monthlyClose.kindTransferSurplus')}
                          {parsed?.kind === 'draw_reserved' && t('monthlyClose.kindDrawReserved')}
                          {parsed?.kind === 'draw_savings' && t('monthlyClose.kindDrawSavings')}
                        </p>
                        <p className="text-slate-400">
                          {toDateInputValue(tx.transaction_date)} ·{' '}
                          {formatAmount(tx.amount, acc?.precision ?? 2, acc?.currency_unit)}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleUndoClose(tx)}
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/20"
                      >
                        <Trash2 className="h-3 w-3" />
                        {t('common.undo')}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {/* Mode toggle */}
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-300">
                {t('monthlyClose.modeQuestion')}
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setMode('reserve_same_account')}
                  className={`rounded-xl border px-3 py-2.5 text-left text-xs transition ${
                    mode === 'reserve_same_account'
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <p className="font-semibold">{t('monthlyClose.modeReserveTitle')}</p>
                  <p className="mt-0.5 text-[10px] opacity-80">
                    {t('monthlyClose.modeReserveHint')}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('transfer_savings_account')}
                  className={`rounded-xl border px-3 py-2.5 text-left text-xs transition ${
                    mode === 'transfer_savings_account'
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <p className="font-semibold">{t('monthlyClose.modeTransferTitle')}</p>
                  <p className="mt-0.5 text-[10px] opacity-80">
                    {t('monthlyClose.modeTransferHint')}
                  </p>
                </button>
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-sky-500/25 bg-sky-500/5 px-3 py-2 text-[11px] text-sky-200/90">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span>
                {direction === 'surplus' ? (
                  <>
                    <strong>{t('monthlyClose.surplusStrong')}</strong> {t('monthlyClose.surplusHint')}
                  </>
                ) : (
                  <>
                    <strong>{t('monthlyClose.deficitStrong')}</strong> {t('monthlyClose.deficitHint')}
                  </>
                )}
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="mc-bank-acc" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('monthlyClose.bankAccount')}
                </label>
                <select
                  id="mc-bank-acc"
                  required
                  value={bankAccountId}
                  onChange={(e) => setBankAccountId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                >
                  {bankCashAccounts.length === 0 && (
                    <option value="">{t('monthlyClose.noBankAccount')}</option>
                  )}
                  {bankCashAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency_unit})
                    </option>
                  ))}
                </select>
                {bankAccount && mode === 'reserve_same_account' && (
                  <p className="mt-1 text-[10px] text-slate-400">
                    {t('common.balance')}:{' '}
                    {formatAmount(selectedBankBalance, bankAccount.precision, bankAccount.currency_unit)}{' '}
                    · {t('accounts.reserved')}{' '}
                    {formatAmount(selectedReserved, bankAccount.precision, bankAccount.currency_unit)}
                  </p>
                )}
              </div>

              {mode === 'transfer_savings_account' && (
                <div>
                  <label htmlFor="mc-sav-acc" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('monthlyClose.savingsAccount')}
                  </label>
                  <select
                    id="mc-sav-acc"
                    required
                    value={savingsAccountId}
                    onChange={(e) => setSavingsAccountId(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                  >
                    {savingsAccounts.length === 0 && (
                      <option value="">{t('monthlyClose.noSavingsAccount')}</option>
                    )}
                    {savingsAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({acc.currency_unit})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {direction === 'surplus' && (
                <div className={mode === 'reserve_same_account' ? '' : 'sm:col-span-2'}>
                  <label htmlFor="mc-sav-cat" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('monthlyClose.savingsCategory')}
                  </label>
                  <select
                    id="mc-sav-cat"
                    required
                    value={savingsCategoryId}
                    onChange={(e) => setSavingsCategoryId(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                  >
                    {savingsCategoryOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="mc-amount" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('common.amount')} ({effectiveFromAcc?.currency_unit ?? baseCurrency})
                </label>
                <input
                  id="mc-amount"
                  type="text"
                  inputMode="decimal"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label htmlFor="mc-date" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('monthlyClose.closingDate')}
                </label>
                <input
                  id="mc-date"
                  type="date"
                  required
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {dualUnit && effectiveToAcc && (
              <div>
                <label htmlFor="mc-to-amount" className="mb-1 block text-xs font-medium text-amber-200">
                  {t('common.amountReceived', { unit: effectiveToAcc.currency_unit })}
                </label>
                <input
                  id="mc-to-amount"
                  type="text"
                  inputMode="decimal"
                  required
                  value={toAmount}
                  onChange={(e) => setToAmount(e.target.value)}
                  className="w-full rounded-lg border border-amber-500/40 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-amber-400"
                />
              </div>
            )}

            {missingBaseRate && effectiveFromAcc && (
              <div>
                <label htmlFor="mc-fx" className="mb-1 block text-xs font-medium text-amber-200">
                  {t('monthlyClose.exchangeRateLabel', {
                    from: effectiveFromAcc.currency_unit,
                    to: baseCurrency,
                  })}
                </label>
                <input
                  id="mc-fx"
                  type="text"
                  inputMode="decimal"
                  required
                  value={manualRate}
                  onChange={(e) => setManualRate(e.target.value)}
                  className="w-full rounded-lg border border-amber-500/40 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-amber-400"
                />
              </div>
            )}

            <div>
              <label htmlFor="mc-note" className="mb-1 block text-xs font-medium text-slate-300">
                {t('common.noteOptional')}
              </label>
              <input
                id="mc-note"
                type="text"
                value={extraNote}
                onChange={(e) => setExtraNote(e.target.value)}
                placeholder={t('monthlyClose.notePlaceholder')}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-800 pt-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
              >
                {busy
                  ? t('common.saving')
                  : direction === 'surplus'
                    ? t('monthlyClose.confirmSurplus')
                    : t('monthlyClose.confirmDeficit')}
              </button>
            </div>
          </form>
        </div>
      </div>
    </dialog>
  );
}
