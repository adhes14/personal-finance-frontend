import { describe, expect, it } from 'vitest';
import type { Account, Category, ExchangeRate, Transaction } from '../types/domain';
import {
  calculateImplicitRate,
  computeAccountBalances,
  getTransactionBaseAmount,
  validateAndBuildTransaction,
} from './transactions';

function makeAccount(
  id: string,
  name: string,
  type: Account['type'],
  unit: string,
  precision = 2,
  initialBalance = '0.00',
): Account {
  return {
    id,
    user_id: 'u1',
    name,
    type,
    currency_unit: unit,
    precision,
    initial_balance: initialBalance,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
}

function makeCategory(id: string, name: string, type: Category['type']): Category {
  return {
    id,
    user_id: 'u1',
    parent_id: null,
    name,
    type,
    sort_order: 10,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
}

function makeRate(from: string, to: string, rate: string): ExchangeRate {
  return {
    id: crypto.randomUUID(),
    user_id: 'u1',
    from_unit: from,
    to_unit: to,
    rate,
    effective_date: '2026-01-01T00:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
}

describe('transactions domain logic', () => {
  const bankBob = makeAccount('acc-bank', 'Bank BOB', 'bank', 'BOB', 2, '5000.00');
  const cashBob = makeAccount('acc-cash', 'Cash BOB', 'cash', 'BOB', 2, '200.00');
  const cryptoUsdc = makeAccount('acc-usdc', 'USDC Wallet', 'investment', 'USDC', 6, '50.000000');
  const cardBob = makeAccount('acc-card', 'Credit Card', 'debt', 'BOB', 2, '1000.00');
  const savingsBob = makeAccount('acc-sav', 'Emergency Savings', 'savings', 'BOB', 2, '1000.00');

  const catFood = makeCategory('cat-food', 'Food', 'expense');
  const catSalary = makeCategory('cat-salary', 'Salary', 'income');
  const catEf = makeCategory('cat-ef', 'Emergency Fund', 'savings');
  const catDebtPay = makeCategory('cat-debt', 'Card Payment', 'debt');

  const context = {
    accounts: [bankBob, cashBob, cryptoUsdc, cardBob, savingsBob],
    categories: [catFood, catSalary, catEf, catDebtPay],
    exchangeRates: [makeRate('USDC', 'BOB', '9.50')],
    baseCurrency: 'BOB',
  };

  it('calculates implicit rate as amount_out / amount_in with 8 decimal precision', () => {
    expect(calculateImplicitRate('1000', '100')).toBe('10.00000000');
    expect(calculateImplicitRate('1000', '0.01')).toBe('100000.00000000');
    expect(calculateImplicitRate('1000', '0')).toBeNull();
  });

  it('builds a dual-unit transfer with implicit rate and freezes exchange rate', () => {
    const res = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: bankBob.id,
        toAccountId: cryptoUsdc.id,
        amount: '1000',
        toAmount: '100',
        transactionDate: '2026-03-10',
        note: 'Buy USDC',
      },
      context,
    );

    expect(res.error).toBeUndefined();
    expect(res.record?.amount).toBe('1000.00');
    expect(res.record?.to_amount).toBe('100.000000');
    expect(res.record?.implicit_rate).toBe('10.00000000');
    expect(res.record?.frozen_exchange_rate).toBe('1.00000000');
    expect(res.record?.category_id).toBeNull();
  });

  it('keeps bank-to-cash transfers neutral (no category) and links goal categories on savings/debt', () => {
    const neutral = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: bankBob.id,
        toAccountId: cashBob.id,
        categoryId: catEf.id,
        amount: '300',
        transactionDate: '2026-03-11',
      },
      context,
    );
    expect(neutral.record?.category_id).toBeNull();

    const goal = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: bankBob.id,
        toAccountId: savingsBob.id,
        categoryId: catEf.id,
        amount: '400',
        transactionDate: '2026-03-12',
      },
      context,
    );
    expect(goal.error).toBeUndefined();
    expect(goal.record?.category_id).toBe(catEf.id);

    const wrongGoal = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: bankBob.id,
        toAccountId: cardBob.id,
        categoryId: catEf.id,
        amount: '400',
        transactionDate: '2026-03-12',
      },
      context,
    );
    expect(wrongGoal.error).toContain('debt');
  });

  it('freezes manual exchange rate for foreign-currency expenses so history never shifts', () => {
    const res = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'expense',
        accountId: cryptoUsdc.id,
        categoryId: catFood.id,
        amount: '10',
        transactionDate: '2026-03-15',
      },
      context,
    );
    expect(res.error).toBeUndefined();
    expect(res.record?.frozen_exchange_rate).toBe('9.50000000');
    expect(getTransactionBaseAmount(res.record!)).toBeCloseTo(95, 2);
  });

  it('computes live balances correctly for asset accounts and positive-owed debt accounts', () => {
    const txs: Transaction[] = [
      validateAndBuildTransaction(
        {
          userId: 'u1',
          type: 'income',
          accountId: bankBob.id,
          categoryId: catSalary.id,
          amount: '2000',
          transactionDate: '2026-03-01',
        },
        context,
      ).record!,
      validateAndBuildTransaction(
        {
          userId: 'u1',
          type: 'expense',
          accountId: cardBob.id,
          categoryId: catFood.id,
          amount: '250',
          transactionDate: '2026-03-02',
        },
        context,
      ).record!,
      validateAndBuildTransaction(
        {
          userId: 'u1',
          type: 'transfer',
          accountId: bankBob.id,
          toAccountId: cardBob.id,
          categoryId: catDebtPay.id,
          amount: '600',
          transactionDate: '2026-03-05',
        },
        context,
      ).record!,
      validateAndBuildTransaction(
        {
          userId: 'u1',
          type: 'transfer',
          accountId: bankBob.id,
          toAccountId: cryptoUsdc.id,
          amount: '1000',
          toAmount: '100',
          transactionDate: '2026-03-06',
        },
        context,
      ).record!,
    ];

    const balances = computeAccountBalances(context.accounts, txs);
    // Bank: 5000 + 2000 - 600 - 1000 = 5400
    expect(balances.get(bankBob.id)).toBeCloseTo(5400, 2);
    // Card (debt owed): 1000 + 250 - 600 = 650
    expect(balances.get(cardBob.id)).toBeCloseTo(650, 2);
    // USDC: 50 + 100 = 150
    expect(balances.get(cryptoUsdc.id)).toBeCloseTo(150, 6);
  });
});
