import { describe, expect, it } from 'vitest';
import type { Account, AnnualPlan, Category, MonthlyClosing, Transaction } from '../types/domain';
import {
  buildMonthlyCloseBudgetReview,
  buildMonthlyCloseLineItems,
  buildMonthlyCloseTransaction,
  computeAccumulatedBudgetSavings,
  computeMonthlyCloseSummary,
  computeMonthlyCloseTotals,
  computeReservedSavingsByAccount,
  computeTotalSavingsPoolInBase,
  getNextYearMonth,
  parseMonthlyCloseNote,
  prepareMonthlyCloseRollovers,
  prepareRevertMonthlyCloseRollovers,
} from './monthlyClose';
import { computeAccountBalances } from './transactions';

const bankAcc: Account = {
  id: 'acc-bank',
  user_id: 'u1',
  name: 'Main Bank',
  type: 'bank',
  currency_unit: 'BOB',
  precision: 2,
  initial_balance: '1000.00',
  is_archived: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  deleted_at: null,
};

const savAcc: Account = {
  id: 'acc-sav',
  user_id: 'u1',
  name: 'Savings Account',
  type: 'savings',
  currency_unit: 'BOB',
  precision: 2,
  initial_balance: '500.00',
  is_archived: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  deleted_at: null,
};

const categories: Category[] = [
  {
    id: 'cat-inc',
    user_id: 'u1',
    parent_id: null,
    name: 'Salary',
    type: 'income',
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  },
  {
    id: 'cat-exp',
    user_id: 'u1',
    parent_id: null,
    name: 'Rent',
    type: 'expense',
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  },
  {
    id: 'cat-sav',
    user_id: 'u1',
    parent_id: null,
    name: 'General Savings',
    type: 'savings',
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  },
];

describe('monthlyClose domain engine', () => {
  it('reserves surplus inside same bank account without altering balance for Cuadre', () => {
    const built = buildMonthlyCloseTransaction({
      userId: 'u1',
      year: 2026,
      month: 5,
      direction: 'surplus',
      mode: 'reserve_same_account',
      bankAccount: bankAcc,
      savingsCategoryId: 'cat-sav',
      amount: '300',
      date: '2026-05-31',
      baseCurrency: 'BOB',
      exchangeRates: [],
    });

    expect(built.error).toBeUndefined();
    const tx = built.transaction!;
    expect(tx.account_id).toBe(bankAcc.id);
    expect(tx.to_account_id).toBe(bankAcc.id);
    expect(tx.category_id).toBe('cat-sav');
    expect(parseMonthlyCloseNote(tx.note)).toMatchObject({
      year: 2026,
      month: 5,
      kind: 'reserve_surplus',
    });

    // Real bank balance remains 1000.00 for 1:1 reconciliation!
    const balances = computeAccountBalances([bankAcc, savAcc], [tx]);
    expect(balances.get(bankAcc.id)).toBe(1000);

    // Reserved savings inside bank account is 300
    const reserved = computeReservedSavingsByAccount([bankAcc, savAcc], categories, [tx]);
    expect(reserved.get(bankAcc.id)).toBe(300);

    // Total savings pool = 500 (savings acc) + 300 (reserved in bank) = 800
    const pool = computeTotalSavingsPoolInBase([bankAcc, savAcc], categories, [tx], 'BOB', []);
    expect(pool.total).toBe(800);
    expect(pool.savingsAccountsTotal).toBe(500);
    expect(pool.reservedInBankTotal).toBe(300);
  });

  it('draws from reserved savings on deficit month without faking income or expenses', () => {
    const reserveTx = buildMonthlyCloseTransaction({
      userId: 'u1',
      year: 2026,
      month: 5,
      direction: 'surplus',
      mode: 'reserve_same_account',
      bankAccount: bankAcc,
      savingsCategoryId: 'cat-sav',
      amount: '400',
      date: '2026-05-31',
      baseCurrency: 'BOB',
      exchangeRates: [],
    }).transaction!;

    const drawTx = buildMonthlyCloseTransaction({
      userId: 'u1',
      year: 2026,
      month: 6,
      direction: 'deficit',
      mode: 'reserve_same_account',
      bankAccount: bankAcc,
      amount: '150',
      date: '2026-06-30',
      baseCurrency: 'BOB',
      exchangeRates: [],
    }).transaction!;

    expect(drawTx.category_id).toBeNull();
    const reserved = computeReservedSavingsByAccount(
      [bankAcc],
      categories,
      [reserveTx, drawTx],
    );
    expect(reserved.get(bankAcc.id)).toBe(250);

    const junSummary = computeMonthlyCloseSummary(2026, 6, categories, [reserveTx, drawTx]);
    expect(junSummary.income).toBe(0);
    expect(junSummary.expenses).toBe(0);
    expect(junSummary.isClosed).toBe(true);
  });

  it('computes monthly summary and unallocated net cashflow', () => {
    const txs: Transaction[] = [
      {
        id: 't1',
        user_id: 'u1',
        type: 'income',
        account_id: 'acc-bank',
        to_account_id: null,
        category_id: 'cat-inc',
        amount: '5000',
        to_amount: null,
        frozen_exchange_rate: '1',
        implicit_rate: null,
        transaction_date: '2026-07-01T12:00:00Z',
        note: 'Paycheck',
        recurring_template_id: null,
        debt_profile_id: null,
        debt_payment_group_id: null,
        debt_component: null,
        created_at: '2026-07-01T00:00:00Z',
        updated_at: '2026-07-01T00:00:00Z',
        deleted_at: null,
      },
      {
        id: 't2',
        user_id: 'u1',
        type: 'expense',
        account_id: 'acc-bank',
        to_account_id: null,
        category_id: 'cat-exp',
        amount: '3200',
        to_amount: null,
        frozen_exchange_rate: '1',
        implicit_rate: null,
        transaction_date: '2026-07-05T12:00:00Z',
        note: 'Rent',
        recurring_template_id: null,
        debt_profile_id: null,
        debt_payment_group_id: null,
        debt_component: null,
        created_at: '2026-07-05T00:00:00Z',
        updated_at: '2026-07-05T00:00:00Z',
        deleted_at: null,
      },
    ];

    const summary = computeMonthlyCloseSummary(2026, 7, categories, txs);
    expect(summary.income).toBe(5000);
    expect(summary.expenses).toBe(3200);
    expect(summary.unallocatedNet).toBe(1800);
    expect(summary.isClosed).toBe(false);
  });
});

describe('category-by-category month-end closing', () => {
  const expParent: Category = {
    id: 'cat-living',
    user_id: 'u1',
    parent_id: null,
    name: 'Living',
    type: 'expense',
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
  const expFood: Category = {
    id: 'cat-food',
    user_id: 'u1',
    parent_id: 'cat-living',
    name: 'Food',
    type: 'expense',
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
  const expTransport: Category = {
    id: 'cat-transport',
    user_id: 'u1',
    parent_id: 'cat-living',
    name: 'Transport',
    type: 'expense',
    sort_order: 20,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
  const expMedicalParent: Category = {
    id: 'cat-medical-parent',
    user_id: 'u1',
    parent_id: null,
    name: 'Medical',
    type: 'expense',
    sort_order: 30,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
  const expUnplanned: Category = {
    id: 'cat-unplanned',
    user_id: 'u1',
    parent_id: 'cat-medical-parent',
    name: 'Medical',
    type: 'expense',
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
  const allCats = [...categories, expParent, expFood, expTransport, expMedicalParent, expUnplanned];

  const makeTx = (id: string, type: Transaction['type'], catId: string, amount: string, date: string): Transaction => ({
    id,
    user_id: 'u1',
    type,
    account_id: 'acc-bank',
    to_account_id: null,
    category_id: catId,
    amount,
    to_amount: null,
    frozen_exchange_rate: '1',
    implicit_rate: null,
    transaction_date: `${date}T12:00:00Z`,
    note: '',
    recurring_template_id: null,
    debt_profile_id: null,
    debt_payment_group_id: null,
    debt_component: null,
    created_at: `${date}T12:00:00Z`,
    updated_at: `${date}T12:00:00Z`,
    deleted_at: null,
  });

  it('classifies underspent, overspent, and unplanned expenses and computes split totals', () => {
    const plans: AnnualPlan[] = [
      { id: 'p-food', user_id: 'u1', category_id: 'cat-food', year: 2026, month: 12, planned_amount: '500.00', is_override: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', deleted_at: null },
      { id: 'p-tr', user_id: 'u1', category_id: 'cat-transport', year: 2026, month: 12, planned_amount: '200.00', is_override: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', deleted_at: null },
      { id: 'p-inc', user_id: 'u1', category_id: 'cat-inc', year: 2026, month: 12, planned_amount: '3000.00', is_override: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', deleted_at: null },
    ];
    const txs: Transaction[] = [
      makeTx('tx-inc', 'income', 'cat-inc', '3100', '2026-12-01'),
      makeTx('tx-food', 'expense', 'cat-food', '300', '2026-12-10'), // underspent +200
      makeTx('tx-tr', 'expense', 'cat-transport', '260', '2026-12-15'), // overspent -60
      makeTx('tx-med', 'expense', 'cat-unplanned', '40', '2026-12-20'), // unplanned -40
    ];

    const review = buildMonthlyCloseBudgetReview(2026, 12, allCats, plans, txs);
    expect(review.reference.incomePlanned).toBe(3000);
    expect(review.reference.incomeActual).toBe(3100);
    // Parent container 'Living' is skipped because it has children and no direct plan/tx
    expect(review.lines.map((l) => l.categoryId)).toEqual(['cat-food', 'cat-transport', 'cat-unplanned']);

    const totals = computeMonthlyCloseTotals(review.lines, {
      'cat-food': { action: 'split', toSavingsAmount: 120 }, // 120 savings, 80 rollover
    });
    expect(totals.totalSavedFromBudget).toBe(120);
    expect(totals.totalRolledOver).toBe(80);
    expect(totals.totalDrawnFromSavings).toBe(100); // 60 + 40
    expect(totals.netResult).toBe(20); // 120 - 100
  });

  it('rolls over December surplus into January of next year and reverts cleanly on reopen', () => {
    expect(getNextYearMonth(2026, 12)).toEqual({ year: 2027, month: 1 });
    expect(getNextYearMonth(2026, 5)).toEqual({ year: 2026, month: 6 });

    const existingJanPlan: AnnualPlan = {
      id: 'p-food-jan27',
      user_id: 'u1',
      category_id: 'cat-food',
      year: 2027,
      month: 1,
      planned_amount: '500.00',
      is_override: false,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
      deleted_at: null,
    };

    const review = buildMonthlyCloseBudgetReview(
      2026,
      12,
      allCats,
      [
        { id: 'p-food-dec', user_id: 'u1', category_id: 'cat-food', year: 2026, month: 12, planned_amount: '500.00', is_override: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', deleted_at: null },
        { id: 'p-tr-dec', user_id: 'u1', category_id: 'cat-transport', year: 2026, month: 12, planned_amount: '150.00', is_override: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', deleted_at: null },
        existingJanPlan,
      ],
      [
        makeTx('tx-food', 'expense', 'cat-food', '400', '2026-12-10'), // +100
        makeTx('tx-tr', 'expense', 'cat-transport', '100', '2026-12-10'), // +50
      ],
    );

    const items = buildMonthlyCloseLineItems(review.lines, {
      'cat-food': { action: 'rollover', toSavingsAmount: 0 },
      'cat-transport': { action: 'rollover', toSavingsAmount: 0 },
    });

    const { plansToSave, itemsWithMeta } = prepareMonthlyCloseRollovers(
      'u1',
      2026,
      12,
      items,
      [existingJanPlan],
      '2026-12-31T23:00:00Z',
    );
    expect(plansToSave).toHaveLength(2);
    const updatedFood = plansToSave.find((p) => p.category_id === 'cat-food')!;
    expect(updatedFood.id).toBe('p-food-jan27');
    expect(updatedFood.planned_amount).toBe('600.00');
    expect(updatedFood.is_override).toBe(true);

    const createdTr = plansToSave.find((p) => p.category_id === 'cat-transport')!;
    expect(createdTr.year).toBe(2027);
    expect(createdTr.month).toBe(1);
    expect(createdTr.planned_amount).toBe('50.00');

    const closing: MonthlyClosing = {
      id: 'mc-dec26',
      user_id: 'u1',
      year: 2026,
      month: 12,
      base_currency: 'BOB',
      total_saved_from_budget: '0.00',
      total_rolled_over: '150.00',
      total_drawn_from_savings: '0.00',
      net_result: '0.00',
      items_json: itemsWithMeta,
      savings_transaction_id: null,
      note: '',
      closed_at: '2026-12-31T23:00:00Z',
      created_at: '2026-12-31T23:00:00Z',
      updated_at: '2026-12-31T23:00:00Z',
      deleted_at: null,
    };

    const reverted = prepareRevertMonthlyCloseRollovers(closing, plansToSave, '2027-01-01T00:00:00Z');
    expect(reverted.plansToSave).toHaveLength(1);
    expect(reverted.plansToSave[0].id).toBe('p-food-jan27');
    expect(reverted.plansToSave[0].planned_amount).toBe('500.00');
    expect(reverted.plansToSave[0].is_override).toBe(false);
    expect(reverted.planIdsToSoftDelete).toEqual([createdTr.id]);
  });

  it('accumulates net results chronologically across months', () => {
    const closings: MonthlyClosing[] = [
      { id: 'c1', user_id: 'u1', year: 2026, month: 10, base_currency: 'BOB', total_saved_from_budget: '200.00', total_rolled_over: '0.00', total_drawn_from_savings: '50.00', net_result: '150.00', items_json: [], savings_transaction_id: null, note: '', closed_at: '2026-10-31T00:00:00Z', created_at: '2026-10-31T00:00:00Z', updated_at: '2026-10-31T00:00:00Z', deleted_at: null },
      { id: 'c2', user_id: 'u1', year: 2026, month: 11, base_currency: 'BOB', total_saved_from_budget: '20.00', total_rolled_over: '0.00', total_drawn_from_savings: '70.00', net_result: '-50.00', items_json: [], savings_transaction_id: null, note: '', closed_at: '2026-11-30T00:00:00Z', created_at: '2026-11-30T00:00:00Z', updated_at: '2026-11-30T00:00:00Z', deleted_at: null },
      { id: 'c3', user_id: 'u1', year: 2026, month: 12, base_currency: 'BOB', total_saved_from_budget: '80.00', total_rolled_over: '0.00', total_drawn_from_savings: '0.00', net_result: '80.00', items_json: [], savings_transaction_id: null, note: '', closed_at: '2026-12-31T00:00:00Z', created_at: '2026-12-31T00:00:00Z', updated_at: '2026-12-31T00:00:00Z', deleted_at: null },
    ];

    const decAcc = computeAccumulatedBudgetSavings(closings, 2026, 12);
    expect(decAcc.previousAccumulated).toBe(100); // 150 - 50
    expect(decAcc.currentClosing?.id).toBe('c3');
    expect(decAcc.allTimeAccumulated).toBe(180); // 150 - 50 + 80
  });
});
