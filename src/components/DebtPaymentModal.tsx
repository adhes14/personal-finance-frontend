import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, CreditCard, X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { db } from '../db/database';
import { saveLocalRecordsMultiTable, type MultiTableWrite } from '../db/mutations';
import {
  buildAnnualPlanSyncBatchForDebts,
  buildDebtPaymentTransactions,
  type DebtProgress,
} from '../domain/debts';
import { resolveOrBuildFinancingCostCategories } from '../domain/defaultCategories';
import { formatAmount, resolveExchangeRate } from '../domain/decimal';
import { getCurrentYearMonth, getTodayDateInputValue, isDualUnitTransfer } from '../domain/transactions';
import { useI18n } from '../i18n/I18nContext';
import type { Account, AnnualPlan, Category, DebtProfile, ExchangeRate, Transaction } from '../types/domain';

interface DebtPaymentModalProps {
  isOpen: boolean;
  mode: 'payment' | 'settle';
  progress: DebtProgress | null;
  accounts: Account[];
  categories: Category[];
  debtProfiles: DebtProfile[];
  annualPlans: AnnualPlan[];
  transactions: Transaction[];
  exchangeRates: ExchangeRate[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function DebtPaymentModal({
  isOpen,
  mode,
  progress,
  accounts,
  categories,
  debtProfiles,
  annualPlans,
  transactions,
  exchangeRates,
  onClose,
  onSaved,
}: DebtPaymentModalProps) {
  const { user } = useAuth();
  const { t } = useI18n();
  const baseCurrency = user?.base_currency ?? 'USD';
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const sourceAccounts = useMemo(
    () =>
      accounts
        .filter(
          (a) =>
            a.deleted_at === null &&
            !a.is_archived &&
            (a.type === 'bank' || a.type === 'cash' || a.type === 'savings'),
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
    [accounts],
  );

  const [sourceAccountId, setSourceAccountId] = useState('');
  const [date, setDate] = useState(getTodayDateInputValue());
  const [principalAmount, setPrincipalAmount] = useState('');
  const [sourcePrincipalAmount, setSourcePrincipalAmount] = useState('');
  const [interestAmount, setInterestAmount] = useState('0');
  const [sourceInterestAmount, setSourceInterestAmount] = useState('');
  const [insuranceAmount, setInsuranceAmount] = useState('0');
  const [sourceInsuranceAmount, setSourceInsuranceAmount] = useState('');
  const [manualFrozenRate, setManualFrozenRate] = useState('');
  const [linkGoalCategory, setLinkGoalCategory] = useState(true);
  const [archiveOnSettle, setArchiveOnSettle] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && progress) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen, progress]);

  useEffect(() => {
    if (!isOpen || !progress) return;
    setError(null);

    const { profile, nextInstallment, remainingPrincipal } = progress;
    const defaultSource =
      sourceAccounts.find((a) => a.id === profile.disbursement_account_id)?.id ??
      sourceAccounts[0]?.id ??
      '';
    setSourceAccountId(defaultSource);
    setDate(getTodayDateInputValue());
    setLinkGoalCategory(profile.link_goal_on_payment);
    setArchiveOnSettle(mode === 'settle');
    setManualFrozenRate('');

    if (mode === 'settle') {
      setPrincipalAmount(remainingPrincipal.toFixed(2));
      setInterestAmount(nextInstallment ? nextInstallment.interest.toFixed(2) : '0.00');
      setInsuranceAmount(nextInstallment ? nextInstallment.insurance.toFixed(2) : '0.00');
      setNote(t('debtPay.noteFullPayoff', { name: profile.name }));
    } else if (nextInstallment) {
      setPrincipalAmount(nextInstallment.principal.toFixed(2));
      setInterestAmount(nextInstallment.interest.toFixed(2));
      setInsuranceAmount(nextInstallment.insurance.toFixed(2));
      setNote(t('debtPay.noteInstallment', { index: nextInstallment.index, name: profile.name }));
    } else {
      setPrincipalAmount(remainingPrincipal.toFixed(2));
      setInterestAmount('0.00');
      setInsuranceAmount('0.00');
      setNote(t('debtPay.noteLoanPayment', { name: profile.name }));
    }
    setSourcePrincipalAmount('');
    setSourceInterestAmount('');
    setSourceInsuranceAmount('');
  }, [isOpen, mode, progress, sourceAccounts, t]);

  const debtAccount = progress?.account ?? null;
  const sourceAccount = sourceAccounts.find((a) => a.id === sourceAccountId) ?? null;
  const dualUnit = isDualUnitTransfer(sourceAccount, debtAccount);

  const missingBaseRate = useMemo(() => {
    if (!sourceAccount) return false;
    const unit = sourceAccount.currency_unit.toUpperCase();
    const base = baseCurrency.toUpperCase();
    if (unit === base) return false;
    return resolveExchangeRate(unit, base, exchangeRates).rate === null;
  }, [sourceAccount, baseCurrency, exchangeRates]);

  const pNum = Math.max(0, Number(principalAmount.replace(/,/g, '')) || 0);
  const iNum = Math.max(0, Number(interestAmount.replace(/,/g, '')) || 0);
  const sNum = Math.max(0, Number(insuranceAmount.replace(/,/g, '')) || 0);
  const totalNative = pNum + iNum + sNum;
  const remainingAfter = progress ? Math.max(0, progress.remainingPrincipal - pNum) : 0;
  const willSettle = mode === 'settle' || (progress ? pNum >= progress.remainingPrincipal && progress.remainingPrincipal > 0 : false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user || !progress || !debtAccount || !sourceAccount) {
      setError(t('debtPay.errSelectSource'));
      return;
    }
    setError(null);
    setSaving(true);

    try {
      const now = new Date().toISOString();
      const extraWrites: MultiTableWrite[] = [];
      let effectiveProfile = progress.profile;
      let profilePatched = false;

      if (iNum > 0 || sNum > 0) {
        const financingCats = resolveOrBuildFinancingCostCategories(user.id, categories, now);
        for (const catRec of financingCats.created) {
          extraWrites.push({ table: 'categories', record: catRec });
        }
        if (
          effectiveProfile.interest_category_id !== financingCats.interest.id ||
          effectiveProfile.insurance_category_id !== financingCats.insurance.id
        ) {
          effectiveProfile = {
            ...effectiveProfile,
            interest_category_id: financingCats.interest.id,
            insurance_category_id: financingCats.insurance.id,
            updated_at: now,
          };
          profilePatched = true;
        }
      }

      const built = buildDebtPaymentTransactions({
        userId: user.id,
        profile: effectiveProfile,
        debtAccount,
        sourceAccount,
        principalAmount,
        sourcePrincipalAmount: dualUnit ? sourcePrincipalAmount : undefined,
        interestAmount,
        sourceInterestAmount: dualUnit ? sourceInterestAmount : undefined,
        insuranceAmount,
        sourceInsuranceAmount: dualUnit ? sourceInsuranceAmount : undefined,
        date,
        linkGoalCategory,
        settleDebt: willSettle,
        archiveAccountOnSettle: willSettle && archiveOnSettle,
        manualFrozenRate: manualFrozenRate || undefined,
        note,
        baseCurrency,
        exchangeRates,
      });

      if (built.error || !built.transactions) {
        setError(built.error ?? t('debtPay.errBuild'));
        return;
      }

      const writes: MultiTableWrite[] = [
        ...extraWrites,
        ...built.transactions.map((tx) => ({
          table: 'transactions' as const,
          record: tx,
        })),
      ];
      const finalProfile = built.updatedProfile ?? (profilePatched ? effectiveProfile : undefined);
      if (finalProfile) {
        writes.push({ table: 'debtProfiles', record: finalProfile });
      }
      if (built.updatedAccount) {
        writes.push({ table: 'accounts', record: built.updatedAccount });
      }

      // Re-sync Annual Plan when auto_sync_plan is enabled (handles prepayments & settlements)
      if (effectiveProfile.auto_sync_plan) {
        const nextProfiles = finalProfile
          ? debtProfiles.map((p) => (p.id === finalProfile.id ? finalProfile : p))
          : debtProfiles;
        const nextAccounts = built.updatedAccount
          ? accounts.map((a) => (a.id === built.updatedAccount!.id ? built.updatedAccount! : a))
          : accounts;
        const nextTransactions = [...transactions, ...built.transactions];
        const ym = getCurrentYearMonth();
        const clearCats = built.updatedProfile
          ? [
              effectiveProfile.principal_category_id,
              effectiveProfile.interest_category_id,
              effectiveProfile.insurance_category_id,
            ].filter((x): x is string => Boolean(x))
          : [];

        const syncRes = buildAnnualPlanSyncBatchForDebts({
          userId: user.id,
          debtProfiles: nextProfiles,
          accounts: nextAccounts,
          transactions: nextTransactions,
          existingPlans: annualPlans,
          baseCurrency,
          exchangeRates,
          overwriteOverrides: false,
          clearSettledCategoryIds: clearCats,
          clearFromYearMonth: willSettle ? ym : undefined,
        });
        for (const rec of syncRes.records) {
          writes.push({ table: 'annualPlans', record: rec });
        }
      }

      await saveLocalRecordsMultiTable(writes, db);
      onSaved(
        willSettle
          ? t('debtPay.noticeSettled', {
              name: effectiveProfile.name,
              archived: archiveOnSettle ? t('debtPay.archivedSuffix') : '',
            })
          : t(
              built.transactions.length === 1
                ? 'debtPay.noticeLoggedOne'
                : 'debtPay.noticeLoggedMany',
              { name: effectiveProfile.name, count: built.transactions.length },
            ),
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('debtPay.errSave'));
    } finally {
      setSaving(false);
    }
  }

  const unit = debtAccount?.currency_unit ?? baseCurrency;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="debt-payment-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      className="m-auto w-[calc(100%-1.5rem)] max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl backdrop:bg-slate-950/75"
    >
      {progress && (
        <div>
          <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                  mode === 'settle'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-sky-500/15 text-sky-300'
                }`}
              >
                {mode === 'settle' ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : (
                  <CreditCard className="h-4 w-4" />
                )}
              </div>
              <div>
                <h1 id="debt-payment-modal-title" className="text-sm font-semibold text-slate-100">
                  {mode === 'settle' ? t('debtPay.settleTitle') : t('debtPay.paymentTitle')}
                </h1>
                <p className="text-[11px] text-slate-400">
                  {progress.profile.name} · {t('debtPay.currentOwed')}{' '}
                  <span className="font-mono text-slate-200">
                    {formatAmount(progress.remainingPrincipal, 2, unit)}
                  </span>
                </p>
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

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 px-5 py-4">
            {error && (
              <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {error}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="dp-source" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('debtPay.payFrom')}
                </label>
                <select
                  id="dp-source"
                  required
                  value={sourceAccountId}
                  onChange={(e) => setSourceAccountId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                >
                  {sourceAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency_unit})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="dp-date" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('debtPay.paymentDate')}
                </label>
                <input
                  id="dp-date"
                  type="date"
                  required
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="dp-principal" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('common.principal')} ({unit})
                </label>
                <input
                  id="dp-principal"
                  type="text"
                  inputMode="decimal"
                  autoFocus
                  value={principalAmount}
                  onChange={(e) => setPrincipalAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label htmlFor="dp-interest" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('common.interest')} ({unit})
                </label>
                <input
                  id="dp-interest"
                  type="text"
                  inputMode="decimal"
                  value={interestAmount}
                  onChange={(e) => setInterestAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label htmlFor="dp-insurance" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('common.insurance')} ({unit})
                </label>
                <input
                  id="dp-insurance"
                  type="text"
                  inputMode="decimal"
                  value={insuranceAmount}
                  onChange={(e) => setInsuranceAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {dualUnit && sourceAccount && (
              <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
                <p className="text-[11px] font-medium text-amber-200">
                  {t('debtPay.crossCurrencyHint', {
                    from: sourceAccount.currency_unit,
                    to: unit,
                    account: sourceAccount.name,
                  })}
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <div>
                    <label htmlFor="dp-src-principal" className="mb-0.5 block text-[10px] text-slate-400">
                      {t('common.principal')} ({sourceAccount.currency_unit})
                    </label>
                    <input
                      id="dp-src-principal"
                      type="text"
                      inputMode="decimal"
                      required={pNum > 0}
                      value={sourcePrincipalAmount}
                      onChange={(e) => setSourcePrincipalAmount(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                    />
                  </div>
                  {iNum > 0 && (
                    <div>
                      <label htmlFor="dp-src-interest" className="mb-0.5 block text-[10px] text-slate-400">
                        {t('common.interest')} ({sourceAccount.currency_unit})
                      </label>
                      <input
                        id="dp-src-interest"
                        type="text"
                        inputMode="decimal"
                        required
                        value={sourceInterestAmount}
                        onChange={(e) => setSourceInterestAmount(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                      />
                    </div>
                  )}
                  {sNum > 0 && (
                    <div>
                      <label htmlFor="dp-src-insurance" className="mb-0.5 block text-[10px] text-slate-400">
                        {t('common.insurance')} ({sourceAccount.currency_unit})
                      </label>
                      <input
                        id="dp-src-insurance"
                        type="text"
                        inputMode="decimal"
                        required
                        value={sourceInsuranceAmount}
                        onChange={(e) => setSourceInsuranceAmount(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {missingBaseRate && sourceAccount && (
              <div>
                <label htmlFor="dp-fx" className="mb-1 block text-xs font-medium text-amber-200">
                  {t('common.fxRatePair', { from: sourceAccount.currency_unit, to: baseCurrency })}
                </label>
                <input
                  id="dp-fx"
                  type="text"
                  inputMode="decimal"
                  required
                  value={manualFrozenRate}
                  onChange={(e) => setManualFrozenRate(e.target.value)}
                  placeholder="6.96"
                  className="w-full rounded-lg border border-amber-500/40 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </div>
            )}

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">{t('debtPay.totalPayment')}</span>
                <span className="font-mono text-sm font-semibold text-slate-100">
                  {formatAmount(totalNative, 2, unit)}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px]">
                <span className="text-slate-500">{t('debtPay.remainingAfter')}</span>
                <span className={`font-mono ${remainingAfter === 0 ? 'text-emerald-300' : 'text-slate-300'}`}>
                  {formatAmount(remainingAfter, 2, unit)}
                  {willSettle && t('debtPay.settledSuffix')}
                </span>
              </div>
              {!willSettle && progress.nextInstallment && pNum > progress.nextInstallment.principal && (
                <p className="mt-1.5 text-[11px] text-sky-300">
                  {t('debtPay.prepayHint')}{' '}
                  <strong>
                    {progress.profile.prepayment_mode === 'reduce_term'
                      ? t('debtPay.prepayReduceTerm')
                      : t('debtPay.prepayReduceInstallment')}
                  </strong>
                  .
                </p>
              )}
            </div>

            <div className="space-y-2 text-xs text-slate-300">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={linkGoalCategory}
                  onChange={(e) => setLinkGoalCategory(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-950 text-emerald-500"
                />
                {t('debtPay.linkGoalLabel')}
              </label>
              {willSettle && (
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={archiveOnSettle}
                    onChange={(e) => setArchiveOnSettle(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-950 text-emerald-500"
                  />
                  {t('debtPay.archiveOnSettle')}
                </label>
              )}
            </div>

            <div>
              <label htmlFor="dp-note" className="mb-1 block text-xs font-medium text-slate-300">
                {t('common.note')}
              </label>
              <input
                id="dp-note"
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
              >
                {saving
                  ? t('common.saving')
                  : willSettle
                    ? t('debtPay.confirmSettle')
                    : t('debtPay.confirmPayment')}
              </button>
            </div>
          </form>
        </div>
      )}
    </dialog>
  );
}
