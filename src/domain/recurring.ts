import type { RecurringTemplate, Transaction } from '../types/domain';
import {
  getTransactionYearMonth,
  validateAndBuildTransaction,
  type TransactionValidationContext,
} from './transactions';

/**
 * Clamps a template's day_of_month (1..31) to a valid calendar date for the given year/month
 * and returns a YYYY-MM-DD string.
 */
export function clampDayOfMonth(year: number, month: number, dayOfMonth: number): string {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const clampedDay = Math.max(1, Math.min(daysInMonth, Math.trunc(dayOfMonth)));
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

/**
 * Maps recurring_template_id -> Transaction for templates already confirmed in the target month.
 */
export function getConfirmedTemplatesForMonth(
  transactions: Transaction[],
  year: number,
  month: number,
): Map<string, Transaction> {
  const confirmed = new Map<string, Transaction>();
  for (const tx of transactions) {
    if (tx.deleted_at !== null || !tx.recurring_template_id) continue;
    const ym = getTransactionYearMonth(tx);
    if (ym.year === year && ym.month === month) {
      const existing = confirmed.get(tx.recurring_template_id);
      if (!existing || tx.updated_at >= existing.updated_at) {
        confirmed.set(tx.recurring_template_id, tx);
      }
    }
  }
  return confirmed;
}

export interface RecurringBatchDraftItem {
  template: RecurringTemplate;
  amount: string;
  toAmount?: string;
  transactionDate: string;
  note?: string;
}

export interface RecurringBatchResult {
  transactions: Transaction[];
  errors: Array<{ templateId: string; templateName: string; message: string }>;
}

/**
 * Validates and builds a batch of transactions from confirmed recurring templates.
 */
export function buildRecurringConfirmationBatch(
  userId: string,
  items: RecurringBatchDraftItem[],
  context: TransactionValidationContext,
): RecurringBatchResult {
  const transactions: Transaction[] = [];
  const errors: Array<{ templateId: string; templateName: string; message: string }> = [];

  for (const item of items) {
    const res = validateAndBuildTransaction(
      {
        userId,
        type: item.template.type,
        accountId: item.template.account_id,
        toAccountId: item.template.to_account_id,
        categoryId: item.template.category_id,
        amount: item.amount,
        toAmount: item.toAmount ?? null,
        transactionDate: item.transactionDate,
        note: item.note ?? (item.template.note || item.template.name),
        recurringTemplateId: item.template.id,
      },
      context,
    );

    if (res.error || !res.record) {
      errors.push({
        templateId: item.template.id,
        templateName: item.template.name,
        message: res.error ?? 'Invalid recurring item.',
      });
    } else {
      transactions.push(res.record);
    }
  }

  return { transactions, errors };
}
