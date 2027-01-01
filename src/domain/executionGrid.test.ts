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

    // Net actual cashflow in March: 2000 - 550 = 1450 (savings transfer is liquid-to-liquid neutral)
    expect(grid.actualNetCashflowMonths[2]).toBe(1450);
  });

  it('tracks investment inflows/outflows, debt disbursements/repayments, and accumulated liquid savings', async () => {
    const accounts = [
      {
        id: 'acc-bank',
        user_id: 'u1',
        name: 'Bank',
        type: 'bank' as const,
        currency_unit: 'BOB',
        precision: 2,
        initial_balance: '1000.00',
        is_archived: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        deleted_at: null,
      },
      {
        id: 'acc-inv',
        user_id: 'u1',
        name: 'Broker',
        type: 'investment' as const,
        currency_unit: 'BOB',
        precision: 2,
        initial_balance: '0.00',
        is_archived: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        deleted_at: null,
      },
      {
        id: 'acc-debt',
        user_id: 'u1',
        name: 'Loan',
        type: 'debt' as const,
        currency_unit: 'BOB',
        precision: 2,
        initial_balance: '0.00',
        is_archived: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        deleted_at: null,
      },
    ];

    const categories: Category[] = [
      makeCat('cat-inc-p', 'Income', 'income'),
      makeCat('cat-inc', 'Salary', 'income', 'cat-inc-p'),
      makeCat('cat-inv-p', 'Investments', 'investment'),
      makeCat('cat-inv', 'Index Fund', 'investment', 'cat-inv-p'),
      makeCat('cat-debt-p', 'Debts', 'debt'),
      makeCat('cat-debt', 'Loan Principal', 'debt', 'cat-debt-p'),
    ];

    const txs: Transaction[] = [
      makeTx({ type: 'income', account_id: 'acc-bank', category_id: 'cat-inc', amount: '3000', transaction_date: '2026-01-05T12:00:00Z' }),
      // Debt disbursement into bank (+2000)
      makeTx({ type: 'transfer', account_id: 'acc-debt', to_account_id: 'acc-bank', category_id: null, amount: '2000', to_amount: '2000', transaction_date: '2026-01-10T12:00:00Z' }),
      // Debt payment (-500)
      makeTx({ type: 'transfer', account_id: 'acc-bank', to_account_id: 'acc-debt', category_id: 'cat-debt', amount: '500', to_amount: '500', transaction_date: '2026-01-15T12:00:00Z' }),
      // Investment contribution (-1200)
      makeTx({ type: 'transfer', account_id: 'acc-bank', to_account_id: 'acc-inv', category_id: 'cat-inv', amount: '1200', to_amount: '1200', transaction_date: '2026-01-20T12:00:00Z' }),
      // Investment withdrawal (+400)
      makeTx({ type: 'transfer', account_id: 'acc-inv', to_account_id: 'acc-bank', category_id: 'cat-inv', amount: '400', to_amount: '400', transaction_date: '2026-01-25T12:00:00Z' }),
    ];

    const { computeAnnualLiquidSeries } = await import('./cashflow');
    const planIndex = buildAnnualPlanIndex([], 2026, 'default');
    const inflowIndex = buildAnnualPlanIndex([], 2026, 'inflow');
    const execIndex = buildAnnualExecutionIndex(txs, categories, 2026, accounts, 'BOB');
    const liquidSeries = computeAnnualLiquidSeries(2026, accounts, txs, 'BOB', []);
    const grid = computeAnnualComparisonGrid(categories, planIndex, execIndex, {
      inflowPlanIndex: inflowIndex,
      annualLiquidSeries: liquidSeries,
    });

    // Jan (index 0): Operating = +3000; Capital = +2000 - 500 + 400 - 1200 = +700; Net = +3700
    // Accumulated liquid savings: initial 1000 + 3700 = 4700
    expect(grid.actualOperatingNetMonths[0]).toBe(3000);
    expect(grid.debtDisbursements.actualMonths[0]).toBe(2000);
    expect(grid.investmentInflows.actualMonthlyTotals[0]).toBe(400);
    expect(grid.actualCapitalNetMonths[0]).toBe(700);
    expect(grid.actualNetCashflowMonths[0]).toBe(3700);
    expect(grid.actualAccumulatedSavingsMonths[0]).toBe(4700);
  });
});
