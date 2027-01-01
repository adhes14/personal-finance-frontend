import { describe, expect, it } from 'vitest';
import type {
  Account,
  AnnualPlan,
  Category,
  ExchangeRate,
  ReconciliationCheckpoint,
  Transaction,
} from '../types/domain';
import { computeDashboardMetrics, evaluateTrafficLight } from './dashboard';

const USER_ID = 'u1';
const TS = '2026-06-15T12:00:00.000Z';

function makeCat(id: string, name: string, type: Category['type'], parent_id: string | null = null): Category {
  return {
    id,
    user_id: USER_ID,
    parent_id,
    name,
    type,
    sort_order: 0,
    is_archived: false,
    created_at: TS,
    updated_at: TS,
    deleted_at: null,
  };
}

function makePlan(catId: string, year: number, month: number, amount: string): AnnualPlan {
  return {
    id: `plan-${catId}-${year}-${month}`,
    user_id: USER_ID,
    category_id: catId,
    year,
    month,
    planned_amount: amount,
    is_override: false,
    created_at: TS,
    updated_at: TS,
    deleted_at: null,
  };
}

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    user_id: USER_ID,
    type: overrides.type ?? 'expense',
    account_id: overrides.account_id ?? 'bank-bob',
    to_account_id: overrides.to_account_id ?? null,
    category_id: overrides.category_id ?? null,
    amount: overrides.amount ?? '0',
    to_amount: overrides.to_amount ?? null,
    frozen_exchange_rate: overrides.frozen_exchange_rate ?? '1.00000000',
    implicit_rate: null,
    transaction_date: overrides.transaction_date ?? '2026-03-10T12:00:00.000Z',
    note: '',
    recurring_template_id: null,
    created_at: TS,
    updated_at: TS,
    deleted_at: null,
  };
}

describe('dashboard domain', () => {
  it('evaluates traffic lights for expense vs income/goal types', () => {
    // Expense: lower is better
    expect(evaluateTrafficLight('expense', 100, 79.9)).toBe('green');
    expect(evaluateTrafficLight('expense', 100, 80)).toBe('yellow');
    expect(evaluateTrafficLight('expense', 100, 100)).toBe('yellow');
    expect(evaluateTrafficLight('expense', 100, 100.1)).toBe('red');
    expect(evaluateTrafficLight('expense', 0, 10)).toBe('red');
    expect(evaluateTrafficLight('expense', 0, 0)).toBe('neutral');

    // Savings / Income / Investment / Debt: higher is better
    expect(evaluateTrafficLight('savings', 100, 80)).toBe('green');
    expect(evaluateTrafficLight('savings', 100, 120)).toBe('green');
    expect(evaluateTrafficLight('savings', 100, 60)).toBe('yellow');
    expect(evaluateTrafficLight('savings', 100, 49)).toBe('red');
    expect(evaluateTrafficLight('income', 100, 100)).toBe('green');
  });

  it('computes KPIs, category roll-ups, YTD, and excludes neutral transfers & adjustments', () => {
    const accounts: Account[] = [
      {
        id: 'bank-bob',
        user_id: USER_ID,
        name: 'Bank BOB',
        type: 'bank',
        currency_unit: 'BOB',
        precision: 2,
        initial_balance: '1000.00',
        is_archived: false,
        created_at: TS,
        updated_at: TS,
        deleted_at: null,
      },
      {
        id: 'bank-usd',
        user_id: USER_ID,
        name: 'Savings USD',
        type: 'savings',
        currency_unit: 'USD',
        precision: 2,
        initial_balance: '100.00',
        is_archived: false,
        created_at: TS,
        updated_at: TS,
        deleted_at: null,
      },
      {
        id: 'debt-bob',
        user_id: USER_ID,
        name: 'Credit Card',
        type: 'debt',
        currency_unit: 'BOB',
        precision: 2,
        initial_balance: '200.00',
        is_archived: false,
        created_at: TS,
        updated_at: TS,
        deleted_at: null,
      },
    ];

    const exchangeRates: ExchangeRate[] = [
      {
        id: 'fx1',
        user_id: USER_ID,
        from_unit: 'USD',
        to_unit: 'BOB',
        rate: '10.00000000', // Current reference rate = 10
        effective_date: TS,
        created_at: TS,
        updated_at: TS,
        deleted_at: null,
      },
    ];

    const categories: Category[] = [
      makeCat('cat-inc', 'Salary', 'income'),
      makeCat('cat-exp-parent', 'Food', 'expense'),
      makeCat('cat-exp-child', 'Groceries', 'expense', 'cat-exp-parent'),
      makeCat('cat-sav', 'Emergency Fund', 'savings'),
    ];

    const annualPlans: AnnualPlan[] = [
      makePlan('cat-inc', 2026, 1, '5000.00'),
      makePlan('cat-inc', 2026, 2, '5000.00'),
      makePlan('cat-exp-child', 2026, 1, '1000.00'),
      makePlan('cat-exp-child', 2026, 2, '1000.00'),
      makePlan('cat-sav', 2026, 1, '500.00'),
      makePlan('cat-sav', 2026, 2, '500.00'),
    ];

    const transactions: Transaction[] = [
      // Jan salary
      makeTx({
        type: 'income',
        account_id: 'bank-bob',
        category_id: 'cat-inc',
        amount: '5200.00',
        transaction_date: '2026-01-05T12:00:00.000Z',
      }),
      // Jan USD expense frozen at historical rate 7.00 (NOT current reference rate 10.00)
      makeTx({
        type: 'expense',
        account_id: 'bank-usd',
        category_id: 'cat-exp-child',
        amount: '50.00',
        frozen_exchange_rate: '7.00000000',
        transaction_date: '2026-01-12T12:00:00.000Z',
      }),
      // Feb BOB expense
      makeTx({
        type: 'expense',
        account_id: 'bank-bob',
        category_id: 'cat-exp-child',
        amount: '900.00',
        transaction_date: '2026-02-12T12:00:00.000Z',
      }),
      // Jan goal transfer into savings
      makeTx({
        type: 'transfer',
        account_id: 'bank-bob',
        to_account_id: 'bank-usd',
        category_id: 'cat-sav',
        amount: '400.00',
        to_amount: '40.00',
        frozen_exchange_rate: '1.00000000',
        transaction_date: '2026-01-15T12:00:00.000Z',
      }),
      // Neutral transfer (no category) must NOT count as expense/goal
      makeTx({
        type: 'transfer',
        account_id: 'bank-bob',
        to_account_id: 'debt-bob',
        category_id: null,
        amount: '100.00',
        transaction_date: '2026-01-20T12:00:00.000Z',
      }),
      // Adjustment & valuation must NOT pollute income/expense/goals
      makeTx({
        type: 'adjustment',
        account_id: 'bank-bob',
        amount: '250.00',
        transaction_date: '2026-01-25T12:00:00.000Z',
      }),
      makeTx({
        type: 'valuation',
        account_id: 'bank-usd',
        amount: '10.00',
        transaction_date: '2026-01-28T12:00:00.000Z',
      }),
    ];

    const checkpoints: ReconciliationCheckpoint[] = [
      {
        id: 'cp1',
        user_id: USER_ID,
        account_id: 'bank-bob',
        reconciled_at: '2026-02-20T12:00:00.000Z',
        system_balance: '1000.00',
        actual_balance: '1000.00',
        difference: '0.00',
        adjustment_transaction_id: null,
        note: '',
        created_at: TS,
        updated_at: TS,
        deleted_at: null,
      },
    ];

    const now = new Date('2026-02-25T12:00:00.000Z');
    const ytd = computeDashboardMetrics({
      period: { mode: 'ytd', year: 2026, month: 2 },
      baseCurrency: 'BOB',
      accounts,
      categories,
      annualPlans,
      transactions,
      exchangeRates,
      reconciliationCheckpoints: checkpoints,
      now,
    });

    expect(ytd.periodLabel).toBe('YTD 2026 (Jan–Feb)');
    expect(ytd.kpis.incomePlanned).toBe(10000);
    expect(ytd.kpis.incomeActual).toBe(5200);
    expect(ytd.kpis.expensePlanned).toBe(2000);
    // 50 USD * frozen 7.00 + 900 BOB = 1250 BOB (proves historical rate immutability & adjustment exclusion)
    expect(ytd.kpis.expenseActual).toBe(1250);
    expect(ytd.kpis.netBalanceActual).toBe(3950);
    // bank-bob -> bank-usd (savings) is liquid-to-liquid neutral; bank-bob -> debt-bob (100) is a real debt outflow
    expect(ytd.kpis.savingsPlanned).toBe(1000);
    expect(ytd.kpis.savingsActual).toBe(0);
    expect(ytd.kpis.debtOutflowsActual).toBe(100);
    expect(ytd.kpis.capitalNetActual).toBe(-100);
    expect(ytd.kpis.netCashflowActual).toBe(3850);
    expect(ytd.kpis.liquidSavingsTotal).toBeCloseTo(6050, 2); // 5050 BOB + 100 USD * 10

    // Parent Food row rolls up Groceries child without double-counting
    expect(ytd.executionByType.expense.rows).toHaveLength(1);
    expect(ytd.executionByType.expense.rows[0].actual).toBe(1250);
    expect(ytd.executionByType.expense.rows[0].planned).toBe(2000);
    expect(ytd.executionByType.expense.rows[0].trafficLight).toBe('green'); // 62.5%

    // Annual evolution chart has 12 points
    expect(ytd.annualEvolution).toHaveLength(12);
    expect(ytd.annualEvolution[0].actualExpense).toBe(350);
    expect(ytd.annualEvolution[1].actualExpense).toBe(900);

    // Net worth uses current reference rates and live balances (including adjustment & valuation)
    // bank-bob: 1000 + 5200 - 900 - 400 - 100 + 250 = 5050 BOB
    // bank-usd: 100 - 50 + 40 + 10 = 100 USD * 10 = 1000 BOB
    // debt-bob: 200 - 100 = 100 BOB
    // Net worth = 5050 + 1000 - 100 = 5950 BOB
    expect(ytd.kpis.netWorth).toBeCloseTo(5950, 2);

    const bankHealth = ytd.accountHealth.find((h) => h.account.id === 'bank-bob');
    const usdHealth = ytd.accountHealth.find((h) => h.account.id === 'bank-usd');
    expect(bankHealth?.health.status).toBe('fresh');
    expect(usdHealth?.health.status).toBe('never');

    // Specific month check (Feb)
    const feb = computeDashboardMetrics({
      period: { mode: 'specific_month', year: 2026, month: 2 },
      baseCurrency: 'BOB',
      accounts,
      categories,
      annualPlans,
      transactions,
      exchangeRates,
      reconciliationCheckpoints: checkpoints,
      now,
    });
    expect(feb.kpis.expenseActual).toBe(900);
    expect(feb.kpis.expensePlanned).toBe(1000);
    expect(feb.executionByType.expense.trafficLight).toBe('yellow'); // 90%
  });

  it('handles overpaid negative debt balances accurately and computes debtOverview & cashflowAfterAllocations', () => {
    const accounts: Account[] = [
      {
        id: 'bank-1',
        user_id: USER_ID,
        name: 'Bank',
        type: 'bank',
        currency_unit: 'BOB',
        precision: 2,
        initial_balance: '1000.00',
        is_archived: false,
        created_at: TS,
        updated_at: TS,
        deleted_at: null,
      },
      {
        id: 'debt-overpaid',
        user_id: USER_ID,
        name: 'Overpaid Card',
        type: 'debt',
        currency_unit: 'BOB',
        precision: 2,
        initial_balance: '-150.00',
        is_archived: false,
        created_at: TS,
        updated_at: TS,
        deleted_at: null,
      },
    ];

    const res = computeDashboardMetrics({
      period: { mode: 'specific_month', year: 2026, month: 3 },
      baseCurrency: 'BOB',
      accounts,
      categories: [
        makeCat('cat-inc', 'Salary', 'income'),
        makeCat('cat-exp', 'Interest', 'expense'),
        makeCat('cat-debt', 'Loan', 'debt'),
      ],
      annualPlans: [
        makePlan('cat-inc', 2026, 3, '5000'),
        makePlan('cat-exp', 2026, 3, '200'),
        makePlan('cat-debt', 2026, 3, '1000'),
      ],
      transactions: [
        makeTx({
          type: 'income',
          account_id: 'bank-1',
          category_id: 'cat-inc',
          amount: '5000',
          transaction_date: '2026-03-01T12:00:00.000Z',
        }),
        {
          ...makeTx({
            type: 'transfer',
            account_id: 'bank-1',
            to_account_id: 'debt-overpaid',
            category_id: 'cat-debt',
            amount: '1000',
            transaction_date: '2026-03-05T12:00:00.000Z',
          }),
          debt_profile_id: 'dp1',
          debt_payment_group_id: 'g1',
          debt_component: 'principal',
        },
        {
          ...makeTx({
            type: 'expense',
            account_id: 'bank-1',
            category_id: 'cat-exp',
            amount: '120',
            transaction_date: '2026-03-05T12:00:00.000Z',
          }),
          debt_profile_id: 'dp1',
          debt_payment_group_id: 'g1',
          debt_component: 'interest',
        },
      ],
      exchangeRates: [],
      reconciliationCheckpoints: [],
      now: new Date('2026-03-10T12:00:00.000Z'),
    });

    // Overpaid debt (-150 - 1000 = -1150) reduces totalDebt and increases Net Worth
    expect(res.kpis.totalDebt).toBe(-1150);
    expect(res.kpis.totalAssets).toBe(4880); // 1000 + 5000 - 1000 - 120
    expect(res.kpis.netWorth).toBe(6030); // 4880 - (-1150)
    expect(res.kpis.netBalanceActual).toBe(4880);
    expect(res.kpis.cashflowAfterAllocationsActual).toBe(3880); // 4880 - 1000
    expect(res.debtOverview.periodPrincipalPaid).toBe(1000);
    expect(res.debtOverview.periodInterestPaid).toBe(120);
  });
});
