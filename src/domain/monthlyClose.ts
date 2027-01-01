import type {
  Account,
  AnnualPlan,
  Category,
  CategoryType,
  ExchangeRate,
  MonthlyCloseLineItem,
  MonthlyCloseRolloverAction,
  MonthlyClosing,
  PlanFlowDirection,
  ReconciliationCheckpoint,
  Transaction,
} from '../types/domain';
import {
  classifyLiquidCashflow,
  computeAnnualLiquidSeries,
  getLiquidTransactionBaseAmount,
  type MonthlyLiquidCashflow,
} from './cashflow';
import { normalizeDecimalString } from './decimal';
import {
  getLiquidReconciliationSummary,
  type LiquidReconciliationStatusSummary,
} from './reconciliation';
import { getTransactionBaseAmount, getTransactionYearMonth } from './transactions';

export const MONTHLY_CLOSE_SCHEMA_VERSION = 3;
const EPSILON = 0.005;

function round2(n: number): number {
  const r = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

export function normalizePlanFlowDirection(dir?: PlanFlowDirection | null): PlanFlowDirection {
  return dir === 'inflow' ? 'inflow' : 'default';
}

export function getNextYearMonth(year: number, month: number): { year: number; month: number } {
  if (month >= 12) {
    return { year: year + 1, month: 1 };
  }
  return { year, month: month + 1 };
}

export function indexMonthlyClosingsForYear(
  closings: MonthlyClosing[],
  year: number,
): Map<number, MonthlyClosing> {
  const map = new Map<number, MonthlyClosing>();
  for (const c of closings) {
    if (c.deleted_at !== null || c.year !== year) continue;
    const prev = map.get(c.month);
    if (!prev || Date.parse(c.updated_at) >= Date.parse(prev.updated_at)) {
      map.set(c.month, c);
    }
  }
  return map;
}

export interface MonthlyCloseSnapshot {
  year: number;
  month: number;
  openingSavings: number;
  cashflow: MonthlyLiquidCashflow;
  fxRevaluation: number;
  closingSavings: number;
  reconciliationStatus: LiquidReconciliationStatusSummary;
  missingRateUnits: string[];
  hasForeignCurrency: boolean;
}

/**
 * Computes the live real-cashflow closing snapshot for (year, month) directly from the ledger.
 * Opening Savings + Net Cashflow + Liquid Adjustments + FX Revaluation === Closing Savings.
 */
export function buildMonthlyCloseSnapshot(params: {
  year: number;
  month: number;
  accounts: Account[];
  transactions: Transaction[];
  baseCurrency: string;
  exchangeRates: ExchangeRate[];
  reconciliationCheckpoints?: ReconciliationCheckpoint[];
  now?: Date;
}): MonthlyCloseSnapshot {
  const {
    year,
    month,
    accounts,
    transactions,
    baseCurrency,
    exchangeRates,
    reconciliationCheckpoints = [],
    now = new Date(),
  } = params;

  const series = computeAnnualLiquidSeries(
    year,
    accounts,
    transactions,
    baseCurrency,
    exchangeRates,
  );
  const point = series.months[Math.max(0, Math.min(11, month - 1))];
  const reconciliationStatus = getLiquidReconciliationSummary(
    accounts,
    reconciliationCheckpoints,
    now,
  );

  return {
    year,
    month,
    openingSavings: point.openingSavings,
    cashflow: point.cashflow,
    fxRevaluation: point.fxRevaluation,
    closingSavings: point.closingSavings,
    reconciliationStatus,
    missingRateUnits: series.missingRateUnits,
    hasForeignCurrency: series.hasForeignCurrency,
  };
}

export type RolloverGroupKey =
  | 'income'
  | 'expense'
  | 'investment_outflow'
  | 'investment_inflow'
  | 'debt';

export interface MonthlyCloseRolloverLine {
  key: string; // `${categoryId}|${flowDirection}`
  categoryId: string;
  categoryName: string;
  parentId: string | null;
  parentName: string | null;
  categoryType: CategoryType;
  flowDirection: PlanFlowDirection;
  groupKey: RolloverGroupKey;
  sortOrder: number;
  parentSortOrder: number;
  planned: number;
  actual: number;
  pending: number; // planned - actual (> EPSILON)
}

export interface MonthlyCloseRolloverReview {
  year: number;
  month: number;
  lines: MonthlyCloseRolloverLine[];
}

export function getRolloverLineKey(categoryId: string, flowDirection: PlanFlowDirection): string {
  return `${categoryId}|${normalizePlanFlowDirection(flowDirection)}`;
}

/**
 * Builds the list of pending planned lines (planned > actual) across Income, Expense,
 * Investment (both contributions and withdrawals), and Debt subcategories so the user
 * can independently reschedule unexecuted plan items to the next month without affecting
 * the real cashflow result or accumulated savings.
 */
export function buildMonthlyCloseRolloverReview(params: {
  year: number;
  month: number;
  categories: Category[];
  annualPlans: AnnualPlan[];
  transactions: Transaction[];
  accounts: Account[];
  baseCurrency: string;
}): MonthlyCloseRolloverReview {
  const { year, month, categories, annualPlans, transactions, accounts, baseCurrency } = params;

  const activeCats = categories.filter((c) => c.deleted_at === null);
  const catById = new Map(activeCats.map((c) => [c.id, c]));
  const accountById = new Map(accounts.filter((a) => a.deleted_at === null).map((a) => [a.id, a]));

  // Planned amounts keyed by `${categoryId}|${flowDirection}`
  const plannedByKey = new Map<string, number>();
  for (const p of annualPlans) {
    if (p.deleted_at !== null || p.year !== year || p.month !== month) continue;
    const cat = catById.get(p.category_id);
    if (!cat || cat.parent_id === null || cat.type === 'savings') continue;
    const val = Number(p.planned_amount);
    if (!Number.isFinite(val) || val <= 0) continue;
    const dir = cat.type === 'investment' ? normalizePlanFlowDirection(p.flow_direction) : 'default';
    const key = getRolloverLineKey(p.category_id, dir);
    plannedByKey.set(key, (plannedByKey.get(key) ?? 0) + val);
  }

  // Actual execution keyed by `${categoryId}|${flowDirection}`
  const actualByKey = new Map<string, number>();
  for (const tx of transactions) {
    if (tx.deleted_at !== null || tx.type === 'adjustment' || tx.type === 'valuation') continue;
    if (!tx.category_id) continue;
    const ym = getTransactionYearMonth(tx);
    if (ym.year !== year || ym.month !== month) continue;

    const cat = catById.get(tx.category_id);
    if (!cat || cat.type === 'savings') continue;

    let key: string | null = null;
    let baseVal = 0;

    if (tx.type === 'income' && cat.type === 'income') {
      key = getRolloverLineKey(cat.id, 'default');
      baseVal = getTransactionBaseAmount(tx);
    } else if (tx.type === 'expense' && cat.type === 'expense') {
      key = getRolloverLineKey(cat.id, 'default');
      baseVal = getTransactionBaseAmount(tx);
    } else if (tx.type === 'transfer') {
      const kind = classifyLiquidCashflow(tx, accountById);
      if (cat.type === 'investment' && kind === 'investment_outflow') {
        key = getRolloverLineKey(cat.id, 'default');
        baseVal = getLiquidTransactionBaseAmount(tx, accountById, baseCurrency);
      } else if (cat.type === 'investment' && kind === 'investment_inflow') {
        key = getRolloverLineKey(cat.id, 'inflow');
        baseVal = getLiquidTransactionBaseAmount(tx, accountById, baseCurrency);
      } else if (cat.type === 'debt' && kind === 'debt_outflow') {
        key = getRolloverLineKey(cat.id, 'default');
        baseVal = getLiquidTransactionBaseAmount(tx, accountById, baseCurrency);
      }
    }

    if (key && Number.isFinite(baseVal)) {
      actualByKey.set(key, (actualByKey.get(key) ?? 0) + baseVal);
    }
  }

  const groupOrder: Record<RolloverGroupKey, number> = {
    income: 0,
    expense: 1,
    investment_outflow: 2,
    investment_inflow: 3,
    debt: 4,
  };

  const lines: MonthlyCloseRolloverLine[] = [];

  for (const [key, planned] of plannedByKey.entries()) {
    const [categoryId, rawDir] = key.split('|');
    const flowDirection = normalizePlanFlowDirection(rawDir as PlanFlowDirection);
    const cat = catById.get(categoryId);
    if (!cat) continue;

    const actual = actualByKey.get(key) ?? 0;
    const pending = round2(planned - actual);
    if (pending <= EPSILON) continue;

    const parent = cat.parent_id ? (catById.get(cat.parent_id) ?? null) : null;
    const groupKey: RolloverGroupKey =
      cat.type === 'income'
        ? 'income'
        : cat.type === 'expense'
          ? 'expense'
          : cat.type === 'debt'
            ? 'debt'
            : flowDirection === 'inflow'
              ? 'investment_inflow'
              : 'investment_outflow';

    lines.push({
      key,
      categoryId: cat.id,
      categoryName: cat.name,
      parentId: parent?.id ?? null,
      parentName: parent?.name ?? null,
      categoryType: cat.type,
      flowDirection,
      groupKey,
      sortOrder: cat.sort_order ?? 0,
      parentSortOrder: parent ? (parent.sort_order ?? 0) : (cat.sort_order ?? 0),
      planned: round2(planned),
      actual: round2(actual),
      pending,
    });
  }

  lines.sort((a, b) => {
    if (groupOrder[a.groupKey] !== groupOrder[b.groupKey]) {
      return groupOrder[a.groupKey] - groupOrder[b.groupKey];
    }
    if (a.parentSortOrder !== b.parentSortOrder) return a.parentSortOrder - b.parentSortOrder;
    const pCmp = (a.parentName ?? a.categoryName).localeCompare(b.parentName ?? b.categoryName);
    if (pCmp !== 0) return pCmp;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.categoryName.localeCompare(b.categoryName);
  });

  return { year, month, lines };
}

export interface RolloverLineDecision {
  action: MonthlyCloseRolloverAction;
  amount: number; // clamped 0..pending when action === 'rollover'
}

export function resolveRolloverDecision(
  pending: number,
  decision?: RolloverLineDecision,
): { action: MonthlyCloseRolloverAction; toRollover: number } {
  const safePending = Math.max(0, round2(pending));
  const action: MonthlyCloseRolloverAction = decision?.action ?? 'discard';
  if (action !== 'rollover') {
    return { action: 'discard', toRollover: 0 };
  }
  const raw = Number(decision?.amount ?? safePending);
  const clamped = Number.isFinite(raw) ? Math.min(safePending, Math.max(0, raw)) : safePending;
  const toRollover = round2(clamped);
  return {
    action: toRollover > EPSILON ? 'rollover' : 'discard',
    toRollover: toRollover > EPSILON ? toRollover : 0,
  };
}

export function computeTotalRolledOver(
  lines: MonthlyCloseRolloverLine[],
  decisions: Record<string, RolloverLineDecision>,
): { totalRolledOver: number; rolledCount: number } {
  let total = 0;
  let count = 0;
  for (const line of lines) {
    const resolved = resolveRolloverDecision(line.pending, decisions[line.key]);
    if (resolved.toRollover > EPSILON) {
      total += resolved.toRollover;
      count++;
    }
  }
  return { totalRolledOver: round2(total), rolledCount: count };
}

export function buildMonthlyCloseLineItemsV3(
  lines: MonthlyCloseRolloverLine[],
  decisions: Record<string, RolloverLineDecision>,
): MonthlyCloseLineItem[] {
  return lines.map((line) => {
    const resolved = resolveRolloverDecision(line.pending, decisions[line.key]);
    return {
      category_id: line.categoryId,
      category_name: line.categoryName,
      parent_name: line.parentName,
      category_type: line.categoryType,
      flow_direction: line.flowDirection,
      planned_amount: normalizeDecimalString(line.planned.toFixed(2), 2),
      actual_amount: normalizeDecimalString(line.actual.toFixed(2), 2),
      variance: normalizeDecimalString(line.pending.toFixed(2), 2),
      status: 'pending',
      action: resolved.action,
      to_savings_amount: '0.00',
      to_rollover_amount: normalizeDecimalString(resolved.toRollover.toFixed(2), 2),
      from_savings_amount: '0.00',
    };
  });
}

export function prepareMonthlyCloseRollovers(
  userId: string,
  year: number,
  month: number,
  items: MonthlyCloseLineItem[],
  allPlans: AnnualPlan[],
  nowISO = new Date().toISOString(),
): {
  plansToSave: AnnualPlan[];
  itemsWithMeta: MonthlyCloseLineItem[];
} {
  const { year: nextYear, month: nextMonth } = getNextYearMonth(year, month);
  const existingByKey = new Map<string, AnnualPlan>();
  for (const p of allPlans) {
    if (p.deleted_at !== null || p.year !== nextYear || p.month !== nextMonth) continue;
    const key = getRolloverLineKey(p.category_id, normalizePlanFlowDirection(p.flow_direction));
    const prev = existingByKey.get(key);
    if (!prev || p.updated_at >= prev.updated_at) {
      existingByKey.set(key, p);
    }
  }

  const plansToSave: AnnualPlan[] = [];
  const itemsWithMeta: MonthlyCloseLineItem[] = items.map((item) => {
    const rollover = Number(item.to_rollover_amount);
    if (!Number.isFinite(rollover) || rollover <= EPSILON) {
      return item;
    }

    const dir = normalizePlanFlowDirection(item.flow_direction);
    const key = getRolloverLineKey(item.category_id, dir);
    const existing = existingByKey.get(key);
    if (existing) {
      const prevAmt = Number(existing.planned_amount) || 0;
      const newAmt = normalizeDecimalString((prevAmt + rollover).toFixed(2), 2);
      const updated: AnnualPlan = {
        ...existing,
        planned_amount: newAmt,
        is_override: true,
        flow_direction: dir,
        updated_at: nowISO,
      };
      plansToSave.push(updated);
      existingByKey.set(key, updated);
      return {
        ...item,
        next_year: nextYear,
        next_month: nextMonth,
        next_plan_id: existing.id,
        next_plan_previous_amount: existing.planned_amount,
        next_plan_previous_is_override: existing.is_override,
        next_plan_was_created: false,
      };
    }

    const created: AnnualPlan = {
      id: crypto.randomUUID(),
      user_id: userId,
      category_id: item.category_id,
      year: nextYear,
      month: nextMonth,
      planned_amount: normalizeDecimalString(rollover.toFixed(2), 2),
      is_override: true,
      flow_direction: dir,
      created_at: nowISO,
      updated_at: nowISO,
      deleted_at: null,
    };
    plansToSave.push(created);
    existingByKey.set(key, created);
    return {
      ...item,
      next_year: nextYear,
      next_month: nextMonth,
      next_plan_id: created.id,
      next_plan_previous_amount: null,
      next_plan_previous_is_override: null,
      next_plan_was_created: true,
    };
  });

  return { plansToSave, itemsWithMeta };
}

export function prepareRevertMonthlyCloseRollovers(
  closing: MonthlyClosing,
  allPlans: AnnualPlan[],
  nowISO = new Date().toISOString(),
): {
  plansToSave: AnnualPlan[];
  planIdsToSoftDelete: string[];
} {
  const planById = new Map(allPlans.map((p) => [p.id, p]));
  const plansToSave: AnnualPlan[] = [];
  const planIdsToSoftDelete: string[] = [];

  for (const item of closing.items_json ?? []) {
    if (!item.next_plan_id) continue;
    const rollover = Number(item.to_rollover_amount);
    if (!Number.isFinite(rollover) || rollover <= EPSILON) continue;

    if (item.next_plan_was_created) {
      planIdsToSoftDelete.push(item.next_plan_id);
      continue;
    }

    const current = planById.get(item.next_plan_id);
    if (!current || current.deleted_at !== null) continue;

    const currentNum = Number(current.planned_amount) || 0;
    const revertedAmount =
      item.next_plan_previous_amount != null
        ? item.next_plan_previous_amount
        : normalizeDecimalString(Math.max(0, currentNum - rollover).toFixed(2), 2);

    plansToSave.push({
      ...current,
      planned_amount: revertedAmount,
      is_override: item.next_plan_previous_is_override ?? current.is_override,
      updated_at: nowISO,
    });
  }

  return { plansToSave, planIdsToSoftDelete };
}

export function buildMonthlyClosingRecordV3(params: {
  userId: string;
  baseCurrency: string;
  snapshot: MonthlyCloseSnapshot;
  itemsWithMeta: MonthlyCloseLineItem[];
  totalRolledOver: number;
  note?: string;
  nowISO?: string;
}): MonthlyClosing {
  const {
    userId,
    baseCurrency,
    snapshot,
    itemsWithMeta,
    totalRolledOver,
    note = '',
    nowISO = new Date().toISOString(),
  } = params;
  const cf = snapshot.cashflow;
  const fmt = (n: number) => normalizeDecimalString(n.toFixed(2), 2);

  return {
    id: crypto.randomUUID(),
    user_id: userId,
    year: snapshot.year,
    month: snapshot.month,
    base_currency: baseCurrency,
    schema_version: MONTHLY_CLOSE_SCHEMA_VERSION,
    opening_savings: fmt(snapshot.openingSavings),
    income_actual: fmt(cf.income),
    expense_actual: fmt(cf.expenses),
    debt_inflow_actual: fmt(cf.debtInflows),
    debt_outflow_actual: fmt(cf.debtOutflows),
    investment_inflow_actual: fmt(cf.investmentInflows),
    investment_outflow_actual: fmt(cf.investmentOutflows),
    adjustments_actual: fmt(cf.liquidAdjustments),
    closing_savings: fmt(snapshot.closingSavings),
    reconciled_at_close: snapshot.reconciliationStatus.allFresh,
    total_saved_from_budget: '0.00',
    total_rolled_over: fmt(totalRolledOver),
    total_drawn_from_savings: '0.00',
    net_result: fmt(cf.netCashflow),
    items_json: itemsWithMeta,
    savings_transaction_id: null,
    note: note.trim(),
    closed_at: nowISO,
    created_at: nowISO,
    updated_at: nowISO,
    deleted_at: null,
  };
}

/**
 * Refreshes the cashflow snapshot on an existing closed month without re-applying rollovers.
 */
export function buildUpdatedMonthlyClosingSnapshot(
  existing: MonthlyClosing,
  liveSnapshot: MonthlyCloseSnapshot,
  nowISO = new Date().toISOString(),
): MonthlyClosing {
  const cf = liveSnapshot.cashflow;
  const fmt = (n: number) => normalizeDecimalString(n.toFixed(2), 2);

  return {
    ...existing,
    schema_version: MONTHLY_CLOSE_SCHEMA_VERSION,
    opening_savings: fmt(liveSnapshot.openingSavings),
    income_actual: fmt(cf.income),
    expense_actual: fmt(cf.expenses),
    debt_inflow_actual: fmt(cf.debtInflows),
    debt_outflow_actual: fmt(cf.debtOutflows),
    investment_inflow_actual: fmt(cf.investmentInflows),
    investment_outflow_actual: fmt(cf.investmentOutflows),
    adjustments_actual: fmt(cf.liquidAdjustments),
    closing_savings: fmt(liveSnapshot.closingSavings),
    reconciled_at_close: liveSnapshot.reconciliationStatus.allFresh,
    net_result: fmt(cf.netCashflow),
    closed_at: nowISO,
    updated_at: nowISO,
  };
}

export interface MonthlyClosingDrift {
  hasDrift: boolean;
  isLegacy: boolean;
  snapshotNetResult: number;
  liveNetResult: number;
  netDelta: number;
  snapshotClosingSavings: number;
  liveClosingSavings: number;
  closingDelta: number;
}

/**
 * Detects whether transactions for a closed month were added/edited/deleted after closing.
 */
export function detectMonthlyClosingDrift(
  closing: MonthlyClosing | null | undefined,
  liveSnapshot: MonthlyCloseSnapshot,
): MonthlyClosingDrift {
  if (!closing) {
    return {
      hasDrift: false,
      isLegacy: false,
      snapshotNetResult: liveSnapshot.cashflow.netCashflow,
      liveNetResult: liveSnapshot.cashflow.netCashflow,
      netDelta: 0,
      snapshotClosingSavings: liveSnapshot.closingSavings,
      liveClosingSavings: liveSnapshot.closingSavings,
      closingDelta: 0,
    };
  }

  const isLegacy = (closing.schema_version ?? 2) < MONTHLY_CLOSE_SCHEMA_VERSION;
  const snapshotNetResult = Number(closing.net_result) || 0;
  const liveNetResult = liveSnapshot.cashflow.netCashflow;
  const netDelta = round2(liveNetResult - snapshotNetResult);

  const snapshotClosingSavings = Number(closing.closing_savings ?? closing.net_result) || 0;
  const liveClosingSavings = liveSnapshot.closingSavings;
  const closingDelta = round2(liveClosingSavings - snapshotClosingSavings);

  const hasDrift =
    isLegacy || Math.abs(netDelta) > EPSILON || Math.abs(closingDelta) > EPSILON;

  return {
    hasDrift,
    isLegacy,
    snapshotNetResult,
    liveNetResult,
    netDelta,
    snapshotClosingSavings,
    liveClosingSavings,
    closingDelta,
  };
}
