export type AccountType = 'cash' | 'bank' | 'savings' | 'investment' | 'debt';
export type CategoryType = 'income' | 'expense' | 'savings' | 'investment' | 'debt';
export type TransactionType = 'income' | 'expense' | 'transfer' | 'adjustment' | 'valuation';
export type RecurringType = 'income' | 'expense' | 'transfer';

export interface UserProfile {
  id: string;
  email: string;
  base_currency: string;
  created_at: string;
  updated_at: string;
}

export interface SyncableRecord {
  id: string;
  user_id: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  server_updated_at?: string;
}

export interface Account extends SyncableRecord {
  name: string;
  type: AccountType;
  currency_unit: string;
  precision: number;
  initial_balance: string;
  is_archived: boolean;
}

export interface ExchangeRate extends SyncableRecord {
  from_unit: string;
  to_unit: string;
  rate: string;
  effective_date: string;
}

export interface Category extends SyncableRecord {
  parent_id: string | null;
  name: string;
  type: CategoryType;
  sort_order: number;
  is_archived: boolean;
}

export interface AnnualPlan extends SyncableRecord {
  category_id: string;
  year: number;
  month: number;
  planned_amount: string;
  is_override: boolean;
}

export interface Transaction extends SyncableRecord {
  type: TransactionType;
  account_id: string;
  to_account_id: string | null;
  category_id: string | null;
  amount: string;
  to_amount: string | null;
  frozen_exchange_rate: string;
  implicit_rate: string | null;
  transaction_date: string;
  note: string;
  recurring_template_id: string | null;
}

export interface RecurringTemplate extends SyncableRecord {
  name: string;
  type: RecurringType;
  account_id: string;
  to_account_id: string | null;
  category_id: string | null;
  default_amount: string;
  day_of_month: number;
  note: string;
  is_active: boolean;
}

export interface ReconciliationCheckpoint extends SyncableRecord {
  account_id: string;
  reconciled_at: string;
  system_balance: string;
  actual_balance: string;
  difference: string;
  adjustment_transaction_id: string | null;
  note: string;
}

export interface AuthResponse {
  access_token: string;
  refresh_token?: string;
  user: UserProfile;
}
