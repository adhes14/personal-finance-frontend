import type {
  Account,
  AccountType,
  Category,
  CategoryType,
  ExchangeRate,
  Transaction,
  TransactionType,
} from '../types/domain';
import { normalizeDecimalString, resolveExchangeRate, validateDecimalInput } from './decimal';

export const GOAL_ACCOUNT_TO_CATEGORY_TYPE: Partial<Record<AccountType, CategoryType>> = {
  savings: 'savings',
  investment: 'investment',
  debt: 'debt',
};

export function isGoalTransferDestination(account: Account | undefined | null): boolean {
  if (!account) return false;
  return account.type === 'savings' || account.type === 'investment' || account.type === 'debt';
}

export function getGoalCategoryTypeForAccount(
  account: Account | undefined | null,
): CategoryType | null {
  if (!account) return null;
  return GOAL_ACCOUNT_TO_CATEGORY_TYPE[account.type] ?? null;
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
  source: 'identity' | 'transfer_derived' | 'manual' | 'inverse' | 'missing';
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
    return {
      rate: normalizeDecimalString(String(resolved.rate), 8),
      source: resolved.source === 'inverse' ? 'inverse' : 'manual',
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

    // Only allow optional Goal Category link when destination is Savings, Investment, or Debt.
    const goalCategoryType = getGoalCategoryTypeForAccount(toAccount);
    if (goalCategoryType && input.categoryId) {
      const cat = context.categories.find(
        (c) => c.id === input.categoryId && c.deleted_at === null,
      );
      if (!cat) {
        return { error: 'Selected goal category does not exist.' };
      }
      if (cat.type !== goalCategoryType) {
        return {
          error: `Goal category for ${toAccount.type} transfers must be of type "${goalCategoryType}".`,
        };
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
  const txDate = normalizeTransactionDateToISO(input.transactionDate);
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
  if (!categoryId) return 'Uncategorized';
  const cat = categories.find((c) => c.id === categoryId);
  if (!cat) return 'Unknown category';
  if (!cat.parent_id) return cat.name;
  const parent = categories.find((c) => c.id === cat.parent_id);
  return parent ? `${parent.name} → ${cat.name}` : cat.name;
}

export interface CategorySelectOption {
  id: string;
  label: string;
  type: CategoryType;
  isSubcategory: boolean;
}

/**
 * Produces flattened 2-level options ordered cleanly by parent sort_order then child sort_order.
 */
export function buildCategorySelectOptions(
  categories: Category[],
  type: CategoryType,
  includeArchivedIds: string[] = [],
): CategorySelectOption[] {
  const includeSet = new Set(includeArchivedIds);
  const filtered = categories.filter(
    (c) => c.deleted_at === null && c.type === type && (!c.is_archived || includeSet.has(c.id)),
  );
  const sortFn = (a: Category, b: Category) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.name.localeCompare(b.name);
  };

  const parentIds = new Set(filtered.filter((c) => c.parent_id === null).map((c) => c.id));
  const roots = filtered
    .filter((c) => c.parent_id === null || !parentIds.has(c.parent_id))
    .sort(sortFn);

  const options: CategorySelectOption[] = [];
  for (const root of roots) {
    options.push({
      id: root.id,
      label: root.is_archived ? `${root.name} (archived)` : root.name,
      type: root.type,
      isSubcategory: false,
    });
    const children = filtered.filter((c) => c.parent_id === root.id).sort(sortFn);
    for (const child of children) {
      options.push({
        id: child.id,
        label: `${root.name} → ${child.name}${child.is_archived ? ' (archived)' : ''}`,
        type: child.type,
        isSubcategory: true,
      });
    }
  }
  return options;
}
