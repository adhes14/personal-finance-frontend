import type { Account, Category, CategoryType, Transaction } from '../types/domain';
import type { AnnualPlanIndex } from './annualPlan';
import {
  classifyLiquidCashflow,
  getLiquidTransactionBaseAmount,
  type AnnualLiquidSeries,
} from './cashflow';
import { evaluateTrafficLight, type TrafficLight } from './dashboard';
import { getTransactionBaseAmount, getTransactionYearMonth } from './transactions';

export interface AnnualExecutionIndex {
  /** categoryId -> 12-element array of actual amounts in base currency (index 0 = Jan) */
  actualByCatMonth: Map<string, number[]>;
  /** categoryId -> month (1..12) -> matching transactions */
  txsByCatMonth: Map<string, Map<number, Transaction[]>>;
  /** Investment withdrawals/closures (investment -> liquid) by investment categoryId */
  investmentInflowByCatMonth: Map<string, number[]>;
  investmentInflowTxsByCatMonth: Map<string, Map<number, Transaction[]>>;
  /** Uncategorized investment withdrawals (investment -> liquid with category_id === null) */
  unassignedInvestmentInflowMonths: number[];
  unassignedInvestmentInflowTxs: Map<number, Transaction[]>;
  /** Uncategorized investment contributions (liquid -> investment with category_id === null) */
  unassignedInvestmentOutflowMonths: number[];
  unassignedInvestmentOutflowTxs: Map<number, Transaction[]>;
  /** Debt disbursements (debt -> liquid) */
  debtDisbursementMonths: number[];
  debtDisbursementTxs: Map<number, Transaction[]>;
  /** Uncategorized debt payments (liquid -> debt with category_id === null, e.g. credit card) */
  unassignedDebtOutflowMonths: number[];
  unassignedDebtOutflowTxs: Map<number, Transaction[]>;
}

function zeroMonths(): number[] {
  return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
}

function sortCats(list: Category[]): Category[] {
  return [...list].sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.name.localeCompare(b.name);
  });
}

function pushTxToMonthMap(map: Map<number, Transaction[]>, month: number, tx: Transaction) {
  const list = map.get(month) ?? [];
  list.push(tx);
  map.set(month, list);
}

function pushCatExecution(
  valMap: Map<string, number[]>,
  txMap: Map<string, Map<number, Transaction[]>>,
  categoryId: string,
  month: number,
  baseVal: number,
  tx: Transaction,
) {
  let arr = valMap.get(categoryId);
  if (!arr) {
    arr = zeroMonths();
    valMap.set(categoryId, arr);
  }
  arr[month - 1] += baseVal;

  let byMonth = txMap.get(categoryId);
  if (!byMonth) {
    byMonth = new Map();
    txMap.set(categoryId, byMonth);
  }
  pushTxToMonthMap(byMonth, month, tx);
}

/**
 * Indexes actual execution transactions for a full year by category, direction, and month.
 * - Income & Expense: indexed by category.
 * - Investment outflows (liquid -> investment): indexed under investment categories (+ uncategorized bucket).
 * - Investment inflows (investment -> liquid): indexed under investmentInflowByCatMonth (+ uncategorized bucket).
 * - Debt disbursements (debt -> liquid): indexed under debtDisbursementMonths.
 * - Debt outflows (liquid -> debt): indexed under debt categories (+ uncategorized bucket).
 * - Internal liquid transfers, savings transfers, adjustments, and valuations are excluded from execution rows.
 */
export function buildAnnualExecutionIndex(
  transactions: Transaction[],
  categories: Category[],
  year: number,
  accounts: Account[] = [],
  baseCurrency = 'USD',
): AnnualExecutionIndex {
  const catById = new Map(categories.filter((c) => c.deleted_at === null).map((c) => [c.id, c]));
  const accountById = new Map(accounts.filter((a) => a.deleted_at === null).map((a) => [a.id, a]));
  const hasAccounts = accountById.size > 0;

  const actualByCatMonth = new Map<string, number[]>();
  const txsByCatMonth = new Map<string, Map<number, Transaction[]>>();
  const investmentInflowByCatMonth = new Map<string, number[]>();
  const investmentInflowTxsByCatMonth = new Map<string, Map<number, Transaction[]>>();
  const unassignedInvestmentInflowMonths = zeroMonths();
  const unassignedInvestmentInflowTxs = new Map<number, Transaction[]>();
  const unassignedInvestmentOutflowMonths = zeroMonths();
  const unassignedInvestmentOutflowTxs = new Map<number, Transaction[]>();
  const debtDisbursementMonths = zeroMonths();
  const debtDisbursementTxs = new Map<number, Transaction[]>();
  const unassignedDebtOutflowMonths = zeroMonths();
  const unassignedDebtOutflowTxs = new Map<number, Transaction[]>();

  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    if (tx.type === 'adjustment' || tx.type === 'valuation') continue;

    const ym = getTransactionYearMonth(tx);
    if (ym.year !== year) continue;

    const cat = tx.category_id ? catById.get(tx.category_id) : undefined;

    if (tx.type === 'income') {
      if (cat && cat.type === 'income') {
        const baseVal = getTransactionBaseAmount(tx);
        if (Number.isFinite(baseVal)) {
          pushCatExecution(actualByCatMonth, txsByCatMonth, cat.id, ym.month, baseVal, tx);
        }
      }
      continue;
    }

    if (tx.type === 'expense') {
      if (cat && cat.type === 'expense') {
        const baseVal = getTransactionBaseAmount(tx);
        if (Number.isFinite(baseVal)) {
          pushCatExecution(actualByCatMonth, txsByCatMonth, cat.id, ym.month, baseVal, tx);
        }
      }
      continue;
    }

    if (tx.type === 'transfer') {
      if (hasAccounts) {
        const kind = classifyLiquidCashflow(tx, accountById);
        const baseVal = getLiquidTransactionBaseAmount(tx, accountById, baseCurrency);
        if (!Number.isFinite(baseVal)) continue;

        if (kind === 'investment_outflow') {
          if (cat && cat.type === 'investment') {
            pushCatExecution(actualByCatMonth, txsByCatMonth, cat.id, ym.month, baseVal, tx);
          } else {
            unassignedInvestmentOutflowMonths[ym.month - 1] += baseVal;
            pushTxToMonthMap(unassignedInvestmentOutflowTxs, ym.month, tx);
          }
        } else if (kind === 'investment_inflow') {
          if (cat && cat.type === 'investment') {
            pushCatExecution(
              investmentInflowByCatMonth,
              investmentInflowTxsByCatMonth,
              cat.id,
              ym.month,
              baseVal,
              tx,
            );
          } else {
            unassignedInvestmentInflowMonths[ym.month - 1] += baseVal;
            pushTxToMonthMap(unassignedInvestmentInflowTxs, ym.month, tx);
          }
        } else if (kind === 'debt_inflow') {
          debtDisbursementMonths[ym.month - 1] += baseVal;
          pushTxToMonthMap(debtDisbursementTxs, ym.month, tx);
        } else if (kind === 'debt_outflow') {
          if (cat && cat.type === 'debt') {
            pushCatExecution(actualByCatMonth, txsByCatMonth, cat.id, ym.month, baseVal, tx);
          } else {
            unassignedDebtOutflowMonths[ym.month - 1] += baseVal;
            pushTxToMonthMap(unassignedDebtOutflowTxs, ym.month, tx);
          }
        }
      } else if (cat && (cat.type === 'investment' || cat.type === 'debt')) {
        // Fallback when called without accounts context
        const baseVal = getTransactionBaseAmount(tx);
        if (Number.isFinite(baseVal)) {
          pushCatExecution(actualByCatMonth, txsByCatMonth, cat.id, ym.month, baseVal, tx);
        }
      }
    }
  }

  return {
    actualByCatMonth,
    txsByCatMonth,
    investmentInflowByCatMonth,
    investmentInflowTxsByCatMonth,
    unassignedInvestmentInflowMonths,
    unassignedInvestmentInflowTxs,
    unassignedInvestmentOutflowMonths,
    unassignedInvestmentOutflowTxs,
    debtDisbursementMonths,
    debtDisbursementTxs,
    unassignedDebtOutflowMonths,
    unassignedDebtOutflowTxs,
  };
}

export interface ComparisonCategoryRow {
  category: Category;
  children: ComparisonCategoryRow[];
  hasChildren: boolean;
  plannedMonths: number[];
  actualMonths: number[];
  varianceMonths: number[]; // actual - planned
  percentMonths: Array<number | null>;
  trafficLightMonths: TrafficLight[];
  plannedYearTotal: number;
  actualYearTotal: number;
  varianceYearTotal: number;
  percentYearTotal: number | null;
  trafficLightYear: TrafficLight;
  /** All transactions belonging to this row (including children if parent) by month (1..12) */
  txsByMonth: Map<number, Transaction[]>;
}

export interface ComparisonTypeSummary {
  type: CategoryType;
  rows: ComparisonCategoryRow[];
  plannedMonthlyTotals: number[];
  actualMonthlyTotals: number[];
  varianceMonthlyTotals: number[];
  trafficLightMonths: TrafficLight[];
  plannedYearTotal: number;
  actualYearTotal: number;
  varianceYearTotal: number;
  trafficLightYear: TrafficLight;
}

export interface CapitalSyntheticRow {
  plannedMonths: number[];
  actualMonths: number[];
  varianceMonths: number[];
  plannedYearTotal: number;
  actualYearTotal: number;
  varianceYearTotal: number;
  txsByMonth: Map<number, Transaction[]>;
}

export interface AnnualComparisonGrid {
  byType: Record<CategoryType, ComparisonTypeSummary>;
  investmentInflows: ComparisonTypeSummary;
  debtDisbursements: CapitalSyntheticRow;
  unassignedInvestmentInflows: CapitalSyntheticRow;
  unassignedInvestmentOutflows: CapitalSyntheticRow;
  unassignedDebtOutflows: CapitalSyntheticRow;
  plannedOperatingNetMonths: number[];
  actualOperatingNetMonths: number[];
  plannedOperatingNetAnnual: number;
  actualOperatingNetAnnual: number;
  plannedCapitalNetMonths: number[];
  actualCapitalNetMonths: number[];
  plannedCapitalNetAnnual: number;
  actualCapitalNetAnnual: number;
  plannedNetCashflowMonths: number[];
  actualNetCashflowMonths: number[];
  plannedNetCashflowAnnual: number;
  actualNetCashflowAnnual: number;
  actualAccumulatedSavingsMonths: number[];
  annualActualIncome: number;
  annualActualExpenses: number;
  annualActualAllocations: number;
}

function buildLeafComparisonRow(
  category: Category,
  type: CategoryType,
  planIndex: AnnualPlanIndex,
  actualByCatMonth: Map<string, number[]>,
  txsByCatMonth: Map<string, Map<number, Transaction[]>>,
): ComparisonCategoryRow {
  const planByMonth = planIndex.get(category.id);
  const actualArr = actualByCatMonth.get(category.id) ?? zeroMonths();
  const txByMonthSrc = txsByCatMonth.get(category.id);

  const plannedMonths = zeroMonths();
  const actualMonths = zeroMonths();
  const varianceMonths = zeroMonths();
  const percentMonths: Array<number | null> = Array(12).fill(null);
  const trafficLightMonths: TrafficLight[] = Array(12).fill('neutral');
  const txsByMonth = new Map<number, Transaction[]>();

  let plannedYearTotal = 0;
  let actualYearTotal = 0;

  for (let i = 0; i < 12; i++) {
    const pPlan = planByMonth?.get(i + 1);
    const pVal = pPlan ? Number(pPlan.planned_amount) : 0;
    const safeP = Number.isFinite(pVal) ? pVal : 0;
    const safeA = Number.isFinite(actualArr[i]) ? actualArr[i] : 0;

    plannedMonths[i] = safeP;
    actualMonths[i] = safeA;
    varianceMonths[i] = safeA - safeP;
    percentMonths[i] = safeP > 0 ? (safeA / safeP) * 100 : null;
    trafficLightMonths[i] = evaluateTrafficLight(type, safeP, safeA);

    plannedYearTotal += safeP;
    actualYearTotal += safeA;

    const mTxs = txByMonthSrc?.get(i + 1);
    if (mTxs && mTxs.length > 0) {
      txsByMonth.set(i + 1, [...mTxs]);
    }
  }

  return {
    category,
    children: [],
    hasChildren: false,
    plannedMonths,
    actualMonths,
    varianceMonths,
    percentMonths,
    trafficLightMonths,
    plannedYearTotal,
    actualYearTotal,
    varianceYearTotal: actualYearTotal - plannedYearTotal,
    percentYearTotal: plannedYearTotal > 0 ? (actualYearTotal / plannedYearTotal) * 100 : null,
    trafficLightYear: evaluateTrafficLight(type, plannedYearTotal, actualYearTotal),
    txsByMonth,
  };
}

function buildComparisonTypeSummary(
  nonDeleted: Category[],
  type: CategoryType,
  planIndex: AnnualPlanIndex,
  actualByCatMonth: Map<string, number[]>,
  txsByCatMonth: Map<string, Map<number, Transaction[]>>,
): ComparisonTypeSummary {
  const hasData = (catId: string) => {
    const p = planIndex.get(catId);
    const hasPlan = p ? Array.from(p.values()).some((x) => Number(x.planned_amount) > 0) : false;
    const a = actualByCatMonth.get(catId);
    const hasActual = a ? a.some((v) => Math.abs(v) > 0) : false;
    return hasPlan || hasActual;
  };

  const ofType = nonDeleted.filter((c) => c.type === type);
  const parentIds = new Set(ofType.filter((c) => c.parent_id === null).map((c) => c.id));
  const childrenByParent = new Map<string, Category[]>();

  for (const c of ofType) {
    if (c.parent_id !== null && parentIds.has(c.parent_id)) {
      if (!c.is_archived || hasData(c.id)) {
        const list = childrenByParent.get(c.parent_id) ?? [];
        list.push(c);
        childrenByParent.set(c.parent_id, list);
      }
    }
  }

  const roots = sortCats(
    ofType.filter((c) => {
      if (c.parent_id !== null && parentIds.has(c.parent_id)) return false;
      if (!c.is_archived) return true;
      return hasData(c.id) || (childrenByParent.get(c.id)?.length ?? 0) > 0;
    }),
  );

  const plannedMonthlyTotals = zeroMonths();
  const actualMonthlyTotals = zeroMonths();
  const varianceMonthlyTotals = zeroMonths();
  let plannedYearTotal = 0;
  let actualYearTotal = 0;

  const rows: ComparisonCategoryRow[] = roots.map((root) => {
    const rawChildren = sortCats(childrenByParent.get(root.id) ?? []);
    if (rawChildren.length === 0 && root.parent_id !== null) {
      const leaf = buildLeafComparisonRow(root, type, planIndex, actualByCatMonth, txsByCatMonth);
      for (let i = 0; i < 12; i++) {
        plannedMonthlyTotals[i] += leaf.plannedMonths[i];
        actualMonthlyTotals[i] += leaf.actualMonths[i];
        varianceMonthlyTotals[i] += leaf.varianceMonths[i];
      }
      plannedYearTotal += leaf.plannedYearTotal;
      actualYearTotal += leaf.actualYearTotal;
      return leaf;
    }

    const childRows = rawChildren.map((child) =>
      buildLeafComparisonRow(child, type, planIndex, actualByCatMonth, txsByCatMonth),
    );
    const ownActual = actualByCatMonth.get(root.id) ?? zeroMonths();
    const ownPlan = planIndex.get(root.id);
    const ownTxs = txsByCatMonth.get(root.id);

    const plannedMonths = zeroMonths();
    const actualMonths = zeroMonths();
    const varianceMonths = zeroMonths();
    const percentMonths: Array<number | null> = Array(12).fill(null);
    const trafficLightMonths: TrafficLight[] = Array(12).fill('neutral');
    const txsByMonth = new Map<number, Transaction[]>();

    let rowPlannedTotal = 0;
    let rowActualTotal = 0;

    for (let i = 0; i < 12; i++) {
      let pSum = ownPlan?.get(i + 1) ? Number(ownPlan.get(i + 1)!.planned_amount) : 0;
      if (!Number.isFinite(pSum)) pSum = 0;
      let pTotal = 0;
      let aTotal = ownActual[i] ?? 0;
      const mergedTxs: Transaction[] = [...(ownTxs?.get(i + 1) ?? [])];

      for (const ch of childRows) {
        pTotal += ch.plannedMonths[i];
        aTotal += ch.actualMonths[i];
        const chTxs = ch.txsByMonth.get(i + 1);
        if (chTxs) mergedTxs.push(...chTxs);
      }
      const finalP = pTotal + (pTotal === 0 ? pSum : 0);

      plannedMonths[i] = finalP;
      actualMonths[i] = aTotal;
      varianceMonths[i] = aTotal - finalP;
      percentMonths[i] = finalP > 0 ? (aTotal / finalP) * 100 : null;
      trafficLightMonths[i] = evaluateTrafficLight(type, finalP, aTotal);
      if (mergedTxs.length > 0) {
        txsByMonth.set(i + 1, mergedTxs);
      }

      rowPlannedTotal += finalP;
      rowActualTotal += aTotal;

      plannedMonthlyTotals[i] += finalP;
      actualMonthlyTotals[i] += aTotal;
      varianceMonthlyTotals[i] += aTotal - finalP;
    }

    plannedYearTotal += rowPlannedTotal;
    actualYearTotal += rowActualTotal;

    return {
      category: root,
      children: childRows,
      hasChildren: true,
      plannedMonths,
      actualMonths,
      varianceMonths,
      percentMonths,
      trafficLightMonths,
      plannedYearTotal: rowPlannedTotal,
      actualYearTotal: rowActualTotal,
      varianceYearTotal: rowActualTotal - rowPlannedTotal,
      percentYearTotal: rowPlannedTotal > 0 ? (rowActualTotal / rowPlannedTotal) * 100 : null,
      trafficLightYear: evaluateTrafficLight(type, rowPlannedTotal, rowActualTotal),
      txsByMonth,
    };
  });

  const trafficLightMonths = plannedMonthlyTotals.map((p, i) =>
    evaluateTrafficLight(type, p, actualMonthlyTotals[i]),
  );

  return {
    type,
    rows,
    plannedMonthlyTotals,
    actualMonthlyTotals,
    varianceMonthlyTotals,
    trafficLightMonths,
    plannedYearTotal,
    actualYearTotal,
    varianceYearTotal: actualYearTotal - plannedYearTotal,
    trafficLightYear: evaluateTrafficLight(type, plannedYearTotal, actualYearTotal),
  };
}

function buildSyntheticRow(
  plannedMonthsSrc: number[],
  actualMonthsSrc: number[],
  txsByMonth: Map<number, Transaction[]>,
): CapitalSyntheticRow {
  const plannedMonths = zeroMonths();
  const actualMonths = zeroMonths();
  const varianceMonths = zeroMonths();
  let plannedYearTotal = 0;
  let actualYearTotal = 0;

  for (let i = 0; i < 12; i++) {
    const p = Number.isFinite(plannedMonthsSrc[i]) ? plannedMonthsSrc[i] : 0;
    const a = Number.isFinite(actualMonthsSrc[i]) ? actualMonthsSrc[i] : 0;
    plannedMonths[i] = p;
    actualMonths[i] = a;
    varianceMonths[i] = a - p;
    plannedYearTotal += p;
    actualYearTotal += a;
  }

  return {
    plannedMonths,
    actualMonths,
    varianceMonths,
    plannedYearTotal,
    actualYearTotal,
    varianceYearTotal: actualYearTotal - plannedYearTotal,
    txsByMonth,
  };
}

/**
 * Computes a 12-month hierarchical Plan vs Execution comparison grid aligned with
 * the Real Liquid Cashflow model (Operating + Capital + Accumulated Liquid Savings).
 */
export function computeAnnualComparisonGrid(
  categories: Category[],
  planIndex: AnnualPlanIndex,
  executionIndex: AnnualExecutionIndex,
  options?: {
    inflowPlanIndex?: AnnualPlanIndex;
    plannedDebtDisbursementsMonths?: number[];
    annualLiquidSeries?: AnnualLiquidSeries;
  },
): AnnualComparisonGrid {
  const nonDeleted = categories.filter((c) => c.deleted_at === null);
  const types: CategoryType[] = ['income', 'expense', 'savings', 'investment', 'debt'];
  const byType = {} as Record<CategoryType, ComparisonTypeSummary>;

  for (const type of types) {
    byType[type] = buildComparisonTypeSummary(
      nonDeleted,
      type,
      planIndex,
      executionIndex.actualByCatMonth,
      executionIndex.txsByCatMonth,
    );
  }

  const inflowPlanIndex = options?.inflowPlanIndex ?? new Map();
  const investmentInflows = buildComparisonTypeSummary(
    nonDeleted,
    'investment',
    inflowPlanIndex,
    executionIndex.investmentInflowByCatMonth,
    executionIndex.investmentInflowTxsByCatMonth,
  );

  const debtDisbursements = buildSyntheticRow(
    options?.plannedDebtDisbursementsMonths ?? zeroMonths(),
    executionIndex.debtDisbursementMonths,
    executionIndex.debtDisbursementTxs,
  );
  const unassignedInvestmentInflows = buildSyntheticRow(
    zeroMonths(),
    executionIndex.unassignedInvestmentInflowMonths,
    executionIndex.unassignedInvestmentInflowTxs,
  );
  const unassignedInvestmentOutflows = buildSyntheticRow(
    zeroMonths(),
    executionIndex.unassignedInvestmentOutflowMonths,
    executionIndex.unassignedInvestmentOutflowTxs,
  );
  const unassignedDebtOutflows = buildSyntheticRow(
    zeroMonths(),
    executionIndex.unassignedDebtOutflowMonths,
    executionIndex.unassignedDebtOutflowTxs,
  );

  const plannedOperatingNetMonths = zeroMonths();
  const actualOperatingNetMonths = zeroMonths();
  const plannedCapitalNetMonths = zeroMonths();
  const actualCapitalNetMonths = zeroMonths();
  const plannedNetCashflowMonths = zeroMonths();
  const actualNetCashflowMonths = zeroMonths();
  const actualAccumulatedSavingsMonths = zeroMonths();

  let plannedOperatingNetAnnual = 0;
  let actualOperatingNetAnnual = 0;
  let plannedCapitalNetAnnual = 0;
  let actualCapitalNetAnnual = 0;
  let plannedNetCashflowAnnual = 0;
  let actualNetCashflowAnnual = 0;

  const series = options?.annualLiquidSeries;

  for (let i = 0; i < 12; i++) {
    const pOp = byType.income.plannedMonthlyTotals[i] - byType.expense.plannedMonthlyTotals[i];
    const pCap =
      debtDisbursements.plannedMonths[i] +
      investmentInflows.plannedMonthlyTotals[i] -
      byType.debt.plannedMonthlyTotals[i] -
      byType.investment.plannedMonthlyTotals[i];
    const pNet = pOp + pCap;

    let aOp: number;
    let aCap: number;
    let aNet: number;
    if (series) {
      aOp = series.months[i].cashflow.operatingNet;
      aCap = series.months[i].cashflow.capitalNet;
      aNet = series.months[i].cashflow.netCashflow;
      actualAccumulatedSavingsMonths[i] = series.months[i].closingSavings;
    } else {
      aOp = byType.income.actualMonthlyTotals[i] - byType.expense.actualMonthlyTotals[i];
      aCap =
        debtDisbursements.actualMonths[i] +
        investmentInflows.actualMonthlyTotals[i] +
        unassignedInvestmentInflows.actualMonths[i] -
        byType.debt.actualMonthlyTotals[i] -
        unassignedDebtOutflows.actualMonths[i] -
        byType.investment.actualMonthlyTotals[i] -
        unassignedInvestmentOutflows.actualMonths[i];
      aNet = aOp + aCap;
      actualAccumulatedSavingsMonths[i] =
        (i === 0 ? 0 : actualAccumulatedSavingsMonths[i - 1]) + aNet;
    }

    plannedOperatingNetMonths[i] = pOp;
    actualOperatingNetMonths[i] = aOp;
    plannedCapitalNetMonths[i] = pCap;
    actualCapitalNetMonths[i] = aCap;
    plannedNetCashflowMonths[i] = pNet;
    actualNetCashflowMonths[i] = aNet;

    plannedOperatingNetAnnual += pOp;
    actualOperatingNetAnnual += aOp;
    plannedCapitalNetAnnual += pCap;
    actualCapitalNetAnnual += aCap;
    plannedNetCashflowAnnual += pNet;
    actualNetCashflowAnnual += aNet;
  }

  return {
    byType,
    investmentInflows,
    debtDisbursements,
    unassignedInvestmentInflows,
    unassignedInvestmentOutflows,
    unassignedDebtOutflows,
    plannedOperatingNetMonths,
    actualOperatingNetMonths,
    plannedOperatingNetAnnual,
    actualOperatingNetAnnual,
    plannedCapitalNetMonths,
    actualCapitalNetMonths,
    plannedCapitalNetAnnual,
    actualCapitalNetAnnual,
    plannedNetCashflowMonths,
    actualNetCashflowMonths,
    plannedNetCashflowAnnual,
    actualNetCashflowAnnual,
    actualAccumulatedSavingsMonths,
    annualActualIncome: series
      ? series.months.reduce((s, m) => s + m.cashflow.income, 0)
      : byType.income.actualYearTotal,
    annualActualExpenses: series
      ? series.months.reduce((s, m) => s + m.cashflow.expenses, 0)
      : byType.expense.actualYearTotal,
    annualActualAllocations:
      byType.investment.actualYearTotal +
      unassignedInvestmentOutflows.actualYearTotal +
      byType.debt.actualYearTotal +
      unassignedDebtOutflows.actualYearTotal,
  };
}
