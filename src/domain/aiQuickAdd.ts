import type { Account, Category } from '../types/domain';
import type { ParseTransactionRequest, ParseTransactionResponse } from '../types/ai';
import { formatDecimalForInput } from './decimal';

export interface QuickAddFormState {
  type: 'expense' | 'income' | 'transfer';
  accountId: string;
  toAccountId: string;
  categoryId: string;
  amount: string;
  toAmount: string;
  transactionDate: string;
  note: string;
}

/**
 * Builds the minimal privacy-safe payload sent to the AI parser endpoint.
 * Never includes balances, exchange rates, or transaction history.
 */
export function buildAiParsePayload(params: {
  text: string;
  today: string;
  locale: string;
  baseCurrency: string;
  accounts: Account[];
  categories: Category[];
}): ParseTransactionRequest {
  const activeAccounts = params.accounts.filter((a) => !a.is_archived && a.deleted_at === null);
  const activeCategories = params.categories.filter((c) => !c.is_archived && c.deleted_at === null);
  const categoryById = new Map(activeCategories.map((c) => [c.id, c]));

  return {
    text: params.text.trim(),
    today: params.today,
    locale: params.locale,
    base_currency: params.baseCurrency,
    accounts: activeAccounts.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      currency_unit: a.currency_unit,
    })),
    categories: activeCategories
      .filter((c) => c.parent_id !== null)
      .map((c) => {
        const parent = c.parent_id ? categoryById.get(c.parent_id) : undefined;
        return {
          id: c.id,
          name: c.name,
          ...(parent ? { parent_name: parent.name } : {}),
          type: c.type,
        };
      }),
  };
}

/**
 * Merges a parsed AI response into the current Quick-Add form state while preserving
 * existing defaults (today's date, last-used account) for any field the user omitted.
 */
export function mergeAiResultIntoForm(
  current: QuickAddFormState,
  parsed: ParseTransactionResponse,
  accounts: Account[],
): QuickAddFormState {
  const accountById = new Map(
    accounts.filter((a) => !a.is_archived && a.deleted_at === null).map((a) => [a.id, a]),
  );

  const nextType = parsed.type;
  const nextAccountId =
    parsed.account_id && accountById.has(parsed.account_id) ? parsed.account_id : current.accountId;

  let nextToAccountId = current.toAccountId;
  if (nextType === 'transfer') {
    if (
      parsed.to_account_id &&
      accountById.has(parsed.to_account_id) &&
      parsed.to_account_id !== nextAccountId
    ) {
      nextToAccountId = parsed.to_account_id;
    } else if (!nextToAccountId || nextToAccountId === nextAccountId) {
      const fallback = Array.from(accountById.values()).find((a) => a.id !== nextAccountId);
      nextToAccountId = fallback?.id ?? '';
    }
  }

  const fromAcc = accountById.get(nextAccountId);
  const toAcc = accountById.get(nextToAccountId);

  const nextAmount = parsed.amount
    ? formatDecimalForInput(parsed.amount, fromAcc?.precision)
    : current.amount;

  const nextToAmount =
    nextType === 'transfer' && parsed.to_amount
      ? formatDecimalForInput(parsed.to_amount, toAcc?.precision)
      : nextType === 'transfer'
        ? current.toAmount
        : '';

  const nextCategoryId = parsed.category_id ?? '';
  const nextDate = parsed.transaction_date ?? current.transactionDate;
  const nextNote = parsed.note.trim() ? parsed.note.trim() : current.note;

  return {
    type: nextType,
    accountId: nextAccountId,
    toAccountId: nextToAccountId,
    categoryId: nextCategoryId,
    amount: nextAmount,
    toAmount: nextToAmount,
    transactionDate: nextDate,
    note: nextNote,
  };
}
