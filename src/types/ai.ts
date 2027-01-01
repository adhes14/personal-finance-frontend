import type { AccountType, CategoryType } from './domain';

export type AiWarningCode =
  | 'missing_amount'
  | 'missing_account'
  | 'missing_to_account'
  | 'missing_to_amount'
  | 'missing_category'
  | 'same_account_transfer'
  | 'ambiguous_input';

export interface AiAccountContext {
  id: string;
  name: string;
  type: AccountType;
  currency_unit: string;
}

export interface AiCategoryContext {
  id: string;
  name: string;
  parent_name?: string;
  type: CategoryType;
}

export interface ParseAudioMetadata {
  today: string;
  locale: string;
  base_currency: string;
  accounts: AiAccountContext[];
  categories: AiCategoryContext[];
}

export interface ParsedTransactionDraft {
  type: 'expense' | 'income' | 'transfer';
  amount?: string;
  to_amount?: string;
  account_id?: string;
  to_account_id?: string;
  category_id?: string;
  transaction_date?: string;
  note: string;
  warnings?: AiWarningCode[];
}

export interface ParseAudioResponse {
  transactions: ParsedTransactionDraft[];
  remaining_today: number;
}
