import type { MultiTableWrite } from '../db/mutations';
import { t } from '../i18n';
import type {
  Account,
  AnnualPlan,
  Category,
  DebtInsuranceMode,
  DebtProfile,
  DebtScheduleType,
  ExchangeRate,
  Transaction,
} from '../types/domain';
import {
  clampPrecision,
  convertToBaseCurrency,
  normalizeDecimalString,
  resolveExchangeRate,
} from './decimal';
import {
  calculateImplicitRate,
  computeAccountBalances,
  isDualUnitTransfer,
  normalizeTransactionDateToISO,
  toDateInputValue,
} from './transactions';

export interface DebtScheduleParams {
  principalAmount: number;
  annualInterestRate: number; // percent, e.g. 12 means 12% nominal annual
  termMonths: number;
  scheduleType: DebtScheduleType;
  insuranceMode: DebtInsuranceMode;
  insuranceValue: number; // fixed currency unit or monthly % of balance (e.g. 0.05)
  firstPaymentDate: string; // YYYY-MM-DD or ISO
  precision?: number;
}

export interface DebtInstallment {
  index: number; // 1-based
  date: string; // YYYY-MM-DD
  year: number;
  month: number; // 1..12
  openingBalance: number;
  principal: number;
  interest: number;
  insurance: number;
  total: number;
  closingBalance: number;
}

export interface DebtScheduleSummary {
  installments: DebtInstallment[];
  totalPrincipal: number;
  totalInterest: number;
  totalInsurance: number;
  totalPayment: number;
  firstInstallmentTotal: number;
}

export interface DebtPaymentGroup {
  groupId: string;
  date: string; // YYYY-MM-DD
  note: string;
  principal: number;
  interest: number;
  insurance: number;
  total: number;
  isDisbursement: boolean;
  transactions: Transaction[];
}

export interface DebtProgress {
  profile: DebtProfile;
  account: Account | undefined;
  originalPrincipal: number;
  remainingPrincipal: number;
  principalPaid: number;
  interestPaid: number;
  insurancePaid: number;
  progressPercent: number;
  paidInstallmentCount: number;
  hasDisbursementTx: boolean;
  remainingSchedule: DebtInstallment[];
  nextInstallment: DebtInstallment | null;
  paymentHistory: DebtPaymentGroup[];
}

export function roundToPrecision(value: number, precision = 2): number {
  const maxDec = clampPrecision(precision);
  const factor = Math.pow(10, maxDec);
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function addMonthsToDateString(dateInput: string, monthsToAdd: number): string {
  const dateStr = toDateInputValue(dateInput);
  const [yStr, mStr, dStr] = dateStr.split('-');
  const baseYear = Number(yStr);
  const baseMonth = Number(mStr); // 1..12
  const baseDay = Number(dStr);
  if (!Number.isFinite(baseYear) || !Number.isFinite(baseMonth) || !Number.isFinite(baseDay)) {
    return dateStr;
  }

  const totalMonths = baseYear * 12 + (baseMonth - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIndex = ((totalMonths % 12) + 12) % 12; // 0..11
  const targetMonth = targetMonthIndex + 1;
  const maxDayInMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const targetDay = Math.min(baseDay, maxDayInMonth);

  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

export function getDebtScheduleLabel(type: DebtScheduleType, annualRate: number | string): string {
  const rate = Number(annualRate);
  const isZero = !Number.isFinite(rate) || rate <= 0;
  switch (type) {
    case 'bullet':
      return isZero ? t('debtSchedule.bulletZero') : t('debtSchedule.bulletInterest');
    case 'equal_installments':
      return isZero ? t('debtSchedule.equalZero') : t('debtSchedule.equalInterest');
    case 'french':
      return isZero ? t('debtSchedule.equalZero') : t('debtSchedule.french');
    case 'german':
      return isZero ? t('debtSchedule.equalZero') : t('debtSchedule.german');
    case 'interest_only':
      return t('debtSchedule.interestOnly');
  }
}

function calcInsuranceForMonth(
  mode: DebtInsuranceMode,
  value: number,
  openingBalance: number,
  precision: number,
): number {
  if (mode === 'none' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (mode === 'fixed_monthly') {
    return roundToPrecision(value, precision);
  }
  return roundToPrecision(openingBalance * (value / 100), precision);
}

function toYearMonth(dateStr: string): { year: number; month: number } {
  const [y, m] = dateStr.split('-').map(Number);
  return { year: y, month: m };
}

/**
 * Generates an amortization/payment schedule in the loan's native currency.
 * Nominal annual interest rate is divided by 12 to derive the monthly rate.
 */
export function generateDebtSchedule(params: DebtScheduleParams): DebtScheduleSummary {
  const precision = clampPrecision(params.precision ?? 2);
  const principalTotal = roundToPrecision(Math.max(0, params.principalAmount), precision);
  const term = Math.max(1, Math.trunc(params.termMonths || 1));
  const annualRate = Math.max(0, Number.isFinite(params.annualInterestRate) ? params.annualInterestRate : 0);
  const monthlyRate = annualRate / 100 / 12;
  const insValue = Math.max(0, Number.isFinite(params.insuranceValue) ? params.insuranceValue : 0);
  const startDate = toDateInputValue(params.firstPaymentDate);

  const installments: DebtInstallment[] = [];

  if (principalTotal <= 0) {
    return {
      installments,
      totalPrincipal: 0,
      totalInterest: 0,
      totalInsurance: 0,
      totalPayment: 0,
      firstInstallmentTotal: 0,
    };
  }

  if (params.scheduleType === 'bullet') {
    const maturityDate = startDate;
    const { year, month } = toYearMonth(maturityDate);
    // Simple interest accrued over termMonths for interest-bearing bullet loans.
    const interest =
      monthlyRate > 0 ? roundToPrecision(principalTotal * monthlyRate * term, precision) : 0;
    const insurance =
      params.insuranceMode === 'fixed_monthly'
        ? roundToPrecision(insValue * term, precision)
        : params.insuranceMode === 'percent_of_balance'
          ? roundToPrecision(principalTotal * (insValue / 100) * term, precision)
          : 0;
    const total = roundToPrecision(principalTotal + interest + insurance, precision);
    installments.push({
      index: 1,
      date: maturityDate,
      year,
      month,
      openingBalance: principalTotal,
      principal: principalTotal,
      interest,
      insurance,
      total,
      closingBalance: 0,
    });
  } else if (
    params.scheduleType === 'equal_installments' ||
    ((params.scheduleType === 'french' || params.scheduleType === 'german') && monthlyRate === 0)
  ) {
    const basePrincipal = roundToPrecision(principalTotal / term, precision);
    let remaining = principalTotal;
    for (let i = 0; i < term; i++) {
      const date = addMonthsToDateString(startDate, i);
      const { year, month } = toYearMonth(date);
      const opening = remaining;
      const principal =
        i === term - 1 ? roundToPrecision(remaining, precision) : Math.min(remaining, basePrincipal);
      const insurance = calcInsuranceForMonth(params.insuranceMode, insValue, opening, precision);
      const closing = roundToPrecision(Math.max(0, opening - principal), precision);
      const total = roundToPrecision(principal + insurance, precision);
      installments.push({
        index: i + 1,
        date,
        year,
        month,
        openingBalance: opening,
        principal,
        interest: 0,
        insurance,
        total,
        closingBalance: closing,
      });
      remaining = closing;
    }
  } else if (params.scheduleType === 'french') {
    const factor = Math.pow(1 + monthlyRate, -term);
    const pmt = (principalTotal * monthlyRate) / (1 - factor);
    let remaining = principalTotal;
    for (let i = 0; i < term; i++) {
      const date = addMonthsToDateString(startDate, i);
      const { year, month } = toYearMonth(date);
      const opening = remaining;
      const interest = roundToPrecision(opening * monthlyRate, precision);
      const rawPrincipal = roundToPrecision(pmt - interest, precision);
      const principal =
        i === term - 1 ? roundToPrecision(remaining, precision) : Math.min(remaining, Math.max(0, rawPrincipal));
      const insurance = calcInsuranceForMonth(params.insuranceMode, insValue, opening, precision);
      const closing = roundToPrecision(Math.max(0, opening - principal), precision);
      const total = roundToPrecision(principal + interest + insurance, precision);
      installments.push({
        index: i + 1,
        date,
        year,
        month,
        openingBalance: opening,
        principal,
        interest,
        insurance,
        total,
        closingBalance: closing,
      });
      remaining = closing;
    }
  } else if (params.scheduleType === 'german') {
    const basePrincipal = roundToPrecision(principalTotal / term, precision);
    let remaining = principalTotal;
    for (let i = 0; i < term; i++) {
      const date = addMonthsToDateString(startDate, i);
      const { year, month } = toYearMonth(date);
      const opening = remaining;
      const interest = roundToPrecision(opening * monthlyRate, precision);
      const principal =
        i === term - 1 ? roundToPrecision(remaining, precision) : Math.min(remaining, basePrincipal);
      const insurance = calcInsuranceForMonth(params.insuranceMode, insValue, opening, precision);
      const closing = roundToPrecision(Math.max(0, opening - principal), precision);
      const total = roundToPrecision(principal + interest + insurance, precision);
      installments.push({
        index: i + 1,
        date,
        year,
        month,
        openingBalance: opening,
        principal,
        interest,
        insurance,
        total,
        closingBalance: closing,
      });
      remaining = closing;
    }
  } else if (params.scheduleType === 'interest_only') {
    const fixedInterest = roundToPrecision(principalTotal * monthlyRate, precision);
    for (let i = 0; i < term; i++) {
      const date = addMonthsToDateString(startDate, i);
      const { year, month } = toYearMonth(date);
      const opening = principalTotal;
      const principal = i === term - 1 ? principalTotal : 0;
      const insurance = calcInsuranceForMonth(params.insuranceMode, insValue, opening, precision);
      const closing = i === term - 1 ? 0 : principalTotal;
      const total = roundToPrecision(principal + fixedInterest + insurance, precision);
      installments.push({
        index: i + 1,
        date,
        year,
        month,
        openingBalance: opening,
        principal,
        interest: fixedInterest,
        insurance,
        total,
        closingBalance: closing,
      });
    }
  }

  return summarizeInstallments(installments, precision);
}

function summarizeInstallments(installments: DebtInstallment[], precision: number): DebtScheduleSummary {
  const totalPrincipal = roundToPrecision(
    installments.reduce((sum, r) => sum + r.principal, 0),
    precision,
  );
  const totalInterest = roundToPrecision(
    installments.reduce((sum, r) => sum + r.interest, 0),
    precision,
  );
  const totalInsurance = roundToPrecision(
    installments.reduce((sum, r) => sum + r.insurance, 0),
    precision,
  );
  const totalPayment = roundToPrecision(totalPrincipal + totalInterest + totalInsurance, precision);
  return {
    installments,
    totalPrincipal,
    totalInterest,
    totalInsurance,
    totalPayment,
    firstInstallmentTotal: installments[0]?.total ?? 0,
  };
}

function generateScheduleWithFixedPayment(
  remainingStart: number,
  monthlyRate: number,
  scheduleType: DebtScheduleType,
  baselinePrincipalOrPmt: number,
  insuranceMode: DebtInsuranceMode,
  insuranceValue: number,
  nextPaymentDate: string,
  startIndex: number,
  maxMonths: number,
  precision: number,
): DebtInstallment[] {
  const rows: DebtInstallment[] = [];
  let remaining = roundToPrecision(remainingStart, precision);
  const dateBase = toDateInputValue(nextPaymentDate);

  for (let i = 0; i < maxMonths && remaining > 0; i++) {
    const date = addMonthsToDateString(dateBase, i);
    const { year, month } = toYearMonth(date);
    const opening = remaining;
    const interest = monthlyRate > 0 ? roundToPrecision(opening * monthlyRate, precision) : 0;

    let rawPrincipal: number;
    if (scheduleType === 'french' && monthlyRate > 0) {
      rawPrincipal = roundToPrecision(baselinePrincipalOrPmt - interest, precision);
    } else {
      rawPrincipal = roundToPrecision(baselinePrincipalOrPmt, precision);
    }

    if (rawPrincipal <= 0) {
      // Safeguard against non-amortizing payment smaller than monthly interest.
      break;
    }

    const isLast = i === maxMonths - 1 || rawPrincipal >= remaining - Math.pow(10, -precision - 1);
    const principal = isLast ? roundToPrecision(remaining, precision) : Math.min(remaining, rawPrincipal);
    const insurance = calcInsuranceForMonth(insuranceMode, insuranceValue, opening, precision);
    const closing = roundToPrecision(Math.max(0, opening - principal), precision);
    const total = roundToPrecision(principal + interest + insurance, precision);

    rows.push({
      index: startIndex + i,
      date,
      year,
      month,
      openingBalance: opening,
      principal,
      interest,
      insurance,
      total,
      closingBalance: closing,
    });
    remaining = closing;
  }

  return rows;
}

/**
 * Computes live progress, grouped payment history, and recalculated remaining schedule
 * from real ledger transactions for a DebtProfile.
 */
export function computeDebtProgress(
  profile: DebtProfile,
  accounts: Account[],
  transactions: Transaction[],
  liveBalances?: Map<string, number>,
): DebtProgress {
  const account = accounts.find((a) => a.id === profile.account_id && a.deleted_at === null);
  const precision = clampPrecision(account?.precision ?? 2);
  const balances = liveBalances ?? computeAccountBalances(accounts, transactions);

  const originalPrincipal = roundToPrecision(Math.max(0, Number(profile.principal_amount) || 0), precision);
  const annualRate = Math.max(0, Number(profile.annual_interest_rate) || 0);
  const monthlyRate = annualRate / 100 / 12;
  const insValue = Math.max(0, Number(profile.insurance_value) || 0);

  const linkedTxs = transactions.filter(
    (tx) => tx.deleted_at === null && tx.debt_profile_id === profile.id,
  );

  // Build grouped payment history
  const groupMap = new Map<string, DebtPaymentGroup>();
  let interestPaid = 0;
  let insurancePaid = 0;
  let principalPaidFromTx = 0;
  let hasDisbursementTx = false;

  for (const tx of linkedTxs) {
    const comp = tx.debt_component;
    const rawAmount =
      comp === 'principal' && tx.to_amount !== null ? Number(tx.to_amount) : Number(tx.amount);
    const amt = Number.isFinite(rawAmount) ? rawAmount : 0;

    if (comp === 'disbursement') {
      hasDisbursementTx = true;
    } else if (comp === 'principal') {
      principalPaidFromTx += amt;
    } else if (comp === 'interest') {
      interestPaid += amt;
    } else if (comp === 'insurance') {
      insurancePaid += amt;
    }

    const gKey = tx.debt_payment_group_id ?? tx.id;
    let group = groupMap.get(gKey);
    if (!group) {
      group = {
        groupId: gKey,
        date: toDateInputValue(tx.transaction_date),
        note: tx.note,
        principal: 0,
        interest: 0,
        insurance: 0,
        total: 0,
        isDisbursement: comp === 'disbursement',
        transactions: [],
      };
      groupMap.set(gKey, group);
    }

    if (comp === 'principal') group.principal = roundToPrecision(group.principal + amt, precision);
    if (comp === 'interest') group.interest = roundToPrecision(group.interest + amt, precision);
    if (comp === 'insurance') group.insurance = roundToPrecision(group.insurance + amt, precision);
    if (comp === 'disbursement') {
      group.principal = roundToPrecision(group.principal + amt, precision);
      group.isDisbursement = true;
    }
    group.transactions.push(tx);
    group.total = roundToPrecision(group.principal + group.interest + group.insurance, precision);
  }

  const paymentHistory = Array.from(groupMap.values()).sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return b.groupId.localeCompare(a.groupId);
  });

  const paidPaymentGroups = paymentHistory.filter((g) => !g.isDisbursement);
  const paidInstallmentCount = paidPaymentGroups.filter((g) => g.principal > 0 || g.interest > 0).length;

  const rawLiveBalance = account ? (balances.get(account.id) ?? Number(account.initial_balance)) : 0;
  const remainingPrincipal =
    profile.status === 'settled'
      ? 0
      : profile.status === 'planned'
        ? originalPrincipal
        : roundToPrecision(Math.max(0, rawLiveBalance), precision);

  const principalPaid =
    profile.status === 'planned'
      ? 0
      : roundToPrecision(
          Math.max(principalPaidFromTx, Math.max(0, originalPrincipal - remainingPrincipal)),
          precision,
        );

  const progressPercent =
    profile.status === 'settled'
      ? 100
      : originalPrincipal > 0
        ? Math.min(100, Math.max(0, (principalPaid / originalPrincipal) * 100))
        : 0;

  let remainingSchedule: DebtInstallment[] = [];

  if (profile.status === 'planned') {
    remainingSchedule = generateDebtSchedule({
      principalAmount: originalPrincipal,
      annualInterestRate: annualRate,
      termMonths: profile.term_months,
      scheduleType: profile.schedule_type,
      insuranceMode: profile.insurance_mode,
      insuranceValue: insValue,
      firstPaymentDate: profile.first_payment_date,
      precision,
    }).installments;
  } else if (profile.status === 'active' && remainingPrincipal > 0) {
    const remainingMonths = Math.max(1, profile.term_months - paidInstallmentCount);
    const nextPaymentDate =
      profile.schedule_type === 'bullet'
        ? toDateInputValue(profile.first_payment_date)
        : addMonthsToDateString(profile.first_payment_date, paidInstallmentCount);

    if (
      profile.prepayment_mode === 'reduce_term' &&
      paidInstallmentCount > 0 &&
      (profile.schedule_type === 'french' ||
        profile.schedule_type === 'equal_installments' ||
        profile.schedule_type === 'german')
    ) {
      const originalSchedule = generateDebtSchedule({
        principalAmount: originalPrincipal,
        annualInterestRate: annualRate,
        termMonths: profile.term_months,
        scheduleType: profile.schedule_type,
        insuranceMode: profile.insurance_mode,
        insuranceValue: insValue,
        firstPaymentDate: profile.first_payment_date,
        precision,
      }).installments;

      const baseline =
        profile.schedule_type === 'french' && monthlyRate > 0
          ? (originalSchedule[0]?.principal ?? 0) + (originalSchedule[0]?.interest ?? 0)
          : originalSchedule[0]?.principal ?? 0;

      remainingSchedule = generateScheduleWithFixedPayment(
        remainingPrincipal,
        monthlyRate,
        profile.schedule_type,
        baseline,
        profile.insurance_mode,
        insValue,
        nextPaymentDate,
        paidInstallmentCount + 1,
        profile.term_months + 120,
        precision,
      );
    } else {
      const generated = generateDebtSchedule({
        principalAmount: remainingPrincipal,
        annualInterestRate: annualRate,
        termMonths: remainingMonths,
        scheduleType: profile.schedule_type,
        insuranceMode: profile.insurance_mode,
        insuranceValue: insValue,
        firstPaymentDate: nextPaymentDate,
        precision,
      }).installments;

      remainingSchedule = generated.map((row, idx) => ({
        ...row,
        index: paidInstallmentCount + idx + 1,
      }));
    }
  }

  return {
    profile,
    account,
    originalPrincipal,
    remainingPrincipal,
    principalPaid,
    interestPaid: roundToPrecision(interestPaid, precision),
    insurancePaid: roundToPrecision(insurancePaid, precision),
    progressPercent,
    paidInstallmentCount,
    hasDisbursementTx,
    remainingSchedule,
    nextInstallment: remainingSchedule[0] ?? null,
    paymentHistory,
  };
}

export interface PlannedDisbursementEntry {
  profile: DebtProfile;
  account: Account | undefined;
  date: string; // YYYY-MM-DD
  year: number;
  month: number;
  nativeAmount: number;
  currencyUnit: string;
  baseAmount: number | null;
  missingRate: boolean;
}

/**
 * Aggregates planned (not-yet-disbursed) debt disbursements converted to base currency.
 * Never counted as Income.
 */
export function computePlannedDisbursementsByMonth(
  debtProfiles: DebtProfile[],
  accounts: Account[],
  year: number,
  baseCurrency: string,
  exchangeRates: ExchangeRate[],
): {
  monthlyTotals: number[]; // length 12
  annualTotal: number;
  entries: PlannedDisbursementEntry[];
  missingRateUnits: string[];
} {
  const monthlyTotals = Array(12).fill(0) as number[];
  const entries: PlannedDisbursementEntry[] = [];
  const missingSet = new Set<string>();

  for (const profile of debtProfiles) {
    if (profile.deleted_at !== null || profile.status !== 'planned') continue;
    const date = toDateInputValue(profile.disbursement_date);
    const { year: y, month: m } = toYearMonth(date);
    if (y !== year) continue;

    const acc = accounts.find((a) => a.id === profile.account_id && a.deleted_at === null);
    const unit = (acc?.currency_unit ?? baseCurrency).toUpperCase();
    const nativeAmount = Number(profile.principal_amount) || 0;
    const conv = convertToBaseCurrency(nativeAmount, unit, baseCurrency, exchangeRates);

    if (conv.missingRate || conv.converted === null) {
      missingSet.add(unit);
    } else if (m >= 1 && m <= 12) {
      monthlyTotals[m - 1] += conv.converted;
    }

    entries.push({
      profile,
      account: acc,
      date,
      year: y,
      month: m,
      nativeAmount,
      currencyUnit: unit,
      baseAmount: conv.converted,
      missingRate: conv.missingRate,
    });
  }

  entries.sort((a, b) => a.date.localeCompare(b.date));
  const annualTotal = monthlyTotals.reduce((sum, v) => sum + v, 0);

  return {
    monthlyTotals,
    annualTotal,
    entries,
    missingRateUnits: Array.from(missingSet).sort(),
  };
}

export interface AnnualPlanSyncBatchParams {
  userId: string;
  debtProfiles: DebtProfile[];
  accounts: Account[];
  transactions: Transaction[];
  existingPlans: AnnualPlan[];
  baseCurrency: string;
  exchangeRates: ExchangeRate[];
  overwriteOverrides?: boolean;
  /** Category IDs whose existing future plans (from currentMonth onward) should be cleared if no active debt contributes */
  clearSettledCategoryIds?: string[];
  clearFromYearMonth?: { year: number; month: number };
}

export interface AnnualPlanSyncBatchResult {
  records: AnnualPlan[];
  skippedOverrides: number;
  missingRateUnits: string[];
}

/**
 * Recalculates AnnualPlan entries for all planned & active debts:
 * - Principal uses each debt's dedicated `debt` subcategory (no mixing across debts).
 * - Interest & Insurance safely sum across all planned/active debts sharing the same expense category.
 * Respects `is_override: true` unless `overwriteOverrides` is true.
 */
export function buildAnnualPlanSyncBatchForDebts(
  params: AnnualPlanSyncBatchParams,
): AnnualPlanSyncBatchResult {
  const {
    userId,
    debtProfiles,
    accounts,
    transactions,
    existingPlans,
    baseCurrency,
    exchangeRates,
    overwriteOverrides = false,
    clearSettledCategoryIds = [],
    clearFromYearMonth,
  } = params;

  const liveBalances = computeAccountBalances(accounts, transactions);
  const missingSet = new Set<string>();
  const totals = new Map<string, number>(); // key = `${catId}|${year}|${month}`
  const touchedCategories = new Set<string>(clearSettledCategoryIds);

  const addTotal = (categoryId: string, year: number, month: number, value: number) => {
    if (!Number.isFinite(value) || value < 0) return;
    const key = `${categoryId}|${year}|${month}`;
    totals.set(key, (totals.get(key) ?? 0) + value);
  };

  for (const profile of debtProfiles) {
    if (profile.deleted_at !== null) continue;
    if (profile.status === 'settled') continue;

    const acc = accounts.find((a) => a.id === profile.account_id && a.deleted_at === null);
    const unit = (acc?.currency_unit ?? baseCurrency).toUpperCase();
    const convRate = resolveExchangeRate(unit, baseCurrency, exchangeRates);
    if (convRate.rate === null) {
      missingSet.add(unit);
      continue;
    }

    const progress = computeDebtProgress(profile, accounts, transactions, liveBalances);
    if (profile.principal_category_id) touchedCategories.add(profile.principal_category_id);
    if (profile.interest_category_id) touchedCategories.add(profile.interest_category_id);
    if (profile.insurance_category_id) touchedCategories.add(profile.insurance_category_id);

    for (const row of progress.remainingSchedule) {
      if (profile.principal_category_id && row.principal > 0 && profile.link_goal_on_payment) {
        addTotal(profile.principal_category_id, row.year, row.month, row.principal * convRate.rate);
      }
      if (profile.interest_category_id && row.interest > 0) {
        addTotal(profile.interest_category_id, row.year, row.month, row.interest * convRate.rate);
      }
      if (profile.insurance_category_id && row.insurance > 0) {
        addTotal(profile.insurance_category_id, row.year, row.month, row.insurance * convRate.rate);
      }
    }
  }

  // Index existing plans by `${catId}|${year}|${month}`
  const existingByKey = new Map<string, AnnualPlan>();
  for (const plan of existingPlans) {
    if (plan.deleted_at !== null) continue;
    const key = `${plan.category_id}|${plan.year}|${plan.month}`;
    const prev = existingByKey.get(key);
    if (!prev || plan.updated_at >= prev.updated_at) {
      existingByKey.set(key, plan);
    }
  }

  // Ensure cleared/settled future months are zeroed if no other active debt contributes
  if (clearFromYearMonth && touchedCategories.size > 0) {
    const clearIndex = clearFromYearMonth.year * 12 + clearFromYearMonth.month;
    for (const plan of existingByKey.values()) {
      if (!touchedCategories.has(plan.category_id)) continue;
      if (plan.year * 12 + plan.month < clearIndex) continue;
      const key = `${plan.category_id}|${plan.year}|${plan.month}`;
      if (!totals.has(key) && Number(plan.planned_amount) > 0) {
        totals.set(key, 0);
      }
    }
  }

  const now = new Date().toISOString();
  const records: AnnualPlan[] = [];
  let skippedOverrides = 0;

  for (const [key, sumVal] of totals.entries()) {
    const [categoryId, yStr, mStr] = key.split('|');
    const year = Number(yStr);
    const month = Number(mStr);
    const normalized = normalizeDecimalString(String(roundToPrecision(sumVal, 2)), 2);
    const existing = existingByKey.get(key);

    if (existing?.is_override && !overwriteOverrides) {
      skippedOverrides++;
      continue;
    }

    if (existing) {
      if (normalizeDecimalString(existing.planned_amount, 2) === normalized && !existing.is_override) {
        continue;
      }
      records.push({
        ...existing,
        planned_amount: normalized,
        is_override: false,
        updated_at: now,
        deleted_at: null,
      });
    } else if (Number(normalized) > 0) {
      records.push({
        id: crypto.randomUUID(),
        user_id: userId,
        category_id: categoryId,
        year,
        month,
        planned_amount: normalized,
        is_override: false,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      });
    }
  }

  return {
    records,
    skippedOverrides,
    missingRateUnits: Array.from(missingSet).sort(),
  };
}

export interface BuildDisbursementInput {
  userId: string;
  profile: DebtProfile;
  debtAccount: Account;
  destinationAccount: Account;
  amount: string; // in debtAccount unit
  toAmount?: string; // in destinationAccount unit (if dual-unit)
  date: string; // YYYY-MM-DD
  manualFrozenRate?: string;
  note?: string;
  baseCurrency: string;
  exchangeRates: ExchangeRate[];
}

export function buildDisbursementTransaction(input: BuildDisbursementInput): {
  transaction?: Transaction;
  updatedProfile?: DebtProfile;
  error?: string;
} {
  const amtNum = Number(String(input.amount).replace(/,/g, ''));
  if (!Number.isFinite(amtNum) || amtNum <= 0) {
    return { error: 'Enter a valid disbursement amount greater than zero.' };
  }
  const normalizedAmount = normalizeDecimalString(input.amount, input.debtAccount.precision);

  const dualUnit = isDualUnitTransfer(input.debtAccount, input.destinationAccount);
  let normalizedToAmount: string;
  let implicitRate: string | null = null;

  if (dualUnit) {
    const toNum = Number(String(input.toAmount ?? '').replace(/,/g, ''));
    if (!Number.isFinite(toNum) || toNum <= 0) {
      return {
        error: `Enter the amount received in ${input.destinationAccount.currency_unit.toUpperCase()}.`,
      };
    }
    normalizedToAmount = normalizeDecimalString(
      String(input.toAmount),
      input.destinationAccount.precision,
    );
    implicitRate = calculateImplicitRate(normalizedAmount, normalizedToAmount);
  } else {
    normalizedToAmount = normalizeDecimalString(
      normalizedAmount,
      input.destinationAccount.precision,
    );
  }

  const fromUnit = input.debtAccount.currency_unit.trim().toUpperCase();
  const base = input.baseCurrency.trim().toUpperCase();
  let frozenRate: string;

  if (input.manualFrozenRate && input.manualFrozenRate.trim()) {
    const r = Number(input.manualFrozenRate);
    if (!Number.isFinite(r) || r <= 0) {
      return { error: 'Exchange rate must be greater than zero.' };
    }
    frozenRate = normalizeDecimalString(input.manualFrozenRate, 8);
  } else if (fromUnit === base) {
    frozenRate = '1.00000000';
  } else {
    const resolved = resolveExchangeRate(fromUnit, base, input.exchangeRates);
    if (resolved.rate === null) {
      return {
        error: `No exchange rate found for ${fromUnit} → ${base}. Enter a rate manually.`,
      };
    }
    frozenRate = normalizeDecimalString(String(resolved.rate), 8);
  }

  const now = new Date().toISOString();
  const txDate = normalizeTransactionDateToISO(input.date);

  const transaction: Transaction = {
    id: crypto.randomUUID(),
    user_id: input.userId,
    type: 'transfer',
    account_id: input.debtAccount.id,
    to_account_id: input.destinationAccount.id,
    category_id: null,
    amount: normalizedAmount,
    to_amount: normalizedToAmount,
    frozen_exchange_rate: frozenRate,
    implicit_rate: implicitRate,
    transaction_date: txDate,
    note: (input.note ?? '').trim() || `Loan disbursement: ${input.profile.name}`,
    recurring_template_id: null,
    debt_profile_id: input.profile.id,
    debt_payment_group_id: crypto.randomUUID(),
    debt_component: 'disbursement',
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };

  const updatedProfile: DebtProfile = {
    ...input.profile,
    status: 'active',
    disbursement_date: txDate,
    disbursement_account_id: input.destinationAccount.id,
    updated_at: now,
  };

  return { transaction, updatedProfile };
}

export interface BuildDebtPaymentInput {
  userId: string;
  profile: DebtProfile;
  debtAccount: Account;
  sourceAccount: Account;
  principalAmount: string; // in debtAccount unit
  sourcePrincipalAmount?: string; // in sourceAccount unit if dual-unit
  interestAmount: string; // in debtAccount unit (converted proportionally if dual-unit, or entered in source unit)
  insuranceAmount: string; // in debtAccount unit
  sourceInterestAmount?: string;
  sourceInsuranceAmount?: string;
  date: string; // YYYY-MM-DD
  linkGoalCategory: boolean;
  settleDebt?: boolean;
  archiveAccountOnSettle?: boolean;
  manualFrozenRate?: string;
  note?: string;
  baseCurrency: string;
  exchangeRates: ExchangeRate[];
}

export interface BuildDebtPaymentResult {
  transactions?: Transaction[];
  updatedProfile?: DebtProfile;
  updatedAccount?: Account;
  error?: string;
}

/**
 * Builds atomic standard ledger entries for a debt payment:
 * - Principal: transfer sourceAccount -> debtAccount (optional Goal Category link)
 * - Interest: expense from sourceAccount
 * - Insurance: expense from sourceAccount
 * All entries share `debt_payment_group_id` for exact reporting and 1-click undo.
 */
export function buildDebtPaymentTransactions(input: BuildDebtPaymentInput): BuildDebtPaymentResult {
  const principal = Math.max(0, Number(String(input.principalAmount || '0').replace(/,/g, '')) || 0);
  const interest = Math.max(0, Number(String(input.interestAmount || '0').replace(/,/g, '')) || 0);
  const insurance = Math.max(0, Number(String(input.insuranceAmount || '0').replace(/,/g, '')) || 0);

  if (principal <= 0 && interest <= 0 && insurance <= 0) {
    return { error: 'Enter at least one payment amount (principal, interest, or insurance).' };
  }
  if (interest > 0 && !input.profile.interest_category_id) {
    return {
      error: 'Select an expense category for Loan Interest on this debt before logging interest.',
    };
  }
  if (insurance > 0 && !input.profile.insurance_category_id) {
    return {
      error: 'Select an expense category for Debt Insurance on this debt before logging insurance.',
    };
  }

  const dualUnit = isDualUnitTransfer(input.sourceAccount, input.debtAccount);
  const srcUnit = input.sourceAccount.currency_unit.trim().toUpperCase();
  const base = input.baseCurrency.trim().toUpperCase();

  let srcFrozenRate: string;
  if (input.manualFrozenRate && input.manualFrozenRate.trim()) {
    const r = Number(input.manualFrozenRate);
    if (!Number.isFinite(r) || r <= 0) {
      return { error: 'Exchange rate must be greater than zero.' };
    }
    srcFrozenRate = normalizeDecimalString(input.manualFrozenRate, 8);
  } else if (srcUnit === base) {
    srcFrozenRate = '1.00000000';
  } else {
    const resolved = resolveExchangeRate(srcUnit, base, input.exchangeRates);
    if (resolved.rate === null) {
      return {
        error: `No exchange rate found for ${srcUnit} → ${base}. Enter a rate manually.`,
      };
    }
    srcFrozenRate = normalizeDecimalString(String(resolved.rate), 8);
  }

  const now = new Date().toISOString();
  const txDate = normalizeTransactionDateToISO(input.date);
  const groupId = crypto.randomUUID();
  const cleanNote = (input.note ?? '').trim() || `Loan payment: ${input.profile.name}`;
  const txs: Transaction[] = [];

  if (principal > 0) {
    const normToPrincipal = normalizeDecimalString(
      String(principal),
      input.debtAccount.precision,
    );
    let normOutPrincipal = normToPrincipal;
    let implicitRate: string | null = null;

    if (dualUnit) {
      const outNum = Number(String(input.sourcePrincipalAmount ?? '').replace(/,/g, ''));
      if (!Number.isFinite(outNum) || outNum <= 0) {
        return {
          error: `Enter the principal paid in ${input.sourceAccount.currency_unit.toUpperCase()}.`,
        };
      }
      normOutPrincipal = normalizeDecimalString(
        String(input.sourcePrincipalAmount),
        input.sourceAccount.precision,
      );
      implicitRate = calculateImplicitRate(normOutPrincipal, normToPrincipal);
    } else {
      normOutPrincipal = normalizeDecimalString(normToPrincipal, input.sourceAccount.precision);
    }

    txs.push({
      id: crypto.randomUUID(),
      user_id: input.userId,
      type: 'transfer',
      account_id: input.sourceAccount.id,
      to_account_id: input.debtAccount.id,
      category_id: input.linkGoalCategory ? input.profile.principal_category_id : null,
      amount: normOutPrincipal,
      to_amount: normToPrincipal,
      frozen_exchange_rate: srcFrozenRate,
      implicit_rate: implicitRate,
      transaction_date: txDate,
      note: `${cleanNote} (Principal)`,
      recurring_template_id: null,
      debt_profile_id: input.profile.id,
      debt_payment_group_id: groupId,
      debt_component: 'principal',
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });
  }

  if (interest > 0 && input.profile.interest_category_id) {
    const outInterest = dualUnit && input.sourceInterestAmount ? input.sourceInterestAmount : String(interest);
    const numInterest = Number(String(outInterest).replace(/,/g, ''));
    if (!Number.isFinite(numInterest) || numInterest <= 0) {
      return {
        error: `Enter a valid interest amount in ${input.sourceAccount.currency_unit.toUpperCase()}.`,
      };
    }
    txs.push({
      id: crypto.randomUUID(),
      user_id: input.userId,
      type: 'expense',
      account_id: input.sourceAccount.id,
      to_account_id: null,
      category_id: input.profile.interest_category_id,
      amount: normalizeDecimalString(outInterest, input.sourceAccount.precision),
      to_amount: null,
      frozen_exchange_rate: srcFrozenRate,
      implicit_rate: null,
      transaction_date: txDate,
      note: `${cleanNote} (Interest)`,
      recurring_template_id: null,
      debt_profile_id: input.profile.id,
      debt_payment_group_id: groupId,
      debt_component: 'interest',
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });
  }

  if (insurance > 0 && input.profile.insurance_category_id) {
    const outInsurance = dualUnit && input.sourceInsuranceAmount ? input.sourceInsuranceAmount : String(insurance);
    const numInsurance = Number(String(outInsurance).replace(/,/g, ''));
    if (!Number.isFinite(numInsurance) || numInsurance <= 0) {
      return {
        error: `Enter a valid insurance amount in ${input.sourceAccount.currency_unit.toUpperCase()}.`,
      };
    }
    txs.push({
      id: crypto.randomUUID(),
      user_id: input.userId,
      type: 'expense',
      account_id: input.sourceAccount.id,
      to_account_id: null,
      category_id: input.profile.insurance_category_id,
      amount: normalizeDecimalString(outInsurance, input.sourceAccount.precision),
      to_amount: null,
      frozen_exchange_rate: srcFrozenRate,
      implicit_rate: null,
      transaction_date: txDate,
      note: `${cleanNote} (Insurance)`,
      recurring_template_id: null,
      debt_profile_id: input.profile.id,
      debt_payment_group_id: groupId,
      debt_component: 'insurance',
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });
  }

  let updatedProfile: DebtProfile | undefined;
  let updatedAccount: Account | undefined;

  if (input.settleDebt) {
    updatedProfile = {
      ...input.profile,
      status: 'settled',
      settled_at: txDate,
      updated_at: now,
    };
    if (input.archiveAccountOnSettle) {
      updatedAccount = {
        ...input.debtAccount,
        is_archived: true,
        updated_at: now,
      };
    }
  }

  return {
    transactions: txs,
    updatedProfile,
    updatedAccount,
  };
}

export interface BuildDebtDeletionParams {
  userId: string;
  profile: DebtProfile;
  mode: 'delete_all' | 'archive';
  accounts: Account[];
  categories: Category[];
  debtProfiles: DebtProfile[];
  annualPlans: AnnualPlan[];
  transactions: Transaction[];
  baseCurrency: string;
  exchangeRates: ExchangeRate[];
  currentYearMonth?: { year: number; month: number };
  now?: string;
}

export interface BuildDebtDeletionResult {
  writes: MultiTableWrite[];
  deletedTransactionCount: number;
  clearedPlanCount: number;
  deletedAccount: boolean;
  deletedCategory: boolean;
}

/**
 * Builds an atomic multi-table write batch to either completely delete a debt profile
 * (profile, dedicated account, dedicated subcategory, linked transactions, and synced
 * principal/interest/insurance annual plan entries) or archive it while preserving history
 * and clearing future plan entries.
 */
export function buildDebtDeletionWrites(params: BuildDebtDeletionParams): BuildDebtDeletionResult {
  const {
    userId,
    profile,
    mode,
    accounts,
    categories,
    debtProfiles,
    annualPlans,
    transactions,
    baseCurrency,
    exchangeRates,
    now = new Date().toISOString(),
  } = params;

  const nowDate = new Date(now);
  const currentYM = params.currentYearMonth ?? {
    year: nowDate.getUTCFullYear(),
    month: nowDate.getUTCMonth() + 1,
  };
  const currentMonthIndex = currentYM.year * 12 + currentYM.month;

  const writes: MultiTableWrite[] = [];
  const otherActiveProfiles = debtProfiles.filter(
    (p) => p.deleted_at === null && p.id !== profile.id,
  );
  const isAccountShared = otherActiveProfiles.some((p) => p.account_id === profile.account_id);
  const isPrincipalCatShared = otherActiveProfiles.some(
    (p) => p.principal_category_id === profile.principal_category_id,
  );

  const linkedAccount = accounts.find((a) => a.deleted_at === null && a.id === profile.account_id);
  const linkedPrincipalCat = categories.find(
    (c) => c.deleted_at === null && c.id === profile.principal_category_id,
  );
  const linkedTxs = transactions.filter(
    (tx) => tx.deleted_at === null && tx.debt_profile_id === profile.id,
  );

  let deletedAccount = false;
  let deletedCategory = false;
  let deletedTransactionCount = 0;

  if (mode === 'delete_all') {
    writes.push({
      table: 'debtProfiles',
      record: { ...profile, updated_at: now, deleted_at: now },
    });

    if (linkedAccount && !isAccountShared) {
      writes.push({
        table: 'accounts',
        record: { ...linkedAccount, updated_at: now, deleted_at: now },
      });
      deletedAccount = true;
    }

    if (linkedPrincipalCat && !isPrincipalCatShared) {
      writes.push({
        table: 'categories',
        record: { ...linkedPrincipalCat, updated_at: now, deleted_at: now },
      });
      deletedCategory = true;
    }

    for (const tx of linkedTxs) {
      writes.push({
        table: 'transactions',
        record: { ...tx, updated_at: now, deleted_at: now },
      });
    }
    deletedTransactionCount = linkedTxs.length;
  } else {
    // Archive mode: preserve transactions/history, settle profile, archive account & subcategory
    const settledProfile: DebtProfile = {
      ...profile,
      status: 'settled',
      settled_at: profile.settled_at ?? now,
      updated_at: now,
    };
    writes.push({ table: 'debtProfiles', record: settledProfile });

    if (linkedAccount && !isAccountShared) {
      const archivedAcc: Account = { ...linkedAccount, is_archived: true, updated_at: now };
      writes.push({ table: 'accounts', record: archivedAcc });
    }

    if (linkedPrincipalCat && !isPrincipalCatShared) {
      const archivedCat: Category = { ...linkedPrincipalCat, is_archived: true, updated_at: now };
      writes.push({ table: 'categories', record: archivedCat });
    }
  }

  // Clean up annual plan entries for principal, interest, and insurance
  let clearedPlanCount = 0;
  const remainingTxs =
    mode === 'delete_all'
      ? transactions.filter((tx) => tx.debt_profile_id !== profile.id)
      : transactions;

  const dedicatedPrincipalId = !isPrincipalCatShared ? profile.principal_category_id : null;

  if (dedicatedPrincipalId) {
    for (const plan of annualPlans) {
      if (plan.deleted_at !== null || plan.category_id !== dedicatedPrincipalId) continue;
      if (mode === 'delete_all') {
        const deletedPlan: AnnualPlan = { ...plan, updated_at: now, deleted_at: now };
        writes.push({ table: 'annualPlans', record: deletedPlan });
        clearedPlanCount++;
      } else if (plan.year * 12 + plan.month >= currentMonthIndex && Number(plan.planned_amount) !== 0) {
        const clearedPlan: AnnualPlan = {
          ...plan,
          planned_amount: '0.00',
          is_override: false,
          updated_at: now,
        };
        writes.push({ table: 'annualPlans', record: clearedPlan });
        clearedPlanCount++;
      }
    }
  }

  // For shared categories (interest, insurance, and principal if shared), recalculate strictly
  // from remaining active debt profiles and apply changes only to those affected categories.
  const sharedCatIds = new Set<string>();
  if (profile.interest_category_id) sharedCatIds.add(profile.interest_category_id);
  if (profile.insurance_category_id) sharedCatIds.add(profile.insurance_category_id);
  if (isPrincipalCatShared && profile.principal_category_id) {
    sharedCatIds.add(profile.principal_category_id);
  }

  if (sharedCatIds.size > 0) {
    const clearFrom = mode === 'delete_all' ? { year: 1900, month: 1 } : currentYM;
    const syncRes = buildAnnualPlanSyncBatchForDebts({
      userId,
      debtProfiles: otherActiveProfiles,
      accounts,
      transactions: remainingTxs,
      existingPlans: annualPlans,
      baseCurrency,
      exchangeRates,
      overwriteOverrides: true,
      clearSettledCategoryIds: Array.from(sharedCatIds),
      clearFromYearMonth: clearFrom,
    });

    for (const rec of syncRes.records) {
      if (!sharedCatIds.has(rec.category_id)) continue;
      if (mode === 'archive' && rec.year * 12 + rec.month < currentMonthIndex) continue;
      writes.push({
        table: 'annualPlans',
        record: { ...rec, updated_at: now },
      });
      clearedPlanCount++;
    }
  }

  return {
    writes,
    deletedTransactionCount,
    clearedPlanCount,
    deletedAccount,
    deletedCategory,
  };
}

