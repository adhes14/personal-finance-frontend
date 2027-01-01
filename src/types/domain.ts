export type AccountType = 'cash' | 'bank' | 'savings' | 'investment' | 'debt';
export type CategoryType = 'income' | 'expense' | 'savings' | 'investment' | 'debt';
export type TransactionType = 'income' | 'expense' | 'transfer' | 'adjustment' | 'valuation';
export type RecurringType = 'income' | 'expense' | 'transfer';
export type DebtStatus = 'planned' | 'active' | 'settled';
export type DebtScheduleType =
  | 'bullet'
  | 'equal_installments'
  | 'french'
  | 'german'
  | 'interest_only';
export type DebtInsuranceMode = 'none' | 'fixed_monthly' | 'percent_of_balance';
export type DebtPrepaymentMode = 'reduce_installment' | 'reduce_term';
export type DebtTransactionComponent = 'disbursement' | 'principal' | 'interest' | 'insurance';

export type UserRole = 'user' | 'admin';

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  base_currency: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  ai_enabled?: boolean;
  last_login_at: string | null;
  last_seen_at: string | null;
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
  system_key?: string | null;
}

export type PlanFlowDirection = 'default' | 'inflow' | 'outflow';

export interface AnnualPlan extends SyncableRecord {
  category_id: string;
  year: number;
  month: number;
  planned_amount: string;
  is_override: boolean;
  flow_direction?: PlanFlowDirection;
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
  debt_profile_id?: string | null;
  debt_payment_group_id?: string | null;
  debt_component?: DebtTransactionComponent | null;
}

export interface DebtProfile extends SyncableRecord {
  account_id: string;
  name: string;
  status: DebtStatus;
  principal_amount: string;
  annual_interest_rate: string;
  term_months: number;
  schedule_type: DebtScheduleType;
  insurance_mode: DebtInsuranceMode;
  insurance_value: string;
  prepayment_mode: DebtPrepaymentMode;
  disbursement_date: string;
  first_payment_date: string;
  disbursement_account_id: string | null;
  principal_category_id: string;
  interest_category_id: string | null;
  insurance_category_id: string | null;
  link_goal_on_payment: boolean;
  auto_sync_plan: boolean;
  settled_at: string | null;
  note: string;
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

export interface AIStatus {
  configured: boolean;
  reason?: '' | 'server_not_configured' | 'daily_limit_reached' | string;
  remaining_today?: number;
  daily_limit?: number;
}

export type MonthlyCloseItemStatus = 'underspent' | 'overspent' | 'exact' | 'pending';
export type MonthlyCloseSurplusAction = 'savings' | 'rollover' | 'split';
export type MonthlyCloseRolloverAction = 'rollover' | 'discard';

export interface MonthlyCloseLineItem {
  category_id: string;
  category_name: string;
  parent_name: string | null;
  category_type?: CategoryType;
  flow_direction?: PlanFlowDirection;
  planned_amount: string;
  actual_amount: string;
  variance: string; // planned - actual (>0 pending/underspent)
  status: MonthlyCloseItemStatus;
  action: MonthlyCloseSurplusAction | MonthlyCloseRolloverAction | 'from_savings' | 'none';
  to_savings_amount: string;
  to_rollover_amount: string;
  from_savings_amount: string;
  /** Rollback metadata for reverting next-month annual_plan edits on reopen. */
  next_year?: number;
  next_month?: number;
  next_plan_id?: string | null;
  next_plan_previous_amount?: string | null;
  next_plan_previous_is_override?: boolean | null;
  next_plan_was_created?: boolean;
}

export interface MonthlyClosing extends SyncableRecord {
  year: number;
  month: number;
  base_currency: string;
  schema_version?: number; // 3 = real cashflow close, 2 = legacy budget-variance
  opening_savings?: string;
  income_actual?: string;
  expense_actual?: string;
  debt_inflow_actual?: string;
  debt_outflow_actual?: string;
  investment_inflow_actual?: string;
  investment_outflow_actual?: string;
  adjustments_actual?: string;
  closing_savings?: string;
  reconciled_at_close?: boolean;
  total_saved_from_budget: string;
  total_rolled_over: string;
  total_drawn_from_savings: string;
  net_result: string;
  items_json: MonthlyCloseLineItem[];
  savings_transaction_id: string | null;
  note: string;
  closed_at: string;
}

export interface AuthResponse {
  access_token: string;
  refresh_token?: string;
  user: UserProfile;
  ai_configured?: boolean;
  ai_status?: AIStatus;
}
