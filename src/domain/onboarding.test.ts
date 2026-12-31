import { describe, expect, it } from 'vitest';
import type {
  Account,
  AnnualPlan,
  ReconciliationCheckpoint,
  Transaction,
} from '../types/domain';
import { computeOnboardingChecklist } from './onboarding';

const now = '2026-07-01T12:00:00.000Z';

const baseAccount: Account = {
  id: 'acc-1',
  user_id: 'u-1',
  name: 'Main Bank',
  type: 'bank',
  currency_unit: 'BOB',
  precision: 2,
  initial_balance: '1000.00',
  is_archived: false,
  created_at: now,
  updated_at: now,
  deleted_at: null,
};

const basePlan: AnnualPlan = {
  id: 'plan-1',
  user_id: 'u-1',
  category_id: 'cat-1',
  year: 2026,
  month: 7,
  planned_amount: '500.00',
  is_override: false,
  created_at: now,
  updated_at: now,
  deleted_at: null,
};

const baseCheckpoint: ReconciliationCheckpoint = {
  id: 'cp-1',
  user_id: 'u-1',
  account_id: 'acc-1',
  reconciled_at: now,
  system_balance: '1000.00',
  actual_balance: '1000.00',
  difference: '0.00',
  adjustment_transaction_id: null,
  note: '',
  created_at: now,
  updated_at: now,
  deleted_at: null,
};

const baseTx: Transaction = {
  id: 'tx-1',
  user_id: 'u-1',
  type: 'expense',
  account_id: 'acc-1',
  to_account_id: null,
  category_id: 'cat-1',
  amount: '50.00',
  to_amount: null,
  frozen_exchange_rate: '1.00000000',
  implicit_rate: null,
  transaction_date: now,
  note: '',
  recurring_template_id: null,
  created_at: now,
  updated_at: now,
  deleted_at: null,
};

describe('computeOnboardingChecklist', () => {
  it('starts at 0/4 when workspace is empty and currency unconfirmed', () => {
    const res = computeOnboardingChecklist({
      baseCurrencyConfirmed: false,
      accounts: [],
      annualPlans: [],
      transactions: [],
      reconciliationCheckpoints: [],
      year: 2026,
    });
    expect(res.completedCount).toBe(0);
    expect(res.totalCount).toBe(4);
    expect(res.allCompleted).toBe(false);
  });

  it('auto-completes currency step when an active account exists', () => {
    const res = computeOnboardingChecklist({
      baseCurrencyConfirmed: false,
      accounts: [baseAccount],
      annualPlans: [],
      transactions: [],
      reconciliationCheckpoints: [],
      year: 2026,
    });
    expect(res.steps.find((s) => s.id === 'currency')?.completed).toBe(true);
    expect(res.steps.find((s) => s.id === 'accounts')?.completed).toBe(true);
    expect(res.completedCount).toBe(2);
  });

  it('completes all 4 steps via checkpoint without needing a transaction', () => {
    const res = computeOnboardingChecklist({
      baseCurrencyConfirmed: false,
      accounts: [baseAccount],
      annualPlans: [basePlan],
      transactions: [],
      reconciliationCheckpoints: [baseCheckpoint],
      year: 2026,
    });
    expect(res.allCompleted).toBe(true);
    expect(res.completedCount).toBe(4);
  });

  it('ignores zero-amount plans and deleted/archived records', () => {
    const res = computeOnboardingChecklist({
      baseCurrencyConfirmed: true,
      accounts: [{ ...baseAccount, is_archived: true }],
      annualPlans: [{ ...basePlan, planned_amount: '0.00' }],
      transactions: [{ ...baseTx, deleted_at: now }],
      reconciliationCheckpoints: [],
      year: 2026,
    });
    expect(res.completedCount).toBe(1);
    expect(res.steps.find((s) => s.id === 'currency')?.completed).toBe(true);
    expect(res.steps.find((s) => s.id === 'accounts')?.completed).toBe(false);
    expect(res.steps.find((s) => s.id === 'planning')?.completed).toBe(false);
    expect(res.steps.find((s) => s.id === 'first_record')?.completed).toBe(false);
  });
});
