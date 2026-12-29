import { describe, expect, it } from 'vitest';
import type { Category, Transaction } from '../types/domain';
import { buildAnnualPlanIndex, buildDefaultPlanBatch } from './annualPlan';
import { buildAnnualExecutionIndex, computeAnnualComparisonGrid } from './executionGrid';

function makeCat(
  id: string,
  name: string,
  type: Category['type'],
  parentId: string | null = null,
): Category {
  return {
    id,
    user_id: 'u1',
    parent_id: parentId,
    name,
    type,
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
}

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: crypto.randomUUID(),
    user_id: 'u1',
    type: 'expense',
    account_id: 'acc-bank',
    to_account_id: null,
    category_id: 'cat-food',
    amount: '100',
    to_amount: null,
    frozen_exchange_rate: '1',
    implicit_rate: null,
    transaction_date: '2026-03-10T12:00:00Z',
    note: 'tx',
    recurring_template_id: null,
    debt_profile_id: null,
    debt_payment_group_id: null,
    debt_component: null,
    created_at: '2026-03-10T00:00:00Z',
    updated_at: '2026-03-10T00:00:00Z',
    deleted_at: null,
    ...overrides,
  };
}

describe('executionGrid domain engine', () => {
  it('aggregates actuals by category/month, rolls up parents, and excludes neutral/adjustment entries', () => {
    const categories: Category[] = [
      makeCat('cat-inc', 'Salary', 'income'),
      makeCat('cat-food', 'Food', 'expense'),
      makeCat('cat-groc', 'Groceries', 'expense', 'cat-food'),
      makeCat('cat-rest', 'Restaurants', 'expense', 'cat-food'),
      makeCat('cat-sav', 'Savings', 'savings'),
    ];

    const plans = [
      ...buildDefaultPlanBatch({ userId: 'u1', categoryId: 'cat-inc', year: 2026, amount: '2000', existingPlans: [] }),
      ...buildDefaultPlanBatch({ userId: 'u1', categoryId: 'cat-groc', year: 2026, amount: '500', existingPlans: [] }),
      ...buildDefaultPlanBatch({ userId: 'u1', categoryId: 'cat-rest', year: 2026, amount: '200', existingPlans: [] }),
    ];

    const txs: Transaction[] = [
      makeTx({ type: 'income', category_id: 'cat-inc', amount: '2000' }),
      makeTx({ type: 'expense', category_id: 'cat-groc', amount: '300' }),
      makeTx({ type: 'expense', category_id: 'cat-rest', amount: '250' }), // over budget -> red
      makeTx({ type: 'transfer', to_account_id: 'acc-sav', category_id: 'cat-sav', amount: '400' }),
      // Must be excluded:
      makeTx({ type: 'transfer', to_account_id: 'acc-cash', category_id: null, amount: '999' }),
      makeTx({ type: 'adjustment', category_id: 'cat-groc', amount: '777' }),
    ];

    const planIndex = buildAnnualPlanIndex(plans, 2026);
    const execIndex = buildAnnualExecutionIndex(txs, categories, 2026);
    const grid = computeAnnualComparisonGrid(categories, planIndex, execIndex);

    const foodRow = grid.byType.expense.rows.find((r) => r.category.id === 'cat-food')!;
    expect(foodRow.plannedMonths[2]).toBe(700); // Mar (index 2)
    expect(foodRow.actualMonths[2]).toBe(550);
    expect(foodRow.varianceMonths[2]).toBe(-150);
    expect(foodRow.txsByMonth.get(3)).toHaveLength(2);

    const restRow = foodRow.children.find((c) => c.category.id === 'cat-rest')!;
    expect(restRow.trafficLightMonths[2]).toBe('red'); // 250 / 200 > 100%

    const grocRow = foodRow.children.find((c) => c.category.id === 'cat-groc')!;
    expect(grocRow.trafficLightMonths[2]).toBe('green'); // 300 / 500 = 60% < 80%

    // Net actual cashflow in March: 2000 - 550 - 400 = 1050
    expect(grid.actualNetCashflowMonths[2]).toBe(1050);
  });
});
