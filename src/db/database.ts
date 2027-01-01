import Dexie, { type Table } from 'dexie';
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
} from '../types/domain';
import type { OutboxEntry, SyncMetaEntry } from '../types/sync';

export class FinanceDatabase extends Dexie {
  accounts!: Table<Account, string>;
  exchangeRates!: Table<ExchangeRate, string>;
  categories!: Table<Category, string>;
  annualPlans!: Table<AnnualPlan, string>;
  transactions!: Table<Transaction, string>;
  debtProfiles!: Table<DebtProfile, string>;
  recurringTemplates!: Table<RecurringTemplate, string>;
  reconciliationCheckpoints!: Table<ReconciliationCheckpoint, string>;
  monthlyClosings!: Table<MonthlyClosing, string>;
  syncOutbox!: Table<OutboxEntry, number>;
  syncMeta!: Table<SyncMetaEntry, string>;

  constructor(name = 'PersonalFinanceDB') {
    super(name);
    this.version(1).stores({
      accounts: 'id, user_id, type, updated_at, deleted_at',
      exchangeRates: 'id, user_id, from_unit, to_unit, updated_at, deleted_at',
      categories: 'id, user_id, parent_id, type, updated_at, deleted_at',
      annualPlans: 'id, user_id, category_id, [year+month], updated_at, deleted_at',
      transactions: 'id, user_id, type, account_id, category_id, transaction_date, updated_at, deleted_at',
      recurringTemplates: 'id, user_id, account_id, is_active, updated_at, deleted_at',
      reconciliationCheckpoints: 'id, user_id, account_id, reconciled_at, updated_at, deleted_at',
      syncOutbox: '++seq, table, recordId, queuedAt',
      syncMeta: 'key',
    });
    this.version(2).stores({
      accounts: 'id, user_id, type, updated_at, deleted_at',
      exchangeRates: 'id, user_id, from_unit, to_unit, updated_at, deleted_at',
      categories: 'id, user_id, parent_id, type, updated_at, deleted_at',
      annualPlans: 'id, user_id, category_id, [year+month], updated_at, deleted_at',
      transactions:
        'id, user_id, type, account_id, category_id, debt_profile_id, debt_payment_group_id, transaction_date, updated_at, deleted_at',
      debtProfiles: 'id, user_id, account_id, status, updated_at, deleted_at',
      recurringTemplates: 'id, user_id, account_id, is_active, updated_at, deleted_at',
      reconciliationCheckpoints: 'id, user_id, account_id, reconciled_at, updated_at, deleted_at',
      syncOutbox: '++seq, table, recordId, queuedAt',
      syncMeta: 'key',
    });
    this.version(3).stores({
      accounts: 'id, user_id, type, updated_at, deleted_at',
      exchangeRates: 'id, user_id, from_unit, to_unit, updated_at, deleted_at',
      categories: 'id, user_id, parent_id, type, system_key, updated_at, deleted_at',
      annualPlans: 'id, user_id, category_id, [year+month], updated_at, deleted_at',
      transactions:
        'id, user_id, type, account_id, category_id, debt_profile_id, debt_payment_group_id, transaction_date, updated_at, deleted_at',
      debtProfiles: 'id, user_id, account_id, status, updated_at, deleted_at',
      recurringTemplates: 'id, user_id, account_id, is_active, updated_at, deleted_at',
      reconciliationCheckpoints: 'id, user_id, account_id, reconciled_at, updated_at, deleted_at',
      syncOutbox: '++seq, table, recordId, queuedAt',
      syncMeta: 'key',
    });
    this.version(4).stores({
      accounts: 'id, user_id, type, updated_at, deleted_at',
      exchangeRates: 'id, user_id, from_unit, to_unit, updated_at, deleted_at',
      categories: 'id, user_id, parent_id, type, system_key, updated_at, deleted_at',
      annualPlans: 'id, user_id, category_id, [year+month], updated_at, deleted_at',
      transactions:
        'id, user_id, type, account_id, category_id, debt_profile_id, debt_payment_group_id, transaction_date, updated_at, deleted_at',
      debtProfiles: 'id, user_id, account_id, status, updated_at, deleted_at',
      recurringTemplates: 'id, user_id, account_id, is_active, updated_at, deleted_at',
      reconciliationCheckpoints: 'id, user_id, account_id, reconciled_at, updated_at, deleted_at',
      monthlyClosings: 'id, user_id, [year+month], updated_at, deleted_at',
      syncOutbox: '++seq, table, recordId, queuedAt',
      syncMeta: 'key',
    });
    this.version(5).stores({
      accounts: 'id, user_id, type, updated_at, deleted_at',
      exchangeRates: 'id, user_id, from_unit, to_unit, updated_at, deleted_at',
      categories: 'id, user_id, parent_id, type, system_key, updated_at, deleted_at',
      annualPlans: 'id, user_id, category_id, flow_direction, [year+month], updated_at, deleted_at',
      transactions:
        'id, user_id, type, account_id, category_id, debt_profile_id, debt_payment_group_id, transaction_date, updated_at, deleted_at',
      debtProfiles: 'id, user_id, account_id, status, updated_at, deleted_at',
      recurringTemplates: 'id, user_id, account_id, is_active, updated_at, deleted_at',
      reconciliationCheckpoints: 'id, user_id, account_id, reconciled_at, updated_at, deleted_at',
      monthlyClosings: 'id, user_id, [year+month], updated_at, deleted_at',
      syncOutbox: '++seq, table, recordId, queuedAt',
      syncMeta: 'key',
    });
  }
}

export const db = new FinanceDatabase();
