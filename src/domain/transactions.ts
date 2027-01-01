import { getIntlLocale, t } from '../i18n';
import type {
  Account,
  AccountType,
  AnnualPlan,
  Category,
  CategoryType,
  ExchangeRate,
  Transaction,
  TransactionType,
} from '../types/domain';
import { ACCOUNT_TYPES_ORDERED, getAccountTypeLabel } from './currencies';
import { normalizeDecimalString, resolveExchangeRate, validateDecimalInput } from './decimal';

export const GOAL_ACCOUNT_TO_CATEGORY_TYPE: Partial<Record<AccountType, CategoryType>> = {
  investment: 'investment',
  debt: 'debt',
};

export interface TransferCategoryContext {
  categoryType: 'investment' | 'debt';
  direction: 'inflow' | 'outflow';
}

export function isGoalTransferDestination(account: Account | undefined | null): boolean {
  if (!account) return false;
  return account.type === 'investment' || account.type === 'debt';
}

export function getGoalCategoryTypeForAccount(
  account: Account | undefined | null,
): CategoryType | null {
  if (!account) return null;
  return GOAL_ACCOUNT_TO_CATEGORY_TYPE[account.type] ?? null;
}

/**
 * Determines whether a transfer between `fromAccount` and `toAccount` crosses a capital
 * boundary and which category type + cashflow direction applies:
 * - liquid -> investment: investment contribution (outflow -)
 * - investment -> liquid: investment withdrawal / position close (inflow +)
 * - liquid -> debt: debt principal / card payment (outflow -)
 * - liquid <-> liquid (cash/bank/savings): internal neutral transfer (null)
 */
export function getTransferCategoryContext(
  fromAccount: Account | undefined | null,
  toAccount: Account | undefined | null,
): TransferCategoryContext | null {
  if (!fromAccount || !toAccount) return null;
  const fromLiquid =
    fromAccount.type === 'cash' || fromAccount.type === 'bank' || fromAccount.type === 'savings';
  const toLiquid =
    toAccount.type === 'cash' || toAccount.type === 'bank' || toAccount.type === 'savings';

  if (toAccount.type === 'investment' && fromAccount.type !== 'investment') {
    return { categoryType: 'investment', direction: 'outflow' };
  }
  if (fromAccount.type === 'investment' && toLiquid) {
    return { categoryType: 'investment', direction: 'inflow' };
  }
  if (toAccount.type === 'debt' && fromAccount.type !== 'debt') {
    return { categoryType: 'debt', direction: 'outflow' };
  }
  if (fromLiquid && toLiquid) {
    return null;
  }
  return null;
}

export function isDualUnitTransfer(
  fromAccount: Account | undefined | null,
  toAccount: Account | undefined | null,
): boolean {
  if (!fromAccount || !toAccount) return false;
  return (
    fromAccount.currency_unit.trim().toUpperCase() !==
    toAccount.currency_unit.trim().toUpperCase()
  );
}

/**
 * PRD Section 4.1: Implicit Rate = amount_out / amount_in
 * Normalized to 8 decimal places.
 */
export function calculateImplicitRate(
  amountOut: string | number,
  amountIn: string | number,
): string | null {
  const outVal = typeof amountOut === 'number' ? amountOut : Number(String(amountOut).replace(/,/g, ''));
  const inVal = typeof amountIn === 'number' ? amountIn : Number(String(amountIn).replace(/,/g, ''));

  if (!Number.isFinite(outVal) || !Number.isFinite(inVal) || outVal <= 0 || inVal <= 0) {
    return null;
  }

  const ratio = outVal / inVal;
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return null;
  }

  return normalizeDecimalString(String(ratio), 8);
}

export interface ResolveFrozenRateParams {
  type: 'income' | 'expense' | 'transfer';
  fromAccount: Account;
  toAccount?: Account | null;
  amount: string;
  toAmount?: string | null;
  baseCurrency: string;
  exchangeRates: ExchangeRate[];
}

export interface FrozenRateResolution {
  rate: string | null;
  source: 'identity' | 'transfer_derived' | 'manual' | 'inverse' | 'indirect' | 'missing';
  path?: string[];
}

/**
 * Resolves the historical frozen_exchange_rate (1 unit of source account -> X baseCurrency)
 * to freeze on the transaction record at creation/edit time.
 */
export function resolveFrozenRateForTransaction(
  params: ResolveFrozenRateParams,
): FrozenRateResolution {
  const { type, fromAccount, toAccount, amount, toAmount, baseCurrency, exchangeRates } = params;
  const fromUnit = fromAccount.currency_unit.trim().toUpperCase();
  const base = baseCurrency.trim().toUpperCase();

  if (fromUnit === base) {
    return { rate: '1.00000000', source: 'identity' };
  }

  if (
    type === 'transfer' &&
    toAccount &&
    toAccount.currency_unit.trim().toUpperCase() === base &&
    toAmount
  ) {
    const outVal = Number(String(amount).replace(/,/g, ''));
    const inVal = Number(String(toAmount).replace(/,/g, ''));
    if (Number.isFinite(outVal) && Number.isFinite(inVal) && outVal > 0 && inVal > 0) {
      return {
        rate: normalizeDecimalString(String(inVal / outVal), 8),
        source: 'transfer_derived',
      };
    }
  }

  const resolved = resolveExchangeRate(fromUnit, base, exchangeRates);
  if (resolved.rate !== null) {
    const source =
      resolved.source === 'inverse'
        ? 'inverse'
        : resolved.source === 'indirect'
          ? 'indirect'
          : 'manual';
    return {
      rate: normalizeDecimalString(String(resolved.rate), 8),
      source,
      path: resolved.path,
    };
  }

  return { rate: null, source: 'missing' };
}

export interface TransactionFormInput {
  id?: string;
  userId: string;
  type: 'income' | 'expense' | 'transfer';
  accountId: string;
  toAccountId?: string | null;
  categoryId?: string | null;
  amount: string;
  toAmount?: string | null;
  frozenExchangeRate?: string | null;
  transactionDate: string; // YYYY-MM-DD or ISO string
  note?: string;
  recurringTemplateId?: string | null;
  existing?: Transaction;
}

export interface TransactionValidationContext {
  accounts: Account[];
  categories: Category[];
  exchangeRates: ExchangeRate[];
  baseCurrency: string;
}

export interface TransactionBuildResult {
  record?: Transaction;
  error?: string;
}

export function normalizeTransactionDateToISO(dateInput: string): string {
  const trimmed = dateInput.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T12:00:00.000Z`;
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    return new Date().toISOString();
  }
  return new Date(parsed).toISOString();
}

export function toDateInputValue(isoOrDate: string): string {
  const trimmed = isoOrDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    return getTodayDateInputValue();
  }
  return d.toISOString().slice(0, 10);
}

export function getTodayDateInputValue(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getCurrentYearMonth(): { year: number; month: number } {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

export function validateAndBuildTransaction(
  input: TransactionFormInput,
  context: TransactionValidationContext,
): TransactionBuildResult {
  const fromAccount = context.accounts.find(
    (a) => a.id === input.accountId && a.deleted_at === null,
  );
  if (!fromAccount) {
    return { error: 'Select a valid source account.' };
  }

  const amountErr = validateDecimalInput(input.amount, fromAccount.precision, {
    allowNegative: false,
    allowZero: false,
  });
  if (amountErr) {
    return { error: `Amount: ${amountErr}` };
  }
  const normalizedAmount = normalizeDecimalString(input.amount, fromAccount.precision);

  let toAccount: Account | null = null;
  let normalizedToAmount: string | null = null;
  let implicitRate: string | null = null;
  let resolvedCategoryId: string | null = null;

  if (input.type === 'transfer') {
    if (!input.toAccountId) {
      return { error: 'Select a destination account for the transfer.' };
    }
    if (input.toAccountId === input.accountId) {
      return { error: 'Source and destination accounts must be different.' };
    }
    toAccount =
      context.accounts.find((a) => a.id === input.toAccountId && a.deleted_at === null) ?? null;
    if (!toAccount) {
      return { error: 'Select a valid destination account.' };
    }

    const dualUnit = isDualUnitTransfer(fromAccount, toAccount);
    if (dualUnit) {
      if (!input.toAmount || !input.toAmount.trim()) {
        return {
          error: `Enter the amount received in ${toAccount.currency_unit.toUpperCase()}.`,
        };
      }
      const toErr = validateDecimalInput(input.toAmount, toAccount.precision, {
        allowNegative: false,
        allowZero: false,
      });
      if (toErr) {
        return { error: `Amount received: ${toErr}` };
      }
      normalizedToAmount = normalizeDecimalString(input.toAmount, toAccount.precision);
      implicitRate = calculateImplicitRate(normalizedAmount, normalizedToAmount);
      if (!implicitRate) {
        return { error: 'Could not calculate implicit exchange rate for this transfer.' };
      }
    } else {
      normalizedToAmount = normalizeDecimalString(normalizedAmount, toAccount.precision);
      implicitRate = null;
    }

    // Allow optional category link when crossing into/out of Investment or into Debt.
    const transferCtx = getTransferCategoryContext(fromAccount, toAccount);
    if (transferCtx && input.categoryId) {
      const cat = context.categories.find(
        (c) => c.id === input.categoryId && c.deleted_at === null,
      );
      if (!cat) {
        return { error: 'Selected goal category does not exist.' };
      }
      if (cat.type !== transferCtx.categoryType) {
        return {
          error: `Category for this transfer must be of type "${transferCtx.categoryType}".`,
        };
      }
      if (cat.parent_id === null) {
        return { error: 'Select a subcategory rather than a parent category.' };
      }
      resolvedCategoryId = cat.id;
    } else {
      resolvedCategoryId = null;
    }
  } else {
    if (!input.categoryId) {
      return { error: `Select a category for this ${input.type}.` };
    }
    const cat = context.categories.find(
      (c) => c.id === input.categoryId && c.deleted_at === null,
    );
    if (!cat) {
      return { error: 'Selected category does not exist.' };
    }
    if (cat.type !== input.type) {
      return { error: `Category must be of type "${input.type}".` };
    }
    if (cat.parent_id === null) {
      return { error: 'Select a subcategory rather than a parent category.' };
    }
    resolvedCategoryId = cat.id;
  }

  let frozenRate: string | null = null;
  if (input.frozenExchangeRate && input.frozenExchangeRate.trim()) {
    const rateErr = validateDecimalInput(input.frozenExchangeRate, 8, {
      allowNegative: false,
      allowZero: false,
    });
    if (rateErr) {
      return { error: `Exchange rate: ${rateErr}` };
    }
    frozenRate = normalizeDecimalString(input.frozenExchangeRate, 8);
  } else {
    const resolved = resolveFrozenRateForTransaction({
      type: input.type,
      fromAccount,
      toAccount,
      amount: normalizedAmount,
      toAmount: normalizedToAmount,
      baseCurrency: context.baseCurrency,
      exchangeRates: context.exchangeRates,
    });
    if (!resolved.rate) {
      return {
        error: `No exchange rate found for ${fromAccount.currency_unit.toUpperCase()} → ${context.baseCurrency.toUpperCase()}. Enter a rate manually to freeze for this transaction.`,
      };
    }
    frozenRate = resolved.rate;
  }

  const now = new Date().toISOString();
  const txDate =
    input.existing &&
    toDateInputValue(input.existing.transaction_date) === toDateInputValue(input.transactionDate)
      ? input.existing.transaction_date
      : normalizeTransactionDateToISO(input.transactionDate);
  const note = (input.note ?? '').trim();

  const record: Transaction = input.existing
    ? {
        ...input.existing,
        type: input.type,
        account_id: fromAccount.id,
        to_account_id: toAccount?.id ?? null,
        category_id: resolvedCategoryId,
        amount: normalizedAmount,
        to_amount: normalizedToAmount,
        frozen_exchange_rate: frozenRate,
        implicit_rate: implicitRate,
        transaction_date: txDate,
        note,
        recurring_template_id:
          input.recurringTemplateId !== undefined
            ? input.recurringTemplateId
            : input.existing.recurring_template_id,
        debt_profile_id: input.existing.debt_profile_id ?? null,
        debt_payment_group_id: input.existing.debt_payment_group_id ?? null,
        debt_component: input.existing.debt_component ?? null,
        updated_at: now,
        deleted_at: null,
      }
    : {
        id: input.id ?? crypto.randomUUID(),
        user_id: input.userId,
        type: input.type,
        account_id: fromAccount.id,
        to_account_id: toAccount?.id ?? null,
        category_id: resolvedCategoryId,
        amount: normalizedAmount,
        to_amount: normalizedToAmount,
        frozen_exchange_rate: frozenRate,
        implicit_rate: implicitRate,
        transaction_date: txDate,
        note,
        recurring_template_id: input.recurringTemplateId ?? null,
        debt_profile_id: null,
        debt_payment_group_id: null,
        debt_component: null,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };

  return { record };
}

/**
 * Computes native current balance per account from initial_balance + active transactions.
 * Sign convention (aligned with Phase 2 AccountsPage):
 *  - Asset accounts (cash, bank, savings, investment): income/adj/val/transfer-in +, expense/transfer-out -
 *  - Debt accounts (debt): expense/transfer-out +, income/transfer-in -, adj/val +
 */
export function computeAccountBalances(
  accounts: Account[],
  transactions: Transaction[],
): Map<string, number> {
  const balances = new Map<string, number>();
  const typeById = new Map<string, AccountType>();

  for (const acc of accounts) {
    if (acc.deleted_at !== null) continue;
    const init = Number(acc.initial_balance);
    balances.set(acc.id, Number.isFinite(init) ? init : 0);
    typeById.set(acc.id, acc.type);
  }

  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    const amount = Number(tx.amount);
    if (!Number.isFinite(amount)) continue;

    const fromType = typeById.get(tx.account_id);
    if (fromType !== undefined) {
      const current = balances.get(tx.account_id) ?? 0;
      const isDebt = fromType === 'debt';
      switch (tx.type as TransactionType) {
        case 'income':
          balances.set(tx.account_id, current + (isDebt ? -amount : amount));
          break;
        case 'expense':
          balances.set(tx.account_id, current + (isDebt ? amount : -amount));
          break;
        case 'transfer':
          balances.set(tx.account_id, current + (isDebt ? amount : -amount));
          break;
        case 'adjustment':
        case 'valuation':
          balances.set(tx.account_id, current + amount);
          break;
      }
    }

    if (tx.type === 'transfer' && tx.to_account_id) {
      const toType = typeById.get(tx.to_account_id);
      if (toType !== undefined) {
        const rawIn = tx.to_amount !== null ? Number(tx.to_amount) : amount;
        const amountIn = Number.isFinite(rawIn) ? rawIn : amount;
        const currentTo = balances.get(tx.to_account_id) ?? 0;
        const isToDebt = toType === 'debt';
        balances.set(tx.to_account_id, currentTo + (isToDebt ? -amountIn : amountIn));
      }
    }
  }

  return balances;
}

/**
 * Returns the transaction's immutable value in base currency using its frozen exchange rate.
 */
export function getTransactionBaseAmount(tx: Transaction): number {
  const amount = Number(tx.amount);
  const rate = Number(tx.frozen_exchange_rate);
  if (!Number.isFinite(amount) || !Number.isFinite(rate)) return 0;
  return amount * rate;
}

export function getTransactionYearMonth(tx: Transaction): { year: number; month: number } {
  const datePart = tx.transaction_date.slice(0, 10);
  const [yStr, mStr] = datePart.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (Number.isFinite(year) && Number.isFinite(month) && month >= 1 && month <= 12) {
    return { year, month };
  }
  const d = new Date(tx.transaction_date);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

export function formatCategoryPath(categoryId: string | null, categories: Category[]): string {
  if (!categoryId) return t('common.uncategorized');
  const cat = categories.find((c) => c.id === categoryId);
  if (!cat) return t('common.unknownCategory');
  if (!cat.parent_id) return cat.name;
  const parent = categories.find((c) => c.id === cat.parent_id);
  if (!parent) return cat.name;
  if (parent.name.trim().toLowerCase() === cat.name.trim().toLowerCase()) {
    return cat.name;
  }
  return `${parent.name} → ${cat.name}`;
}

export interface CategorySelectOption {
  id: string;
  name: string;
  parentId: string;
  parentName: string;
  label: string;
  type: CategoryType;
  isSubcategory: boolean;
  isArchived: boolean;
}

export interface CategorySelectGroup {
  parentId: string;
  parentName: string;
  isArchived: boolean;
  options: CategorySelectOption[];
}

/**
 * Groups assignable subcategories under their parent category headers,
 * ordered by parent sort_order then child sort_order. Parent categories
 * are pure groupers and are never returned as selectable options.
 */
export function buildGroupedCategoryOptions(
  categories: Category[],
  type: CategoryType,
  includeArchivedIds: string[] = [],
): CategorySelectGroup[] {
  const includeSet = new Set(includeArchivedIds);
  const notDeleted = categories.filter((c) => c.deleted_at === null && c.type === type);
  const byId = new Map(notDeleted.map((c) => [c.id, c]));
  const sortFn = (a: Category, b: Category) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.name.localeCompare(b.name);
  };

  const archivedSuffix = ` ${t('common.archivedParen')}`;
  const groupsByParent = new Map<string, { parent: Category; children: Category[] }>();

  for (const cat of notDeleted) {
    if (cat.parent_id === null) continue;
    if (cat.is_archived && !includeSet.has(cat.id)) continue;
    const parent = byId.get(cat.parent_id);
    if (!parent) continue;
    if (parent.is_archived && !includeSet.has(cat.id) && !includeSet.has(parent.id)) continue;
    const existing = groupsByParent.get(parent.id);
    if (existing) {
      existing.children.push(cat);
    } else {
      groupsByParent.set(parent.id, { parent, children: [cat] });
    }
  }

  return Array.from(groupsByParent.values())
    .sort((a, b) => sortFn(a.parent, b.parent))
    .map(({ parent, children }) => ({
      parentId: parent.id,
      parentName: parent.is_archived ? `${parent.name}${archivedSuffix}` : parent.name,
      isArchived: parent.is_archived,
      options: children.sort(sortFn).map((child) => {
        const isSameName = parent.name.trim().toLowerCase() === child.name.trim().toLowerCase();
        const childDisplay = child.is_archived ? `${child.name}${archivedSuffix}` : child.name;
        const label = isSameName
          ? childDisplay
          : `${parent.name} → ${childDisplay}`;
        return {
          id: child.id,
          name: child.name,
          parentId: parent.id,
          parentName: parent.name,
          label,
          type: child.type,
          isSubcategory: true,
          isArchived: child.is_archived,
        };
      }),
    }));
}

/**
 * Produces flattened options containing only assignable subcategories,
 * ordered cleanly by parent sort_order then child sort_order.
 */
export function buildCategorySelectOptions(
  categories: Category[],
  type: CategoryType,
  includeArchivedIds: string[] = [],
): CategorySelectOption[] {
  return buildGroupedCategoryOptions(categories, type, includeArchivedIds).flatMap(
    (group) => group.options,
  );
}

export interface AccountSelectOption {
  id: string;
  name: string;
  type: AccountType;
  currencyUnit: string;
  label: string;
  isArchived: boolean;
}

export interface AccountSelectGroup {
  type: AccountType;
  typeLabel: string;
  options: AccountSelectOption[];
}

export interface BuildGroupedAccountOptionsParams {
  includeIds?: string[];
  excludeIds?: string[];
  excludeTypes?: AccountType[];
}

/**
 * Groups accounts by AccountType in the canonical order
 * (cash -> bank -> savings -> investment -> debt), sorted alphabetically
 * within each group and omitting empty groups.
 */
export function buildGroupedAccountOptions(
  accounts: Account[],
  params: BuildGroupedAccountOptionsParams = {},
): AccountSelectGroup[] {
  const includeSet = new Set(params.includeIds ?? []);
  const excludeSet = new Set(params.excludeIds ?? []);
  const excludedTypes = new Set(params.excludeTypes ?? []);
  const archivedSuffix = ` ${t('common.archivedParen')}`;

  const byType = new Map<AccountType, Account[]>();

  for (const acc of accounts) {
    if (acc.deleted_at !== null) continue;
    if (excludeSet.has(acc.id)) continue;
    const isIncluded = includeSet.has(acc.id);
    if (acc.is_archived && !isIncluded) continue;
    if (excludedTypes.has(acc.type) && !isIncluded) continue;

    const bucket = byType.get(acc.type);
    if (bucket) {
      bucket.push(acc);
    } else {
      byType.set(acc.type, [acc]);
    }
  }

  const groups: AccountSelectGroup[] = [];
  for (const acctType of ACCOUNT_TYPES_ORDERED) {
    const list = byType.get(acctType);
    if (!list || list.length === 0) continue;
    list.sort((a, b) => a.name.localeCompare(b.name));
    groups.push({
      type: acctType,
      typeLabel: getAccountTypeLabel(acctType),
      options: list.map((acc) => {
        const unit = acc.currency_unit.toUpperCase();
        const baseLabel = `${acc.name} (${unit})`;
        return {
          id: acc.id,
          name: acc.name,
          type: acc.type,
          currencyUnit: unit,
          label: acc.is_archived ? `${baseLabel}${archivedSuffix}` : baseLabel,
          isArchived: acc.is_archived,
        };
      }),
    });
  }

  return groups;
}

export interface CategoryMonthRemaining {
  planned: number;
  actual: number;
  remaining: number;
  hasPlan: boolean;
}

/**
 * Computes a category's monthly budget execution in base currency
 * using immutable frozen_exchange_rate values (ignoring adjustments and valuations).
 */
export function computeCategoryMonthRemaining(params: {
  categoryId: string;
  year: number;
  month: number;
  annualPlans: AnnualPlan[];
  transactions: Transaction[];
  flowDirection?: 'default' | 'inflow' | 'outflow';
  accounts?: Account[];
}): CategoryMonthRemaining {
  const {
    categoryId,
    year,
    month,
    annualPlans,
    transactions,
    flowDirection = 'default',
    accounts,
  } = params;
  const wantInflow = flowDirection === 'inflow';
  const accountById = accounts
    ? new Map(accounts.filter((a) => a.deleted_at === null).map((a) => [a.id, a]))
    : null;

  let planned = 0;
  for (const plan of annualPlans) {
    if (plan.deleted_at !== null) continue;
    if (plan.category_id !== categoryId || plan.year !== year || plan.month !== month) continue;
    const planIsInflow = plan.flow_direction === 'inflow';
    if (planIsInflow !== wantInflow) continue;
    const val = Number(plan.planned_amount);
    if (Number.isFinite(val)) planned += val;
  }

  let actual = 0;
  for (const tx of transactions) {
    if (tx.deleted_at !== null) continue;
    if (tx.type === 'adjustment' || tx.type === 'valuation') continue;
    if (tx.category_id !== categoryId) continue;
    if (tx.type === 'transfer' && accountById) {
      const fromAcc = accountById.get(tx.account_id);
      const toAcc = tx.to_account_id ? accountById.get(tx.to_account_id) : null;
      const ctx = getTransferCategoryContext(fromAcc, toAcc);
      if (ctx) {
        const txIsInflow = ctx.direction === 'inflow';
        if (txIsInflow !== wantInflow) continue;
      }
    }
    const ym = getTransactionYearMonth(tx);
    if (ym.year !== year || ym.month !== month) continue;
    const baseVal = getTransactionBaseAmount(tx);
    if (Number.isFinite(baseVal)) actual += baseVal;
  }

  return {
    planned,
    actual,
    remaining: planned - actual,
    hasPlan: planned > 0,
  };
}

export type TransactionGroupBy = 'day' | 'week' | 'category' | 'account' | 'none';

export interface TransactionGroup {
  key: string;
  label: string;
  sublabel?: string;
  items: Transaction[];
  income: number;
  expenses: number;
  transfers: number;
  goalTransfers: number;
  net: number;
}

const DEBT_COMPONENT_RANK: Record<string, number> = {
  principal: 4,
  interest: 3,
  insurance: 2,
  disbursement: 1,
};

function parseTimestampMs(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Sorts transactions newest-first:
 * 1. Calendar day (`YYYY-MM-DD`) descending, keeping backfilled dates on their accounting day
 * 2. Creation timestamp (`created_at`) descending down to milliseconds (fixes T12:00:00Z ties
 *    and ensures reconciliation adjustments using `now` don't jump ahead of newer manual entries)
 * 3. Parsed `transaction_date` timestamp descending
 * 4. `updated_at` timestamp descending
 * 5. Logical debt component order when sharing the same timestamp
 * 6. Deterministic `id` descending tie-breaker
 */
export function compareTransactionsByRecency(a: Transaction, b: Transaction): number {
  const aDay = toDateInputValue(a.transaction_date);
  const bDay = toDateInputValue(b.transaction_date);
  if (aDay !== bDay) {
    return bDay.localeCompare(aDay);
  }

  const createdDiff = parseTimestampMs(b.created_at) - parseTimestampMs(a.created_at);
  if (createdDiff !== 0) {
    return createdDiff;
  }

  const txDateDiff = parseTimestampMs(b.transaction_date) - parseTimestampMs(a.transaction_date);
  if (txDateDiff !== 0) {
    return txDateDiff;
  }

  const updatedDiff = parseTimestampMs(b.updated_at) - parseTimestampMs(a.updated_at);
  if (updatedDiff !== 0) {
    return updatedDiff;
  }

  if (
    a.debt_payment_group_id &&
    a.debt_payment_group_id === b.debt_payment_group_id &&
    a.debt_component !== b.debt_component
  ) {
    const aRank = DEBT_COMPONENT_RANK[a.debt_component ?? ''] ?? 0;
    const bRank = DEBT_COMPONENT_RANK[b.debt_component ?? ''] ?? 0;
    if (aRank !== bRank) {
      return bRank - aRank;
    }
  }

  return b.id.localeCompare(a.id);
}

function getTimeFormatterHms(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(getIntlLocale(), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function getFullDateTimeFormatter(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(getIntlLocale(), {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
}

function getDayLabelFormatter(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(getIntlLocale(), {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function getShortMonthDayFormatter(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(getIntlLocale(), {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function parseCalendarDateUTC(dateKey: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return new Date(Date.UTC(year, month - 1, day));
}

function formatDateKeyUTC(d: Date): string {
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function shiftDateKeyUTC(dateKey: string, deltaDays: number): string {
  const d = parseCalendarDateUTC(dateKey);
  if (!d) return dateKey;
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return formatDateKeyUTC(d);
}

/**
 * Formats a transaction's recorded time (`HH:mm:ss` local time) from `created_at`
 * so sub-minute ordering is visible directly in the ledger.
 */
export function formatTransactionTime(tx: Transaction): string | null {
  const ms = parseTimestampMs(tx.created_at);
  if (ms === 0) return null;
  return getTimeFormatterHms().format(new Date(ms));
}

export function formatTransactionLoggedTooltip(tx: Transaction): string | undefined {
  const ms = parseTimestampMs(tx.created_at);
  if (ms === 0) return undefined;
  return t('common.loggedAt', { datetime: getFullDateTimeFormatter().format(new Date(ms)) });
}

function formatDayGroupLabel(
  dateKey: string,
  todayDate: string,
): { label: string; sublabel: string } {
  const d = parseCalendarDateUTC(dateKey);
  const formatted = d ? getDayLabelFormatter().format(d) : dateKey;
  const yesterdayDate = shiftDateKeyUTC(todayDate, -1);

  if (dateKey === todayDate) {
    return { label: `${t('common.today')} · ${formatted}`, sublabel: dateKey };
  }
  if (dateKey === yesterdayDate) {
    return { label: `${t('common.yesterday')} · ${formatted}`, sublabel: dateKey };
  }
  return { label: formatted, sublabel: dateKey };
}

/**
 * Computes ISO Monday–Sunday week boundaries for a `YYYY-MM-DD` calendar date using UTC math.
 * Optionally clips start/end to the calendar month of `dateKey` so month views stay tidy.
 */
export function getTransactionWeekRange(
  dateKey: string,
  clipToMonth = false,
): { key: string; start: string; end: string } {
  const d = parseCalendarDateUTC(dateKey);
  if (!d) return { key: dateKey, start: dateKey, end: dateKey };

  const dayOfWeek = d.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;

  const monday = new Date(d.getTime());
  monday.setUTCDate(d.getUTCDate() + diffToMonday);
  const sunday = new Date(monday.getTime());
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const key = formatDateKeyUTC(monday);
  let startDate = monday;
  let endDate = sunday;

  if (clipToMonth) {
    const monthStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    const monthEnd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    if (startDate < monthStart) startDate = monthStart;
    if (endDate > monthEnd) endDate = monthEnd;
  }

  return {
    key,
    start: formatDateKeyUTC(startDate),
    end: formatDateKeyUTC(endDate),
  };
}

function getRootCategoryBucket(
  tx: Transaction,
  categoryById: Map<string, Category>,
): { key: string; label: string; sublabel?: string } {
  if (tx.type === 'adjustment') {
    return { key: 'type:adjustment', label: t('transactions.bucketAdjustments'), sublabel: 'adjustment' };
  }
  if (tx.type === 'valuation') {
    return { key: 'type:valuation', label: t('transactions.bucketValuations'), sublabel: 'valuation' };
  }
  if (tx.type === 'transfer' && !tx.category_id) {
    return { key: 'type:neutral-transfer', label: t('transactions.bucketNeutralTransfers'), sublabel: 'transfer' };
  }
  if (!tx.category_id) {
    return { key: 'cat:uncategorized', label: t('common.uncategorized'), sublabel: tx.type };
  }
  const cat = categoryById.get(tx.category_id);
  if (!cat) {
    return { key: 'cat:unknown', label: t('common.unknownCategory'), sublabel: tx.type };
  }
  const root = cat.parent_id ? (categoryById.get(cat.parent_id) ?? cat) : cat;
  return { key: `cat:${root.id}`, label: root.name, sublabel: root.type };
}

function summarizeGroupItems(items: Transaction[]) {
  let income = 0;
  let expenses = 0;
  let transfers = 0;
  let goalTransfers = 0;

  for (const tx of items) {
    const baseVal = getTransactionBaseAmount(tx);
    if (tx.type === 'income') income += baseVal;
    else if (tx.type === 'expense') expenses += baseVal;
    else if (tx.type === 'transfer') {
      transfers += baseVal;
      if (tx.category_id !== null) goalTransfers += baseVal;
    }
  }

  return { income, expenses, transfers, goalTransfers, net: income - expenses };
}

export interface GroupTransactionsContext {
  accounts: Account[];
  categories: Category[];
  todayDate?: string;
}

/**
 * Groups transactions into ordered buckets with base-currency subtotals.
 * Items inside every group are always sorted by `compareTransactionsByRecency`.
 */
export function groupTransactions(
  transactions: Transaction[],
  groupBy: TransactionGroupBy,
  context: GroupTransactionsContext,
): TransactionGroup[] {
  const sorted = [...transactions].sort(compareTransactionsByRecency);
  if (sorted.length === 0) return [];

  if (groupBy === 'none') {
    const totals = summarizeGroupItems(sorted);
    return [{ key: 'all', label: t('transactions.groupAllLabel'), items: sorted, ...totals }];
  }

  const todayDate = context.todayDate ?? getTodayDateInputValue();
  const accountById = new Map(context.accounts.map((a) => [a.id, a]));
  const categoryById = new Map(context.categories.map((c) => [c.id, c]));
  const shortMonthDayFmt = getShortMonthDayFormatter();

  const buckets = new Map<string, { label: string; sublabel?: string; items: Transaction[] }>();

  for (const tx of sorted) {
    let key: string;
    let label: string;
    let sublabel: string | undefined;

    if (groupBy === 'day') {
      const dateKey = toDateInputValue(tx.transaction_date);
      const formatted = formatDayGroupLabel(dateKey, todayDate);
      key = dateKey;
      label = formatted.label;
      sublabel = formatted.sublabel;
    } else if (groupBy === 'week') {
      const dateKey = toDateInputValue(tx.transaction_date);
      const range = getTransactionWeekRange(dateKey, true);
      const startObj = parseCalendarDateUTC(range.start);
      const endObj = parseCalendarDateUTC(range.end);
      const startLabel = startObj ? shortMonthDayFmt.format(startObj) : range.start;
      const endLabel = endObj ? shortMonthDayFmt.format(endObj) : range.end;
      key = range.key;
      label = startLabel === endLabel ? startLabel : `${startLabel} – ${endLabel}`;
      sublabel =
        range.start === range.end
          ? range.start
          : `${range.start} ${t('common.to')} ${range.end}`;
    } else if (groupBy === 'category') {
      const bucket = getRootCategoryBucket(tx, categoryById);
      key = bucket.key;
      label = bucket.label;
      sublabel = bucket.sublabel;
    } else {
      const acc = accountById.get(tx.account_id);
      key = `acc:${tx.account_id}`;
      label = acc?.name ?? t('common.deletedAccount');
      sublabel = acc?.currency_unit.toUpperCase();
    }

    const existing = buckets.get(key);
    if (existing) {
      existing.items.push(tx);
    } else {
      buckets.set(key, { label, sublabel, items: [tx] });
    }
  }

  const groups: TransactionGroup[] = Array.from(buckets.entries()).map(([key, bucket]) => ({
    key,
    label: bucket.label,
    sublabel: bucket.sublabel,
    items: bucket.items,
    ...summarizeGroupItems(bucket.items),
  }));

  if (groupBy === 'day' || groupBy === 'week') {
    groups.sort((a, b) => b.key.localeCompare(a.key));
  } else if (groupBy === 'category') {
    groups.sort((a, b) => {
      const aMag = a.income + a.expenses + a.transfers;
      const bMag = b.income + b.expenses + b.transfers;
      if (aMag !== bMag) return bMag - aMag;
      return a.label.localeCompare(b.label);
    });
  } else if (groupBy === 'account') {
    groups.sort((a, b) => {
      if (a.items.length !== b.items.length) return b.items.length - a.items.length;
      return a.label.localeCompare(b.label);
    });
  }

  return groups;
}

