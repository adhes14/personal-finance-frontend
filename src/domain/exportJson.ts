import type { FinanceDatabase } from '../db/database';
import type {
  Account,
  AnnualPlan,
  Category,
  DebtProfile,
  ExchangeRate,
  ReconciliationCheckpoint,
  RecurringTemplate,
  Transaction,
  UserProfile,
} from '../types/domain';

export interface FullExportCollections {
  accounts: Account[];
  exchange_rates: ExchangeRate[];
  categories: Category[];
  annual_plans: AnnualPlan[];
  transactions: Transaction[];
  debt_profiles: DebtProfile[];
  recurring_templates: RecurringTemplate[];
  reconciliation_checkpoints: ReconciliationCheckpoint[];
}

export interface FullJsonExportPayload {
  schema_version: 1;
  exported_at: string;
  user: Pick<UserProfile, 'id' | 'email' | 'base_currency'>;
  summary: Record<keyof FullExportCollections, number>;
  data: FullExportCollections;
}

/**
 * Builds a clean, structured JSON export payload excluding deleted records
 * and any authentication tokens or session metadata (PRD Section 4.7).
 */
export function buildFullJsonExportPayload(
  user: Pick<UserProfile, 'id' | 'email' | 'base_currency'>,
  collections: FullExportCollections,
  exportedAt: string = new Date().toISOString(),
): FullJsonExportPayload {
  const filterActive = <T extends { deleted_at: string | null }>(items: T[]): T[] =>
    items.filter((item) => item.deleted_at === null);

  const data: FullExportCollections = {
    accounts: filterActive(collections.accounts),
    exchange_rates: filterActive(collections.exchange_rates),
    categories: filterActive(collections.categories),
    annual_plans: filterActive(collections.annual_plans),
    transactions: filterActive(collections.transactions),
    debt_profiles: filterActive(collections.debt_profiles ?? []),
    recurring_templates: filterActive(collections.recurring_templates),
    reconciliation_checkpoints: filterActive(collections.reconciliation_checkpoints),
  };

  return {
    schema_version: 1,
    exported_at: exportedAt,
    user: {
      id: user.id,
      email: user.email,
      base_currency: user.base_currency,
    },
    summary: {
      accounts: data.accounts.length,
      exchange_rates: data.exchange_rates.length,
      categories: data.categories.length,
      annual_plans: data.annual_plans.length,
      transactions: data.transactions.length,
      debt_profiles: data.debt_profiles.length,
      recurring_templates: data.recurring_templates.length,
      reconciliation_checkpoints: data.reconciliation_checkpoints.length,
    },
    data,
  };
}

export async function readExportCollectionsFromDb(
  database: FinanceDatabase,
): Promise<FullExportCollections> {
  const [
    accounts,
    exchange_rates,
    categories,
    annual_plans,
    transactions,
    debt_profiles,
    recurring_templates,
    reconciliation_checkpoints,
  ] = await Promise.all([
    database.accounts.toArray(),
    database.exchangeRates.toArray(),
    database.categories.toArray(),
    database.annualPlans.toArray(),
    database.transactions.toArray(),
    database.debtProfiles.toArray(),
    database.recurringTemplates.toArray(),
    database.reconciliationCheckpoints.toArray(),
  ]);

  return {
    accounts,
    exchange_rates,
    categories,
    annual_plans,
    transactions,
    debt_profiles,
    recurring_templates,
    reconciliation_checkpoints,
  };
}

/**
 * Triggers a browser file download of the full IndexedDB workspace as JSON
 * with zero backend load.
 */
export async function exportWorkspaceToJsonFile(
  user: Pick<UserProfile, 'id' | 'email' | 'base_currency'>,
  database: FinanceDatabase,
): Promise<{ filename: string; totalRecords: number }> {
  const collections = await readExportCollectionsFromDb(database);
  const payload = buildFullJsonExportPayload(user, collections);
  const dateStamp = payload.exported_at.slice(0, 10);
  const filename = `personal-finance-export-${dateStamp}.json`;

  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  const totalRecords = Object.values(payload.summary).reduce((sum, n) => sum + n, 0);
  return { filename, totalRecords };
}
