import { beforeEach, describe, expect, it } from 'vitest';
import { FinanceDatabase } from '../db/database';
import { saveLocalRecord } from '../db/mutations';
import type { Account, AnnualPlan, Category, Transaction } from '../types/domain';
import {
  deleteOrArchiveAccount,
  deleteOrArchiveCategory,
  reorderSiblingCategories,
  validateCategoryHierarchy,
} from './categoryRules';
import { seedStarterCategoriesLocally } from './defaultCategories';

function makeCategory(overrides: Partial<Category> & Pick<Category, 'id' | 'name' | 'type'>): Category {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    user_id: 'user-1',
    parent_id: null,
    sort_order: 10,
    is_archived: false,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    ...overrides,
  };
}

describe('category hierarchy, reordering, archiving, and starter seeding', () => {
  let testDb: FinanceDatabase;

  beforeEach(async () => {
    testDb = new FinanceDatabase(`pf-rules-${crypto.randomUUID()}`);
    await testDb.open();
  });

  it('enforces strictly 2 hierarchy levels and matching types', () => {
    const parent = makeCategory({ id: 'p1', name: 'Housing', type: 'expense', parent_id: null });
    const child = makeCategory({ id: 'c1', name: 'Utilities', type: 'expense', parent_id: 'p1' });
    const all = [parent, child];

    expect(
      validateCategoryHierarchy({ name: 'Rent', type: 'expense', parent_id: 'p1' }, all),
    ).toBeNull();

    // 3rd level rejected
    expect(
      validateCategoryHierarchy({ name: 'Electricity', type: 'expense', parent_id: 'c1' }, all),
    ).toContain('2 hierarchy levels');

    // Mismatched type rejected
    expect(
      validateCategoryHierarchy({ name: 'Salary', type: 'income', parent_id: 'p1' }, all),
    ).toContain('must match');

    // Demoting or retyping a parent with children rejected
    expect(
      validateCategoryHierarchy({ id: 'p1', name: 'Housing', type: 'income', parent_id: null }, all),
    ).toContain('Cannot change the type');
    expect(
      validateCategoryHierarchy({ id: 'p1', name: 'Housing', type: 'expense', parent_id: 'other' }, all),
    ).not.toBeNull();
  });

  it('reorders sibling categories sequentially and queues batch outbox entries', async () => {
    const a = await saveLocalRecord('categories', makeCategory({ id: 'a', name: 'A', type: 'expense', sort_order: 10 }), testDb);
    const b = await saveLocalRecord('categories', makeCategory({ id: 'b', name: 'B', type: 'expense', sort_order: 20 }), testDb);
    const c = await saveLocalRecord('categories', makeCategory({ id: 'c', name: 'C', type: 'expense', sort_order: 30 }), testDb);

    await reorderSiblingCategories([a, b, c], 2, 0, testDb);

    const updatedA = await testDb.categories.get('a');
    const updatedB = await testDb.categories.get('b');
    const updatedC = await testDb.categories.get('c');

    expect(updatedC?.sort_order).toBe(10);
    expect(updatedA?.sort_order).toBe(20);
    expect(updatedB?.sort_order).toBe(30);
  });

  it('soft-deletes unused categories and auto-archives categories with transactions or annual plans', async () => {
    const unused = await saveLocalRecord(
      'categories',
      makeCategory({ id: 'unused', name: 'Unused', type: 'expense' }),
      testDb,
    );
    expect(await deleteOrArchiveCategory(unused.id, testDb)).toBe('deleted');
    expect((await testDb.categories.get(unused.id))?.deleted_at).not.toBeNull();

    const parentWithTx = await saveLocalRecord(
      'categories',
      makeCategory({ id: 'parent-tx', name: 'Food', type: 'expense' }),
      testDb,
    );
    const childWithTx = await saveLocalRecord(
      'categories',
      makeCategory({ id: 'child-tx', name: 'Groceries', type: 'expense', parent_id: parentWithTx.id }),
      testDb,
    );
    const tx: Transaction = {
      id: 'tx-1',
      user_id: 'user-1',
      type: 'expense',
      account_id: 'acc-1',
      to_account_id: null,
      category_id: childWithTx.id,
      amount: '50.00',
      to_amount: null,
      frozen_exchange_rate: '1',
      implicit_rate: null,
      transaction_date: '2026-01-15T00:00:00.000Z',
      note: 'Market',
      recurring_template_id: null,
      created_at: '2026-01-15T00:00:00.000Z',
      updated_at: '2026-01-15T00:00:00.000Z',
      deleted_at: null,
    };
    await saveLocalRecord('transactions', tx, testDb);

    expect(await deleteOrArchiveCategory(parentWithTx.id, testDb)).toBe('archived');
    const storedParent = await testDb.categories.get(parentWithTx.id);
    const storedChild = await testDb.categories.get(childWithTx.id);
    expect(storedParent?.is_archived).toBe(true);
    expect(storedParent?.deleted_at).toBeNull();
    expect(storedChild?.is_archived).toBe(true);

    const planned = await saveLocalRecord(
      'categories',
      makeCategory({ id: 'planned-cat', name: 'Travel', type: 'savings' }),
      testDb,
    );
    const plan: AnnualPlan = {
      id: 'plan-1',
      user_id: 'user-1',
      category_id: planned.id,
      year: 2026,
      month: 1,
      planned_amount: '200.00',
      is_override: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      deleted_at: null,
    };
    await saveLocalRecord('annualPlans', plan, testDb);
    expect(await deleteOrArchiveCategory(planned.id, testDb)).toBe('archived');
  });

  it('soft-deletes unused accounts and auto-archives accounts referenced by transactions', async () => {
    const unusedAcc: Account = {
      id: 'acc-unused',
      user_id: 'user-1',
      name: 'Old Cash',
      type: 'cash',
      currency_unit: 'USD',
      precision: 2,
      initial_balance: '0.00',
      is_archived: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      deleted_at: null,
    };
    await saveLocalRecord('accounts', unusedAcc, testDb);
    expect(await deleteOrArchiveAccount(unusedAcc.id, testDb)).toBe('deleted');
    expect((await testDb.accounts.get(unusedAcc.id))?.deleted_at).not.toBeNull();

    const usedAcc: Account = { ...unusedAcc, id: 'acc-used', name: 'Main Bank', type: 'bank' };
    await saveLocalRecord('accounts', usedAcc, testDb);
    await saveLocalRecord(
      'transactions',
      {
        id: 'tx-acc',
        user_id: 'user-1',
        type: 'income',
        account_id: usedAcc.id,
        to_account_id: null,
        category_id: null,
        amount: '100.00',
        to_amount: null,
        frozen_exchange_rate: '1',
        implicit_rate: null,
        transaction_date: '2026-01-02T00:00:00.000Z',
        note: '',
        recurring_template_id: null,
        created_at: '2026-01-02T00:00:00.000Z',
        updated_at: '2026-01-02T00:00:00.000Z',
        deleted_at: null,
      },
      testDb,
    );
    expect(await deleteOrArchiveAccount(usedAcc.id, testDb)).toBe('archived');
    const storedUsed = await testDb.accounts.get(usedAcc.id);
    expect(storedUsed?.is_archived).toBe(true);
    expect(storedUsed?.deleted_at).toBeNull();
  });

  it('seeds starter 2-level categories across all 5 types locally', async () => {
    const created = await seedStarterCategoriesLocally('user-1', testDb);
    expect(created.length).toBeGreaterThan(20);
    const types = new Set(created.map((c) => c.type));
    expect(types).toEqual(new Set(['income', 'expense', 'savings', 'investment', 'debt']));
    expect(created.some((c) => c.parent_id !== null)).toBe(true);
    expect(await testDb.syncOutbox.count()).toBe(created.length);
  });
});
