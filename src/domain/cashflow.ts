import type {
  Account,
  AccountType,
  ExchangeRate,
  Transaction,
  TransactionType,
} from '../types/domain';
import { convertToBaseCurrency } from './decimal';
import { getTransactionBaseAmount, getTransactionYearMonth } from './transactions';

/**
 * Liquidity Perimeter ("Bolsa Líquida / Ahorro Acumulado"):
 * Cash + Bank accounts (plus any existing `savings` accounts treated identically as liquid bank money).
 * Internal transfers between liquid accounts are strictly neutral (0 impact on cashflow or accumulated savings).
 */
export function isLiquidAccountType(type: AccountType | string | null | undefined): boolean {
  return type === 'cash' || type === 'bank' || type === 'savings';
}

export function isLiquidAccount(account: Account | null | undefined): boolean {
  return account != null && account.deleted_at === null && isLiquidAccountType(account.type);
}

export type LiquidCashflowKind =
  | 'operating_income'
  | 'operating_expense'
  | 'debt_inflow'
  | 'debt_outflow'
  | 'investment_inflow'
  | 'investment_outflow'
  | 'liquid_adjustment'
  | 'internal_liquid'
  | 'non_liquid_expense'
  | 'non_liquid_income'
  | 'non_liquid_other';

/**
 * Classifies how a single transaction interacts with the liquid cash perimeter (Cash + Bank).
 * Prevents double-counting credit card expenses charged directly to a `debt` account:
 * they count in Expense budget execution, while liquid cash leaves only when paying `liquid -> debt`.
 */
export function classifyLiquidCashflow(
  tx: Transaction,
  accountById: Map<string, Account>,
): LiquidCashflowKind {
  const from = accountById.get(tx.account_id);
  const to = tx.to_account_id ? accountById.get(tx.to_account_id) : undefined;
  const fromLiquid = isLiquidAccount(from);
  const toLiquid = isLiquidAccount(to);

  switch (tx.type as TransactionType) {
    case 'income':
      return fromLiquid ? 'operating_income' : 'non_liquid_income';
    case 'expense':
      return fromLiquid ? 'operating_expense' : 'non_liquid_expense';
    case 'adjustment':
      return fromLiquid ? 'liquid_adjustment' : 'non_liquid_other';
    case 'valuation':
      return 'non_liquid_other';
    case 'transfer': {
      if (fromLiquid && toLiquid) return 'internal_liquid';
      if (from?.type === 'debt' && toLiquid) return 'debt_inflow';
      if (fromLiquid && to?.type === 'debt') return 'debt_outflow';
      if (from?.type === 'investment' && toLiquid) return 'investment_inflow';
      if (fromLiquid && to?.type === 'investment') return 'investment_outflow';
      return 'non_liquid_other';
    }
    default:
      return 'non_liquid_other';
  }
}

/**
 * Returns the base-currency magnitude of a transaction crossing the liquid perimeter.
 * Uses exact `to_amount` when cash enters a liquid account denominated in `baseCurrency`,
 * otherwise uses `amount * frozen_exchange_rate`.
 */
export function getLiquidTransactionBaseAmount(
  tx: Transaction,
  accountById: Map<string, Account>,
  baseCurrency: string,
): number {
  if (tx.type === 'transfer' && tx.to_account_id) {
    const toAcc = accountById.get(tx.to_account_id);
    if (
      toAcc &&
      isLiquidAccount(toAcc) &&
      toAcc.currency_unit.trim().toUpperCase() === baseCurrency.trim().toUpperCase() &&
      tx.to_amount !== null
    ) {
      const toVal = Number(tx.to_amount);
      if (Number.isFinite(toVal)) return toVal;
    }
  }
  return getTransactionBaseAmount(tx);
}

export interface MonthlyLiquidCashflow {
  year: number;
  month: number;
  // Operating cashflow (touching liquid perimeter)
  income: number;
  expenses: number;
  operatingNet: number; // income - expenses
  // Capital cashflow (debts & investments crossing liquid perimeter)
  debtInflows: number; // + disbursements (debt -> liquid)
  debtOutflows: number; // - principal/card payments (liquid -> debt)
  investmentInflows: number; // + withdrawals/closures (investment -> liquid)
  investmentOutflows: number; // - contributions/new investments (liquid -> investment)
  capitalNet: number; // (debtInflows + investmentInflows) - (debtOutflows + investmentOutflows)
  // Total real monthly result
  netCashflow: number; // operatingNet + capitalNet
  // Reconciliation adjustments on liquid accounts during period (signed)
  liquidAdjustments: number;
  // Expenses recorded directly on non-liquid accounts (e.g., credit cards)
  nonLiquidExpenses: number;
}

function round2(n: number): number {
  const r = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

export function computePeriodLiquidCashflow(
  year: number,
  months: number[],
  accounts: Account[],
  transactions: Transaction[],
  baseCurrency: string,
): MonthlyLiquidCashflow {
  const monthSet = new Set(months);
  const accountById = new Map(accounts.filter((a) => a.deleted_at === null).map((a) => [a.id, a]));

  let income = 0;
  let expenses = 0;
  let debtInflows = 0;
  let debtOutflows = 0;
  let investmentInflows = 0;
  let investmentOutflows = 0;
  let liquidAdjustments = 0;
  let nonLiquidExpenses = 0;

  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    const ym = getTransactionYearMonth(tx);
    if (ym.year !== year || !monthSet.has(ym.month)) continue;

    const kind = classifyLiquidCashflow(tx, accountById);
    const val = getLiquidTransactionBaseAmount(tx, accountById, baseCurrency);
    if (!Number.isFinite(val)) continue;

    switch (kind) {
      case 'operating_income':
        income += val;
        break;
      case 'operating_expense':
        expenses += val;
        break;
      case 'debt_inflow':
        debtInflows += val;
        break;
      case 'debt_outflow':
        debtOutflows += val;
        break;
      case 'investment_inflow':
        investmentInflows += val;
        break;
      case 'investment_outflow':
        investmentOutflows += val;
        break;
      case 'liquid_adjustment':
        liquidAdjustments += val;
        break;
      case 'non_liquid_expense':
        nonLiquidExpenses += getTransactionBaseAmount(tx);
        break;
      default:
        break;
    }
  }

  const operatingNet = income - expenses;
  const capitalNet = debtInflows + investmentInflows - debtOutflows - investmentOutflows;
  const netCashflow = operatingNet + capitalNet;

  return {
    year,
    month: months.length === 1 ? months[0] : 0,
    income: round2(income),
    expenses: round2(expenses),
    operatingNet: round2(operatingNet),
    debtInflows: round2(debtInflows),
    debtOutflows: round2(debtOutflows),
    investmentInflows: round2(investmentInflows),
    investmentOutflows: round2(investmentOutflows),
    capitalNet: round2(capitalNet),
    netCashflow: round2(netCashflow),
    liquidAdjustments: round2(liquidAdjustments),
    nonLiquidExpenses: round2(nonLiquidExpenses),
  };
}

export function computeMonthlyLiquidCashflow(
  year: number,
  month: number,
  accounts: Account[],
  transactions: Transaction[],
  baseCurrency: string,
): MonthlyLiquidCashflow {
  return computePeriodLiquidCashflow(year, [month], accounts, transactions, baseCurrency);
}

/**
 * Computes native balances for active liquid accounts up to a given period cutoff:
 * - cutoffMode = 'before': strictly before (year, month)
 * - cutoffMode = 'through': up to and including (year, month)
 * - cutoffMode = 'all': all non-deleted transactions regardless of date
 */
export function computeLiquidAccountBalancesAtCutoff(
  accounts: Account[],
  transactions: Transaction[],
  cutoff: { mode: 'all' } | { mode: 'before' | 'through'; year: number; month: number },
): Map<string, number> {
  const activeLiquid = accounts.filter(
    (a) => a.deleted_at === null && !a.is_archived && isLiquidAccountType(a.type),
  );
  const balances = new Map<string, number>();

  for (const acc of activeLiquid) {
    const init = Number(acc.initial_balance);
    balances.set(acc.id, Number.isFinite(init) ? init : 0);
  }

  const targetKey = cutoff.mode === 'all' ? Number.POSITIVE_INFINITY : cutoff.year * 12 + cutoff.month;

  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    if (cutoff.mode !== 'all') {
      const ym = getTransactionYearMonth(tx);
      const txKey = ym.year * 12 + ym.month;
      if (cutoff.mode === 'before' && txKey >= targetKey) continue;
      if (cutoff.mode === 'through' && txKey > targetKey) continue;
    }

    const amount = Number(tx.amount);
    if (!Number.isFinite(amount)) continue;

    if (balances.has(tx.account_id)) {
      const current = balances.get(tx.account_id) ?? 0;
      switch (tx.type as TransactionType) {
        case 'income':
          balances.set(tx.account_id, current + amount);
          break;
        case 'expense':
        case 'transfer':
          balances.set(tx.account_id, current - amount);
          break;
        case 'adjustment':
        case 'valuation':
          balances.set(tx.account_id, current + amount);
          break;
      }
    }

    if (tx.type === 'transfer' && tx.to_account_id && balances.has(tx.to_account_id)) {
      const rawIn = tx.to_amount !== null ? Number(tx.to_amount) : amount;
      const amountIn = Number.isFinite(rawIn) ? rawIn : amount;
      const currentTo = balances.get(tx.to_account_id) ?? 0;
      balances.set(tx.to_account_id, currentTo + amountIn);
    }
  }

  return balances;
}

export function sumLiquidBalancesInBase(
  accounts: Account[],
  nativeBalances: Map<string, number>,
  baseCurrency: string,
  exchangeRates: ExchangeRate[],
): { totalBase: number; missingRateUnits: string[]; hasForeignCurrency: boolean } {
  let totalBase = 0;
  const missingSet = new Set<string>();
  let hasForeignCurrency = false;
  const baseUpper = baseCurrency.trim().toUpperCase();

  for (const acc of accounts) {
    if (acc.deleted_at !== null || acc.is_archived || !isLiquidAccountType(acc.type)) continue;
    const unitUpper = acc.currency_unit.trim().toUpperCase();
    if (unitUpper !== baseUpper) hasForeignCurrency = true;
    const nativeVal = nativeBalances.get(acc.id) ?? Number(acc.initial_balance);
    const conv = convertToBaseCurrency(nativeVal, acc.currency_unit, baseCurrency, exchangeRates);
    if (conv.missingRate || conv.converted === null) {
      missingSet.add(unitUpper);
    } else {
      totalBase += conv.converted;
    }
  }

  return {
    totalBase: round2(totalBase),
    missingRateUnits: Array.from(missingSet).sort(),
    hasForeignCurrency,
  };
}

export function computeCurrentLiquidSavingsBase(
  accounts: Account[],
  transactions: Transaction[],
  baseCurrency: string,
  exchangeRates: ExchangeRate[],
): { totalBase: number; missingRateUnits: string[]; hasForeignCurrency: boolean } {
  const native = computeLiquidAccountBalancesAtCutoff(accounts, transactions, { mode: 'all' });
  return sumLiquidBalancesInBase(accounts, native, baseCurrency, exchangeRates);
}

export interface AnnualLiquidMonthPoint {
  year: number;
  month: number; // 1..12
  openingSavings: number;
  cashflow: MonthlyLiquidCashflow;
  fxRevaluation: number;
  closingSavings: number;
}

export interface AnnualLiquidSeries {
  year: number;
  openingYearSavings: number;
  months: AnnualLiquidMonthPoint[]; // length 12
  currentLiquidSavingsTotal: number;
  missingRateUnits: string[];
  hasForeignCurrency: boolean;
}

/**
 * Computes the 12-month real liquid savings trajectory for `year`.
 * Guarantees exact identity for every month:
 *   openingSavings + cashflow.netCashflow + cashflow.liquidAdjustments + fxRevaluation === closingSavings
 * (where fxRevaluation is strictly 0 when all liquid accounts are in baseCurrency).
 */
export function computeAnnualLiquidSeries(
  year: number,
  accounts: Account[],
  transactions: Transaction[],
  baseCurrency: string,
  exchangeRates: ExchangeRate[],
): AnnualLiquidSeries {
  const months: AnnualLiquidMonthPoint[] = [];
  const missingSet = new Set<string>();
  let hasForeignCurrency = false;

  const janStartNative = computeLiquidAccountBalancesAtCutoff(accounts, transactions, {
    mode: 'before',
    year,
    month: 1,
  });
  const janStartBase = sumLiquidBalancesInBase(accounts, janStartNative, baseCurrency, exchangeRates);
  for (const u of janStartBase.missingRateUnits) missingSet.add(u);
  if (janStartBase.hasForeignCurrency) hasForeignCurrency = true;

  let prevClosing = janStartBase.totalBase;

  for (let m = 1; m <= 12; m++) {
    const openingSavings = prevClosing;
    const cashflow = computeMonthlyLiquidCashflow(year, m, accounts, transactions, baseCurrency);
    const endNative = computeLiquidAccountBalancesAtCutoff(accounts, transactions, {
      mode: 'through',
      year,
      month: m,
    });
    const endBase = sumLiquidBalancesInBase(accounts, endNative, baseCurrency, exchangeRates);
    for (const u of endBase.missingRateUnits) missingSet.add(u);
    if (endBase.hasForeignCurrency) hasForeignCurrency = true;

    const closingSavings = endBase.totalBase;
    const fxRevaluation = round2(
      closingSavings - openingSavings - cashflow.netCashflow - cashflow.liquidAdjustments,
    );

    months.push({
      year,
      month: m,
      openingSavings,
      cashflow,
      fxRevaluation,
      closingSavings,
    });

    prevClosing = closingSavings;
  }

  const currentTotal = computeCurrentLiquidSavingsBase(
    accounts,
    transactions,
    baseCurrency,
    exchangeRates,
  );
  for (const u of currentTotal.missingRateUnits) missingSet.add(u);
  if (currentTotal.hasForeignCurrency) hasForeignCurrency = true;

  return {
    year,
    openingYearSavings: janStartBase.totalBase,
    months,
    currentLiquidSavingsTotal: currentTotal.totalBase,
    missingRateUnits: Array.from(missingSet).sort(),
    hasForeignCurrency,
  };
}

export interface LiquidAccountReconcileRow {
  account: Account;
  systemBalanceNative: number;
  actualBalanceNative: number | null;
  differenceNative: number | null;
  systemBalanceBase: number | null;
  actualBalanceBase: number | null;
  differenceBase: number | null;
  missingRate: boolean;
  isMatched: boolean;
}

export interface GlobalReconciliationBridge {
  year: number;
  month: number;
  openingSavings: number;
  cashflow: MonthlyLiquidCashflow;
  fxRevaluation: number;
  expectedLiquidBase: number;
  totalActualBase: number;
  globalDifferenceBase: number;
  hasInvalidInput: boolean;
  hasForeignCurrency: boolean;
  hasFutureTransactions: boolean;
  missingRateUnits: string[];
  rows: LiquidAccountReconcileRow[];
  mismatchedAccountIds: string[];
  matchedAccountIds: string[];
  isBalanced: boolean;
}

/**
 * Computes the Excel-style Global Liquidity Reconciliation ("Cuadre Global"):
 *   openingSavings + monthCashflow + monthAdjustments + fxRevaluation = expectedLiquidBase
 *   vs sum(actualBalances entered by user across Cash + Bank accounts).
 */
export function computeGlobalReconciliationBridge(params: {
  year: number;
  month: number;
  accounts: Account[];
  transactions: Transaction[];
  baseCurrency: string;
  exchangeRates: ExchangeRate[];
  actualInputsByAccountId: Record<string, string>;
}): GlobalReconciliationBridge {
  const {
    year,
    month,
    accounts,
    transactions,
    baseCurrency,
    exchangeRates,
    actualInputsByAccountId,
  } = params;

  const activeLiquid = accounts
    .filter((a) => a.deleted_at === null && !a.is_archived && isLiquidAccountType(a.type))
    .sort((a, b) => a.name.localeCompare(b.name));

  const startNative = computeLiquidAccountBalancesAtCutoff(accounts, transactions, {
    mode: 'before',
    year,
    month,
  });
  const endNative = computeLiquidAccountBalancesAtCutoff(accounts, transactions, {
    mode: 'through',
    year,
    month,
  });

  const startBase = sumLiquidBalancesInBase(accounts, startNative, baseCurrency, exchangeRates);
  const endBase = sumLiquidBalancesInBase(accounts, endNative, baseCurrency, exchangeRates);
  const cashflow = computeMonthlyLiquidCashflow(year, month, accounts, transactions, baseCurrency);

  const openingSavings = startBase.totalBase;
  const expectedLiquidBase = endBase.totalBase;
  const fxRevaluation = round2(
    expectedLiquidBase - openingSavings - cashflow.netCashflow - cashflow.liquidAdjustments,
  );

  // Check whether any active liquid account has transactions strictly after (year, month)
  const liquidIds = new Set(activeLiquid.map((a) => a.id));
  const targetKey = year * 12 + month;
  let hasFutureTransactions = false;
  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    if (!liquidIds.has(tx.account_id) && !(tx.to_account_id && liquidIds.has(tx.to_account_id))) {
      continue;
    }
    const ym = getTransactionYearMonth(tx);
    if (ym.year * 12 + ym.month > targetKey) {
      hasFutureTransactions = true;
      break;
    }
  }

  const missingSet = new Set<string>([...startBase.missingRateUnits, ...endBase.missingRateUnits]);
  const rows: LiquidAccountReconcileRow[] = [];
  const mismatchedAccountIds: string[] = [];
  const matchedAccountIds: string[] = [];
  let totalActualBase = 0;
  let hasInvalidInput = false;

  for (const acc of activeLiquid) {
    const sysNative = endNative.get(acc.id) ?? Number(acc.initial_balance);
    const sysConv = convertToBaseCurrency(sysNative, acc.currency_unit, baseCurrency, exchangeRates);
    if (sysConv.missingRate || sysConv.converted === null) {
      missingSet.add(acc.currency_unit.trim().toUpperCase());
    }

    const rawInput = actualInputsByAccountId[acc.id];
    let actualNative: number | null;
    if (rawInput === undefined) {
      actualNative = sysNative;
    } else if (rawInput.trim() === '') {
      actualNative = null;
      hasInvalidInput = true;
    } else {
      const parsed = Number(rawInput.trim().replace(/,/g, ''));
      if (Number.isFinite(parsed)) {
        actualNative = parsed;
      } else {
        actualNative = null;
        hasInvalidInput = true;
      }
    }

    const factor = Math.pow(10, Math.min(8, Math.max(0, acc.precision)));
    const diffNative =
      actualNative !== null
        ? Math.round((actualNative - sysNative + Number.EPSILON) * factor) / factor
        : null;
    const safeDiffNative = diffNative !== null && Object.is(diffNative, -0) ? 0 : diffNative;
    const isMatched = safeDiffNative !== null && Math.abs(safeDiffNative) < 0.5 / factor;

    let actualBase: number | null = null;
    let diffBase: number | null = null;
    if (actualNative !== null) {
      const actConv = convertToBaseCurrency(
        actualNative,
        acc.currency_unit,
        baseCurrency,
        exchangeRates,
      );
      if (!actConv.missingRate && actConv.converted !== null) {
        actualBase = round2(actConv.converted);
        totalActualBase += actConv.converted;
        if (sysConv.converted !== null) {
          diffBase = round2(actConv.converted - sysConv.converted);
        }
      }
    }

    if (isMatched) matchedAccountIds.push(acc.id);
    else mismatchedAccountIds.push(acc.id);

    rows.push({
      account: acc,
      systemBalanceNative: sysNative,
      actualBalanceNative: actualNative,
      differenceNative: safeDiffNative,
      systemBalanceBase: sysConv.converted !== null ? round2(sysConv.converted) : null,
      actualBalanceBase: actualBase,
      differenceBase: diffBase,
      missingRate: sysConv.missingRate,
      isMatched,
    });
  }

  const totalActualRounded = round2(totalActualBase);
  const globalDifferenceBase = round2(totalActualRounded - expectedLiquidBase);
  const isBalanced =
    !hasInvalidInput &&
    mismatchedAccountIds.length === 0 &&
    Math.abs(globalDifferenceBase) < 0.005;

  return {
    year,
    month,
    openingSavings,
    cashflow,
    fxRevaluation,
    expectedLiquidBase,
    totalActualBase: totalActualRounded,
    globalDifferenceBase,
    hasInvalidInput,
    hasForeignCurrency: startBase.hasForeignCurrency || endBase.hasForeignCurrency,
    hasFutureTransactions,
    missingRateUnits: Array.from(missingSet).sort(),
    rows,
    mismatchedAccountIds,
    matchedAccountIds,
    isBalanced,
  };
}
