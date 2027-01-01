import { t, type SupportedLocale, type TranslationKey } from '../i18n';
import type { AnnualPlan, Category, CategoryType, PlanFlowDirection } from '../types/domain';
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

export function normalizePlanDirection(dir?: PlanFlowDirection | null): 'default' | 'inflow' {
  return dir === 'inflow' ? 'inflow' : 'default';
}

/** Maps categoryId -> month (1..12) -> AnnualPlan */
export type AnnualPlanIndex = Map<string, Map<number, AnnualPlan>>;

/**
 * Indexes AnnualPlans for a given year filtered by flow direction:
 * - `'default'` (default): matches plans with flow_direction undefined, 'default', or 'outflow'.
 * - `'inflow'`: matches plans with flow_direction === 'inflow' (e.g., planned investment withdrawals/closures).
 */
export function buildAnnualPlanIndex(
  plans: AnnualPlan[],
  year: number,
  direction: 'default' | 'inflow' = 'default',
): AnnualPlanIndex {
  const index: AnnualPlanIndex = new Map();
  for (const plan of plans) {
    if (plan.deleted_at !== null || plan.year !== year) continue;
    if (normalizePlanDirection(plan.flow_direction) !== direction) continue;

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
  flowDirection?: PlanFlowDirection;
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
    flowDirection = 'default',
  } = params;

  const normDir = normalizePlanDirection(flowDirection);
  const clampedStart = Math.max(1, Math.min(12, Math.trunc(startMonth)));
  const normalizedAmount = normalizeDecimalString(amount, precision);
  const now = new Date().toISOString();

  const existingByMonth = new Map<number, AnnualPlan>();
  for (const plan of existingPlans) {
    if (
      plan.deleted_at === null &&
      plan.category_id === categoryId &&
      plan.year === year &&
      normalizePlanDirection(plan.flow_direction) === normDir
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
        flow_direction: normDir,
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
        flow_direction: normDir,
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
  flowDirection?: PlanFlowDirection;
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
    flowDirection = 'default',
  } = params;

  const normDir = normalizePlanDirection(flowDirection);
  const normalizedAmount = normalizeDecimalString(amount, precision);
  const now = new Date().toISOString();

  if (existing) {
    return {
      ...existing,
      planned_amount: normalizedAmount,
      is_override: isOverride,
      flow_direction: normDir,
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
    flow_direction: normDir,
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

  const directions: Array<'default' | 'inflow'> = ['default', 'inflow'];
  const now = new Date().toISOString();
  const batch: AnnualPlan[] = [];

  for (const dir of directions) {
    const sourceIndex = buildAnnualPlanIndex(allPlans, sourceYear, dir);
    const targetIndex = buildAnnualPlanIndex(allPlans, targetYear, dir);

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
            flow_direction: dir,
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
            flow_direction: dir,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          });
        }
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
  flowDirection?: 'default' | 'inflow';
}

export interface AnnualTypeSummary {
  type: CategoryType;
  rows: AnnualCategoryRow[];
  monthlyTotals: number[]; // length 12
  yearTotal: number;
}

export interface AnnualGridSummaries {
  byType: Record<CategoryType, AnnualTypeSummary>;
  investmentInflows: AnnualTypeSummary;
  plannedDebtDisbursementsMonths: number[];
  plannedDebtDisbursementsAnnual: number;
  monthlyOperatingNet: number[]; // income - expense
  annualOperatingNet: number;
  monthlyCapitalNet: number[]; // (debtDisbursements + investmentInflows) - (debt + investmentOutflows)
  annualCapitalNet: number;
  monthlyNetCashflow: number[]; // operatingNet + capitalNet (savings do NOT subtract from liquid cashflow)
  annualNetCashflow: number;
  annualIncome: number;
  annualExpenses: number;
  annualAllocations: number; // investmentOutflows + debtOutflows (capital outflows)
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

function buildLeafRow(
  category: Category,
  planIndex: AnnualPlanIndex,
  flowDirection: 'default' | 'inflow' = 'default',
): AnnualCategoryRow {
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
    flowDirection,
  };
}

function buildTypeSummary(
  active: Category[],
  type: CategoryType,
  planIndex: AnnualPlanIndex,
  flowDirection: 'default' | 'inflow' = 'default',
): AnnualTypeSummary {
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
          flowDirection,
        };
      }
      const leaf = buildLeafRow(root, planIndex, flowDirection);
      for (let i = 0; i < 12; i++) monthlyTotals[i] += leaf.months[i];
      typeYearTotal += leaf.yearTotal;
      return leaf;
    }

    const childRows = rawChildren.map((child) => buildLeafRow(child, planIndex, flowDirection));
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
      flowDirection,
    };
  });

  return {
    type,
    rows,
    monthlyTotals,
    yearTotal: typeYearTotal,
  };
}

/**
 * Computes annual planning rows and real-cashflow-aligned summaries:
 * - Operating Net = Income - Expenses
 * - Capital Net = (Planned Debt Disbursements + Planned Investment Withdrawals) - (Debt Principal + Investment Contributions)
 * - Net Cashflow = Operating Net + Capital Net (Savings categories are informational only and do not reduce liquid cashflow)
 */
export function computeAnnualGridSummaries(
  categories: Category[],
  planIndex: AnnualPlanIndex,
  options?: {
    inflowPlanIndex?: AnnualPlanIndex;
    plannedDebtDisbursementsMonths?: number[];
  },
): AnnualGridSummaries {
  const active = categories.filter((c) => c.deleted_at === null && !c.is_archived);
  const types: CategoryType[] = ['income', 'expense', 'savings', 'investment', 'debt'];

  const byType = {} as Record<CategoryType, AnnualTypeSummary>;
  for (const type of types) {
    byType[type] = buildTypeSummary(active, type, planIndex, 'default');
  }

  const inflowPlanIndex = options?.inflowPlanIndex ?? new Map();
  const investmentInflows = buildTypeSummary(active, 'investment', inflowPlanIndex, 'inflow');
  const plannedDebtDisbursementsMonths =
    options?.plannedDebtDisbursementsMonths && options.plannedDebtDisbursementsMonths.length === 12
      ? [...options.plannedDebtDisbursementsMonths]
      : zeroMonths();
  const plannedDebtDisbursementsAnnual = plannedDebtDisbursementsMonths.reduce((s, v) => s + v, 0);

  const monthlyOperatingNet = zeroMonths();
  const monthlyCapitalNet = zeroMonths();
  const monthlyNetCashflow = zeroMonths();
  let annualOperatingNet = 0;
  let annualCapitalNet = 0;
  let annualNetCashflow = 0;

  for (let i = 0; i < 12; i++) {
    const op = byType.income.monthlyTotals[i] - byType.expense.monthlyTotals[i];
    const cap =
      plannedDebtDisbursementsMonths[i] +
      investmentInflows.monthlyTotals[i] -
      byType.debt.monthlyTotals[i] -
      byType.investment.monthlyTotals[i];
    const net = op + cap;
    monthlyOperatingNet[i] = op;
    monthlyCapitalNet[i] = cap;
    monthlyNetCashflow[i] = net;
    annualOperatingNet += op;
    annualCapitalNet += cap;
    annualNetCashflow += net;
  }

  return {
    byType,
    investmentInflows,
    plannedDebtDisbursementsMonths,
    plannedDebtDisbursementsAnnual,
    monthlyOperatingNet,
    annualOperatingNet,
    monthlyCapitalNet,
    annualCapitalNet,
    monthlyNetCashflow,
    annualNetCashflow,
    annualIncome: byType.income.yearTotal,
    annualExpenses: byType.expense.yearTotal,
    annualAllocations: byType.investment.yearTotal + byType.debt.yearTotal,
  };
}

export interface BuildClearCategoryYearParams {
  userId: string;
  categoryId: string;
  year: number;
  existingPlans: AnnualPlan[];
  precision?: number;
  flowDirection?: PlanFlowDirection;
}

/**
 * Resets a category's plan for the given year (and direction) back to 0 across all existing monthly records.
 */
export function buildClearCategoryYearBatch(params: BuildClearCategoryYearParams): AnnualPlan[] {
  const {
    userId,
    categoryId,
    year,
    existingPlans,
    precision = 2,
    flowDirection = 'default',
  } = params;
  const normDir = normalizePlanDirection(flowDirection);
  const zeroStr = normalizeDecimalString('0', precision);
  const now = new Date().toISOString();

  const batch: AnnualPlan[] = [];
  for (const plan of existingPlans) {
    if (
      plan.deleted_at !== null ||
      plan.category_id !== categoryId ||
      plan.year !== year ||
      normalizePlanDirection(plan.flow_direction) !== normDir
    ) {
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
      flow_direction: normDir,
      updated_at: now,
    });
  }

  return batch;
}

export interface PlannedSavingsProjection {
  startingBalance: number;
  savingsFlowMonths: number[];
  savingsFlowAnnual: number;
  projectedBalanceMonths: number[];
  hasShortfallMonths: boolean[];
  endingBalance: number;
  shortfallMonthCount: number;
}

/**
 * Projects month-by-month Accumulated Liquid Savings starting from opening liquid balance
 * (`Cash + Bank/Savings`), accumulating `summaries.monthlyNetCashflow` (Operating + Capital).
 */
export function computePlannedSavingsProjection(
  startingLiquidSavingsBase: number,
  summaries: AnnualGridSummaries,
): PlannedSavingsProjection {
  const start = Number.isFinite(startingLiquidSavingsBase) ? startingLiquidSavingsBase : 0;
  const savingsFlowMonths = zeroMonths();
  const projectedBalanceMonths = zeroMonths();
  const hasShortfallMonths: boolean[] = Array(12).fill(false);

  let running = start;
  let savingsFlowAnnual = 0;
  let shortfallMonthCount = 0;

  for (let i = 0; i < 12; i++) {
    const flow = summaries.monthlyNetCashflow[i];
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
