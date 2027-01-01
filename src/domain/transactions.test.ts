import { describe, expect, it } from 'vitest';
import type { Account, AnnualPlan, Category, ExchangeRate, Transaction } from '../types/domain';
import {
  buildGroupedAccountOptions,
  buildGroupedCategoryOptions,
  calculateImplicitRate,
  compareTransactionsByRecency,
  computeAccountBalances,
  computeCategoryMonthRemaining,
  formatCategoryPath,
  getTransactionBaseAmount,
  getTransactionWeekRange,
  groupTransactions,
  resolveFrozenRateForTransaction,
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

function makeCategory(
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

  const catFoodParent = makeCategory('cat-food-parent', 'Food', 'expense');
  const catFood = makeCategory('cat-food', 'Food', 'expense', catFoodParent.id);
  const catSalaryParent = makeCategory('cat-salary-parent', 'Salary', 'income');
  const catSalary = makeCategory('cat-salary', 'Salary', 'income', catSalaryParent.id);
  const catEfParent = makeCategory('cat-ef-parent', 'Emergency Fund', 'savings');
  const catEf = makeCategory('cat-ef', 'Emergency Fund', 'savings', catEfParent.id);
  const catDebtParent = makeCategory('cat-debt-parent', 'Card Payment', 'debt');
  const catDebtPay = makeCategory('cat-debt', 'Card Payment', 'debt', catDebtParent.id);

  const context = {
    accounts: [bankBob, cashBob, cryptoUsdc, cardBob, savingsBob],
    categories: [
      catFoodParent,
      catFood,
      catSalaryParent,
      catSalary,
      catEfParent,
      catEf,
      catDebtParent,
      catDebtPay,
    ],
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

  it('keeps liquid-to-liquid transfers neutral and links investment (both directions) and debt payment categories', () => {
    const catInvParent = makeCategory('cat-inv-parent', 'Investments', 'investment');
    const catInv = makeCategory('cat-inv', 'Index Fund', 'investment', catInvParent.id);
    const extendedCtx = {
      ...context,
      categories: [...context.categories, catInvParent, catInv],
    };

    const neutralCash = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: bankBob.id,
        toAccountId: cashBob.id,
        categoryId: catEf.id,
        amount: '300',
        transactionDate: '2026-03-11',
      },
      extendedCtx,
    );
    expect(neutralCash.record?.category_id).toBeNull();

    // Bank -> Savings is liquid-to-liquid neutral (strips any category)
    const neutralSavings = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: bankBob.id,
        toAccountId: savingsBob.id,
        categoryId: catEf.id,
        amount: '400',
        transactionDate: '2026-03-12',
      },
      extendedCtx,
    );
    expect(neutralSavings.error).toBeUndefined();
    expect(neutralSavings.record?.category_id).toBeNull();

    // Bank -> Investment keeps investment category (outflow)
    const invOut = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: bankBob.id,
        toAccountId: cryptoUsdc.id,
        categoryId: catInv.id,
        amount: '950',
        toAmount: '100',
        transactionDate: '2026-03-12',
      },
      extendedCtx,
    );
    expect(invOut.error).toBeUndefined();
    expect(invOut.record?.category_id).toBe(catInv.id);

    // Investment -> Bank keeps investment category (inflow / withdrawal)
    const invIn = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: cryptoUsdc.id,
        toAccountId: bankBob.id,
        categoryId: catInv.id,
        amount: '50',
        toAmount: '475',
        transactionDate: '2026-03-13',
      },
      extendedCtx,
    );
    expect(invIn.error).toBeUndefined();
    expect(invIn.record?.category_id).toBe(catInv.id);

    // Bank -> Debt keeps debt category and rejects non-debt categories
    const debtPay = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: bankBob.id,
        toAccountId: cardBob.id,
        categoryId: catDebtPay.id,
        amount: '400',
        transactionDate: '2026-03-12',
      },
      extendedCtx,
    );
    expect(debtPay.error).toBeUndefined();
    expect(debtPay.record?.category_id).toBe(catDebtPay.id);

    const wrongGoal = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'transfer',
        accountId: bankBob.id,
        toAccountId: cardBob.id,
        categoryId: catInv.id,
        amount: '400',
        transactionDate: '2026-03-12',
      },
      extendedCtx,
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

  it('preserves high-precision transaction_date when editing without changing the calendar date', () => {
    const existing: Transaction = {
      id: 'tx-prec',
      user_id: 'u1',
      type: 'expense',
      account_id: bankBob.id,
      to_account_id: null,
      category_id: catFood.id,
      amount: '50.00',
      to_amount: null,
      frozen_exchange_rate: '1.00000000',
      implicit_rate: null,
      transaction_date: '2026-12-29T15:04:05.678Z',
      note: 'Lunch',
      recurring_template_id: null,
      created_at: '2026-12-29T15:04:05.678Z',
      updated_at: '2026-12-29T15:04:05.678Z',
      deleted_at: null,
    };

    const editedSameDay = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'expense',
        accountId: bankBob.id,
        categoryId: catFood.id,
        amount: '55',
        transactionDate: '2026-12-29',
        note: 'Lunch updated',
        existing,
      },
      context,
    );
    expect(editedSameDay.error).toBeUndefined();
    expect(editedSameDay.record?.transaction_date).toBe('2026-12-29T15:04:05.678Z');

    const editedNewDay = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'expense',
        accountId: bankBob.id,
        categoryId: catFood.id,
        amount: '55',
        transactionDate: '2026-12-30',
        note: 'Moved date',
        existing,
      },
      context,
    );
    expect(editedNewDay.error).toBeUndefined();
    expect(editedNewDay.record?.transaction_date).toBe('2026-12-30T12:00:00.000Z');
  });
});

describe('transaction recency sorting and grouping', () => {
  const bankBob = makeAccount('acc-bank', 'Bank BOB', 'bank', 'BOB', 2, '5000.00');
  const cashBob = makeAccount('acc-cash', 'Cash BOB', 'cash', 'BOB', 2, '200.00');
  const cryptoUsdc = makeAccount('acc-usdc', 'USDC Wallet', 'investment', 'USDC', 6, '50.000000');

  const catFood = makeCategory('cat-food', 'Food', 'expense');
  const catGroceries: Category = { ...makeCategory('cat-groceries', 'Groceries', 'expense'), parent_id: 'cat-food' };
  const catSalary = makeCategory('cat-salary', 'Salary', 'income');

  function makeTx(overrides: Partial<Transaction> & { id: string }): Transaction {
    return {
      user_id: 'u1',
      type: 'expense',
      account_id: bankBob.id,
      to_account_id: null,
      category_id: catFood.id,
      amount: '100.00',
      to_amount: null,
      frozen_exchange_rate: '1.00000000',
      implicit_rate: null,
      transaction_date: '2026-12-29T12:00:00.000Z',
      note: '',
      recurring_template_id: null,
      debt_profile_id: null,
      debt_payment_group_id: null,
      debt_component: null,
      created_at: '2026-12-29T14:00:00.000Z',
      updated_at: '2026-12-29T14:00:00.000Z',
      deleted_at: null,
      ...overrides,
    };
  }

  it('orders newest calendar day first and breaks same-day ties down to seconds via created_at', () => {
    const olderDayBackfilledLate = makeTx({
      id: 'old-day',
      transaction_date: '2026-12-28T12:00:00.000Z',
      created_at: '2026-12-29T18:00:00.000Z',
    });
    const txFirst = makeTx({
      id: 'tx-14-00-01',
      transaction_date: '2026-12-29T12:00:00.000Z',
      created_at: '2026-12-29T14:00:01.000Z',
    });
    const reconciliationAdj = makeTx({
      id: 'tx-adj-14-00-03',
      type: 'adjustment',
      category_id: null,
      transaction_date: '2026-12-29T14:00:03.000Z',
      created_at: '2026-12-29T14:00:03.000Z',
    });
    const txNewest = makeTx({
      id: 'tx-14-00-05',
      transaction_date: '2026-12-29T12:00:00.000Z',
      created_at: '2026-12-29T14:00:05.000Z',
    });

    const sorted = [olderDayBackfilledLate, txFirst, reconciliationAdj, txNewest].sort(
      compareTransactionsByRecency,
    );
    expect(sorted.map((t) => t.id)).toEqual([
      'tx-14-00-05',
      'tx-adj-14-00-03',
      'tx-14-00-01',
      'old-day',
    ]);
  });

  it('orders debt payment components consistently when sharing the exact same timestamp', () => {
    const ts = '2026-12-29T14:00:00.000Z';
    const insurance = makeTx({
      id: 'd-ins',
      debt_payment_group_id: 'grp-1',
      debt_component: 'insurance',
      created_at: ts,
      updated_at: ts,
    });
    const interest = makeTx({
      id: 'd-int',
      debt_payment_group_id: 'grp-1',
      debt_component: 'interest',
      created_at: ts,
      updated_at: ts,
    });
    const principal = makeTx({
      id: 'd-prin',
      debt_payment_group_id: 'grp-1',
      debt_component: 'principal',
      created_at: ts,
      updated_at: ts,
    });

    const sorted = [insurance, interest, principal].sort(compareTransactionsByRecency);
    expect(sorted.map((t) => t.id)).toEqual(['d-prin', 'd-int', 'd-ins']);
  });

  it('computes Monday-Sunday ISO week ranges clipped to the calendar month', () => {
    // Dec 29, 2026 is a Tuesday; Monday is Dec 28, Sunday is Jan 3, 2027
    expect(getTransactionWeekRange('2026-12-29', false)).toEqual({
      key: '2026-12-28',
      start: '2026-12-28',
      end: '2027-01-03',
    });
    expect(getTransactionWeekRange('2026-12-29', true)).toEqual({
      key: '2026-12-28',
      start: '2026-12-28',
      end: '2026-12-31',
    });
    // Dec 27, 2026 is a Sunday; belongs to week starting Mon Dec 21
    expect(getTransactionWeekRange('2026-12-27', true)).toEqual({
      key: '2026-12-21',
      start: '2026-12-21',
      end: '2026-12-27',
    });
  });

  it('groups transactions by day, week, category, account, and none with frozen-rate subtotals', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 't1',
        type: 'expense',
        account_id: cryptoUsdc.id,
        category_id: catGroceries.id,
        amount: '10.000000',
        frozen_exchange_rate: '9.50000000', // 95 BOB
        transaction_date: '2026-12-29T12:00:00.000Z',
        created_at: '2026-12-29T14:00:05.000Z',
      }),
      makeTx({
        id: 't2',
        type: 'expense',
        account_id: cashBob.id,
        category_id: catFood.id,
        amount: '30.00',
        transaction_date: '2026-12-29T12:00:00.000Z',
        created_at: '2026-12-29T14:00:01.000Z',
      }),
      makeTx({
        id: 't3',
        type: 'income',
        account_id: bankBob.id,
        category_id: catSalary.id,
        amount: '500.00',
        transaction_date: '2026-12-28T12:00:00.000Z',
        created_at: '2026-12-28T10:00:00.000Z',
      }),
      makeTx({
        id: 't4',
        type: 'transfer',
        account_id: bankBob.id,
        to_account_id: cashBob.id,
        category_id: null,
        amount: '200.00',
        to_amount: '200.00',
        transaction_date: '2026-12-22T12:00:00.000Z',
        created_at: '2026-12-22T10:00:00.000Z',
      }),
      makeTx({
        id: 't5',
        type: 'adjustment',
        account_id: cashBob.id,
        category_id: null,
        amount: '5.00',
        transaction_date: '2026-12-22T11:00:00.000Z',
        created_at: '2026-12-22T11:00:00.000Z',
      }),
    ];

    const ctx = {
      accounts: [bankBob, cashBob, cryptoUsdc],
      categories: [catFood, catGroceries, catSalary],
      todayDate: '2026-12-29',
    };

    const byDay = groupTransactions(txs, 'day', ctx);
    expect(byDay.map((g) => g.key)).toEqual(['2026-12-29', '2026-12-28', '2026-12-22']);
    expect(byDay[0].label).toContain('Today');
    expect(byDay[0].items.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(byDay[0].expenses).toBeCloseTo(125, 2);
    expect(byDay[1].label).toContain('Yesterday');
    expect(byDay[2].items.map((t) => t.id)).toEqual(['t5', 't4']);

    const byWeek = groupTransactions(txs, 'week', ctx);
    expect(byWeek.map((g) => g.key)).toEqual(['2026-12-28', '2026-12-21']);
    expect(byWeek[0].items.map((t) => t.id)).toEqual(['t1', 't2', 't3']);

    const byCategory = groupTransactions(txs, 'category', ctx);
    // Salary (500), Neutral Transfers (200), Food (95 + 30 = 125), Reconciliation Adjustments (5)
    expect(byCategory.map((g) => g.label)).toEqual([
      'Salary',
      'Neutral Transfers',
      'Food',
      'Reconciliation Adjustments',
    ]);
    expect(byCategory[2].expenses).toBeCloseTo(125, 2);
    expect(byCategory[2].items.map((t) => t.id)).toEqual(['t1', 't2']);

    const byAccount = groupTransactions(txs, 'account', ctx);
    expect(byAccount[0].items.length).toBe(2);
    expect(byAccount.map((g) => g.label)).toEqual(['Bank BOB', 'Cash BOB', 'USDC Wallet']);

    const flat = groupTransactions(txs, 'none', ctx);
    expect(flat).toHaveLength(1);
    expect(flat[0].items.map((t) => t.id)).toEqual(['t1', 't2', 't3', 't5', 't4']);
  });

  it('resolves and freezes indirect exchange rates (ADA -> USD -> BOB) on transactions', () => {
    const adaSavings = makeAccount('acc-ada', 'ADA Staking', 'savings', 'ADA', 6, '100.000000');
    const indirectRates: ExchangeRate[] = [
      makeRate('USD', 'BOB', '6.96'),
      makeRate('ADA', 'USD', '0.75'),
    ];

    const frozen = resolveFrozenRateForTransaction({
      type: 'expense',
      fromAccount: adaSavings,
      amount: '10',
      baseCurrency: 'BOB',
      exchangeRates: indirectRates,
    });

    expect(frozen.source).toBe('indirect');
    expect(frozen.path).toEqual(['ADA', 'USD', 'BOB']);
    expect(frozen.rate).toBe('5.22000000');

    const built = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'expense',
        accountId: adaSavings.id,
        categoryId: catGroceries.id,
        amount: '10',
        transactionDate: '2026-03-15',
        note: 'Fee',
      },
      {
        accounts: [bankBob, adaSavings],
        categories: [catFood, catGroceries],
        exchangeRates: indirectRates,
        baseCurrency: 'BOB',
      },
    );

    expect(built.error).toBeUndefined();
    expect(built.record?.frozen_exchange_rate).toBe('5.22000000');
  });

  it('rejects parent categories and collapses homonymous formatCategoryPath labels', () => {
    const parentEdu = makeCategory('p-edu', 'Educación', 'expense');
    const childEdu = makeCategory('c-edu', 'Educación', 'expense', parentEdu.id);
    const parentFood = makeCategory('p-food', 'Food', 'expense');
    const childGroceries = makeCategory('c-groceries', 'Groceries', 'expense', parentFood.id);
    const emptyParent = makeCategory('p-empty', 'Other', 'expense');

    const cats = [parentEdu, childEdu, parentFood, childGroceries, emptyParent];

    // Flat label collapses identical parent & child names
    expect(formatCategoryPath(childEdu.id, cats)).toBe('Educación');
    expect(formatCategoryPath(childGroceries.id, cats)).toBe('Food → Groceries');

    // Grouped options contain only subcategories; empty parent is excluded
    const groups = buildGroupedCategoryOptions(cats, 'expense');
    expect(groups.map((g) => g.parentId)).toEqual(['p-edu', 'p-food']);
    expect(groups[0].options.map((o) => o.id)).toEqual(['c-edu']);
    expect(groups[0].options[0].label).toBe('Educación');
    expect(groups[1].options.map((o) => o.id)).toEqual(['c-groceries']);

    // Direct booking onto a parent category is rejected
    const errRes = validateAndBuildTransaction(
      {
        userId: 'u1',
        type: 'expense',
        accountId: bankBob.id,
        categoryId: parentEdu.id,
        amount: '50',
        transactionDate: '2026-03-15',
      },
      {
        accounts: [bankBob],
        categories: cats,
        exchangeRates: [],
        baseCurrency: 'BOB',
      },
    );
    expect(errRes.error).toContain('subcategory');
  });
});

describe('buildGroupedAccountOptions', () => {
  const cashAcc = makeAccount('a-cash', 'Wallet', 'cash', 'BOB');
  const bankB = makeAccount('a-bank-b', 'Mercantil', 'bank', 'USD');
  const bankA = makeAccount('a-bank-a', 'Banco Unión', 'bank', 'BOB');
  const savAcc = makeAccount('a-sav', 'Emergency', 'savings', 'USD');
  const invAcc = makeAccount('a-inv', 'Brokerage', 'investment', 'USD');
  const debtAcc = makeAccount('a-debt', 'Visa', 'debt', 'BOB');
  const archivedAcc: Account = {
    ...makeAccount('a-arch', 'Old Bank', 'bank', 'BOB'),
    is_archived: true,
  };
  const deletedAcc: Account = {
    ...makeAccount('a-del', 'Deleted Cash', 'cash', 'BOB'),
    deleted_at: '2026-01-01T00:00:00.000Z',
  };

  it('orders groups cash -> bank -> savings -> investment -> debt and sorts accounts within each group', () => {
    const groups = buildGroupedAccountOptions([
      debtAcc,
      invAcc,
      bankB,
      savAcc,
      deletedAcc,
      archivedAcc,
      cashAcc,
      bankA,
    ]);

    expect(groups.map((g) => g.type)).toEqual(['cash', 'bank', 'savings', 'investment', 'debt']);
    expect(groups[1].options.map((o) => o.name)).toEqual(['Banco Unión', 'Mercantil']);
    expect(groups[0].options[0].label).toBe('Wallet (BOB)');
  });

  it('excludes investment accounts when excludeTypes includes investment, unless preserved via includeIds', () => {
    const groups = buildGroupedAccountOptions([cashAcc, bankA, savAcc, invAcc, debtAcc], {
      excludeTypes: ['investment'],
    });
    expect(groups.map((g) => g.type)).toEqual(['cash', 'bank', 'savings', 'debt']);

    const withPreserved = buildGroupedAccountOptions([cashAcc, invAcc, archivedAcc], {
      excludeTypes: ['investment'],
      includeIds: [invAcc.id, archivedAcc.id],
    });
    expect(withPreserved.map((g) => g.type)).toEqual(['cash', 'bank', 'investment']);
  });

  it('excludes specific account IDs and omits empty groups', () => {
    const groups = buildGroupedAccountOptions([cashAcc, bankA], {
      excludeIds: [cashAcc.id],
    });
    expect(groups.map((g) => g.type)).toEqual(['bank']);
    expect(groups[0].options.map((o) => o.id)).toEqual([bankA.id]);
  });
});

describe('computeCategoryMonthRemaining', () => {
  function makePlan(id: string, categoryId: string, year: number, month: number, amount: string): AnnualPlan {
    return {
      id,
      user_id: 'u1',
      category_id: categoryId,
      year,
      month,
      planned_amount: amount,
      is_override: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      deleted_at: null,
    };
  }

  function makeTx(
    id: string,
    type: Transaction['type'],
    categoryId: string | null,
    amount: string,
    date: string,
    frozenRate = '1.00000000',
    deletedAt: string | null = null,
  ): Transaction {
    return {
      id,
      user_id: 'u1',
      type,
      account_id: 'acc-1',
      to_account_id: null,
      category_id: categoryId,
      amount,
      to_amount: null,
      frozen_exchange_rate: frozenRate,
      implicit_rate: null,
      transaction_date: date,
      note: '',
      recurring_template_id: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      deleted_at: deletedAt,
    };
  }

  it('computes positive remaining and negative overspend in base currency for the selected month', () => {
    const plans = [
      makePlan('p1', 'c-food', 2027, 1, '500.00'),
      makePlan('p2', 'c-food', 2027, 2, '200.00'),
    ];
    const txs = [
      makeTx('t1', 'expense', 'c-food', '100.00', '2027-01-05'),
      makeTx('t2', 'expense', 'c-food', '20.00', '2027-01-10', '7.00000000'), // 140 base
      makeTx('t3', 'adjustment', 'c-food', '999.00', '2027-01-12'),
      makeTx('t4', 'valuation', 'c-food', '999.00', '2027-01-12'),
      makeTx('t5', 'expense', 'c-food', '50.00', '2027-01-15', '1.00000000', '2027-01-16T00:00:00.000Z'),
      makeTx('t6', 'expense', 'c-food', '350.00', '2027-02-01'),
    ];

    const jan = computeCategoryMonthRemaining({
      categoryId: 'c-food',
      year: 2027,
      month: 1,
      annualPlans: plans,
      transactions: txs,
    });
    expect(jan).toEqual({ planned: 500, actual: 240, remaining: 260, hasPlan: true });

    const feb = computeCategoryMonthRemaining({
      categoryId: 'c-food',
      year: 2027,
      month: 2,
      annualPlans: plans,
      transactions: txs,
    });
    expect(feb).toEqual({ planned: 200, actual: 350, remaining: -150, hasPlan: true });
  });

  it('handles unplanned categories with and without execution', () => {
    const empty = computeCategoryMonthRemaining({
      categoryId: 'c-other',
      year: 2027,
      month: 1,
      annualPlans: [],
      transactions: [],
    });
    expect(empty).toEqual({ planned: 0, actual: 0, remaining: 0, hasPlan: false });

    const spentUnplanned = computeCategoryMonthRemaining({
      categoryId: 'c-other',
      year: 2027,
      month: 1,
      annualPlans: [],
      transactions: [makeTx('t1', 'expense', 'c-other', '75.50', '2027-01-03')],
    });
    expect(spentUnplanned).toEqual({ planned: 0, actual: 75.5, remaining: -75.5, hasPlan: false });
  });
});
