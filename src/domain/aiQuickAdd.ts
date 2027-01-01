import type { Account, Category } from '../types/domain';
import type { ParseAudioMetadata, ParsedTransactionDraft } from '../types/ai';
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
 * Builds the minimal privacy-safe metadata sent alongside audio to the AI parser endpoint.
 * Never includes balances, exchange rates, or transaction history.
 */
export function buildAiAudioMetadata(params: {
  today: string;
  locale: string;
  baseCurrency: string;
  accounts: Account[];
  categories: Category[];
}): ParseAudioMetadata {
  const activeAccounts = params.accounts.filter((a) => !a.is_archived && a.deleted_at === null);
  const activeCategories = params.categories.filter((c) => !c.is_archived && c.deleted_at === null);
  const categoryById = new Map(activeCategories.map((c) => [c.id, c]));

  return {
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
 * Converts a parsed AI transaction draft into initial form state while preserving
 * sensible defaults (today's date, last-used account) for any omitted fields.
 */
export function buildDraftFormState(
  defaults: Pick<QuickAddFormState, 'accountId' | 'toAccountId' | 'transactionDate'>,
  draft: ParsedTransactionDraft,
  accounts: Account[],
): QuickAddFormState {
  const activeAccounts = accounts.filter((a) => !a.is_archived && a.deleted_at === null);
  const accountById = new Map(activeAccounts.map((a) => [a.id, a]));

  const nextType = draft.type;
  const nextAccountId =
    draft.account_id && accountById.has(draft.account_id) ? draft.account_id : defaults.accountId;

  let nextToAccountId = '';
  if (nextType === 'transfer') {
    if (
      draft.to_account_id &&
      accountById.has(draft.to_account_id) &&
      draft.to_account_id !== nextAccountId
    ) {
      nextToAccountId = draft.to_account_id;
    } else if (defaults.toAccountId && defaults.toAccountId !== nextAccountId && accountById.has(defaults.toAccountId)) {
      nextToAccountId = defaults.toAccountId;
    } else {
      const fallback = activeAccounts.find((a) => a.id !== nextAccountId);
      nextToAccountId = fallback?.id ?? '';
    }
  }

  const fromAcc = accountById.get(nextAccountId);
  const toAcc = accountById.get(nextToAccountId);

  const nextAmount = draft.amount
    ? formatDecimalForInput(draft.amount, fromAcc?.precision)
    : '';

  const nextToAmount =
    nextType === 'transfer' && draft.to_amount
      ? formatDecimalForInput(draft.to_amount, toAcc?.precision)
      : '';

  const nextCategoryId = draft.category_id ?? '';
  const nextDate = draft.transaction_date ?? defaults.transactionDate;
  const nextNote = draft.note.trim();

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
