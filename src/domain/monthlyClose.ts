import type {
  Account,
  AnnualPlan,
  Category,
  ExchangeRate,
  MonthlyCloseLineItem,
  MonthlyCloseSurplusAction,
  MonthlyClosing,
  Transaction,
} from '../types/domain';
import { convertToBaseCurrency, normalizeDecimalString, resolveExchangeRate } from './decimal';
import {
  calculateImplicitRate,
  computeAccountBalances,
  getTransactionBaseAmount,
  getTransactionYearMonth,
  isDualUnitTransfer,
  normalizeTransactionDateToISO,
} from './transactions';

export type MonthlyCloseMode = 'reserve_same_account' | 'transfer_savings_account';

export type MonthlyCloseKind =
  | 'reserve_surplus'
  | 'transfer_surplus'
  | 'draw_reserved'
  | 'draw_savings';

const KIND_LABELS: Record<MonthlyCloseKind, string> = {
  reserve_surplus: 'Reserve surplus to savings',
  transfer_surplus: 'Transfer surplus to savings',
  draw_reserved: 'Draw from reserved savings',
  draw_savings: 'Draw from savings',
};

const CLOSE_TAG_REGEX = /^\[Monthly Close (\d{4})-(\d{2})\]\s*([^|]+?)(?:\s*\|\s*(.*))?$/;

export function formatMonthlyCloseNote(
  year: number,
  month: number,
  kind: MonthlyCloseKind,
  extraNote?: string,
): string {
  const ym = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
  const base = `[Monthly Close ${ym}] ${KIND_LABELS[kind]}`;
  const trimmed = (extraNote ?? '').trim();
  return trimmed ? `${base} | ${trimmed}` : base;
}

export interface ParsedMonthlyCloseNote {
  year: number;
  month: number;
  kind: MonthlyCloseKind;
  extraNote: string;
}

export function parseMonthlyCloseNote(note: string): ParsedMonthlyCloseNote | null {
  const match = CLOSE_TAG_REGEX.exec(note.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const label = match[3].trim().toLowerCase();
  const extraNote = (match[4] ?? '').trim();

  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return null;
  }

  let kind: MonthlyCloseKind | null = null;
  for (const [k, v] of Object.entries(KIND_LABELS) as [MonthlyCloseKind, string][]) {
    if (v.toLowerCase() === label) {
      kind = k;
      break;
    }
  }
  if (!kind) return null;

  return { year, month, kind, extraNote };
}

export function isMonthlyCloseTransactionForPeriod(
  tx: Transaction,
  year: number,
  month: number,
): boolean {
  if (tx.deleted_at !== null || tx.type !== 'transfer') return false;
  const parsed = parseMonthlyCloseNote(tx.note);
  return parsed !== null && parsed.year === year && parsed.month === month;
}

/**
 * Returns a map of month (1..12) -> existing closing transactions for the given year.
 */
export function indexMonthlyClosesForYear(
  transactions: Transaction[],
  year: number,
): Map<number, Transaction[]> {
  const result = new Map<number, Transaction[]>();
  for (const tx of transactions) {
    if (tx.deleted_at !== null || tx.type !== 'transfer') continue;
    const parsed = parseMonthlyCloseNote(tx.note);
    if (!parsed || parsed.year !== year) continue;
    const list = result.get(parsed.month) ?? [];
    list.push(tx);
    result.set(parsed.month, list);
  }
  return result;
}

export interface MonthlyCloseSummary {
  year: number;
  month: number;
  income: number;
  expenses: number;
  savings: number;
  investment: number;
  debt: number;
  goalsTotal: number;
  unallocatedNet: number;
  existingCloses: Transaction[];
  isClosed: boolean;
}

/**
 * Computes monthly execution totals and unallocated net cashflow (income - expenses - goals)
 * in base currency using each transaction's immutable frozen_exchange_rate.
 */
export function computeMonthlyCloseSummary(
  year: number,
  month: number,
  categories: Category[],
  transactions: Transaction[],
): MonthlyCloseSummary {
  const catById = new Map(categories.filter((c) => c.deleted_at === null).map((c) => [c.id, c]));

  let income = 0;
  let expenses = 0;
  let savings = 0;
  let investment = 0;
  let debt = 0;
  const existingCloses: Transaction[] = [];

  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    if (isMonthlyCloseTransactionForPeriod(tx, year, month)) {
      existingCloses.push(tx);
    }
    if (tx.type === 'adjustment' || tx.type === 'valuation') continue;

    const ym = getTransactionYearMonth(tx);
    if (ym.year !== year || ym.month !== month) continue;

    const baseVal = getTransactionBaseAmount(tx);
    if (!Number.isFinite(baseVal)) continue;

    if (tx.type === 'income') {
      income += baseVal;
    } else if (tx.type === 'expense') {
      expenses += baseVal;
    } else if (tx.type === 'transfer' && tx.category_id) {
      const cat = catById.get(tx.category_id);
      if (cat?.type === 'savings') savings += baseVal;
      else if (cat?.type === 'investment') investment += baseVal;
      else if (cat?.type === 'debt') debt += baseVal;
    }
  }

  const goalsTotal = savings + investment + debt;
  const unallocatedNet = income - expenses - goalsTotal;

  return {
    year,
    month,
    income,
    expenses,
    savings,
    investment,
    debt,
    goalsTotal,
    unallocatedNet,
    existingCloses,
    isClosed: existingCloses.length > 0,
  };
}

/**
 * Computes reserved savings tracked inside Bank/Cash accounts via self-transfers
 * (account_id === to_account_id):
 * - Transfers linked to a `savings` category add to reserved savings.
 * - Transfers tagged as `draw_reserved` subtract from reserved savings.
 * Real bank account balances remain untouched for 1:1 reconciliation ("Cuadre").
 */
export function computeReservedSavingsByAccount(
  accounts: Account[],
  categories: Category[],
  transactions: Transaction[],
): Map<string, number> {
  const bankCashIds = new Set(
    accounts
      .filter((a) => a.deleted_at === null && (a.type === 'bank' || a.type === 'cash'))
      .map((a) => a.id),
  );
  const savingsCatIds = new Set(
    categories
      .filter((c) => c.deleted_at === null && c.type === 'savings')
      .map((c) => c.id),
  );

  const reserved = new Map<string, number>();

  for (const tx of transactions) {
    if (tx.deleted_at !== null || tx.type !== 'transfer') continue;
    if (!tx.to_account_id || tx.account_id !== tx.to_account_id) continue;
    if (!bankCashIds.has(tx.account_id)) continue;

    const amount = Number(tx.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    const current = reserved.get(tx.account_id) ?? 0;
    const parsed = parseMonthlyCloseNote(tx.note);

    if (parsed?.kind === 'draw_reserved') {
      reserved.set(tx.account_id, Math.max(0, current - amount));
    } else if (tx.category_id && savingsCatIds.has(tx.category_id)) {
      reserved.set(tx.account_id, current + amount);
    }
  }

  return reserved;
}

/**
 * Computes the total liquid savings pool in base currency:
 * active `savings` account balances + reserved savings inside active `bank`/`cash` accounts.
 */
export function computeTotalSavingsPoolInBase(
  accounts: Account[],
  categories: Category[],
  transactions: Transaction[],
  baseCurrency: string,
  exchangeRates: ExchangeRate[],
): {
  total: number;
  savingsAccountsTotal: number;
  reservedInBankTotal: number;
  missingRateUnits: string[];
} {
  const balances = computeAccountBalances(accounts, transactions);
  const reservedByAcc = computeReservedSavingsByAccount(accounts, categories, transactions);

  let savingsAccountsTotal = 0;
  let reservedInBankTotal = 0;
  const missingSet = new Set<string>();

  for (const acc of accounts) {
    if (acc.deleted_at !== null || acc.is_archived) continue;

    if (acc.type === 'savings') {
      const bal = balances.get(acc.id) ?? 0;
      const conv = convertToBaseCurrency(bal, acc.currency_unit, baseCurrency, exchangeRates);
      if (conv.missingRate || conv.converted === null) missingSet.add(acc.currency_unit.toUpperCase());
      else savingsAccountsTotal += conv.converted;
    } else if (acc.type === 'bank' || acc.type === 'cash') {
      const res = reservedByAcc.get(acc.id) ?? 0;
      if (res > 0) {
        const conv = convertToBaseCurrency(res, acc.currency_unit, baseCurrency, exchangeRates);
        if (conv.missingRate || conv.converted === null) missingSet.add(acc.currency_unit.toUpperCase());
        else reservedInBankTotal += conv.converted;
      }
    }
  }

  return {
    total: savingsAccountsTotal + reservedInBankTotal,
    savingsAccountsTotal,
    reservedInBankTotal,
    missingRateUnits: Array.from(missingSet).sort(),
  };
}

export function getDefaultCloseDate(year: number, month: number, now = new Date()): string {
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  if (year === currentYear && month === currentMonth) {
    const y = String(now.getFullYear()).padStart(4, '0');
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

export interface BuildMonthlyCloseTransactionInput {
  userId: string;
  year: number;
  month: number;
  direction: 'surplus' | 'deficit';
  mode: MonthlyCloseMode;
  bankAccount: Account;
  savingsAccount?: Account | null;
  savingsCategoryId?: string | null;
  amount: string; // in source account unit
  toAmount?: string; // in destination account unit if dual-unit transfer
  date: string; // YYYY-MM-DD
  note?: string;
  manualFrozenRate?: string;
  baseCurrency: string;
  exchangeRates: ExchangeRate[];
}

export interface BuildMonthlyCloseTransactionResult {
  transaction?: Transaction;
  error?: string;
}

export function buildMonthlyCloseTransaction(
  input: BuildMonthlyCloseTransactionInput,
): BuildMonthlyCloseTransactionResult {
  const amtNum = Number(String(input.amount).replace(/,/g, ''));
  if (!Number.isFinite(amtNum) || amtNum <= 0) {
    return { error: 'Enter a closing amount greater than zero.' };
  }

  if (input.direction === 'surplus' && !input.savingsCategoryId) {
    return { error: 'Select a Savings category to allocate the monthly surplus.' };
  }

  let fromAccount: Account;
  let toAccount: Account;
  let kind: MonthlyCloseKind;
  let categoryId: string | null;

  if (input.mode === 'reserve_same_account') {
    fromAccount = input.bankAccount;
    toAccount = input.bankAccount;
    kind = input.direction === 'surplus' ? 'reserve_surplus' : 'draw_reserved';
    categoryId = input.direction === 'surplus' ? (input.savingsCategoryId ?? null) : null;
  } else {
    if (!input.savingsAccount) {
      return { error: 'Select a Savings account for the transfer.' };
    }
    if (input.direction === 'surplus') {
      fromAccount = input.bankAccount;
      toAccount = input.savingsAccount;
      kind = 'transfer_surplus';
      categoryId = input.savingsCategoryId ?? null;
    } else {
      fromAccount = input.savingsAccount;
      toAccount = input.bankAccount;
      kind = 'draw_savings';
      categoryId = null;
    }
  }

  const dualUnit = fromAccount.id !== toAccount.id && isDualUnitTransfer(fromAccount, toAccount);
  const normAmount = normalizeDecimalString(input.amount, fromAccount.precision);
  let normToAmount = normAmount;
  let implicitRate: string | null = null;

  if (dualUnit) {
    const toNum = Number(String(input.toAmount ?? '').replace(/,/g, ''));
    if (!Number.isFinite(toNum) || toNum <= 0) {
      return {
        error: `Enter the received amount in ${toAccount.currency_unit.toUpperCase()}.`,
      };
    }
    normToAmount = normalizeDecimalString(String(input.toAmount), toAccount.precision);
    implicitRate = calculateImplicitRate(normAmount, normToAmount);
  }

  const fromUnit = fromAccount.currency_unit.trim().toUpperCase();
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
  } else if (dualUnit && toAccount.currency_unit.trim().toUpperCase() === base) {
    const outVal = Number(normAmount);
    const inVal = Number(normToAmount);
    frozenRate = normalizeDecimalString(String(inVal / outVal), 8);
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
  const transaction: Transaction = {
    id: crypto.randomUUID(),
    user_id: input.userId,
    type: 'transfer',
    account_id: fromAccount.id,
    to_account_id: toAccount.id,
    category_id: categoryId,
    amount: normAmount,
    to_amount: normToAmount,
    frozen_exchange_rate: frozenRate,
    implicit_rate: implicitRate,
    transaction_date: normalizeTransactionDateToISO(input.date),
    note: formatMonthlyCloseNote(input.year, input.month, kind, input.note),
    recurring_template_id: null,
    debt_profile_id: null,
    debt_payment_group_id: null,
    debt_component: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };

  return { transaction };
}

/* -------------------------------------------------------------------------- */
/* Category-by-Category Month-End Closing (Plan vs. Execution)                */
/* -------------------------------------------------------------------------- */

const EPSILON = 0.005;

export function getNextYearMonth(year: number, month: number): { year: number; month: number } {
  if (month >= 12) {
    return { year: year + 1, month: 1 };
  }
  return { year, month: month + 1 };
}

export interface MonthlyCloseBudgetLine {
  categoryId: string;
  categoryName: string;
  parentId: string | null;
  parentName: string | null;
  sortOrder: number;
  parentSortOrder: number;
  planned: number;
  actual: number;
  variance: number; // planned - actual (>0 underspent, <0 overspent)
  status: 'underspent' | 'overspent' | 'exact';
}

export interface MonthlyCloseReferenceSummary {
  incomePlanned: number;
  incomeActual: number;
  savingsPlanned: number;
  savingsActual: number;
  investmentPlanned: number;
  investmentActual: number;
  debtPlanned: number;
  debtActual: number;
  goalsPlanned: number;
  goalsActual: number;
}

export interface MonthlyCloseBudgetReview {
  year: number;
  month: number;
  lines: MonthlyCloseBudgetLine[];
  reference: MonthlyCloseReferenceSummary;
}

export function buildMonthlyCloseBudgetReview(
  year: number,
  month: number,
  categories: Category[],
  annualPlans: AnnualPlan[],
  transactions: Transaction[],
): MonthlyCloseBudgetReview {
  const activeCats = categories.filter((c) => c.deleted_at === null);
  const catById = new Map(activeCats.map((c) => [c.id, c]));
  const parentIdsWithChildren = new Set<string>();
  for (const c of activeCats) {
    if (c.parent_id && catById.has(c.parent_id)) {
      parentIdsWithChildren.add(c.parent_id);
    }
  }

  const plannedByCat = new Map<string, number>();
  for (const p of annualPlans) {
    if (p.deleted_at !== null || p.year !== year || p.month !== month) continue;
    const val = Number(p.planned_amount);
    if (!Number.isFinite(val)) continue;
    plannedByCat.set(p.category_id, (plannedByCat.get(p.category_id) ?? 0) + val);
  }

  const actualByCat = new Map<string, number>();
  let incomeActual = 0;
  let savingsActual = 0;
  let investmentActual = 0;
  let debtActual = 0;

  for (const tx of transactions) {
    if (tx.deleted_at !== null || tx.type === 'adjustment' || tx.type === 'valuation') continue;
    const ym = getTransactionYearMonth(tx);
    if (ym.year !== year || ym.month !== month) continue;

    const baseVal = getTransactionBaseAmount(tx);
    if (!Number.isFinite(baseVal)) continue;

    if (tx.type === 'income') {
      incomeActual += baseVal;
    } else if (tx.type === 'expense') {
      if (tx.category_id) {
        actualByCat.set(tx.category_id, (actualByCat.get(tx.category_id) ?? 0) + baseVal);
      }
    } else if (tx.type === 'transfer' && tx.category_id) {
      const cat = catById.get(tx.category_id);
      if (cat?.type === 'savings') savingsActual += baseVal;
      else if (cat?.type === 'investment') investmentActual += baseVal;
      else if (cat?.type === 'debt') debtActual += baseVal;
    }
  }

  let incomePlanned = 0;
  let savingsPlanned = 0;
  let investmentPlanned = 0;
  let debtPlanned = 0;

  for (const [catId, val] of plannedByCat.entries()) {
    const cat = catById.get(catId);
    if (!cat) continue;
    if (cat.type === 'income') incomePlanned += val;
    else if (cat.type === 'savings') savingsPlanned += val;
    else if (cat.type === 'investment') investmentPlanned += val;
    else if (cat.type === 'debt') debtPlanned += val;
  }

  const lines: MonthlyCloseBudgetLine[] = [];
  for (const cat of activeCats) {
    if (cat.type !== 'expense') continue;
    // Parent categories are pure groupers; only subcategories are reviewable budget lines.
    if (cat.parent_id === null) continue;
    const isParentWithChildren = parentIdsWithChildren.has(cat.id);
    const planned = plannedByCat.get(cat.id) ?? 0;
    const actual = actualByCat.get(cat.id) ?? 0;

    if (isParentWithChildren && planned <= EPSILON && actual <= EPSILON) continue;
    if (planned <= EPSILON && actual <= EPSILON) continue;

    const variance = planned - actual;
    const status: 'underspent' | 'overspent' | 'exact' =
      variance > EPSILON ? 'underspent' : variance < -EPSILON ? 'overspent' : 'exact';

    const parent = cat.parent_id ? catById.get(cat.parent_id) ?? null : null;

    lines.push({
      categoryId: cat.id,
      categoryName: cat.name,
      parentId: parent?.id ?? null,
      parentName: parent?.name ?? null,
      sortOrder: cat.sort_order ?? 0,
      parentSortOrder: parent ? parent.sort_order ?? 0 : cat.sort_order ?? 0,
      planned,
      actual,
      variance,
      status,
    });
  }

  lines.sort((a, b) => {
    if (a.parentSortOrder !== b.parentSortOrder) return a.parentSortOrder - b.parentSortOrder;
    const pCmp = (a.parentName ?? a.categoryName).localeCompare(b.parentName ?? b.categoryName);
    if (pCmp !== 0) return pCmp;
    if (a.parentId === null && b.parentId !== null) return -1;
    if (a.parentId !== null && b.parentId === null) return 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.categoryName.localeCompare(b.categoryName);
  });

  return {
    year,
    month,
    lines,
    reference: {
      incomePlanned,
      incomeActual,
      savingsPlanned,
      savingsActual,
      investmentPlanned,
      investmentActual,
      debtPlanned,
      debtActual,
      goalsPlanned: savingsPlanned + investmentPlanned + debtPlanned,
      goalsActual: savingsActual + investmentActual + debtActual,
    },
  };
}

export interface SurplusLineDecision {
  action: MonthlyCloseSurplusAction;
  /** Used when action === 'split' (amount going to savings; remainder goes to rollover). */
  toSavingsAmount: number;
}

export function resolveSurplusSplit(
  surplus: number,
  decision?: SurplusLineDecision,
): { action: MonthlyCloseSurplusAction; toSavings: number; toRollover: number } {
  const safeSurplus = Math.max(0, surplus);
  const action = decision?.action ?? 'savings';
  if (action === 'savings') {
    return { action, toSavings: safeSurplus, toRollover: 0 };
  }
  if (action === 'rollover') {
    return { action, toSavings: 0, toRollover: safeSurplus };
  }
  const rawSav = Number(decision?.toSavingsAmount ?? safeSurplus);
  const clamped = Number.isFinite(rawSav) ? Math.min(safeSurplus, Math.max(0, rawSav)) : safeSurplus;
  const toSavings = Math.round(clamped * 100) / 100;
  const toRollover = Math.max(0, Math.round((safeSurplus - toSavings) * 100) / 100);
  return { action, toSavings, toRollover };
}

export interface MonthlyCloseTotals {
  totalSavedFromBudget: number;
  totalRolledOver: number;
  totalDrawnFromSavings: number;
  netResult: number;
}

export function computeMonthlyCloseTotals(
  lines: MonthlyCloseBudgetLine[],
  decisions: Record<string, SurplusLineDecision>,
): MonthlyCloseTotals {
  let totalSavedFromBudget = 0;
  let totalRolledOver = 0;
  let totalDrawnFromSavings = 0;

  for (const line of lines) {
    if (line.status === 'underspent') {
      const split = resolveSurplusSplit(line.variance, decisions[line.categoryId]);
      totalSavedFromBudget += split.toSavings;
      totalRolledOver += split.toRollover;
    } else if (line.status === 'overspent') {
      totalDrawnFromSavings += Math.abs(line.variance);
    }
  }

  const r = (n: number) => Math.round(n * 100) / 100;
  const saved = r(totalSavedFromBudget);
  const rolled = r(totalRolledOver);
  const drawn = r(totalDrawnFromSavings);

  return {
    totalSavedFromBudget: saved,
    totalRolledOver: rolled,
    totalDrawnFromSavings: drawn,
    netResult: r(saved - drawn),
  };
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

export function computeAccumulatedBudgetSavings(
  closings: MonthlyClosing[],
  targetYear: number,
  targetMonth: number,
): {
  previousAccumulated: number;
  currentClosing: MonthlyClosing | null;
  allTimeAccumulated: number;
} {
  const latestByPeriod = new Map<number, MonthlyClosing>();
  for (const c of closings) {
    if (c.deleted_at !== null) continue;
    const key = c.year * 100 + c.month;
    const prev = latestByPeriod.get(key);
    if (!prev || Date.parse(c.updated_at) >= Date.parse(prev.updated_at)) {
      latestByPeriod.set(key, c);
    }
  }

  const targetKey = targetYear * 100 + targetMonth;
  let previousAccumulated = 0;
  let allTimeAccumulated = 0;

  for (const [key, c] of latestByPeriod.entries()) {
    const net = Number(c.net_result);
    if (!Number.isFinite(net)) continue;
    allTimeAccumulated += net;
    if (key < targetKey) {
      previousAccumulated += net;
    }
  }

  const r = (n: number) => Math.round(n * 100) / 100;
  return {
    previousAccumulated: r(previousAccumulated),
    currentClosing: latestByPeriod.get(targetKey) ?? null,
    allTimeAccumulated: r(allTimeAccumulated),
  };
}

export function buildMonthlyCloseLineItems(
  lines: MonthlyCloseBudgetLine[],
  decisions: Record<string, SurplusLineDecision>,
): MonthlyCloseLineItem[] {
  return lines.map((line) => {
    if (line.status === 'underspent') {
      const split = resolveSurplusSplit(line.variance, decisions[line.categoryId]);
      return {
        category_id: line.categoryId,
        category_name: line.categoryName,
        parent_name: line.parentName,
        planned_amount: normalizeDecimalString(line.planned.toFixed(2), 2),
        actual_amount: normalizeDecimalString(line.actual.toFixed(2), 2),
        variance: normalizeDecimalString(line.variance.toFixed(2), 2),
        status: 'underspent',
        action: split.action,
        to_savings_amount: normalizeDecimalString(split.toSavings.toFixed(2), 2),
        to_rollover_amount: normalizeDecimalString(split.toRollover.toFixed(2), 2),
        from_savings_amount: '0.00',
      };
    }
    if (line.status === 'overspent') {
      const drawn = Math.abs(line.variance);
      return {
        category_id: line.categoryId,
        category_name: line.categoryName,
        parent_name: line.parentName,
        planned_amount: normalizeDecimalString(line.planned.toFixed(2), 2),
        actual_amount: normalizeDecimalString(line.actual.toFixed(2), 2),
        variance: normalizeDecimalString(line.variance.toFixed(2), 2),
        status: 'overspent',
        action: 'from_savings',
        to_savings_amount: '0.00',
        to_rollover_amount: '0.00',
        from_savings_amount: normalizeDecimalString(drawn.toFixed(2), 2),
      };
    }
    return {
      category_id: line.categoryId,
      category_name: line.categoryName,
      parent_name: line.parentName,
      planned_amount: normalizeDecimalString(line.planned.toFixed(2), 2),
      actual_amount: normalizeDecimalString(line.actual.toFixed(2), 2),
      variance: '0.00',
      status: 'exact',
      action: 'none',
      to_savings_amount: '0.00',
      to_rollover_amount: '0.00',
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
  const existingByCat = new Map<string, AnnualPlan>();
  for (const p of allPlans) {
    if (p.deleted_at !== null || p.year !== nextYear || p.month !== nextMonth) continue;
    existingByCat.set(p.category_id, p);
  }

  const plansToSave: AnnualPlan[] = [];
  const itemsWithMeta: MonthlyCloseLineItem[] = items.map((item) => {
    const rollover = Number(item.to_rollover_amount);
    if (!Number.isFinite(rollover) || rollover <= EPSILON) {
      return item;
    }

    const existing = existingByCat.get(item.category_id);
    if (existing) {
      const prevAmt = Number(existing.planned_amount) || 0;
      const newAmt = normalizeDecimalString((prevAmt + rollover).toFixed(2), 2);
      const updated: AnnualPlan = {
        ...existing,
        planned_amount: newAmt,
        is_override: true,
        updated_at: nowISO,
      };
      plansToSave.push(updated);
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
      created_at: nowISO,
      updated_at: nowISO,
      deleted_at: null,
    };
    plansToSave.push(created);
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

