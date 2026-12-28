import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Landmark, Sparkles, X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { db } from '../db/database';
import { saveLocalRecordsMultiTable, type MultiTableWrite } from '../db/mutations';
import {
  buildAnnualPlanSyncBatchForDebts,
  generateDebtSchedule,
} from '../domain/debts';
import { FIAT_CURRENCIES } from '../domain/currencies';
import { ensureFinancingCostCategories } from '../domain/defaultCategories';
import { formatAmount, normalizeDecimalString, validateDecimalInput } from '../domain/decimal';
import {
  getTodayDateInputValue,
  normalizeTransactionDateToISO,
  toDateInputValue,
} from '../domain/transactions';
import type {
  Account,
  AnnualPlan,
  Category,
  DebtInsuranceMode,
  DebtPrepaymentMode,
  DebtProfile,
  DebtScheduleType,
  DebtStatus,
  ExchangeRate,
  Transaction,
} from '../types/domain';

interface DebtFormModalProps {
  isOpen: boolean;
  editingProfile: DebtProfile | null;
  accounts: Account[];
  categories: Category[];
  debtProfiles: DebtProfile[];
  annualPlans: AnnualPlan[];
  transactions: Transaction[];
  exchangeRates: ExchangeRate[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

type InterestMode = 'none' | 'with_interest';

export function DebtFormModal({
  isOpen,
  editingProfile,
  accounts,
  categories,
  debtProfiles,
  annualPlans,
  transactions,
  exchangeRates,
  onClose,
  onSaved,
}: DebtFormModalProps) {
  const { user } = useAuth();
  const baseCurrency = user?.base_currency ?? 'USD';
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const assetAccounts = useMemo(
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

  const debtParentCategories = useMemo(
    () =>
      categories
        .filter((c) => c.deleted_at === null && !c.is_archived && c.type === 'debt' && c.parent_id === null)
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)),
    [categories],
  );

  const expenseCategories = useMemo(
    () =>
      categories
        .filter((c) => c.deleted_at === null && !c.is_archived && c.type === 'expense')
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)),
    [categories],
  );

  const defaultFinancingCats = useMemo(() => {
    const norm = (s: string) => s.trim().toLowerCase();
    const financingParent = expenseCategories.find(
      (c) => c.parent_id === null && norm(c.name) === 'financing costs',
    );
    const interest = financingParent
      ? expenseCategories.find(
          (c) => c.parent_id === financingParent.id && norm(c.name) === 'loan interest',
        )
      : undefined;
    const insurance = financingParent
      ? expenseCategories.find(
          (c) => c.parent_id === financingParent.id && norm(c.name) === 'debt insurance',
        )
      : undefined;
    return { parent: financingParent, interest, insurance };
  }, [expenseCategories]);

  const [name, setName] = useState('');
  const [interestMode, setInterestMode] = useState<InterestMode>('none');
  const [scheduleType, setScheduleType] = useState<DebtScheduleType>('bullet');
  const [status, setStatus] = useState<DebtStatus>('planned');
  const [currencyUnit, setCurrencyUnit] = useState(baseCurrency);
  const [principalAmount, setPrincipalAmount] = useState('');
  const [annualRate, setAnnualRate] = useState('0');
  const [termMonths, setTermMonths] = useState('3');
  const [insuranceMode, setInsuranceMode] = useState<DebtInsuranceMode>('none');
  const [insuranceValue, setInsuranceValue] = useState('0');
  const [prepaymentMode, setPrepaymentMode] = useState<DebtPrepaymentMode>('reduce_installment');
  const [disbursementDate, setDisbursementDate] = useState(getTodayDateInputValue());
  const [firstPaymentDate, setFirstPaymentDate] = useState(getTodayDateInputValue());
  const [disbursementAccountId, setDisbursementAccountId] = useState('');
  const [principalParentId, setPrincipalParentId] = useState('');
  const [interestCategoryId, setInterestCategoryId] = useState('');
  const [insuranceCategoryId, setInsuranceCategoryId] = useState('');
  const [linkGoalOnPayment, setLinkGoalOnPayment] = useState(false);
  const [autoSyncPlan, setAutoSyncPlan] = useState(true);
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [creatingCats, setCreatingCats] = useState(false);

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
    setFormError(null);

    if (editingProfile) {
      const rateNum = Number(editingProfile.annual_interest_rate) || 0;
      const linkedAcc = accounts.find((a) => a.id === editingProfile.account_id);
      const principalCat = categories.find((c) => c.id === editingProfile.principal_category_id);

      setName(editingProfile.name);
      setInterestMode(rateNum > 0 || editingProfile.schedule_type === 'interest_only' ? 'with_interest' : 'none');
      setScheduleType(editingProfile.schedule_type);
      setStatus(editingProfile.status);
      setCurrencyUnit(linkedAcc?.currency_unit ?? baseCurrency);
      setPrincipalAmount(editingProfile.principal_amount);
      setAnnualRate(editingProfile.annual_interest_rate);
      setTermMonths(String(editingProfile.term_months));
      setInsuranceMode(editingProfile.insurance_mode);
      setInsuranceValue(editingProfile.insurance_value);
      setPrepaymentMode(editingProfile.prepayment_mode);
      setDisbursementDate(toDateInputValue(editingProfile.disbursement_date));
      setFirstPaymentDate(toDateInputValue(editingProfile.first_payment_date));
      setDisbursementAccountId(editingProfile.disbursement_account_id ?? assetAccounts[0]?.id ?? '');
      setPrincipalParentId(principalCat?.parent_id ?? debtParentCategories[0]?.id ?? '');
      setInterestCategoryId(editingProfile.interest_category_id ?? defaultFinancingCats.interest?.id ?? '');
      setInsuranceCategoryId(editingProfile.insurance_category_id ?? defaultFinancingCats.insurance?.id ?? '');
      setLinkGoalOnPayment(editingProfile.link_goal_on_payment);
      setAutoSyncPlan(editingProfile.auto_sync_plan);
      setNote(editingProfile.note);
    } else {
      const defaultParent =
        debtParentCategories.find((c) => c.name.toLowerCase().includes('personal')) ??
        debtParentCategories[0];
      setName('');
      setInterestMode('none');
      setScheduleType('bullet');
      setStatus('planned');
      setCurrencyUnit(baseCurrency);
      setPrincipalAmount('');
      setAnnualRate('0');
      setTermMonths('3');
      setInsuranceMode('none');
      setInsuranceValue('0');
      setPrepaymentMode('reduce_installment');
      setDisbursementDate(getTodayDateInputValue());
      setFirstPaymentDate(getTodayDateInputValue());
      setDisbursementAccountId(assetAccounts[0]?.id ?? '');
      setPrincipalParentId(defaultParent?.id ?? '');
      setInterestCategoryId(defaultFinancingCats.interest?.id ?? '');
      setInsuranceCategoryId(defaultFinancingCats.insurance?.id ?? '');
      setLinkGoalOnPayment(false);
      setAutoSyncPlan(true);
      setNote('');
    }
  }, [
    isOpen,
    editingProfile,
    accounts,
    categories,
    assetAccounts,
    debtParentCategories,
    defaultFinancingCats.interest?.id,
    defaultFinancingCats.insurance?.id,
    baseCurrency,
  ]);

  function handleInterestModeChange(next: InterestMode) {
    setInterestMode(next);
    if (next === 'none') {
      setAnnualRate('0');
      if (scheduleType !== 'bullet' && scheduleType !== 'equal_installments') {
        setScheduleType('equal_installments');
      }
      if (scheduleType === 'bullet' && !editingProfile) {
        setLinkGoalOnPayment(false);
      }
    } else {
      if (Number(annualRate) <= 0) setAnnualRate('12');
      if (scheduleType === 'equal_installments') {
        setScheduleType('french');
      }
      if (!editingProfile) {
        setLinkGoalOnPayment(true);
      }
    }
  }

  function handleScheduleTypeChange(next: DebtScheduleType) {
    setScheduleType(next);
    if (!editingProfile) {
      if (interestMode === 'none' && next === 'bullet') {
        setLinkGoalOnPayment(false);
      } else {
        setLinkGoalOnPayment(true);
      }
    }
  }

  async function handleCreateFinancingCats() {
    if (!user) return;
    setCreatingCats(true);
    try {
      const res = await ensureFinancingCostCategories(user.id, categories, db);
      setInterestCategoryId(res.interest.id);
      setInsuranceCategoryId(res.insurance.id);
    } finally {
      setCreatingCats(false);
    }
  }

  const preview = useMemo(() => {
    const principalNum = Number(principalAmount.replace(/,/g, '')) || 0;
    const rateNum = interestMode === 'none' ? 0 : Number(annualRate.replace(/,/g, '')) || 0;
    const termNum = Math.max(1, Number(termMonths) || 1);
    const insValNum = Number(insuranceValue.replace(/,/g, '')) || 0;
    return generateDebtSchedule({
      principalAmount: principalNum,
      annualInterestRate: rateNum,
      termMonths: termNum,
      scheduleType,
      insuranceMode,
      insuranceValue: insValNum,
      firstPaymentDate,
      precision: 2,
    });
  }, [principalAmount, interestMode, annualRate, termMonths, scheduleType, insuranceMode, insuranceValue, firstPaymentDate]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setFormError(null);

    const cleanName = name.trim();
    if (!cleanName) {
      setFormError('Enter a loan or debt name.');
      return;
    }
    const unit = currencyUnit.trim().toUpperCase();
    if (!unit) {
      setFormError('Enter a currency unit (e.g. BOB, USD).');
      return;
    }
    const pErr = validateDecimalInput(principalAmount, 2, { allowNegative: false, allowZero: false });
    if (pErr) {
      setFormError(`Principal amount: ${pErr}`);
      return;
    }
    const rateStr = interestMode === 'none' ? '0' : annualRate;
    const rErr = validateDecimalInput(rateStr, 6, { allowNegative: false, allowZero: true });
    if (rErr) {
      setFormError(`Annual interest rate: ${rErr}`);
      return;
    }
    const termNum = Math.trunc(Number(termMonths));
    if (!Number.isFinite(termNum) || termNum < 1 || termNum > 600) {
      setFormError('Term must be between 1 and 600 months.');
      return;
    }
    if (insuranceMode !== 'none') {
      const iErr = validateDecimalInput(insuranceValue, 6, { allowNegative: false, allowZero: true });
      if (iErr) {
        setFormError(`Insurance value: ${iErr}`);
        return;
      }
    }
    if (!editingProfile && !principalParentId) {
      setFormError('Select a parent Debt category to create this loan subcategory under.');
      return;
    }

    const normalizedPrincipal = normalizeDecimalString(principalAmount, 2);
    const normalizedRate = normalizeDecimalString(rateStr, 6);
    const normalizedInsVal =
      insuranceMode === 'none' ? '0.00000000' : normalizeDecimalString(insuranceValue || '0', 6);
    const now = new Date().toISOString();

    setSaving(true);
    try {
      const writes: MultiTableWrite[] = [];
      let accountRecord: Account;
      let principalCategoryId: string;
      let profileRecord: DebtProfile;

      if (editingProfile) {
        const existingAcc = accounts.find((a) => a.id === editingProfile.account_id);
        accountRecord = existingAcc
          ? {
              ...existingAcc,
              name: cleanName,
              currency_unit: unit,
              updated_at: now,
            }
          : {
              id: editingProfile.account_id,
              user_id: user.id,
              name: cleanName,
              type: 'debt',
              currency_unit: unit,
              precision: 2,
              initial_balance: status === 'active' ? normalizedPrincipal : '0.00',
              is_archived: false,
              created_at: now,
              updated_at: now,
              deleted_at: null,
            };
        writes.push({ table: 'accounts', record: accountRecord });

        principalCategoryId = editingProfile.principal_category_id;
        const existingCat = categories.find((c) => c.id === principalCategoryId);
        if (existingCat && existingCat.name !== cleanName) {
          const updatedCat: Category = { ...existingCat, name: cleanName, updated_at: now };
          writes.push({
            table: 'categories',
            record: updatedCat,
          });
        }

        profileRecord = {
          ...editingProfile,
          name: cleanName,
          status,
          principal_amount: normalizedPrincipal,
          annual_interest_rate: normalizedRate,
          term_months: termNum,
          schedule_type: scheduleType,
          insurance_mode: insuranceMode,
          insurance_value: normalizedInsVal,
          prepayment_mode: prepaymentMode,
          disbursement_date: normalizeTransactionDateToISO(disbursementDate),
          first_payment_date: normalizeTransactionDateToISO(firstPaymentDate),
          disbursement_account_id: disbursementAccountId || null,
          interest_category_id: interestCategoryId || null,
          insurance_category_id: insuranceCategoryId || null,
          link_goal_on_payment: linkGoalOnPayment,
          auto_sync_plan: autoSyncPlan,
          note: note.trim(),
          updated_at: now,
        };
        writes.push({ table: 'debtProfiles', record: profileRecord });
      } else {
        // Auto-create dedicated debt account & dedicated principal subcategory (Q9)
        const newAccId = crypto.randomUUID();
        accountRecord = {
          id: newAccId,
          user_id: user.id,
          name: cleanName,
          type: 'debt',
          currency_unit: unit,
          precision: 2,
          initial_balance: status === 'active' ? normalizedPrincipal : '0.00',
          is_archived: false,
          created_at: now,
          updated_at: now,
          deleted_at: null,
        };
        writes.push({ table: 'accounts', record: accountRecord });

        const siblingSubs = categories.filter(
          (c) => c.deleted_at === null && c.parent_id === principalParentId,
        );
        const maxOrder = siblingSubs.reduce((max, c) => Math.max(max, c.sort_order), 0);
        principalCategoryId = crypto.randomUUID();
        const dedicatedCat: Category = {
          id: principalCategoryId,
          user_id: user.id,
          parent_id: principalParentId,
          name: cleanName,
          type: 'debt',
          sort_order: maxOrder + 10,
          is_archived: false,
          created_at: now,
          updated_at: now,
          deleted_at: null,
        };
        writes.push({ table: 'categories', record: dedicatedCat });

        profileRecord = {
          id: crypto.randomUUID(),
          user_id: user.id,
          account_id: newAccId,
          name: cleanName,
          status,
          principal_amount: normalizedPrincipal,
          annual_interest_rate: normalizedRate,
          term_months: termNum,
          schedule_type: scheduleType,
          insurance_mode: insuranceMode,
          insurance_value: normalizedInsVal,
          prepayment_mode: prepaymentMode,
          disbursement_date: normalizeTransactionDateToISO(disbursementDate),
          first_payment_date: normalizeTransactionDateToISO(firstPaymentDate),
          disbursement_account_id: disbursementAccountId || null,
          principal_category_id: principalCategoryId,
          interest_category_id: interestCategoryId || null,
          insurance_category_id: insuranceCategoryId || null,
          link_goal_on_payment: linkGoalOnPayment,
          auto_sync_plan: autoSyncPlan,
          settled_at: null,
          note: note.trim(),
          created_at: now,
          updated_at: now,
          deleted_at: null,
        };
        writes.push({ table: 'debtProfiles', record: profileRecord });
      }

      let syncNote = '';
      if (autoSyncPlan) {
        const nextProfiles = editingProfile
          ? debtProfiles.map((p) => (p.id === editingProfile.id ? profileRecord : p))
          : [...debtProfiles, profileRecord];
        const nextAccounts = accounts.some((a) => a.id === accountRecord.id)
          ? accounts.map((a) => (a.id === accountRecord.id ? accountRecord : a))
          : [...accounts, accountRecord];

        const syncRes = buildAnnualPlanSyncBatchForDebts({
          userId: user.id,
          debtProfiles: nextProfiles,
          accounts: nextAccounts,
          transactions,
          existingPlans: annualPlans,
          baseCurrency,
          exchangeRates,
          overwriteOverrides: false,
        });
        for (const planRec of syncRes.records) {
          writes.push({ table: 'annualPlans', record: planRec });
        }
        if (syncRes.missingRateUnits.length > 0) {
          syncNote = ` (missing FX rate for ${syncRes.missingRateUnits.join(', ')} — Annual Plan not synced for that currency)`;
        } else if (syncRes.records.length > 0) {
          syncNote = ` · Synced ${syncRes.records.length} Annual Plan entries`;
        }
      }

      await saveLocalRecordsMultiTable(writes, db);
      onSaved(`${editingProfile ? 'Updated' : 'Created'} "${cleanName}"${syncNote}.`);
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save debt profile.');
    } finally {
      setSaving(false);
    }
  }

  const labelForExpenseCat = (c: Category) => {
    if (!c.parent_id) return c.name;
    const parent = expenseCategories.find((p) => p.id === c.parent_id);
    return parent ? `${parent.name} → ${c.name}` : c.name;
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="debt-form-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      className="m-auto w-full max-w-3xl rounded-2xl border border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl backdrop:bg-slate-950/75"
    >
      <div className="flex max-h-[88vh] flex-col">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-300">
              <Landmark className="h-4 w-4" />
            </div>
            <div>
              <h1 id="debt-form-modal-title" className="text-sm font-semibold text-slate-100">
                {editingProfile ? `Edit Loan: ${editingProfile.name}` : 'New Loan / Debt Plan'}
              </h1>
              <p className="text-[11px] text-slate-400">
                Creates a dedicated debt account and principal subcategory so loans never mix.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {formError && (
            <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {formError}
            </div>
          )}

          {/* Interest vs Interest-Free toggle */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <span className="mb-1.5 block text-xs font-medium text-slate-300">Interest Mode</span>
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => handleInterestModeChange('none')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    interestMode === 'none'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  Interest-Free (0%)
                </button>
                <button
                  type="button"
                  onClick={() => handleInterestModeChange('with_interest')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    interestMode === 'with_interest'
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  With Interest
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="debt-schedule" className="mb-1.5 block text-xs font-medium text-slate-300">
                Repayment Schedule
              </label>
              <select
                id="debt-schedule"
                value={scheduleType}
                onChange={(e) => handleScheduleTypeChange(e.target.value as DebtScheduleType)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              >
                {interestMode === 'none' ? (
                  <>
                    <option value="bullet">Single Payment at Maturity (Bullet)</option>
                    <option value="equal_installments">Equal Monthly Installments</option>
                  </>
                ) : (
                  <>
                    <option value="french">French (Fixed Monthly Payment)</option>
                    <option value="german">German (Fixed Principal, Decreasing Payment)</option>
                    <option value="interest_only">Interest-Only + Principal at End</option>
                    <option value="bullet">Single Payment at Maturity (Simple Interest)</option>
                  </>
                )}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="debt-name" className="mb-1 block text-xs font-medium text-slate-300">
                Loan / Debt Name
              </label>
              <input
                id="debt-name"
                type="text"
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Short-term Loan 8,500 or Auto Loan"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label htmlFor="debt-status" className="mb-1 block text-xs font-medium text-slate-300">
                Initial Status
              </label>
              <select
                id="debt-status"
                value={status}
                disabled={editingProfile?.status === 'settled'}
                onChange={(e) => setStatus(e.target.value as DebtStatus)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-60"
              >
                <option value="planned">Planned (Future Disbursement)</option>
                <option value="active">Active (Already Disbursed)</option>
                {editingProfile?.status === 'settled' && <option value="settled">Settled</option>}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <div>
              <label htmlFor="debt-principal" className="mb-1 block text-xs font-medium text-slate-300">
                Principal Amount
              </label>
              <input
                id="debt-principal"
                type="text"
                inputMode="decimal"
                required
                value={principalAmount}
                onChange={(e) => setPrincipalAmount(e.target.value)}
                placeholder="8500.00"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label htmlFor="debt-currency" className="mb-1 block text-xs font-medium text-slate-300">
                Currency
              </label>
              <input
                id="debt-currency"
                type="text"
                list="debt-currency-list"
                value={currencyUnit}
                onChange={(e) => setCurrencyUnit(e.target.value.toUpperCase())}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm uppercase text-slate-100 outline-none focus:border-emerald-500"
              />
              <datalist id="debt-currency-list">
                {FIAT_CURRENCIES.map((s) => (
                  <option key={s.code} value={s.code} />
                ))}
              </datalist>
            </div>

            <div>
              <label htmlFor="debt-rate" className="mb-1 block text-xs font-medium text-slate-300">
                Annual Rate (%)
              </label>
              <input
                id="debt-rate"
                type="text"
                inputMode="decimal"
                disabled={interestMode === 'none'}
                value={interestMode === 'none' ? '0' : annualRate}
                onChange={(e) => setAnnualRate(e.target.value)}
                placeholder="12.00"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-50"
              />
            </div>

            <div>
              <label htmlFor="debt-term" className="mb-1 block text-xs font-medium text-slate-300">
                Term (Months)
              </label>
              <input
                id="debt-term"
                type="number"
                min={1}
                max={600}
                required
                value={termMonths}
                onChange={(e) => setTermMonths(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="debt-disb-date" className="mb-1 block text-xs font-medium text-slate-300">
                {status === 'planned' ? 'Expected Disbursement' : 'Disbursement Date'}
              </label>
              <input
                id="debt-disb-date"
                type="date"
                required
                value={disbursementDate}
                onChange={(e) => setDisbursementDate(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label htmlFor="debt-first-pay" className="mb-1 block text-xs font-medium text-slate-300">
                {scheduleType === 'bullet' ? 'Maturity / Due Date' : 'First Payment Date'}
              </label>
              <input
                id="debt-first-pay"
                type="date"
                required
                value={firstPaymentDate}
                onChange={(e) => setFirstPaymentDate(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label htmlFor="debt-bank-acc" className="mb-1 block text-xs font-medium text-slate-300">
                Default Bank / Cash Account
              </label>
              <select
                id="debt-bank-acc"
                value={disbursementAccountId}
                onChange={(e) => setDisbursementAccountId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              >
                <option value="">Select later…</option>
                {assetAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency_unit})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="debt-ins-mode" className="mb-1 block text-xs font-medium text-slate-300">
                Insurance / Fee
              </label>
              <select
                id="debt-ins-mode"
                value={insuranceMode}
                onChange={(e) => setInsuranceMode(e.target.value as DebtInsuranceMode)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              >
                <option value="none">None</option>
                <option value="fixed_monthly">Fixed Monthly Amount</option>
                <option value="percent_of_balance">% Monthly of Balance</option>
              </select>
            </div>

            <div>
              <label htmlFor="debt-ins-val" className="mb-1 block text-xs font-medium text-slate-300">
                {insuranceMode === 'percent_of_balance' ? 'Monthly % (e.g. 0.05)' : 'Monthly Amount'}
              </label>
              <input
                id="debt-ins-val"
                type="text"
                inputMode="decimal"
                disabled={insuranceMode === 'none'}
                value={insuranceMode === 'none' ? '0' : insuranceValue}
                onChange={(e) => setInsuranceValue(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-50"
              />
            </div>

            <div>
              <label htmlFor="debt-prepay" className="mb-1 block text-xs font-medium text-slate-300">
                On Extra Principal Payment
              </label>
              <select
                id="debt-prepay"
                value={prepaymentMode}
                onChange={(e) => setPrepaymentMode(e.target.value as DebtPrepaymentMode)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              >
                <option value="reduce_installment">Reduce Monthly Installment</option>
                <option value="reduce_term">Reduce Loan Term</option>
              </select>
            </div>
          </div>

          {/* Categories section */}
          <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-200">Budget Categories</p>
              {(!defaultFinancingCats.interest || !defaultFinancingCats.insurance) && (
                <button
                  type="button"
                  disabled={creatingCats}
                  onClick={() => void handleCreateFinancingCats()}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-60"
                >
                  <Sparkles className="h-3 w-3" />
                  Create Loan Interest &amp; Debt Insurance
                </button>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="debt-parent-cat" className="mb-1 block text-[11px] text-slate-400">
                  Principal Parent (auto-creates subcategory)
                </label>
                <select
                  id="debt-parent-cat"
                  disabled={Boolean(editingProfile)}
                  value={principalParentId}
                  onChange={(e) => setPrincipalParentId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-60"
                >
                  {debtParentCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="debt-int-cat" className="mb-1 block text-[11px] text-slate-400">
                  Interest Category (Expense)
                </label>
                <select
                  id="debt-int-cat"
                  value={interestCategoryId}
                  onChange={(e) => setInterestCategoryId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-emerald-500"
                >
                  <option value="">None</option>
                  {expenseCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {labelForExpenseCat(c)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="debt-ins-cat" className="mb-1 block text-[11px] text-slate-400">
                  Insurance Category (Expense)
                </label>
                <select
                  id="debt-ins-cat"
                  value={insuranceCategoryId}
                  onChange={(e) => setInsuranceCategoryId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-emerald-500"
                >
                  <option value="">None</option>
                  {expenseCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {labelForExpenseCat(c)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-4 pt-1 text-xs text-slate-300">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={linkGoalOnPayment}
                  onChange={(e) => setLinkGoalOnPayment(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
                />
                Count principal toward Debt Goal category in Annual Plan
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={autoSyncPlan}
                  onChange={(e) => setAutoSyncPlan(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
                />
                Sync schedule to Annual Plan on save
              </label>
            </div>
          </div>

          <div>
            <label htmlFor="debt-note" className="mb-1 block text-xs font-medium text-slate-300">
              Note (optional)
            </label>
            <input
              id="debt-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Lender, reference, or terms..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
            />
          </div>

          {/* Live Schedule Preview */}
          {preview.installments.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span id="debt-preview-caption" className="font-semibold text-slate-200">
                  Schedule Preview ({preview.installments.length}{' '}
                  {preview.installments.length === 1 ? 'payment' : 'payments'})
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  Interest: {formatAmount(preview.totalInterest, 2, currencyUnit)} · Insurance:{' '}
                  {formatAmount(preview.totalInsurance, 2, currencyUnit)} · Total:{' '}
                  <strong className="text-slate-100">
                    {formatAmount(preview.totalPayment, 2, currencyUnit)}
                  </strong>
                </span>
              </div>

              <div
                tabIndex={0}
                role="region"
                aria-labelledby="debt-preview-caption"
                className="max-h-56 overflow-auto rounded-xl border border-slate-800 bg-slate-950/70"
              >
                <table className="w-full border-separate border-spacing-0 text-left font-mono text-[11px]">
                  <thead className="sticky top-0 bg-slate-900 text-slate-400">
                    <tr>
                      <th className="px-2.5 py-2 font-medium">#</th>
                      <th className="px-2.5 py-2 font-medium">Date</th>
                      <th className="px-2.5 py-2 text-right font-medium">Principal</th>
                      <th className="px-2.5 py-2 text-right font-medium">Interest</th>
                      <th className="px-2.5 py-2 text-right font-medium">Insurance</th>
                      <th className="px-2.5 py-2 text-right font-medium">Total</th>
                      <th className="px-2.5 py-2 text-right font-medium">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-slate-300">
                    {preview.installments.map((row) => (
                      <tr key={row.index}>
                        <td className="px-2.5 py-1.5 text-slate-500">{row.index}</td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap">{row.date}</td>
                        <td className="px-2.5 py-1.5 text-right">{formatAmount(row.principal, 2)}</td>
                        <td className="px-2.5 py-1.5 text-right text-rose-300/90">
                          {formatAmount(row.interest, 2)}
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-amber-300/90">
                          {formatAmount(row.insurance, 2)}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-semibold text-slate-100">
                          {formatAmount(row.total, 2)}
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-slate-400">
                          {formatAmount(row.closingBalance, 2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
            >
              {saving ? 'Saving…' : editingProfile ? 'Save Changes' : 'Create Loan Plan'}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
