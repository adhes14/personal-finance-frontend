import { describe, expect, it } from 'vitest';
import type { Account, Category } from '../types/domain';
import { buildAiParsePayload, mergeAiResultIntoForm, type QuickAddFormState } from './aiQuickAdd';

const nowIso = '2026-12-31T10:00:00.000Z';

const accounts: Account[] = [
  {
    id: 'acc-cash',
    user_id: 'u1',
    name: 'Efectivo',
    type: 'cash',
    currency_unit: 'BOB',
    precision: 2,
    initial_balance: '500.00',
    is_archived: false,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null,
  },
  {
    id: 'acc-savings',
    user_id: 'u1',
    name: 'Ahorro USD',
    type: 'savings',
    currency_unit: 'USD',
    precision: 2,
    initial_balance: '1000.00',
    is_archived: false,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null,
  },
  {
    id: 'acc-archived',
    user_id: 'u1',
    name: 'Old Bank',
    type: 'bank',
    currency_unit: 'BOB',
    precision: 2,
    initial_balance: '9999.00',
    is_archived: true,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null,
  },
];

const categories: Category[] = [
  {
    id: 'cat-parent',
    user_id: 'u1',
    parent_id: null,
    name: 'Comida',
    type: 'expense',
    sort_order: 1,
    is_archived: false,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null,
  },
  {
    id: 'cat-child',
    user_id: 'u1',
    parent_id: 'cat-parent',
    name: 'Almuerzo',
    type: 'expense',
    sort_order: 2,
    is_archived: false,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null,
  },
  {
    id: 'cat-sav',
    user_id: 'u1',
    parent_id: null,
    name: 'Emergencia',
    type: 'savings',
    sort_order: 3,
    is_archived: false,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null,
  },
];

describe('aiQuickAdd helpers', () => {
  it('builds a minimal payload without balances or archived records', () => {
    const payload = buildAiParsePayload({
      text: '  cafe 25  ',
      today: '2026-12-31',
      locale: 'es-419',
      baseCurrency: 'BOB',
      accounts,
      categories,
    });

    expect(payload.text).toBe('cafe 25');
    expect(payload.accounts).toHaveLength(2);
    expect(payload.accounts.every((a) => !('initial_balance' in a))).toBe(true);
    expect(payload.categories.find((c) => c.id === 'cat-child')?.parent_name).toBe('Comida');
    expect(payload.categories.some((c) => c.id === 'cat-parent')).toBe(false);
    expect(payload.categories.some((c) => c.id === 'cat-sav')).toBe(false);
  });

  it('keeps existing defaults when AI omits account or date', () => {
    const current: QuickAddFormState = {
      type: 'expense',
      accountId: 'acc-cash',
      toAccountId: 'acc-savings',
      categoryId: '',
      amount: '',
      toAmount: '',
      transactionDate: '2026-12-31',
      note: '',
    };

    const next = mergeAiResultIntoForm(
      current,
      {
        type: 'expense',
        amount: '25',
        category_id: 'cat-child',
        note: 'Café',
        warnings: ['missing_account'],
        remaining_today: 48,
      },
      accounts,
    );

    expect(next.accountId).toBe('acc-cash');
    expect(next.transactionDate).toBe('2026-12-31');
    expect(next.amount).toBe('25');
    expect(next.categoryId).toBe('cat-child');
    expect(next.note).toBe('Café');
  });

  it('merges dual-unit transfer fields and avoids identical source/destination', () => {
    const current: QuickAddFormState = {
      type: 'expense',
      accountId: 'acc-cash',
      toAccountId: '',
      categoryId: '',
      amount: '',
      toAmount: '',
      transactionDate: '2026-12-31',
      note: '',
    };

    const next = mergeAiResultIntoForm(
      current,
      {
        type: 'transfer',
        amount: '1000',
        to_amount: '100',
        account_id: 'acc-cash',
        to_account_id: 'acc-savings',
        category_id: 'cat-sav',
        transaction_date: '2026-12-30',
        note: 'Ahorro emergencia',
        remaining_today: 47,
      },
      accounts,
    );

    expect(next.type).toBe('transfer');
    expect(next.accountId).toBe('acc-cash');
    expect(next.toAccountId).toBe('acc-savings');
    expect(next.amount).toBe('1000');
    expect(next.toAmount).toBe('100');
    expect(next.categoryId).toBe('cat-sav');
    expect(next.transactionDate).toBe('2026-12-30');
  });
});
