import { describe, expect, it } from 'vitest';
import type { Account, ExchangeRate, ReconciliationCheckpoint } from '../types/domain';
import {
  buildReconciliationRecords,
  calculateReconciliationDifference,
  getAutoAdjustmentType,
  getLatestCheckpointByAccount,
  getReconciliationHealth,
} from './reconciliation';
import { computeAccountBalances } from './transactions';

const USER_ID = 'user-1';
const NOW = '2026-12-28T12:00:00.000Z';

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    user_id: USER_ID,
    name: overrides.name ?? 'Checking',
    type: overrides.type ?? 'bank',
    currency_unit: overrides.currency_unit ?? 'BOB',
    precision: overrides.precision ?? 2,
    initial_balance: overrides.initial_balance ?? '1000.00',
    is_archived: false,
    created_at: NOW,
    updated_at: NOW,
    deleted_at: null,
  };
}

describe('reconciliation domain', () => {
  it('maps account types to adjustment vs valuation per PRD 4.5', () => {
    expect(getAutoAdjustmentType('cash')).toBe('adjustment');
    expect(getAutoAdjustmentType('bank')).toBe('adjustment');
    expect(getAutoAdjustmentType('savings')).toBe('adjustment');
    expect(getAutoAdjustmentType('debt')).toBe('adjustment');
    expect(getAutoAdjustmentType('investment')).toBe('valuation');
  });

  it('calculates difference cleanly without floating-point artifacts', () => {
    const res = calculateReconciliationDifference(100.1, 100.3, 2);
    expect(res.difference).toBe(0.2);
    expect(res.normalizedDifference).toBe('0.20');
    expect(res.isZero).toBe(false);

    const zero = calculateReconciliationDifference(150.00000001, 150.00000001, 8);
    expect(zero.isZero).toBe(true);
    expect(zero.normalizedDifference).toBe('0.00000000');
  });

  it('creates a clean checkpoint without transaction when difference is zero', () => {
    const account = makeAccount({ initial_balance: '500.00' });
    const result = buildReconciliationRecords({
      userId: USER_ID,
      account,
      systemBalance: 500,
      actualBalanceInput: '500.00',
      generateAutoAdjustment: false,
      reconciledAt: NOW,
      baseCurrency: 'BOB',
      exchangeRates: [],
    });

    expect(result.error).toBeUndefined();
    expect(result.adjustmentTransaction).toBeUndefined();
    expect(result.checkpoint?.difference).toBe('0.00');
    expect(result.checkpoint?.adjustment_transaction_id).toBeNull();
  });

  it('blocks confirmation without auto-adjustment when difference is non-zero', () => {
    const account = makeAccount({ initial_balance: '500.00' });
    const result = buildReconciliationRecords({
      userId: USER_ID,
      account,
      systemBalance: 500,
      actualBalanceInput: '480.00',
      generateAutoAdjustment: false,
      baseCurrency: 'BOB',
      exchangeRates: [],
    });

    expect(result.error).toMatch(/balance difference/i);
    expect(result.checkpoint).toBeUndefined();
  });

  it('creates a negative adjustment for bank accounts and reconciles balance exactly', () => {
    const account = makeAccount({ id: 'bank-1', type: 'bank', initial_balance: '1000.00' });
    const result = buildReconciliationRecords({
      userId: USER_ID,
      account,
      systemBalance: 1000,
      actualBalanceInput: '945.50',
      generateAutoAdjustment: true,
      reconciledAt: NOW,
      baseCurrency: 'BOB',
      exchangeRates: [],
      note: 'Bank fee reconciliation',
    });

    expect(result.error).toBeUndefined();
    expect(result.adjustmentTransaction?.type).toBe('adjustment');
    expect(result.adjustmentTransaction?.amount).toBe('-54.50');
    expect(result.adjustmentTransaction?.category_id).toBeNull();
    expect(result.checkpoint?.adjustment_transaction_id).toBe(result.adjustmentTransaction?.id);

    const balances = computeAccountBalances([account], [result.adjustmentTransaction!]);
    expect(balances.get('bank-1')).toBeCloseTo(945.5, 6);
  });

  it('creates an adjustment for debt accounts that aligns the owed balance', () => {
    const debt = makeAccount({ id: 'debt-1', type: 'debt', initial_balance: '2000.00' });
    const result = buildReconciliationRecords({
      userId: USER_ID,
      account: debt,
      systemBalance: 2000,
      actualBalanceInput: '2150.25',
      generateAutoAdjustment: true,
      reconciledAt: NOW,
      baseCurrency: 'BOB',
      exchangeRates: [],
    });

    expect(result.adjustmentTransaction?.type).toBe('adjustment');
    expect(result.adjustmentTransaction?.amount).toBe('150.25');
    const balances = computeAccountBalances([debt], [result.adjustmentTransaction!]);
    expect(balances.get('debt-1')).toBeCloseTo(2150.25, 6);
  });

  it('creates a valuation entry with 8-decimal precision for investment accounts', () => {
    const inv = makeAccount({
      id: 'inv-1',
      type: 'investment',
      currency_unit: 'BTC',
      precision: 8,
      initial_balance: '0.10000000',
    });
    const rates: ExchangeRate[] = [
      {
        id: 'r1',
        user_id: USER_ID,
        from_unit: 'BTC',
        to_unit: 'USD',
        rate: '95000.00000000',
        effective_date: NOW,
        created_at: NOW,
        updated_at: NOW,
        deleted_at: null,
      },
    ];

    const result = buildReconciliationRecords({
      userId: USER_ID,
      account: inv,
      systemBalance: 0.1,
      actualBalanceInput: '0.10250000',
      generateAutoAdjustment: true,
      reconciledAt: NOW,
      baseCurrency: 'USD',
      exchangeRates: rates,
    });

    expect(result.error).toBeUndefined();
    expect(result.adjustmentTransaction?.type).toBe('valuation');
    expect(result.adjustmentTransaction?.amount).toBe('0.00250000');
    expect(result.adjustmentTransaction?.frozen_exchange_rate).toBe('95000.00000000');

    const balances = computeAccountBalances([inv], [result.adjustmentTransaction!]);
    expect(balances.get('inv-1')).toBeCloseTo(0.1025, 8);
  });

  it('requires manual exchange rate if no reference rate exists for foreign currency adjustment', () => {
    const usd = makeAccount({
      id: 'usd-1',
      currency_unit: 'USD',
      initial_balance: '100.00',
    });
    const missing = buildReconciliationRecords({
      userId: USER_ID,
      account: usd,
      systemBalance: 100,
      actualBalanceInput: '110.00',
      generateAutoAdjustment: true,
      baseCurrency: 'BOB',
      exchangeRates: [],
    });
    expect(missing.error).toMatch(/No exchange rate found/i);

    const withManual = buildReconciliationRecords({
      userId: USER_ID,
      account: usd,
      systemBalance: 100,
      actualBalanceInput: '110.00',
      generateAutoAdjustment: true,
      manualFrozenRate: '6.96',
      baseCurrency: 'BOB',
      exchangeRates: [],
    });
    expect(withManual.error).toBeUndefined();
    expect(withManual.adjustmentTransaction?.frozen_exchange_rate).toBe('6.96000000');
  });

  it('selects latest checkpoint per account and classifies health thresholds', () => {
    const cps: ReconciliationCheckpoint[] = [
      {
        id: 'cp-old',
        user_id: USER_ID,
        account_id: 'a1',
        reconciled_at: '2026-11-01T12:00:00.000Z',
        system_balance: '100.00',
        actual_balance: '100.00',
        difference: '0.00',
        adjustment_transaction_id: null,
        note: '',
        created_at: NOW,
        updated_at: NOW,
        deleted_at: null,
      },
      {
        id: 'cp-new',
        user_id: USER_ID,
        account_id: 'a1',
        reconciled_at: '2026-12-20T12:00:00.000Z',
        system_balance: '200.00',
        actual_balance: '200.00',
        difference: '0.00',
        adjustment_transaction_id: null,
        note: '',
        created_at: NOW,
        updated_at: NOW,
        deleted_at: null,
      },
      {
        id: 'cp-del',
        user_id: USER_ID,
        account_id: 'a1',
        reconciled_at: '2026-12-27T12:00:00.000Z',
        system_balance: '300.00',
        actual_balance: '300.00',
        difference: '0.00',
        adjustment_transaction_id: null,
        note: '',
        created_at: NOW,
        updated_at: NOW,
        deleted_at: NOW,
      },
    ];

    const latest = getLatestCheckpointByAccount(cps);
    expect(latest.get('a1')?.id).toBe('cp-new');

    const now = new Date('2026-12-28T12:00:00.000Z');
    expect(getReconciliationHealth(null, now).status).toBe('never');
    expect(getReconciliationHealth('2026-12-28T10:00:00.000Z', now).status).toBe('fresh');
    expect(getReconciliationHealth('2026-12-14T12:00:00.000Z', now).status).toBe('fresh'); // 14d
    expect(getReconciliationHealth('2026-12-10T12:00:00.000Z', now).status).toBe('due'); // 18d
    expect(getReconciliationHealth('2026-11-20T12:00:00.000Z', now).status).toBe('overdue'); // 38d
  });

  it('summarizes liquid reconciliation freshness and builds batch matched checkpoints', async () => {
    const { getLiquidReconciliationSummary, buildBatchMatchedCheckpoints } = await import(
      './reconciliation'
    );
    const cash = makeAccount({ id: 'cash-1', type: 'cash', name: 'Wallet' });
    const bank = makeAccount({ id: 'bank-1', type: 'bank', name: 'Checking' });
    const inv = makeAccount({ id: 'inv-1', type: 'investment', name: 'Broker' });
    const now = new Date('2026-12-28T12:00:00.000Z');

    const cps: ReconciliationCheckpoint[] = [
      {
        id: 'cp-cash',
        user_id: USER_ID,
        account_id: 'cash-1',
        reconciled_at: '2026-12-25T12:00:00.000Z',
        system_balance: '100.00',
        actual_balance: '100.00',
        difference: '0.00',
        adjustment_transaction_id: null,
        note: '',
        created_at: NOW,
        updated_at: NOW,
        deleted_at: null,
      },
    ];

    const summary = getLiquidReconciliationSummary([cash, bank, inv], cps, now);
    expect(summary.totalLiquidAccounts).toBe(2);
    expect(summary.freshCount).toBe(1);
    expect(summary.neverCount).toBe(1);
    expect(summary.allFresh).toBe(false);

    const batch = buildBatchMatchedCheckpoints({
      userId: USER_ID,
      items: [
        { account: cash, systemBalance: 250, actualBalance: 250 },
        { account: bank, systemBalance: 1500, actualBalance: 1490 }, // mismatched -> skipped
      ],
      reconciledAt: NOW,
      note: 'Global Cuadre',
    });
    expect(batch).toHaveLength(1);
    expect(batch[0].account_id).toBe('cash-1');
    expect(batch[0].difference).toBe('0.00');
    expect(batch[0].adjustment_transaction_id).toBeNull();
  });
});
