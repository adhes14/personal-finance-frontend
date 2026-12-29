import { describe, expect, it } from 'vitest';
import type { Account, Category, Transaction } from '../types/domain';
import {
  buildMonthlyCloseTransaction,
  computeMonthlyCloseSummary,
  computeReservedSavingsByAccount,
  computeTotalSavingsPoolInBase,
  parseMonthlyCloseNote,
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
