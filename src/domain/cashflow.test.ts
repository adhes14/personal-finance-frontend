import { describe, expect, it } from 'vitest';
import type { Account, ExchangeRate, Transaction } from '../types/domain';
import {
  classifyLiquidCashflow,
  computeAnnualLiquidSeries,
  computeGlobalReconciliationBridge,
  computeMonthlyLiquidCashflow,
  isLiquidAccountType,
} from './cashflow';

const NOW = '2026-03-15T12:00:00.000Z';

function makeAcc(
  id: string,
  name: string,
  type: Account['type'],
  initial_balance: string,
  currency_unit = 'BOB',
  precision = 2,
): Account {
  return {
    id,
    user_id: 'u1',
    name,
    type,
    currency_unit,
    precision,
    initial_balance,
    is_archived: false,
    created_at: NOW,
    updated_at: NOW,
    deleted_at: null,
  };
}

function makeTx(
  id: string,
  type: Transaction['type'],
  account_id: string,
  amount: string,
  transaction_date: string,
  extra: Partial<Transaction> = {},
): Transaction {
  return {
    id,
    user_id: 'u1',
    type,
    account_id,
    to_account_id: null,
    category_id: null,
    amount,
    to_amount: null,
    frozen_exchange_rate: '1.00000000',
    implicit_rate: null,
    transaction_date,
    note: '',
    recurring_template_id: null,
    created_at: NOW,
    updated_at: NOW,
    deleted_at: null,
    ...extra,
  };
}

describe('cashflow domain engine', () => {
  it('treats cash, bank, and savings as liquid perimeter and keeps internal transfers neutral', () => {
    expect(isLiquidAccountType('cash')).toBe(true);
    expect(isLiquidAccountType('bank')).toBe(true);
    expect(isLiquidAccountType('savings')).toBe(true);
    expect(isLiquidAccountType('investment')).toBe(false);
    expect(isLiquidAccountType('debt')).toBe(false);

    const cash = makeAcc('cash', 'Efectivo', 'cash', '500.00');
    const bank = makeAcc('bank', 'Banco', 'bank', '2000.00');
    const sav = makeAcc('sav', 'Caja Ahorro', 'savings', '1000.00');
    const byId = new Map([cash, bank, sav].map((a) => [a.id, a]));

    const tx1 = makeTx('t1', 'transfer', 'bank', '300.00', '2026-03-05T12:00:00.000Z', {
      to_account_id: 'cash',
    });
    const tx2 = makeTx('t2', 'transfer', 'bank', '500.00', '2026-03-06T12:00:00.000Z', {
      to_account_id: 'sav',
      category_id: 'sav-cat',
    });
    const txSelf = makeTx('t3', 'transfer', 'bank', '200.00', '2026-03-07T12:00:00.000Z', {
      to_account_id: 'bank',
      category_id: 'sav-cat',
    });

    expect(classifyLiquidCashflow(tx1, byId)).toBe('internal_liquid');
    expect(classifyLiquidCashflow(tx2, byId)).toBe('internal_liquid');
    expect(classifyLiquidCashflow(txSelf, byId)).toBe('internal_liquid');

    const cf = computeMonthlyLiquidCashflow(2026, 3, [cash, bank, sav], [tx1, tx2, txSelf], 'BOB');
    expect(cf.netCashflow).toBe(0);
    expect(cf.operatingNet).toBe(0);
    expect(cf.capitalNet).toBe(0);
  });

  it('computes complete real monthly cashflow including debt disbursements/payments and investment inflows/outflows', () => {
    const cash = makeAcc('cash', 'Efectivo', 'cash', '1000.00');
    const bank = makeAcc('bank', 'Banco', 'bank', '5000.00');
    const debt = makeAcc('debt', 'Préstamo', 'debt', '0.00');
    const inv = makeAcc('inv', 'DPF / Crypto', 'investment', '2000.00');
    const accounts = [cash, bank, debt, inv];

    const txs: Transaction[] = [
      // +8000 income
      makeTx('inc', 'income', 'bank', '8000.00', '2026-03-01T12:00:00.000Z', { category_id: 'c-inc' }),
      // -3000 expense
      makeTx('exp', 'expense', 'cash', '3000.00', '2026-03-03T12:00:00.000Z', { category_id: 'c-exp' }),
      // +4000 loan disbursement (debt -> bank)
      makeTx('disb', 'transfer', 'debt', '4000.00', '2026-03-05T12:00:00.000Z', {
        to_account_id: 'bank',
        debt_component: 'disbursement',
      }),
      // -1000 loan principal (bank -> debt) + -120 interest (expense from bank)
      makeTx('prin', 'transfer', 'bank', '1000.00', '2026-03-10T12:00:00.000Z', {
        to_account_id: 'debt',
        category_id: 'c-debt',
        debt_component: 'principal',
      }),
      makeTx('int', 'expense', 'bank', '120.00', '2026-03-10T12:00:00.000Z', {
        category_id: 'c-int',
        debt_component: 'interest',
      }),
      // -1500 new investment (bank -> inv)
      makeTx('inv-out', 'transfer', 'bank', '1500.00', '2026-03-12T12:00:00.000Z', {
        to_account_id: 'inv',
        category_id: 'c-inv',
      }),
      // +600 investment withdrawal/close (inv -> bank)
      makeTx('inv-in', 'transfer', 'inv', '600.00', '2026-03-20T12:00:00.000Z', {
        to_account_id: 'bank',
        category_id: 'c-inv',
      }),
      // Market valuation +500 on investment (must NOT affect liquid cashflow!)
      makeTx('val', 'valuation', 'inv', '500.00', '2026-03-25T12:00:00.000Z'),
    ];

    const cf = computeMonthlyLiquidCashflow(2026, 3, accounts, txs, 'BOB');
    expect(cf.income).toBe(8000);
    expect(cf.expenses).toBe(3120);
    expect(cf.operatingNet).toBe(4880);
    expect(cf.debtInflows).toBe(4000);
    expect(cf.debtOutflows).toBe(1000);
    expect(cf.investmentInflows).toBe(600);
    expect(cf.investmentOutflows).toBe(1500);
    expect(cf.capitalNet).toBe(2100);
    // 4880 + 2100 = 6980
    expect(cf.netCashflow).toBe(6980);

    // Verify exact Excel reconciliation identity:
    // Opening liquid = 1000 + 5000 = 6000
    // Expected closing liquid = 6000 + 6980 = 12980
    // Cash = 1000 - 3000 = -2000; Bank = 5000 + 8000 + 4000 - 1000 - 120 - 1500 + 600 = 14980; Sum = 12980
    const bridge = computeGlobalReconciliationBridge({
      year: 2026,
      month: 3,
      accounts,
      transactions: txs,
      baseCurrency: 'BOB',
      exchangeRates: [],
      actualInputsByAccountId: { cash: '-2000.00', bank: '14980.00' },
    });
    expect(bridge.openingSavings).toBe(6000);
    expect(bridge.expectedLiquidBase).toBe(12980);
    expect(bridge.fxRevaluation).toBe(0);
    expect(bridge.globalDifferenceBase).toBe(0);
    expect(bridge.isBalanced).toBe(true);
  });

  it('prevents double-counting when an expense is charged directly to a credit card (debt account)', () => {
    const bank = makeAcc('bank', 'Banco', 'bank', '5000.00');
    const card = makeAcc('card', 'Tarjeta Crédito', 'debt', '0.00');
    const accounts = [bank, card];

    const txs: Transaction[] = [
      // Expense on credit card: does not move cash out of bank yet
      makeTx('cc-exp', 'expense', 'card', '400.00', '2026-03-04T12:00:00.000Z', {
        category_id: 'c-food',
      }),
      // Paying the card from bank: cash leaves liquid perimeter here (-400)
      makeTx('cc-pay', 'transfer', 'bank', '400.00', '2026-03-20T12:00:00.000Z', {
        to_account_id: 'card',
      }),
    ];

    const cf = computeMonthlyLiquidCashflow(2026, 3, accounts, txs, 'BOB');
    expect(cf.expenses).toBe(0);
    expect(cf.nonLiquidExpenses).toBe(400);
    expect(cf.debtOutflows).toBe(400);
    expect(cf.netCashflow).toBe(-400);

    const bridge = computeGlobalReconciliationBridge({
      year: 2026,
      month: 3,
      accounts,
      transactions: txs,
      baseCurrency: 'BOB',
      exchangeRates: [],
      actualInputsByAccountId: { bank: '4600.00' },
    });
    expect(bridge.openingSavings).toBe(5000);
    expect(bridge.expectedLiquidBase).toBe(4600);
    expect(bridge.isBalanced).toBe(true);
  });

  it('separates FX revaluation cleanly for multi-currency liquid accounts', () => {
    const bankBob = makeAcc('bob', 'Banco BOB', 'bank', '5000.00', 'BOB');
    const bankUsd = makeAcc('usd', 'Banco USD', 'bank', '1000.00', 'USD');
    const rates: ExchangeRate[] = [
      {
        id: 'r1',
        user_id: 'u1',
        from_unit: 'USD',
        to_unit: 'BOB',
        rate: '10.00000000',
        effective_date: NOW,
        created_at: NOW,
        updated_at: NOW,
        deleted_at: null,
      },
    ];
    // Income of +100 USD frozen at rate 9.80 (= 980 BOB in execution) while current rate is 10.00 (= 1000 BOB)
    const txs: Transaction[] = [
      makeTx('usd-inc', 'income', 'usd', '100.00', '2026-03-08T12:00:00.000Z', {
        frozen_exchange_rate: '9.80000000',
        category_id: 'c-inc',
      }),
    ];

    const bridge = computeGlobalReconciliationBridge({
      year: 2026,
      month: 3,
      accounts: [bankBob, bankUsd],
      transactions: txs,
      baseCurrency: 'BOB',
      exchangeRates: rates,
      actualInputsByAccountId: { bob: '5000.00', usd: '1100.00' },
    });

    // Opening: 5000 + 1000*10 = 15000
    // Month cashflow at frozen rate: +980
    // FX revaluation: +20
    // Expected: 15000 + 980 + 20 = 16000 === 5000 + 1100*10
    expect(bridge.openingSavings).toBe(15000);
    expect(bridge.cashflow.netCashflow).toBe(980);
    expect(bridge.fxRevaluation).toBe(20);
    expect(bridge.expectedLiquidBase).toBe(16000);
    expect(bridge.isBalanced).toBe(true);
    expect(bridge.hasForeignCurrency).toBe(true);
  });

  it('tracks 12-month accumulated savings series continuously across months', () => {
    const bank = makeAcc('bank', 'Banco', 'bank', '1000.00', 'BOB');
    const txs: Transaction[] = [
      makeTx('jan', 'income', 'bank', '500.00', '2026-01-15T12:00:00.000Z'),
      makeTx('feb', 'expense', 'bank', '200.00', '2026-02-10T12:00:00.000Z'),
      makeTx('mar-adj', 'adjustment', 'bank', '-50.00', '2026-03-10T12:00:00.000Z'),
    ];
    const series = computeAnnualLiquidSeries(2026, [bank], txs, 'BOB', []);
    expect(series.openingYearSavings).toBe(1000);
    expect(series.months[0].openingSavings).toBe(1000);
    expect(series.months[0].closingSavings).toBe(1500);
    expect(series.months[1].openingSavings).toBe(1500);
    expect(series.months[1].closingSavings).toBe(1300);
    expect(series.months[2].cashflow.liquidAdjustments).toBe(-50);
    expect(series.months[2].closingSavings).toBe(1250);
    expect(series.currentLiquidSavingsTotal).toBe(1250);
  });
});
