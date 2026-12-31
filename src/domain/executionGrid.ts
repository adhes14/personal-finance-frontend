import type { Category, CategoryType, Transaction } from '../types/domain';
import type { AnnualPlanIndex } from './annualPlan';
import { evaluateTrafficLight, type TrafficLight } from './dashboard';
import { getTransactionBaseAmount, getTransactionYearMonth } from './transactions';

export interface AnnualExecutionIndex {
  /** categoryId -> 12-element array of actual amounts in base currency (index 0 = Jan) */
  actualByCatMonth: Map<string, number[]>;
  /** categoryId -> month (1..12) -> matching transactions */
  txsByCatMonth: Map<string, Map<number, Transaction[]>>;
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

/**
 * Indexes actual execution transactions for a full year by category and month.
 * Mirrors dashboard.ts rules:
 * - Includes income, expense, and goal-linked transfers (savings / investment / debt).
 * - Excludes adjustments, valuations, and neutral transfers (category_id === null).
 * - Uses immutable frozen_exchange_rate via getTransactionBaseAmount.
 */
export function buildAnnualExecutionIndex(
  transactions: Transaction[],
  categories: Category[],
  year: number,
): AnnualExecutionIndex {
  const catById = new Map(categories.filter((c) => c.deleted_at === null).map((c) => [c.id, c]));
  const actualByCatMonth = new Map<string, number[]>();
  const txsByCatMonth = new Map<string, Map<number, Transaction[]>>();

  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    if (tx.type === 'adjustment' || tx.type === 'valuation') continue;
    if (!tx.category_id) continue;

    const ym = getTransactionYearMonth(tx);
    if (ym.year !== year) continue;

    const cat = catById.get(tx.category_id);
    if (!cat) continue;

    const countsAsExecution =
      (tx.type === 'income' && cat.type === 'income') ||
      (tx.type === 'expense' && cat.type === 'expense') ||
      (tx.type === 'transfer' &&
        (cat.type === 'savings' || cat.type === 'investment' || cat.type === 'debt'));

    if (!countsAsExecution) continue;

    const baseVal = getTransactionBaseAmount(tx);
    if (!Number.isFinite(baseVal)) continue;

    let arr = actualByCatMonth.get(tx.category_id);
    if (!arr) {
      arr = zeroMonths();
      actualByCatMonth.set(tx.category_id, arr);
    }
    arr[ym.month - 1] += baseVal;

    let byMonth = txsByCatMonth.get(tx.category_id);
    if (!byMonth) {
      byMonth = new Map();
      txsByCatMonth.set(tx.category_id, byMonth);
    }
    const list = byMonth.get(ym.month) ?? [];
    list.push(tx);
    byMonth.set(ym.month, list);
  }

  return { actualByCatMonth, txsByCatMonth };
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

export interface AnnualComparisonGrid {
  byType: Record<CategoryType, ComparisonTypeSummary>;
  plannedNetCashflowMonths: number[];
  actualNetCashflowMonths: number[];
  plannedNetCashflowAnnual: number;
  actualNetCashflowAnnual: number;
  annualActualIncome: number;
  annualActualExpenses: number;
  annualActualAllocations: number;
}

function buildLeafComparisonRow(
  category: Category,
  type: CategoryType,
  planIndex: AnnualPlanIndex,
  executionIndex: AnnualExecutionIndex,
): ComparisonCategoryRow {
  const planByMonth = planIndex.get(category.id);
  const actualArr = executionIndex.actualByCatMonth.get(category.id) ?? zeroMonths();
  const txByMonthSrc = executionIndex.txsByCatMonth.get(category.id);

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

/**
 * Computes a 12-month hierarchical Plan vs Execution comparison grid.
 * Includes archived categories if they have any actual transactions or planned values in the year.
 */
export function computeAnnualComparisonGrid(
  categories: Category[],
  planIndex: AnnualPlanIndex,
  executionIndex: AnnualExecutionIndex,
): AnnualComparisonGrid {
  const nonDeleted = categories.filter((c) => c.deleted_at === null);
  const types: CategoryType[] = ['income', 'expense', 'savings', 'investment', 'debt'];
  const byType = {} as Record<CategoryType, ComparisonTypeSummary>;

  const hasData = (catId: string) => {
    const p = planIndex.get(catId);
    const hasPlan = p ? Array.from(p.values()).some((x) => Number(x.planned_amount) > 0) : false;
    const a = executionIndex.actualByCatMonth.get(catId);
    const hasActual = a ? a.some((v) => Math.abs(v) > 0) : false;
    return hasPlan || hasActual;
  };

  for (const type of types) {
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
        const leaf = buildLeafComparisonRow(root, type, planIndex, executionIndex);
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
        buildLeafComparisonRow(child, type, planIndex, executionIndex),
      );
      const ownActual = executionIndex.actualByCatMonth.get(root.id) ?? zeroMonths();
      const ownPlan = planIndex.get(root.id);
      const ownTxs = executionIndex.txsByCatMonth.get(root.id);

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
        // Include parent direct plan only if children don't cover it; otherwise sum children
        let pTotal = 0;
        let aTotal = ownActual[i] ?? 0;
        const mergedTxs: Transaction[] = [...(ownTxs?.get(i + 1) ?? [])];

        for (const ch of childRows) {
          pTotal += ch.plannedMonths[i];
          aTotal += ch.actualMonths[i];
          const chTxs = ch.txsByMonth.get(i + 1);
          if (chTxs) mergedTxs.push(...chTxs);
        }
        // Keep PlanningPage anti-double-counting rule: parent with active children rolls up children
        // (matching dashboard.ts, include direct plan only when non-zero)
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

    byType[type] = {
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

  const plannedNetCashflowMonths = zeroMonths();
  const actualNetCashflowMonths = zeroMonths();
  let plannedNetCashflowAnnual = 0;
  let actualNetCashflowAnnual = 0;

  for (let i = 0; i < 12; i++) {
    const pNet =
      byType.income.plannedMonthlyTotals[i] -
      byType.expense.plannedMonthlyTotals[i] -
      byType.savings.plannedMonthlyTotals[i] -
      byType.investment.plannedMonthlyTotals[i] -
      byType.debt.plannedMonthlyTotals[i];
    const aNet =
      byType.income.actualMonthlyTotals[i] -
      byType.expense.actualMonthlyTotals[i] -
      byType.savings.actualMonthlyTotals[i] -
      byType.investment.actualMonthlyTotals[i] -
      byType.debt.actualMonthlyTotals[i];
    plannedNetCashflowMonths[i] = pNet;
    actualNetCashflowMonths[i] = aNet;
    plannedNetCashflowAnnual += pNet;
    actualNetCashflowAnnual += aNet;
  }

  return {
    byType,
    plannedNetCashflowMonths,
    actualNetCashflowMonths,
    plannedNetCashflowAnnual,
    actualNetCashflowAnnual,
    annualActualIncome: byType.income.actualYearTotal,
    annualActualExpenses: byType.expense.actualYearTotal,
    annualActualAllocations:
      byType.savings.actualYearTotal +
      byType.investment.actualYearTotal +
      byType.debt.actualYearTotal,
  };
}
