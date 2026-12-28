import type {
  Account,
  AnnualPlan,
  Category,
  CategoryType,
  ExchangeRate,
  ReconciliationCheckpoint,
  Transaction,
} from '../types/domain';
import { buildAnnualPlanIndex, MONTH_LABELS_SHORT } from './annualPlan';
import { convertToBaseCurrency } from './decimal';
import {
  getLatestCheckpointByAccount,
  getReconciliationHealth,
  type ReconciliationHealthInfo,
} from './reconciliation';
import { computeAccountBalances, getTransactionBaseAmount, getTransactionYearMonth } from './transactions';

export type DashboardPeriodMode = 'current_month' | 'specific_month' | 'ytd';

export interface DashboardPeriod {
  mode: DashboardPeriodMode;
  year: number;
  month: number; // 1..12 (used as target month in month modes, or ignored/capped in ytd)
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

export interface DashboardKpis {
  netWorth: number;
  totalAssets: number;
  totalDebt: number;
  missingRateUnits: string[];
  incomeActual: number;
  incomePlanned: number;
  expenseActual: number;
  expensePlanned: number;
  netBalanceActual: number; // incomeActual - expenseActual
  netBalancePlanned: number; // incomePlanned - expensePlanned
  allocationsActual: number; // savings + investment + debt goal transfers
  allocationsPlanned: number;
  savingsActual: number;
  savingsPlanned: number;
}

export interface DashboardMetrics {
  periodLabel: string;
  monthsIncluded: number[];
  kpis: DashboardKpis;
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
 * Pure 100% client-side Dashboard computation engine (PRD Section 4.6).
 * Strictly excludes neutral transfers and reconciliation adjustment/valuation entries
 * from income, expense, and goal execution reports.
 */
export function computeDashboardMetrics(input: ComputeDashboardInput): DashboardMetrics {
  const {
    period,
    baseCurrency,
    accounts,
    categories,
    annualPlans,
    transactions,
    exchangeRates,
    reconciliationCheckpoints,
    now = new Date(),
  } = input;

  const activeAccounts = accounts.filter((a) => a.deleted_at === null && !a.is_archived);
  const allNonDeletedCategories = categories.filter((c) => c.deleted_at === null);
  const categoryById = new Map(allNonDeletedCategories.map((c) => [c.id, c]));

  const monthsIncluded = getMonthsForPeriod(period, now);
  const monthSet = new Set(monthsIncluded);

  const periodLabel =
    period.mode === 'ytd'
      ? `YTD ${period.year} (Jan–${MONTH_LABELS_SHORT[monthsIncluded[monthsIncluded.length - 1] - 1]})`
      : `${MONTH_LABELS_SHORT[monthsIncluded[0] - 1]} ${period.year}`;

  const planIndex = buildAnnualPlanIndex(annualPlans, period.year);

  // Determine which categories contribute to each type (archived categories with data in period stay visible)
  const plannedByCatPeriod = new Map<string, number>();
  const actualByCatPeriod = new Map<string, number>();

  const monthlyPlannedIncome = Array(12).fill(0) as number[];
  const monthlyActualIncome = Array(12).fill(0) as number[];
  const monthlyPlannedExpense = Array(12).fill(0) as number[];
  const monthlyActualExpense = Array(12).fill(0) as number[];

  // Accumulate planned amounts across the full year and selected period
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

  // Accumulate actuals using immutable frozen_exchange_rate
  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    // Adjustment & valuation entries never pollute execution reports (PRD 4.5)
    if (tx.type === 'adjustment' || tx.type === 'valuation') continue;

    const ym = getTransactionYearMonth(tx);
    if (ym.year !== period.year) continue;

    const baseVal = getTransactionBaseAmount(tx);
    if (!Number.isFinite(baseVal)) continue;

    if (tx.type === 'income') {
      monthlyActualIncome[ym.month - 1] += baseVal;
      if (monthSet.has(ym.month) && tx.category_id) {
        actualByCatPeriod.set(tx.category_id, (actualByCatPeriod.get(tx.category_id) ?? 0) + baseVal);
      }
    } else if (tx.type === 'expense') {
      monthlyActualExpense[ym.month - 1] += baseVal;
      if (monthSet.has(ym.month) && tx.category_id) {
        actualByCatPeriod.set(tx.category_id, (actualByCatPeriod.get(tx.category_id) ?? 0) + baseVal);
      }
    } else if (tx.type === 'transfer' && tx.category_id) {
      // Only goal-linked transfers (savings, investment, debt) count toward goal execution
      const cat = categoryById.get(tx.category_id);
      if (cat && (cat.type === 'savings' || cat.type === 'investment' || cat.type === 'debt')) {
        if (monthSet.has(ym.month)) {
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
      const shouldShow = !root.is_archived || rootRow.planned > 0 || rootRow.actual > 0 || childRows.length > 0;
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
      label: MONTH_LABELS_SHORT[idx],
      plannedIncome,
      actualIncome,
      plannedExpense,
      actualExpense,
      plannedNet: plannedIncome - plannedExpense,
      actualNet: actualIncome - actualExpense,
    };
  });

  // Live Net Worth and Account Reconciliation Health
  const liveBalances = computeAccountBalances(accounts, transactions);
  const latestCheckpoints = getLatestCheckpointByAccount(reconciliationCheckpoints);

  let totalAssets = 0;
  let totalDebt = 0;
  const missingSet = new Set<string>();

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
        totalDebt += Math.abs(conv.converted);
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

  // Include uncategorized income/expenses in top KPIs if any exist in the period
  let periodIncomeActual = 0;
  let periodExpenseActual = 0;
  for (const m of monthsIncluded) {
    periodIncomeActual += monthlyActualIncome[m - 1];
    periodExpenseActual += monthlyActualExpense[m - 1];
  }

  const incomePlanned = executionByType.income.planned;
  const expensePlanned = executionByType.expense.planned;
  const allocationsActual =
    executionByType.savings.actual +
    executionByType.investment.actual +
    executionByType.debt.actual;
  const allocationsPlanned =
    executionByType.savings.planned +
    executionByType.investment.planned +
    executionByType.debt.planned;

  return {
    periodLabel,
    monthsIncluded,
    kpis: {
      netWorth: totalAssets - totalDebt,
      totalAssets,
      totalDebt,
      missingRateUnits: Array.from(missingSet).sort(),
      incomeActual: periodIncomeActual,
      incomePlanned,
      expenseActual: periodExpenseActual,
      expensePlanned,
      netBalanceActual: periodIncomeActual - periodExpenseActual,
      netBalancePlanned: incomePlanned - expensePlanned,
      allocationsActual,
      allocationsPlanned,
      savingsActual: executionByType.savings.actual,
      savingsPlanned: executionByType.savings.planned,
    },
    executionByType,
    annualEvolution,
    accountHealth,
  };
}
