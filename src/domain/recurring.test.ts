import { describe, expect, it } from 'vitest';
import type { Account, Category, RecurringTemplate, Transaction } from '../types/domain';
import {
  buildRecurringConfirmationBatch,
  clampDayOfMonth,
  getConfirmedTemplatesForMonth,
} from './recurring';

describe('recurring domain logic', () => {
  const bank: Account = {
    id: 'acc-bank',
    user_id: 'u1',
    name: 'Bank',
    type: 'bank',
    currency_unit: 'USD',
    precision: 2,
    initial_balance: '1000.00',
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };

  const housingParent: Category = {
    id: 'cat-housing',
    user_id: 'u1',
    parent_id: null,
    name: 'Housing',
    type: 'expense',
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };

  const rentCat: Category = {
    id: 'cat-rent',
    user_id: 'u1',
    parent_id: housingParent.id,
    name: 'Rent',
    type: 'expense',
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };

  const tpl: RecurringTemplate = {
    id: 'tpl-rent',
    user_id: 'u1',
    name: 'Monthly Rent',
    type: 'expense',
    account_id: bank.id,
    to_account_id: null,
    category_id: rentCat.id,
    default_amount: '800.00',
    day_of_month: 31,
    note: 'Apartment rent',
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };

  it('clamps day_of_month to the last valid calendar day of the month', () => {
    expect(clampDayOfMonth(2026, 2, 31)).toBe('2026-02-28');
    expect(clampDayOfMonth(2028, 2, 31)).toBe('2028-02-29');
    expect(clampDayOfMonth(2026, 4, 31)).toBe('2026-04-30');
    expect(clampDayOfMonth(2026, 12, 5)).toBe('2026-12-05');
  });

  it('builds batch transactions with tweaked amounts and detects confirmed templates', () => {
    const result = buildRecurringConfirmationBatch(
      'u1',
      [
        {
          template: tpl,
          amount: '825.50',
          transactionDate: clampDayOfMonth(2026, 2, tpl.day_of_month),
        },
      ],
      {
        accounts: [bank],
        categories: [housingParent, rentCat],
        exchangeRates: [],
        baseCurrency: 'USD',
      },
    );

    expect(result.errors).toHaveLength(0);
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0].amount).toBe('825.50');
    expect(result.transactions[0].recurring_template_id).toBe(tpl.id);
    expect(result.transactions[0].transaction_date.startsWith('2026-02-28')).toBe(true);

    const confirmedFeb = getConfirmedTemplatesForMonth(result.transactions as Transaction[], 2026, 2);
    expect(confirmedFeb.has(tpl.id)).toBe(true);

    const confirmedMar = getConfirmedTemplatesForMonth(result.transactions as Transaction[], 2026, 3);
    expect(confirmedMar.has(tpl.id)).toBe(false);
  });
});
