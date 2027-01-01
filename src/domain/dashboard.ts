import type {
  Account,
  AnnualPlan,
  Category,
  CategoryType,
  DebtProfile,
  ExchangeRate,
  ReconciliationCheckpoint,
  Transaction,
} from '../types/domain';
import { t } from '../i18n';
import { buildAnnualPlanIndex, getMonthLabelsShort } from './annualPlan';
import {
  classifyLiquidCashflow,
  computeCurrentLiquidSavingsBase,
  computePeriodLiquidCashflow,
} from './cashflow';
import { computeDebtProgress, computePlannedDisbursementsByMonth } from './debts';
import { convertToBaseCurrency } from './decimal';
import {
  getLatestCheckpointByAccount,
  getReconciliationHealth,
  type ReconciliationHealthInfo,
} from './reconciliation';
import {
  computeAccountBalances,
  getTransactionBaseAmount,
  getTransactionYearMonth,
  toDateInputValue,
} from './transactions';

export type DashboardPeriodMode = 'current_month' | 'specific_month' | 'ytd';

export interface DashboardPeriod {
  mode: DashboardPeriodMode;
  year: number;
  month: number; // 1..12
}

export type TrafficLight = 'green' | 'yellow' | 'red' | 'neutral';

export interface CategoryExecutionRow {
  category: Category;
  planned: number;
  actual: number;
  percent: number | null; // null if planned == 0
  variance: number; // actual - planned
  trafficLight: TrafficLight;
  children: CategoryExecutionRow[];
  hasChildren: boolean;
}

export interface CategoryTypeExecution {
  type: CategoryType;
  planned: number;
  actual: number;
  percent: number | null;
  variance: number;
  trafficLight: TrafficLight;
  rows: CategoryExecutionRow[];
}

export interface MonthlyEvolutionPoint {
  month: number; // 1..12
  label: string;
  plannedIncome: number;
  actualIncome: number;
  plannedExpense: number;
  actualExpense: number;
  plannedNet: number;
  actualNet: number;
}

export interface AccountHealthItem {
  account: Account;
  nativeBalance: number;
  baseBalance: number | null;
  missingRate: boolean;
  lastCheckpoint: ReconciliationCheckpoint | null;
  health: ReconciliationHealthInfo;
}

export interface UpcomingDebtEvent {
  profileId: string;
  name: string;
  kind: 'payment' | 'disbursement';
  date: string; // YYYY-MM-DD
  baseAmount: number | null;
  nativeAmount: number;
  currencyUnit: string;
  missingRate: boolean;
}

export interface DebtOverviewMetrics {
  activeCount: number;
  plannedCount: number;
  settledCount: number;
  totalOriginalPrincipal: number;
  totalRemainingPrincipal: number;
  totalPrincipalPaid: number;
  overallProgressPercent: number;
  periodPrincipalPaid: number;
  periodInterestPaid: number;
  periodInsurancePaid: number;
  upcomingPayments: UpcomingDebtEvent[];
  upcomingDisbursements: UpcomingDebtEvent[];
  missingRateUnits: string[];
}

export interface DashboardKpis {
  netWorth: number;
  totalAssets: number;
  totalDebt: number;
  /** Current Accumulated Liquid Savings (Cash + Bank/Savings in base currency) */
  liquidSavingsTotal: number;
  missingRateUnits: string[];
  incomeActual: number;
  incomePlanned: number;
  expenseActual: number;
  expensePlanned: number;
  operatingNetActual: number;
  operatingNetPlanned: number;
  capitalNetActual: number;
  capitalNetPlanned: number;
  netCashflowActual: number; // operatingNetActual + capitalNetActual
  netCashflowPlanned: number; // operatingNetPlanned + capitalNetPlanned
  debtInflowsActual: number;
  debtInflowsPlanned: number;
  debtOutflowsActual: number;
  debtOutflowsPlanned: number;
  investmentInflowsActual: number;
  investmentInflowsPlanned: number;
  investmentOutflowsActual: number;
  investmentOutflowsPlanned: number;
  // Backward-compatible aliases kept aligned with the new model
  netBalanceActual: number; // operatingNetActual (incomeActual - expenseActual)
  netBalancePlanned: number; // operatingNetPlanned
  allocationsActual: number; // investmentOutflowsActual + debtOutflowsActual
  allocationsPlanned: number; // investmentOutflowsPlanned + debtOutflowsPlanned
  cashflowAfterAllocationsActual: number; // netCashflowActual (Operating + Capital)
  cashflowAfterAllocationsPlanned: number; // netCashflowPlanned (Operating + Capital)
  savingsActual: number;
  savingsPlanned: number;
}

export interface DashboardMetrics {
  periodLabel: string;
  monthsIncluded: number[];
  kpis: DashboardKpis;
  debtOverview: DebtOverviewMetrics;
  executionByType: Record<CategoryType, CategoryTypeExecution>;
  annualEvolution: MonthlyEvolutionPoint[];
  accountHealth: AccountHealthItem[];
}

export interface ComputeDashboardInput {
  period: DashboardPeriod;
  baseCurrency: string;
  accounts: Account[];
  categories: Category[];
  annualPlans: AnnualPlan[];
  transactions: Transaction[];
  debtProfiles?: DebtProfile[];
  exchangeRates: ExchangeRate[];
  reconciliationCheckpoints: ReconciliationCheckpoint[];
  now?: Date;
}

/**
 * Evaluates traffic-light status per PRD Section 4.6:
 * - Expense (lower is better): green < 80%, yellow 80%–100%, red > 100%
 * - Income & Goals (savings, investment, debt — higher/on-track is better):
 *   green >= 80%, yellow 50%–<80%, red < 50%
 */
export function evaluateTrafficLight(
  type: CategoryType,
  planned: number,
  actual: number,
): TrafficLight {
  if (planned <= 0) {
    if (actual <= 0) return 'neutral';
    return type === 'expense' ? 'red' : 'green';
  }

  const pct = (actual / planned) * 100;
  if (type === 'expense') {
    if (pct < 80) return 'green';
    if (pct <= 100) return 'yellow';
    return 'red';
  }

  if (pct >= 80) return 'green';
  if (pct >= 50) return 'yellow';
  return 'red';
}

export function getMonthsForPeriod(period: DashboardPeriod, now: Date = new Date()): number[] {
  if (period.mode === 'ytd') {
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const throughMonth =
      period.year < currentYear ? 12 : period.year === currentYear ? currentMonth : 1;
    return Array.from({ length: Math.max(1, Math.min(12, throughMonth)) }, (_, i) => i + 1);
  }
  return [Math.max(1, Math.min(12, period.month))];
}

function sortCategories(list: Category[]): Category[] {
  return [...list].sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.name.localeCompare(b.name);
  });
}

function buildExecutionRow(
  category: Category,
  type: CategoryType,
  plannedByCat: Map<string, number>,
  actualByCat: Map<string, number>,
  children: CategoryExecutionRow[] = [],
): CategoryExecutionRow {
  const hasChildren = children.length > 0;
  const planned = hasChildren
    ? children.reduce((sum, c) => sum + c.planned, 0) + (plannedByCat.get(category.id) ?? 0)
    : (plannedByCat.get(category.id) ?? 0);
  const actual = hasChildren
    ? children.reduce((sum, c) => sum + c.actual, 0) + (actualByCat.get(category.id) ?? 0)
    : (actualByCat.get(category.id) ?? 0);

  const percent = planned > 0 ? (actual / planned) * 100 : null;
  const variance = actual - planned;
  const trafficLight = evaluateTrafficLight(type, planned, actual);

  return {
    category,
    planned,
    actual,
    percent,
    variance,
    trafficLight,
    children,
    hasChildren,
  };
}

/**
 * Pure 100% client-side Dashboard computation engine aligned with Real Liquid Cashflow.
 */
export function computeDashboardMetrics(input: ComputeDashboardInput): DashboardMetrics {
  const {
    period,
    baseCurrency,
    accounts,
    categories,
    annualPlans,
    transactions,
    debtProfiles = [],
    exchangeRates,
    reconciliationCheckpoints,
    now = new Date(),
  } = input;

  const activeAccounts = accounts.filter((a) => a.deleted_at === null && !a.is_archived);
  const accountById = new Map(accounts.filter((a) => a.deleted_at === null).map((a) => [a.id, a]));
  const allNonDeletedCategories = categories.filter((c) => c.deleted_at === null);
  const categoryById = new Map(allNonDeletedCategories.map((c) => [c.id, c]));

  const monthsIncluded = getMonthsForPeriod(period, now);
  const monthSet = new Set(monthsIncluded);

  const monthLabelsShort = getMonthLabelsShort();
  const periodLabel =
    period.mode === 'ytd'
      ? t('dashboard.ytdLabel', {
          year: period.year,
          startMonth: monthLabelsShort[0],
          endMonth: monthLabelsShort[monthsIncluded[monthsIncluded.length - 1] - 1],
        })
      : `${monthLabelsShort[monthsIncluded[0] - 1]} ${period.year}`;

  const planIndex = buildAnnualPlanIndex(annualPlans, period.year, 'default');
  const inflowPlanIndex = buildAnnualPlanIndex(annualPlans, period.year, 'inflow');
  const plannedDisbursements = computePlannedDisbursementsByMonth(
    debtProfiles,
    accounts,
    period.year,
    baseCurrency,
    exchangeRates,
  );

  const plannedByCatPeriod = new Map<string, number>();
  const actualByCatPeriod = new Map<string, number>();

  const monthlyPlannedIncome = Array(12).fill(0) as number[];
  const monthlyActualIncome = Array(12).fill(0) as number[];
  const monthlyPlannedExpense = Array(12).fill(0) as number[];
  const monthlyActualExpense = Array(12).fill(0) as number[];

  let periodPrincipalPaid = 0;
  let periodInterestPaid = 0;
  let periodInsurancePaid = 0;

  // Accumulate default-direction planned amounts across full year & selected period
  for (const [categoryId, byMonth] of planIndex.entries()) {
    const cat = categoryById.get(categoryId);
    if (!cat) continue;
    for (let m = 1; m <= 12; m++) {
      const plan = byMonth.get(m);
      if (!plan) continue;
      const val = Number(plan.planned_amount);
      if (!Number.isFinite(val)) continue;

      if (cat.type === 'income') monthlyPlannedIncome[m - 1] += val;
      if (cat.type === 'expense') monthlyPlannedExpense[m - 1] += val;

      if (monthSet.has(m)) {
        plannedByCatPeriod.set(categoryId, (plannedByCatPeriod.get(categoryId) ?? 0) + val);
      }
    }
  }

  // Planned investment inflows (withdrawals/closures) in selected period
  let investmentInflowsPlanned = 0;
  for (const [categoryId, byMonth] of inflowPlanIndex.entries()) {
    const cat = categoryById.get(categoryId);
    if (!cat || cat.type !== 'investment') continue;
    for (const m of monthsIncluded) {
      const plan = byMonth.get(m);
      if (!plan) continue;
      const val = Number(plan.planned_amount);
      if (Number.isFinite(val)) investmentInflowsPlanned += val;
    }
  }

  // Planned debt disbursements in selected period
  let debtInflowsPlanned = 0;
  for (const m of monthsIncluded) {
    debtInflowsPlanned += plannedDisbursements.monthlyTotals[m - 1] ?? 0;
  }

  // Accumulate actuals using immutable frozen_exchange_rate
  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    if (tx.type === 'adjustment' || tx.type === 'valuation') continue;

    const ym = getTransactionYearMonth(tx);
    if (ym.year !== period.year) continue;

    const baseVal = getTransactionBaseAmount(tx);
    if (!Number.isFinite(baseVal)) continue;

    if (monthSet.has(ym.month) && tx.debt_component) {
      if (tx.debt_component === 'principal') periodPrincipalPaid += baseVal;
      if (tx.debt_component === 'interest') periodInterestPaid += baseVal;
      if (tx.debt_component === 'insurance') periodInsurancePaid += baseVal;
    }

    if (tx.type === 'income') {
      monthlyActualIncome[ym.month - 1] += baseVal;
      if (monthSet.has(ym.month) && tx.category_id) {
        actualByCatPeriod.set(
          tx.category_id,
          (actualByCatPeriod.get(tx.category_id) ?? 0) + baseVal,
        );
      }
    } else if (tx.type === 'expense') {
      monthlyActualExpense[ym.month - 1] += baseVal;
      if (monthSet.has(ym.month) && tx.category_id) {
        actualByCatPeriod.set(
          tx.category_id,
          (actualByCatPeriod.get(tx.category_id) ?? 0) + baseVal,
        );
      }
    } else if (tx.type === 'transfer' && tx.category_id) {
      const cat = categoryById.get(tx.category_id);
      if (cat && (cat.type === 'investment' || cat.type === 'debt')) {
        const kind = classifyLiquidCashflow(tx, accountById);
        // Count contributions (investment_outflow) and debt payments (debt_outflow) in goal execution bars
        const countsForOutflowBar =
          accountById.size === 0 ||
          (cat.type === 'investment' && kind === 'investment_outflow') ||
          (cat.type === 'debt' && kind === 'debt_outflow');
        if (countsForOutflowBar && monthSet.has(ym.month)) {
          actualByCatPeriod.set(
            tx.category_id,
            (actualByCatPeriod.get(tx.category_id) ?? 0) + baseVal,
          );
        }
      }
    }
  }

  const types: CategoryType[] = ['income', 'expense', 'savings', 'investment', 'debt'];
  const executionByType = {} as Record<CategoryType, CategoryTypeExecution>;

  for (const type of types) {
    const typeCats = allNonDeletedCategories.filter((c) => c.type === type);
    const parentIds = new Set(typeCats.filter((c) => c.parent_id === null).map((c) => c.id));
    const childrenByParent = new Map<string, Category[]>();

    for (const c of typeCats) {
      if (c.parent_id !== null && parentIds.has(c.parent_id)) {
        const list = childrenByParent.get(c.parent_id) ?? [];
        list.push(c);
        childrenByParent.set(c.parent_id, list);
      }
    }

    const roots = sortCategories(
      typeCats.filter((c) => c.parent_id === null || !parentIds.has(c.parent_id)),
    );

    const rows: CategoryExecutionRow[] = [];
    for (const root of roots) {
      const rawChildren = sortCategories(childrenByParent.get(root.id) ?? []).filter(
        (child) =>
          !child.is_archived ||
          (plannedByCatPeriod.get(child.id) ?? 0) > 0 ||
          (actualByCatPeriod.get(child.id) ?? 0) > 0,
      );

      const childRows = rawChildren.map((child) =>
        buildExecutionRow(child, type, plannedByCatPeriod, actualByCatPeriod),
      );

      const rootRow = buildExecutionRow(root, type, plannedByCatPeriod, actualByCatPeriod, childRows);
      const shouldShow =
        !root.is_archived || rootRow.planned > 0 || rootRow.actual > 0 || childRows.length > 0;
      if (shouldShow) {
        rows.push(rootRow);
      }
    }

    const planned = rows.reduce((sum, r) => sum + r.planned, 0);
    const actual = rows.reduce((sum, r) => sum + r.actual, 0);
    executionByType[type] = {
      type,
      planned,
      actual,
      percent: planned > 0 ? (actual / planned) * 100 : null,
      variance: actual - planned,
      trafficLight: evaluateTrafficLight(type, planned, actual),
      rows,
    };
  }

  // Annual 12-month evolution chart series
  const annualEvolution: MonthlyEvolutionPoint[] = Array.from({ length: 12 }, (_, idx) => {
    const plannedIncome = monthlyPlannedIncome[idx];
    const actualIncome = monthlyActualIncome[idx];
    const plannedExpense = monthlyPlannedExpense[idx];
    const actualExpense = monthlyActualExpense[idx];
    return {
      month: idx + 1,
      label: monthLabelsShort[idx],
      plannedIncome,
      actualIncome,
      plannedExpense,
      actualExpense,
      plannedNet: plannedIncome - plannedExpense,
      actualNet: actualIncome - actualExpense,
    };
  });

  // Live Net Worth, Liquid Savings Total, and Account Reconciliation Health
  const liveBalances = computeAccountBalances(accounts, transactions);
  const latestCheckpoints = getLatestCheckpointByAccount(reconciliationCheckpoints);
  const liquidSavings = computeCurrentLiquidSavingsBase(
    accounts,
    transactions,
    baseCurrency,
    exchangeRates,
  );

  let totalAssets = 0;
  let totalDebt = 0;
  const missingSet = new Set<string>(liquidSavings.missingRateUnits);

  const accountHealth: AccountHealthItem[] = activeAccounts
    .map((account) => {
      const nativeBalance = liveBalances.get(account.id) ?? Number(account.initial_balance);
      const conv = convertToBaseCurrency(
        nativeBalance,
        account.currency_unit,
        baseCurrency,
        exchangeRates,
      );
      if (conv.missingRate || conv.converted === null) {
        missingSet.add(account.currency_unit.toUpperCase());
      } else if (account.type === 'debt') {
        totalDebt += conv.converted;
      } else {
        totalAssets += conv.converted;
      }

      const lastCheckpoint = latestCheckpoints.get(account.id) ?? null;
      return {
        account,
        nativeBalance,
        baseBalance: conv.converted,
        missingRate: conv.missingRate,
        lastCheckpoint,
        health: getReconciliationHealth(lastCheckpoint?.reconciled_at ?? null, now),
      };
    })
    .sort((a, b) => a.account.name.localeCompare(b.account.name));

  // Debt Overview aggregation across non-deleted debtProfiles
  const todayStr = toDateInputValue(now.toISOString());
  const in30DaysMs = now.getTime() + 30 * 24 * 60 * 60 * 1000;
  const in30DaysStr = toDateInputValue(new Date(in30DaysMs).toISOString());

  let activeCount = 0;
  let plannedCount = 0;
  let settledCount = 0;
  let totalOriginalPrincipal = 0;
  let totalRemainingPrincipal = 0;
  let totalPrincipalPaid = 0;
  const debtMissingSet = new Set<string>();
  const upcomingPayments: UpcomingDebtEvent[] = [];
  const upcomingDisbursements: UpcomingDebtEvent[] = [];

  for (const profile of debtProfiles) {
    if (profile.deleted_at !== null) continue;
    if (profile.status === 'planned') plannedCount++;
    else if (profile.status === 'active') activeCount++;
    else if (profile.status === 'settled') settledCount++;

    const progress = computeDebtProgress(profile, accounts, transactions, liveBalances);
    const unit = (progress.account?.currency_unit ?? baseCurrency).toUpperCase();

    if (profile.status === 'active' || profile.status === 'settled') {
      const origConv = convertToBaseCurrency(
        progress.originalPrincipal,
        unit,
        baseCurrency,
        exchangeRates,
      );
      const remConv = convertToBaseCurrency(
        progress.remainingPrincipal,
        unit,
        baseCurrency,
        exchangeRates,
      );
      const paidConv = convertToBaseCurrency(
        progress.principalPaid,
        unit,
        baseCurrency,
        exchangeRates,
      );
      if (origConv.missingRate || origConv.converted === null) {
        debtMissingSet.add(unit);
      } else {
        totalOriginalPrincipal += origConv.converted;
        totalRemainingPrincipal += remConv.converted ?? 0;
        totalPrincipalPaid += paidConv.converted ?? 0;
      }
    }

    if (profile.status === 'active' && progress.nextInstallment) {
      const next = progress.nextInstallment;
      if (next.date >= todayStr && next.date <= in30DaysStr) {
        const conv = convertToBaseCurrency(next.total, unit, baseCurrency, exchangeRates);
        if (conv.missingRate) debtMissingSet.add(unit);
        upcomingPayments.push({
          profileId: profile.id,
          name: profile.name,
          kind: 'payment',
          date: next.date,
          nativeAmount: next.total,
          baseAmount: conv.converted,
          currencyUnit: unit,
          missingRate: conv.missingRate,
        });
      }
    }

    if (profile.status === 'planned') {
      const dDate = toDateInputValue(profile.disbursement_date);
      if (dDate >= todayStr && dDate <= in30DaysStr) {
        const conv = convertToBaseCurrency(
          progress.originalPrincipal,
          unit,
          baseCurrency,
          exchangeRates,
        );
        if (conv.missingRate) debtMissingSet.add(unit);
        upcomingDisbursements.push({
          profileId: profile.id,
          name: profile.name,
          kind: 'disbursement',
          date: dDate,
          nativeAmount: progress.originalPrincipal,
          baseAmount: conv.converted,
          currencyUnit: unit,
          missingRate: conv.missingRate,
        });
      }
    }
  }

  upcomingPayments.sort((a, b) => a.date.localeCompare(b.date));
  upcomingDisbursements.sort((a, b) => a.date.localeCompare(b.date));

  const overallProgressPercent =
    totalOriginalPrincipal > 0
      ? Math.min(100, Math.max(0, (totalPrincipalPaid / totalOriginalPrincipal) * 100))
      : 0;

  // Real liquid cashflow for the selected period (single source of truth)
  const periodCashflow = computePeriodLiquidCashflow(
    period.year,
    monthsIncluded,
    accounts,
    transactions,
    baseCurrency,
  );

  // Total budget income/expense (including non-liquid expenses like credit cards in budget view)
  let periodIncomeActual = 0;
  let periodExpenseActual = 0;
  for (const m of monthsIncluded) {
    periodIncomeActual += monthlyActualIncome[m - 1];
    periodExpenseActual += monthlyActualExpense[m - 1];
  }

  const incomePlanned = executionByType.income.planned;
  const expensePlanned = executionByType.expense.planned;
  const debtOutflowsPlanned = executionByType.debt.planned;
  const investmentOutflowsPlanned = executionByType.investment.planned;

  const operatingNetPlanned = incomePlanned - expensePlanned;
  const capitalNetPlanned =
    debtInflowsPlanned + investmentInflowsPlanned - debtOutflowsPlanned - investmentOutflowsPlanned;
  const netCashflowPlanned = operatingNetPlanned + capitalNetPlanned;

  const allocationsPlanned = investmentOutflowsPlanned + debtOutflowsPlanned;
  const allocationsActual = periodCashflow.investmentOutflows + periodCashflow.debtOutflows;

  return {
    periodLabel,
    monthsIncluded,
    kpis: {
      netWorth: totalAssets - totalDebt,
      totalAssets,
      totalDebt,
      liquidSavingsTotal: liquidSavings.totalBase,
      missingRateUnits: Array.from(missingSet).sort(),
      incomeActual: periodIncomeActual,
      incomePlanned,
      expenseActual: periodExpenseActual,
      expensePlanned,
      operatingNetActual: periodCashflow.operatingNet,
      operatingNetPlanned,
      capitalNetActual: periodCashflow.capitalNet,
      capitalNetPlanned,
      netCashflowActual: periodCashflow.netCashflow,
      netCashflowPlanned,
      debtInflowsActual: periodCashflow.debtInflows,
      debtInflowsPlanned,
      debtOutflowsActual: periodCashflow.debtOutflows,
      debtOutflowsPlanned,
      investmentInflowsActual: periodCashflow.investmentInflows,
      investmentInflowsPlanned,
      investmentOutflowsActual: periodCashflow.investmentOutflows,
      investmentOutflowsPlanned,
      netBalanceActual: periodCashflow.operatingNet,
      netBalancePlanned: operatingNetPlanned,
      allocationsActual,
      allocationsPlanned,
      cashflowAfterAllocationsActual: periodCashflow.netCashflow,
      cashflowAfterAllocationsPlanned: netCashflowPlanned,
      savingsActual: executionByType.savings.actual,
      savingsPlanned: executionByType.savings.planned,
    },
    debtOverview: {
      activeCount,
      plannedCount,
      settledCount,
      totalOriginalPrincipal,
      totalRemainingPrincipal,
      totalPrincipalPaid,
      overallProgressPercent,
      periodPrincipalPaid,
      periodInterestPaid,
      periodInsurancePaid,
      upcomingPayments,
      upcomingDisbursements,
      missingRateUnits: Array.from(debtMissingSet).sort(),
    },
    executionByType,
    annualEvolution,
    accountHealth,
  };
}
