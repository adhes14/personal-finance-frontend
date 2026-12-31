import { t, type SupportedLocale, type TranslationKey } from '../i18n';
import type { AnnualPlan, Category, CategoryType } from '../types/domain';
import { normalizeDecimalString } from './decimal';

export const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

export const MONTH_LABELS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export const MONTH_LABELS_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export function getMonthLabelsShort(localeOverride?: SupportedLocale): string[] {
  return MONTHS.map((m) => t(`months.short.${m}` as TranslationKey, undefined, localeOverride));
}

export function getMonthLabelsFull(localeOverride?: SupportedLocale): string[] {
  return MONTHS.map((m) => t(`months.full.${m}` as TranslationKey, undefined, localeOverride));
}

export function getMonthLabelFull(month: number, localeOverride?: SupportedLocale): string {
  const safe = Math.max(1, Math.min(12, Math.trunc(month)));
  return t(`months.full.${safe}` as TranslationKey, undefined, localeOverride);
}

export function getMonthLabelShort(month: number, localeOverride?: SupportedLocale): string {
  const safe = Math.max(1, Math.min(12, Math.trunc(month)));
  return t(`months.short.${safe}` as TranslationKey, undefined, localeOverride);
}

/** Maps categoryId -> month (1..12) -> AnnualPlan */
export type AnnualPlanIndex = Map<string, Map<number, AnnualPlan>>;

export function buildAnnualPlanIndex(plans: AnnualPlan[], year: number): AnnualPlanIndex {
  const index: AnnualPlanIndex = new Map();
  for (const plan of plans) {
    if (plan.deleted_at !== null || plan.year !== year) continue;
    let byMonth = index.get(plan.category_id);
    if (!byMonth) {
      byMonth = new Map();
      index.set(plan.category_id, byMonth);
    }
    const existing = byMonth.get(plan.month);
    if (!existing || plan.updated_at >= existing.updated_at) {
      byMonth.set(plan.month, plan);
    }
  }
  return index;
}

/**
 * Infers the recurring monthly default for a category from non-override entries.
 * If multiple defaults exist (e.g., from concurrent edits), picks the most common non-zero
 * or the most recently updated default entry.
 */
export function inferCategoryMonthlyDefault(
  byMonth: Map<number, AnnualPlan> | undefined,
): number | null {
  if (!byMonth || byMonth.size === 0) return null;
  const nonOverrides = Array.from(byMonth.values()).filter((p) => !p.is_override);
  if (nonOverrides.length === 0) return null;
  nonOverrides.sort((a, b) => (b.updated_at > a.updated_at ? 1 : -1));
  const value = Number(nonOverrides[0].planned_amount);
  return Number.isFinite(value) ? value : 0;
}

export interface BuildDefaultPlanBatchParams {
  userId: string;
  categoryId: string;
  year: number;
  amount: string;
  existingPlans: AnnualPlan[];
  overwriteOverrides?: boolean;
  precision?: number;
  startMonth?: number;
}

/**
 * Generates AnnualPlan records from `startMonth` (default 1) through December,
 * setting the recurring monthly default. Preserves per-month overrides unless
 * `overwriteOverrides` is true.
 */
export function buildDefaultPlanBatch(params: BuildDefaultPlanBatchParams): AnnualPlan[] {
  const {
    userId,
    categoryId,
    year,
    amount,
    existingPlans,
    overwriteOverrides = false,
    precision = 2,
    startMonth = 1,
  } = params;

  const clampedStart = Math.max(1, Math.min(12, Math.trunc(startMonth)));
  const normalizedAmount = normalizeDecimalString(amount, precision);
  const now = new Date().toISOString();

  const existingByMonth = new Map<number, AnnualPlan>();
  for (const plan of existingPlans) {
    if (
      plan.deleted_at === null &&
      plan.category_id === categoryId &&
      plan.year === year
    ) {
      existingByMonth.set(plan.month, plan);
    }
  }

  const batch: AnnualPlan[] = [];
  for (const month of MONTHS) {
    if (month < clampedStart) {
      continue;
    }
    const existing = existingByMonth.get(month);
    if (existing?.is_override && !overwriteOverrides) {
      continue;
    }

    if (existing) {
      batch.push({
        ...existing,
        planned_amount: normalizedAmount,
        is_override: false,
        updated_at: now,
      });
    } else {
      batch.push({
        id: crypto.randomUUID(),
        user_id: userId,
        category_id: categoryId,
        year,
        month,
        planned_amount: normalizedAmount,
        is_override: false,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      });
    }
  }

  return batch;
}

export interface BuildMonthOverrideParams {
  userId: string;
  categoryId: string;
  year: number;
  month: number;
  amount: string;
  existing?: AnnualPlan;
  isOverride?: boolean;
  precision?: number;
}

export function buildMonthOverrideRecord(params: BuildMonthOverrideParams): AnnualPlan {
  const {
    userId,
    categoryId,
    year,
    month,
    amount,
    existing,
    isOverride = true,
    precision = 2,
  } = params;

  const normalizedAmount = normalizeDecimalString(amount, precision);
  const now = new Date().toISOString();

  if (existing) {
    return {
      ...existing,
      planned_amount: normalizedAmount,
      is_override: isOverride,
      updated_at: now,
      deleted_at: null,
    };
  }

  return {
    id: crypto.randomUUID(),
    user_id: userId,
    category_id: categoryId,
    year,
    month,
    planned_amount: normalizedAmount,
    is_override: isOverride,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
}

export interface BuildCopyYearBatchParams {
  userId: string;
  sourceYear: number;
  targetYear: number;
  allPlans: AnnualPlan[];
  overwriteExisting?: boolean;
}

export function buildCopyYearBatch(params: BuildCopyYearBatchParams): AnnualPlan[] {
  const { userId, sourceYear, targetYear, allPlans, overwriteExisting = false } = params;
  if (sourceYear === targetYear) return [];

  const sourceIndex = buildAnnualPlanIndex(allPlans, sourceYear);
  const targetIndex = buildAnnualPlanIndex(allPlans, targetYear);
  const now = new Date().toISOString();
  const batch: AnnualPlan[] = [];

  for (const [categoryId, monthsMap] of sourceIndex.entries()) {
    for (const [month, sourcePlan] of monthsMap.entries()) {
      const existingTarget = targetIndex.get(categoryId)?.get(month);
      if (existingTarget && !overwriteExisting) {
        continue;
      }

      if (existingTarget) {
        batch.push({
          ...existingTarget,
          planned_amount: sourcePlan.planned_amount,
          is_override: sourcePlan.is_override,
          updated_at: now,
          deleted_at: null,
        });
      } else {
        batch.push({
          id: crypto.randomUUID(),
          user_id: userId,
          category_id: categoryId,
          year: targetYear,
          month,
          planned_amount: sourcePlan.planned_amount,
          is_override: sourcePlan.is_override,
          created_at: now,
          updated_at: now,
          deleted_at: null,
        });
      }
    }
  }

  return batch;
}

export interface AnnualCategoryRow {
  category: Category;
  children: AnnualCategoryRow[];
  hasChildren: boolean;
  monthlyDefault: number | null;
  months: number[]; // length 12, index 0 = Jan
  monthPlans: Array<AnnualPlan | undefined>; // length 12
  yearTotal: number;
}

export interface AnnualTypeSummary {
  type: CategoryType;
  rows: AnnualCategoryRow[];
  monthlyTotals: number[]; // length 12
  yearTotal: number;
}

export interface AnnualGridSummaries {
  byType: Record<CategoryType, AnnualTypeSummary>;
  monthlyNetCashflow: number[]; // income - (expense + savings + investment + debt)
  annualNetCashflow: number;
  annualIncome: number;
  annualExpenses: number;
  annualAllocations: number; // savings + investment + debt
}

function sortCats(list: Category[]): Category[] {
  return [...list].sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.name.localeCompare(b.name);
  });
}

function zeroMonths(): number[] {
  return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
}

function buildLeafRow(category: Category, planIndex: AnnualPlanIndex): AnnualCategoryRow {
  const byMonth = planIndex.get(category.id);
  const months = zeroMonths();
  const monthPlans: Array<AnnualPlan | undefined> = Array(12).fill(undefined);
  let yearTotal = 0;

  for (let i = 0; i < 12; i++) {
    const plan = byMonth?.get(i + 1);
    monthPlans[i] = plan;
    const val = plan ? Number(plan.planned_amount) : 0;
    const safeVal = Number.isFinite(val) ? val : 0;
    months[i] = safeVal;
    yearTotal += safeVal;
  }

  return {
    category,
    children: [],
    hasChildren: false,
    monthlyDefault: inferCategoryMonthlyDefault(byMonth),
    months,
    monthPlans,
    yearTotal,
  };
}

/**
 * Computes annual planning rows and summaries while preventing double-counting:
 * parent categories with active children roll up the sum of their children.
 */
export function computeAnnualGridSummaries(
  categories: Category[],
  planIndex: AnnualPlanIndex,
): AnnualGridSummaries {
  const active = categories.filter((c) => c.deleted_at === null && !c.is_archived);
  const types: CategoryType[] = ['income', 'expense', 'savings', 'investment', 'debt'];

  const byType = {} as Record<CategoryType, AnnualTypeSummary>;

  for (const type of types) {
    const ofType = active.filter((c) => c.type === type);
    const parentIds = new Set(ofType.filter((c) => c.parent_id === null).map((c) => c.id));
    const childrenByParent = new Map<string, Category[]>();

    for (const c of ofType) {
      if (c.parent_id !== null && parentIds.has(c.parent_id)) {
        const list = childrenByParent.get(c.parent_id) ?? [];
        list.push(c);
        childrenByParent.set(c.parent_id, list);
      }
    }

    const roots = sortCats(ofType.filter((c) => c.parent_id === null || !parentIds.has(c.parent_id)));
    const monthlyTotals = zeroMonths();
    let typeYearTotal = 0;

    const rows: AnnualCategoryRow[] = roots.map((root) => {
      const rawChildren = sortCats(childrenByParent.get(root.id) ?? []);
      if (rawChildren.length === 0) {
        if (root.parent_id === null) {
          return {
            category: root,
            children: [],
            hasChildren: true,
            monthlyDefault: null,
            months: zeroMonths(),
            monthPlans: Array(12).fill(undefined),
            yearTotal: 0,
          };
        }
        const leaf = buildLeafRow(root, planIndex);
        for (let i = 0; i < 12; i++) monthlyTotals[i] += leaf.months[i];
        typeYearTotal += leaf.yearTotal;
        return leaf;
      }

      const childRows = rawChildren.map((child) => buildLeafRow(child, planIndex));
      const months = zeroMonths();
      let yearTotal = 0;
      for (const childRow of childRows) {
        for (let i = 0; i < 12; i++) {
          months[i] += childRow.months[i];
          monthlyTotals[i] += childRow.months[i];
        }
        yearTotal += childRow.yearTotal;
        typeYearTotal += childRow.yearTotal;
      }

      return {
        category: root,
        children: childRows,
        hasChildren: true,
        monthlyDefault: null,
        months,
        monthPlans: Array(12).fill(undefined),
        yearTotal,
      };
    });

    byType[type] = {
      type,
      rows,
      monthlyTotals,
      yearTotal: typeYearTotal,
    };
  }

  const monthlyNetCashflow = zeroMonths();
  let annualNetCashflow = 0;
  for (let i = 0; i < 12; i++) {
    const net =
      byType.income.monthlyTotals[i] -
      byType.expense.monthlyTotals[i] -
      byType.savings.monthlyTotals[i] -
      byType.investment.monthlyTotals[i] -
      byType.debt.monthlyTotals[i];
    monthlyNetCashflow[i] = net;
    annualNetCashflow += net;
  }

  return {
    byType,
    monthlyNetCashflow,
    annualNetCashflow,
    annualIncome: byType.income.yearTotal,
    annualExpenses: byType.expense.yearTotal,
    annualAllocations:
      byType.savings.yearTotal + byType.investment.yearTotal + byType.debt.yearTotal,
  };
}

export interface BuildClearCategoryYearParams {
  userId: string;
  categoryId: string;
  year: number;
  existingPlans: AnnualPlan[];
  precision?: number;
}

/**
 * Resets a category's plan for the given year back to 0 across all existing monthly records
 * and clears all per-month overrides (`is_override = false`).
 */
export function buildClearCategoryYearBatch(params: BuildClearCategoryYearParams): AnnualPlan[] {
  const { userId, categoryId, year, existingPlans, precision = 2 } = params;
  const zeroStr = normalizeDecimalString('0', precision);
  const now = new Date().toISOString();

  const batch: AnnualPlan[] = [];
  for (const plan of existingPlans) {
    if (plan.deleted_at !== null || plan.category_id !== categoryId || plan.year !== year) {
      continue;
    }
    if (plan.planned_amount === zeroStr && !plan.is_override) {
      continue;
    }
    batch.push({
      ...plan,
      user_id: plan.user_id || userId,
      planned_amount: zeroStr,
      is_override: false,
      updated_at: now,
    });
  }

  return batch;
}

export interface PlannedSavingsProjection {
  startingBalance: number;
  savingsFlowMonths: number[]; // planned savings + net unallocated cashflow
  savingsFlowAnnual: number;
  projectedBalanceMonths: number[]; // running pool balance after each month
  hasShortfallMonths: boolean[];
  endingBalance: number;
  shortfallMonthCount: number;
}

/**
 * Projects month-by-month liquid savings pool starting from real savings accounts
 * plus reserved savings inside bank/cash accounts.
 * Negative unallocated months draw down the projected savings pool and are flagged if < 0.
 */
export function computePlannedSavingsProjection(
  startingSavingsPoolBase: number,
  summaries: AnnualGridSummaries,
): PlannedSavingsProjection {
  const start = Number.isFinite(startingSavingsPoolBase) ? startingSavingsPoolBase : 0;
  const savingsFlowMonths = zeroMonths();
  const projectedBalanceMonths = zeroMonths();
  const hasShortfallMonths: boolean[] = Array(12).fill(false);

  let running = start;
  let savingsFlowAnnual = 0;
  let shortfallMonthCount = 0;

  for (let i = 0; i < 12; i++) {
    const flow = summaries.byType.savings.monthlyTotals[i] + summaries.monthlyNetCashflow[i];
    savingsFlowMonths[i] = flow;
    savingsFlowAnnual += flow;
    running += flow;
    projectedBalanceMonths[i] = running;
    if (running < -0.005) {
      hasShortfallMonths[i] = true;
      shortfallMonthCount++;
    }
  }

  return {
    startingBalance: start,
    savingsFlowMonths,
    savingsFlowAnnual,
    projectedBalanceMonths,
    hasShortfallMonths,
    endingBalance: running,
    shortfallMonthCount,
  };
}

