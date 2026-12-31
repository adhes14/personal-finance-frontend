import type {
  Account,
  AnnualPlan,
  Category,
  DebtProfile,
  ExchangeRate,
  MonthlyClosing,
  ReconciliationCheckpoint,
  RecurringTemplate,
  Transaction,
} from './domain';

export type DomainTableName =
  | 'accounts'
  | 'exchangeRates'
  | 'categories'
  | 'annualPlans'
  | 'transactions'
  | 'debtProfiles'
  | 'recurringTemplates'
  | 'reconciliationCheckpoints'
  | 'monthlyClosings';

export interface SyncPayload {
  accounts: Account[];
  exchange_rates: ExchangeRate[];
  categories: Category[];
  annual_plans: AnnualPlan[];
  transactions: Transaction[];
  debt_profiles: DebtProfile[];
  recurring_templates: RecurringTemplate[];
  reconciliation_checkpoints: ReconciliationCheckpoint[];
  monthly_closings: MonthlyClosing[];
}

export interface SyncRequest {
  last_synced_at: string | null;
  push: SyncPayload;
}

export interface SyncStats {
  pushed_accepted: number;
  pushed_ignored: number;
  pulled_total: number;
}

export interface SyncResponse {
  server_time: string;
  pull: SyncPayload;
  stats: SyncStats;
}

export interface OutboxEntry {
  seq?: number;
  table: DomainTableName;
  recordId: string;
  queuedAt: string;
}

export interface SyncMetaEntry {
  key: string;
  value: string;
}

export type SyncStatus = 'synced' | 'pending' | 'syncing' | 'offline' | 'error';

export interface SyncState {
  status: SyncStatus;
  pendingCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  isOnline: boolean;
}

export const EMPTY_SYNC_PAYLOAD = (): SyncPayload => ({
  accounts: [],
  exchange_rates: [],
  categories: [],
  annual_plans: [],
  transactions: [],
  debt_profiles: [],
  recurring_templates: [],
  reconciliation_checkpoints: [],
  monthly_closings: [],
});
