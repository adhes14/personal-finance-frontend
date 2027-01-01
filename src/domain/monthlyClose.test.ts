import { describe, expect, it } from 'vitest';
import type {
  Account,
  AnnualPlan,
  Category,
  MonthlyClosing,
  ReconciliationCheckpoint,
  Transaction,
} from '../types/domain';
import {
  MONTHLY_CLOSE_SCHEMA_VERSION,
  buildMonthlyCloseLineItemsV3,
  buildMonthlyCloseRolloverReview,
  buildMonthlyCloseSnapshot,
  buildMonthlyClosingRecordV3,
  buildUpdatedMonthlyClosingSnapshot,
  computeTotalRolledOver,
  detectMonthlyClosingDrift,
  getRolloverLineKey,
  indexMonthlyClosingsForYear,
  prepareMonthlyCloseRollovers,
  prepareRevertMonthlyCloseRollovers,
  resolveRolloverDecision,
} from './monthlyClose';

const TS = '2026-01-01T00:00:00.000Z';

function makeAccount(
  id: string,
  name: string,
  type: Account['type'],
  initialBalance = '0.00',
  currency = 'BOB',
): Account {
  return {
    id,
    user_id: 'u1',
    name,
    type,
    currency_unit: currency,
    precision: 2,
    initial_balance: initialBalance,
    is_archived: false,
    created_at: TS,
    updated_at: TS,
    deleted_at: null,
  };
}

function makeCat(
  id: string,
  name: string,
  type: Category['type'],
  parentId: string | null = null,
  sortOrder = 10,
): Category {
  return {
    id,
    user_id: 'u1',
    parent_id: parentId,
    name,
    type,
    sort_order: sortOrder,
    is_archived: false,
    created_at: TS,
    updated_at: TS,
    deleted_at: null,
  };
}

function makePlan(
  id: string,
  categoryId: string,
  year: number,
  month: number,
  amount: string,
  flowDirection: AnnualPlan['flow_direction'] = 'default',
  isOverride = false,
): AnnualPlan {
  return {
    id,
    user_id: 'u1',
    category_id: categoryId,
    year,
    month,
    planned_amount: amount,
    is_override: isOverride,
    flow_direction: flowDirection,
    created_at: TS,
    updated_at: TS,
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
    category_id: null,
    amount: '0.00',
    to_amount: null,
    frozen_exchange_rate: '1.00000000',
    implicit_rate: null,
    transaction_date: '2026-03-15T12:00:00.000Z',
    note: '',
    recurring_template_id: null,
    created_at: TS,
    updated_at: TS,
    deleted_at: null,
    ...overrides,
  };
}

describe('monthlyClose V3 domain engine', () => {
  const bank = makeAccount('acc-bank', 'Bank', 'bank', '2000.00');
  const cash = makeAccount('acc-cash', 'Cash', 'cash', '500.00');
  const inv = makeAccount('acc-inv', 'Brokerage', 'investment', '1000.00');
  const debt = makeAccount('acc-debt', 'Credit Card', 'debt', '300.00');
  const accounts = [bank, cash, inv, debt];

  const incP = makeCat('p-inc', 'Income', 'income');
  const incSal = makeCat('c-sal', 'Salary', 'income', incP.id);
  const expP = makeCat('p-exp', 'Living', 'expense');
  const expRent = makeCat('c-rent', 'Rent', 'expense', expP.id, 10);
  const expFood = makeCat('c-food', 'Food', 'expense', expP.id, 20);
  const invP = makeCat('p-inv', 'Investments', 'investment');
  const invEtf = makeCat('c-etf', 'ETF', 'investment', invP.id);
  const debtP = makeCat('p-debt', 'Debts', 'debt');
  const debtCard = makeCat('c-card', 'Card Payment', 'debt', debtP.id);
  const savP = makeCat('p-sav', 'Savings', 'savings');
  const savEf = makeCat('c-ef', 'Emergency', 'savings', savP.id);
  const categories = [
    incP,
    incSal,
    expP,
    expRent,
    expFood,
    invP,
    invEtf,
    debtP,
    debtCard,
    savP,
    savEf,
  ];

  it('builds an exact real-cashflow snapshot including operating & capital flows while excluding valuations and credit-card purchases', () => {
    const txs: Transaction[] = [
      // February activity -> sets March opening savings: 2500 + 1000 = 3500
      makeTx({
        type: 'income',
        account_id: bank.id,
        category_id: incSal.id,
        amount: '1000.00',
        transaction_date: '2026-02-10T12:00:00.000Z',
      }),
      // March operating: +5000 salary, -1800 rent (liquid), -400 food on credit card (non-liquid!)
      makeTx({
        type: 'income',
        account_id: bank.id,
        category_id: incSal.id,
        amount: '5000.00',
        transaction_date: '2026-03-01T12:00:00.000Z',
      }),
      makeTx({
        type: 'expense',
        account_id: bank.id,
        category_id: expRent.id,
        amount: '1800.00',
        transaction_date: '2026-03-05T12:00:00.000Z',
      }),
      makeTx({
        type: 'expense',
        account_id: debt.id,
        category_id: expFood.id,
        amount: '400.00',
        transaction_date: '2026-03-08T12:00:00.000Z',
      }),
      // March capital: +1000 debt disbursement, -500 debt payment, -1200 inv contribution, +300 inv withdrawal
      makeTx({
        type: 'transfer',
        account_id: debt.id,
        to_account_id: bank.id,
        amount: '1000.00',
        to_amount: '1000.00',
        transaction_date: '2026-03-10T12:00:00.000Z',
      }),
      makeTx({
        type: 'transfer',
        account_id: bank.id,
        to_account_id: debt.id,
        category_id: debtCard.id,
        amount: '500.00',
        to_amount: '500.00',
        transaction_date: '2026-03-12T12:00:00.000Z',
      }),
      makeTx({
        type: 'transfer',
        account_id: bank.id,
        to_account_id: inv.id,
        category_id: invEtf.id,
        amount: '1200.00',
        to_amount: '1200.00',
        transaction_date: '2026-03-14T12:00:00.000Z',
      }),
      makeTx({
        type: 'transfer',
        account_id: inv.id,
        to_account_id: bank.id,
        category_id: invEtf.id,
        amount: '300.00',
        to_amount: '300.00',
        transaction_date: '2026-03-20T12:00:00.000Z',
      }),
      // Neutral bank -> cash transfer (0 impact)
      makeTx({
        type: 'transfer',
        account_id: bank.id,
        to_account_id: cash.id,
        amount: '250.00',
        to_amount: '250.00',
        transaction_date: '2026-03-22T12:00:00.000Z',
      }),
      // Market valuation on brokerage (0 impact on liquidity!)
      makeTx({
        type: 'valuation',
        account_id: inv.id,
        amount: '999.00',
        transaction_date: '2026-03-28T12:00:00.000Z',
      }),
    ];

    const checkpoints: ReconciliationCheckpoint[] = [
      {
        id: 'cp-bank',
        user_id: 'u1',
        account_id: bank.id,
        reconciled_at: '2026-03-30T12:00:00.000Z',
        system_balance: '5800.00',
        actual_balance: '5800.00',
        difference: '0.00',
        adjustment_transaction_id: null,
        note: '',
        created_at: TS,
        updated_at: TS,
        deleted_at: null,
      },
      {
        id: 'cp-cash',
        user_id: 'u1',
        account_id: cash.id,
        reconciled_at: '2026-03-30T12:00:00.000Z',
        system_balance: '750.00',
        actual_balance: '750.00',
        difference: '0.00',
        adjustment_transaction_id: null,
        note: '',
        created_at: TS,
        updated_at: TS,
        deleted_at: null,
      },
    ];

    const snap = buildMonthlyCloseSnapshot({
      year: 2026,
      month: 3,
      accounts,
      transactions: txs,
      baseCurrency: 'BOB',
      exchangeRates: [],
      reconciliationCheckpoints: checkpoints,
      now: new Date('2026-03-31T12:00:00.000Z'),
    });

    expect(snap.openingSavings).toBe(3500);
    expect(snap.cashflow.income).toBe(5000);
    expect(snap.cashflow.expenses).toBe(1800); // Credit card 400 excluded from liquid cashflow
    expect(snap.cashflow.operatingNet).toBe(3200);
    expect(snap.cashflow.debtInflows).toBe(1000);
    expect(snap.cashflow.debtOutflows).toBe(500);
    expect(snap.cashflow.investmentInflows).toBe(300);
    expect(snap.cashflow.investmentOutflows).toBe(1200);
    expect(snap.cashflow.capitalNet).toBe(-400); // 1000 - 500 + 300 - 1200
    expect(snap.cashflow.netCashflow).toBe(2800); // 3200 - 400
    expect(snap.fxRevaluation).toBe(0);
    expect(snap.closingSavings).toBe(6300); // 3500 + 2800
    expect(snap.reconciliationStatus.allFresh).toBe(true);
  });

  it('builds pending rollover review across all 5 groups and supports full & partial rollovers across year boundary', () => {
    const plans: AnnualPlan[] = [
      makePlan('p-sal-12', incSal.id, 2026, 12, '5000.00'),
      makePlan('p-rent-12', expRent.id, 2026, 12, '2000.00'),
      makePlan('p-food-12', expFood.id, 2026, 12, '800.00'),
      makePlan('p-etf-out-12', invEtf.id, 2026, 12, '1000.00', 'default'),
      makePlan('p-etf-in-12', invEtf.id, 2026, 12, '600.00', 'inflow'),
      makePlan('p-debt-12', debtCard.id, 2026, 12, '500.00'),
      // Savings category must be ignored in rollovers
      makePlan('p-sav-12', savEf.id, 2026, 12, '400.00'),
      // Existing Jan 2027 plan for Rent (will be incremented)
      makePlan('p-rent-jan', expRent.id, 2027, 1, '2000.00', 'default', false),
    ];

    const txs: Transaction[] = [
      makeTx({
        type: 'income',
        account_id: bank.id,
        category_id: incSal.id,
        amount: '3500.00', // 1500 pending income
        transaction_date: '2026-12-05T12:00:00.000Z',
      }),
      makeTx({
        type: 'expense',
        account_id: bank.id,
        category_id: expRent.id,
        amount: '1500.00', // 500 pending rent
        transaction_date: '2026-12-06T12:00:00.000Z',
      }),
      makeTx({
        type: 'expense',
        account_id: bank.id,
        category_id: expFood.id,
        amount: '950.00', // overspent -> NOT pending
        transaction_date: '2026-12-10T12:00:00.000Z',
      }),
      makeTx({
        type: 'transfer',
        account_id: bank.id,
        to_account_id: inv.id,
        category_id: invEtf.id,
        amount: '600.00', // 400 pending contribution
        to_amount: '600.00',
        transaction_date: '2026-12-12T12:00:00.000Z',
      }),
      makeTx({
        type: 'transfer',
        account_id: inv.id,
        to_account_id: bank.id,
        category_id: invEtf.id,
        amount: '100.00', // 500 pending withdrawal
        to_amount: '100.00',
        transaction_date: '2026-12-14T12:00:00.000Z',
      }),
      makeTx({
        type: 'transfer',
        account_id: bank.id,
        to_account_id: debt.id,
        category_id: debtCard.id,
        amount: '200.00', // 300 pending debt payment
        to_amount: '200.00',
        transaction_date: '2026-12-15T12:00:00.000Z',
      }),
    ];

    const review = buildMonthlyCloseRolloverReview({
      year: 2026,
      month: 12,
      categories,
      annualPlans: plans,
      transactions: txs,
      accounts,
      baseCurrency: 'BOB',
    });

    expect(review.lines.map((l) => l.groupKey)).toEqual([
      'income',
      'expense',
      'investment_outflow',
      'investment_inflow',
      'debt',
    ]);
    expect(review.lines.map((l) => l.pending)).toEqual([1500, 500, 400, 500, 300]);

    // Decisions: partial income (1000 of 1500), full rent (500), full inv inflow (500), discard rest
    const decisions = {
      [getRolloverLineKey(incSal.id, 'default')]: { action: 'rollover' as const, amount: 1000 },
      [getRolloverLineKey(expRent.id, 'default')]: { action: 'rollover' as const, amount: 9999 }, // clamped to 500
      [getRolloverLineKey(invEtf.id, 'inflow')]: { action: 'rollover' as const, amount: 500 },
    };

    expect(resolveRolloverDecision(500, decisions[getRolloverLineKey(expRent.id, 'default')])).toEqual({
      action: 'rollover',
      toRollover: 500,
    });
    expect(computeTotalRolledOver(review.lines, decisions)).toEqual({
      totalRolledOver: 2000,
      rolledCount: 3,
    });

    const items = buildMonthlyCloseLineItemsV3(review.lines, decisions);
    const { plansToSave, itemsWithMeta } = prepareMonthlyCloseRollovers(
      'u1',
      2026,
      12,
      items,
      plans,
      '2026-12-31T23:00:00.000Z',
    );

    expect(plansToSave).toHaveLength(3);
    // Rent existed in Jan 2027 (2000) -> incremented to 2500
    const rentJan = plansToSave.find((p) => p.category_id === expRent.id)!;
    expect(rentJan.id).toBe('p-rent-jan');
    expect(rentJan.year).toBe(2027);
    expect(rentJan.month).toBe(1);
    expect(rentJan.planned_amount).toBe('2500.00');
    expect(rentJan.is_override).toBe(true);

    // Investment inflow was created fresh in Jan 2027 with flow_direction = 'inflow'
    const invInJan = plansToSave.find((p) => p.category_id === invEtf.id)!;
    expect(invInJan.flow_direction).toBe('inflow');
    expect(invInJan.planned_amount).toBe('500.00');
    expect(invInJan.year).toBe(2027);
    expect(invInJan.month).toBe(1);

    // Build V3 closing record & test reopen revert
    const snapshot = buildMonthlyCloseSnapshot({
      year: 2026,
      month: 12,
      accounts,
      transactions: txs,
      baseCurrency: 'BOB',
      exchangeRates: [],
    });
    const closing = buildMonthlyClosingRecordV3({
      userId: 'u1',
      baseCurrency: 'BOB',
      snapshot,
      itemsWithMeta,
      totalRolledOver: 2000,
      note: 'Year-end close',
    });

    expect(closing.schema_version).toBe(MONTHLY_CLOSE_SCHEMA_VERSION);
    expect(closing.savings_transaction_id).toBeNull();
    expect(closing.total_rolled_over).toBe('2000.00');

    const allPlansAfterClose = [
      ...plans.filter((p) => p.id !== 'p-rent-jan'),
      ...plansToSave,
    ];
    const reverted = prepareRevertMonthlyCloseRollovers(closing, allPlansAfterClose);
    expect(reverted.plansToSave).toHaveLength(1);
    expect(reverted.plansToSave[0].id).toBe('p-rent-jan');
    expect(reverted.plansToSave[0].planned_amount).toBe('2000.00');
    expect(reverted.plansToSave[0].is_override).toBe(false);
    // Income and investment inflow plans were newly created -> soft-deleted on reopen
    expect(reverted.planIdsToSoftDelete).toHaveLength(2);
  });

  it('detects post-close drift, refreshes snapshot without losing rollovers, and flags legacy V2 closings', () => {
    const initialTxs: Transaction[] = [
      makeTx({
        type: 'income',
        account_id: bank.id,
        category_id: incSal.id,
        amount: '3000.00',
        transaction_date: '2026-04-05T12:00:00.000Z',
      }),
    ];

    const snap1 = buildMonthlyCloseSnapshot({
      year: 2026,
      month: 4,
      accounts,
      transactions: initialTxs,
      baseCurrency: 'BOB',
      exchangeRates: [],
    });
    const closing = buildMonthlyClosingRecordV3({
      userId: 'u1',
      baseCurrency: 'BOB',
      snapshot: snap1,
      itemsWithMeta: [],
      totalRolledOver: 250,
    });

    expect(detectMonthlyClosingDrift(closing, snap1).hasDrift).toBe(false);

    // Add a late expense to April after closing
    const updatedTxs: Transaction[] = [
      ...initialTxs,
      makeTx({
        type: 'expense',
        account_id: bank.id,
        category_id: expFood.id,
        amount: '200.00',
        transaction_date: '2026-04-28T12:00:00.000Z',
      }),
    ];
    const snap2 = buildMonthlyCloseSnapshot({
      year: 2026,
      month: 4,
      accounts,
      transactions: updatedTxs,
      baseCurrency: 'BOB',
      exchangeRates: [],
    });

    const drift = detectMonthlyClosingDrift(closing, snap2);
    expect(drift.hasDrift).toBe(true);
    expect(drift.isLegacy).toBe(false);
    expect(drift.netDelta).toBe(-200);
    expect(drift.closingDelta).toBe(-200);

    // Refresh updates snapshot numbers and preserves total_rolled_over
    const refreshed = buildUpdatedMonthlyClosingSnapshot(closing, snap2);
    expect(refreshed.net_result).toBe('2800.00');
    expect(refreshed.closing_savings).toBe('5300.00');
    expect(refreshed.total_rolled_over).toBe('250.00');
    expect(detectMonthlyClosingDrift(refreshed, snap2).hasDrift).toBe(false);

    // Legacy V2 closing is always flagged as legacy drift
    const legacyV2: MonthlyClosing = {
      ...closing,
      schema_version: 2,
      closing_savings: undefined,
    };
    const legacyDrift = detectMonthlyClosingDrift(legacyV2, snap2);
    expect(legacyDrift.isLegacy).toBe(true);
    expect(legacyDrift.hasDrift).toBe(true);

    // Indexing closings picks newest active record per month
    const indexed = indexMonthlyClosingsForYear([closing, refreshed], 2026);
    expect(indexed.get(4)?.net_result).toBe('2800.00');
  });
});
