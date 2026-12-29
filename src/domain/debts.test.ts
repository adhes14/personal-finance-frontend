import { describe, expect, it } from 'vitest';
import type { Account, AnnualPlan, Category, DebtProfile, ExchangeRate, Transaction } from '../types/domain';
import {
  buildAnnualPlanSyncBatchForDebts,
  buildDebtDeletionWrites,
  buildDebtPaymentTransactions,
  buildDisbursementTransaction,
  computeDebtProgress,
  computePlannedDisbursementsByMonth,
  generateDebtSchedule,
} from './debts';
import { resolveOrBuildFinancingCostCategories } from './defaultCategories';
import { computeAccountBalances } from './transactions';

function makeAccount(
  id: string,
  name: string,
  type: Account['type'],
  unit = 'BOB',
  initialBalance = '0.00',
  precision = 2,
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

function makeDebtProfile(overrides: Partial<DebtProfile> = {}): DebtProfile {
  return {
    id: 'debt-1',
    user_id: 'u1',
    account_id: 'acc-debt-1',
    name: 'Test Loan',
    status: 'planned',
    principal_amount: '8500.00',
    annual_interest_rate: '0',
    term_months: 3,
    schedule_type: 'bullet',
    insurance_mode: 'none',
    insurance_value: '0',
    prepayment_mode: 'reduce_installment',
    disbursement_date: '2026-05-01T12:00:00.000Z',
    first_payment_date: '2026-08-01T12:00:00.000Z',
    disbursement_account_id: 'acc-bank',
    principal_category_id: 'cat-debt-1',
    interest_category_id: 'cat-int',
    insurance_category_id: 'cat-ins',
    link_goal_on_payment: false,
    auto_sync_plan: true,
    settled_at: null,
    note: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
    ...overrides,
  };
}

function makeRate(from: string, to: string, rate: string): ExchangeRate {
  return {
    id: `rate-${from}-${to}`,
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

describe('debts domain engine', () => {
  it('generates exact 0% single-payment (bullet) schedule for Bs 8500', () => {
    const schedule = generateDebtSchedule({
      principalAmount: 8500,
      annualInterestRate: 0,
      termMonths: 3,
      scheduleType: 'bullet',
      insuranceMode: 'none',
      insuranceValue: 0,
      firstPaymentDate: '2026-08-01',
    });

    expect(schedule.installments).toHaveLength(1);
    expect(schedule.installments[0]).toMatchObject({
      date: '2026-08-01',
      principal: 8500,
      interest: 0,
      insurance: 0,
      total: 8500,
      closingBalance: 0,
    });
  });

  it('generates exact 0% equal installments absorbing rounding on last row', () => {
    const schedule = generateDebtSchedule({
      principalAmount: 8500,
      annualInterestRate: 0,
      termMonths: 3,
      scheduleType: 'equal_installments',
      insuranceMode: 'none',
      insuranceValue: 0,
      firstPaymentDate: '2026-05-01',
    });

    expect(schedule.installments).toHaveLength(3);
    expect(schedule.installments[0].principal).toBe(2833.33);
    expect(schedule.installments[1].principal).toBe(2833.33);
    expect(schedule.installments[2].principal).toBe(2833.34);
    expect(schedule.totalPrincipal).toBe(8500);
    expect(schedule.totalInterest).toBe(0);
    expect(schedule.installments[2].closingBalance).toBe(0);
  });

  it('generates french amortization with fixed_monthly and percent_of_balance insurance', () => {
    const fixed = generateDebtSchedule({
      principalAmount: 10000,
      annualInterestRate: 12, // 1% monthly
      termMonths: 6,
      scheduleType: 'french',
      insuranceMode: 'fixed_monthly',
      insuranceValue: 25,
      firstPaymentDate: '2026-02-01',
    });

    expect(fixed.installments).toHaveLength(6);
    expect(fixed.totalPrincipal).toBe(10000);
    expect(fixed.totalInsurance).toBe(150);
    expect(fixed.installments[0].interest).toBe(100);
    expect(fixed.installments[5].closingBalance).toBe(0);

    const pct = generateDebtSchedule({
      principalAmount: 10000,
      annualInterestRate: 12,
      termMonths: 6,
      scheduleType: 'french',
      insuranceMode: 'percent_of_balance',
      insuranceValue: 0.5, // 0.5% monthly on opening balance
      firstPaymentDate: '2026-02-01',
    });
    expect(pct.installments[0].insurance).toBe(50);
    expect(pct.installments[5].insurance).toBeLessThan(pct.installments[0].insurance);
  });

  it('generates german (constant principal), interest_only, and interest-bearing bullet schedules', () => {
    const german = generateDebtSchedule({
      principalAmount: 12000,
      annualInterestRate: 12,
      termMonths: 4,
      scheduleType: 'german',
      insuranceMode: 'none',
      insuranceValue: 0,
      firstPaymentDate: '2026-03-01',
    });
    expect(german.installments.map((r) => r.principal)).toEqual([3000, 3000, 3000, 3000]);
    expect(german.installments[0].total).toBeGreaterThan(german.installments[3].total);
    expect(german.totalPrincipal).toBe(12000);

    const io = generateDebtSchedule({
      principalAmount: 10000,
      annualInterestRate: 12,
      termMonths: 3,
      scheduleType: 'interest_only',
      insuranceMode: 'none',
      insuranceValue: 0,
      firstPaymentDate: '2026-03-01',
    });
    expect(io.installments.map((r) => r.principal)).toEqual([0, 0, 10000]);
    expect(io.installments.map((r) => r.interest)).toEqual([100, 100, 100]);

    const bullet = generateDebtSchedule({
      principalAmount: 10000,
      annualInterestRate: 12,
      termMonths: 3,
      scheduleType: 'bullet',
      insuranceMode: 'none',
      insuranceValue: 0,
      firstPaymentDate: '2026-06-01',
    });
    expect(bullet.installments).toHaveLength(1);
    expect(bullet.installments[0].principal).toBe(10000);
    expect(bullet.installments[0].interest).toBe(300);
    expect(bullet.installments[0].total).toBe(10300);
  });

  it('handles full planned -> disburse -> settle lifecycle for Bs 8500 interest-free bullet without budget noise', () => {
    const bank = makeAccount('acc-bank', 'Main Bank', 'bank', 'BOB', '2000.00');
    const debtAcc = makeAccount('acc-debt-1', 'Loan 8500', 'debt', 'BOB', '0.00');
    const profile = makeDebtProfile({ link_goal_on_payment: false });

    // 1. Before disbursement: planned disbursements reported separately, balances untouched
    const planned = computePlannedDisbursementsByMonth([profile], [bank, debtAcc], 2026, 'BOB', []);
    expect(planned.annualTotal).toBe(8500);
    expect(planned.monthlyTotals[4]).toBe(8500); // May (index 4)

    let balances = computeAccountBalances([bank, debtAcc], []);
    expect(balances.get(bank.id)).toBe(2000);
    expect(balances.get(debtAcc.id)).toBe(0);

    // 2. Confirm disbursement
    const disb = buildDisbursementTransaction({
      userId: 'u1',
      profile,
      debtAccount: debtAcc,
      destinationAccount: bank,
      amount: '8500',
      date: '2026-05-02',
      baseCurrency: 'BOB',
      exchangeRates: [],
    });
    expect(disb.error).toBeUndefined();
    expect(disb.updatedProfile?.status).toBe('active');
    expect(disb.transaction?.category_id).toBeNull();
    expect(disb.transaction?.debt_component).toBe('disbursement');

    const txs: Transaction[] = [disb.transaction!];
    balances = computeAccountBalances([bank, debtAcc], txs);
    expect(balances.get(bank.id)).toBe(10500);
    expect(balances.get(debtAcc.id)).toBe(8500);

    // 3. Full payoff with Goal Category disabled
    const settle = buildDebtPaymentTransactions({
      userId: 'u1',
      profile: disb.updatedProfile!,
      debtAccount: debtAcc,
      sourceAccount: bank,
      principalAmount: '8500',
      interestAmount: '0',
      insuranceAmount: '0',
      date: '2026-08-01',
      linkGoalCategory: false,
      settleDebt: true,
      archiveAccountOnSettle: true,
      baseCurrency: 'BOB',
      exchangeRates: [],
    });
    expect(settle.error).toBeUndefined();
    expect(settle.transactions).toHaveLength(1);
    expect(settle.transactions![0].category_id).toBeNull();
    expect(settle.updatedProfile?.status).toBe('settled');
    expect(settle.updatedAccount?.is_archived).toBe(true);

    txs.push(...settle.transactions!);
    balances = computeAccountBalances([bank, debtAcc], txs);
    expect(balances.get(bank.id)).toBe(2000);
    expect(balances.get(debtAcc.id)).toBe(0);
  });

  it('recalculates remaining schedule after prepayment using reduce_installment and reduce_term', () => {
    const bank = makeAccount('acc-bank', 'Bank', 'bank', 'BOB', '20000.00');
    const debtAcc = makeAccount('acc-debt-1', 'Loan', 'debt', 'BOB', '10000.00');
    const baseProfile = makeDebtProfile({
      status: 'active',
      principal_amount: '10000.00',
      annual_interest_rate: '12',
      term_months: 10,
      schedule_type: 'german',
      first_payment_date: '2026-01-01',
      link_goal_on_payment: true,
      prepayment_mode: 'reduce_installment',
    });

    const pay = buildDebtPaymentTransactions({
      userId: 'u1',
      profile: baseProfile,
      debtAccount: debtAcc,
      sourceAccount: bank,
      principalAmount: '4000', // extra prepayment (base was 1000)
      interestAmount: '100',
      insuranceAmount: '0',
      date: '2026-01-05',
      linkGoalCategory: true,
      baseCurrency: 'BOB',
      exchangeRates: [],
    });
    const txs = pay.transactions!;

    const reduceInstallment = computeDebtProgress(baseProfile, [bank, debtAcc], txs);
    expect(reduceInstallment.remainingPrincipal).toBe(6000);
    expect(reduceInstallment.remainingSchedule).toHaveLength(9);
    expect(reduceInstallment.nextInstallment?.principal).toBeCloseTo(666.67, 2);

    const reduceTerm = computeDebtProgress(
      { ...baseProfile, prepayment_mode: 'reduce_term' },
      [bank, debtAcc],
      txs,
    );
    expect(reduceTerm.remainingPrincipal).toBe(6000);
    expect(reduceTerm.remainingSchedule).toHaveLength(6); // 6 x 1000
    expect(reduceTerm.nextInstallment?.principal).toBe(1000);
  });

  it('syncs dedicated principal subcategories and sums shared interest/insurance across debts while respecting overrides', () => {
    const bank = makeAccount('acc-bank', 'Bank', 'bank', 'BOB', '50000');
    const d1Acc = makeAccount('acc-d1', 'Loan A', 'debt', 'BOB', '12000');
    const d2Acc = makeAccount('acc-d2', 'Loan B (USD)', 'debt', 'USD', '1000');

    const p1 = makeDebtProfile({
      id: 'd1',
      account_id: d1Acc.id,
      name: 'Loan A',
      status: 'active',
      principal_amount: '12000',
      annual_interest_rate: '12',
      term_months: 4,
      schedule_type: 'german',
      insurance_mode: 'fixed_monthly',
      insurance_value: '20',
      first_payment_date: '2026-03-01',
      principal_category_id: 'cat-d1',
      interest_category_id: 'cat-int',
      insurance_category_id: 'cat-ins',
      link_goal_on_payment: true,
    });

    const p2 = makeDebtProfile({
      id: 'd2',
      account_id: d2Acc.id,
      name: 'Loan B',
      status: 'planned',
      principal_amount: '1000',
      annual_interest_rate: '0',
      term_months: 2,
      schedule_type: 'equal_installments',
      insurance_mode: 'fixed_monthly',
      insurance_value: '10',
      disbursement_date: '2026-02-15T12:00:00Z',
      first_payment_date: '2026-03-01',
      principal_category_id: 'cat-d2',
      interest_category_id: 'cat-int',
      insurance_category_id: 'cat-ins',
      link_goal_on_payment: true,
    });

    const existingOverride: AnnualPlan = {
      id: 'plan-override',
      user_id: 'u1',
      category_id: 'cat-d1',
      year: 2026,
      month: 3,
      planned_amount: '9999.00',
      is_override: true,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      deleted_at: null,
    };

    const res = buildAnnualPlanSyncBatchForDebts({
      userId: 'u1',
      debtProfiles: [p1, p2],
      accounts: [bank, d1Acc, d2Acc],
      transactions: [],
      existingPlans: [existingOverride],
      baseCurrency: 'BOB',
      exchangeRates: [makeRate('USD', 'BOB', '7.00')],
      overwriteOverrides: false,
    });

    expect(res.skippedOverrides).toBe(1);
    expect(res.missingRateUnits).toEqual([]);

    // Loan B March principal: 500 USD * 7 = 3500 BOB
    const d2Mar = res.records.find((r) => r.category_id === 'cat-d2' && r.month === 3);
    expect(d2Mar?.planned_amount).toBe('3500.00');

    // Shared insurance March: 20 BOB (Loan A) + 10 USD * 7 (Loan B) = 90 BOB
    const insMar = res.records.find((r) => r.category_id === 'cat-ins' && r.month === 3);
    expect(insMar?.planned_amount).toBe('90.00');
  });

  it('resolves or builds Financing Costs -> Loan Interest and Debt Insurance atomically', () => {
    const res1 = resolveOrBuildFinancingCostCategories('u1', [], '2026-01-01T00:00:00Z');
    expect(res1.created).toHaveLength(3);
    expect(res1.parent.name).toBe('Financing Costs');
    expect(res1.interest.name).toBe('Loan Interest');
    expect(res1.insurance.name).toBe('Debt Insurance');
    expect(res1.interest.parent_id).toBe(res1.parent.id);
    expect(res1.insurance.parent_id).toBe(res1.parent.id);

    const res2 = resolveOrBuildFinancingCostCategories('u1', res1.created, '2026-01-02T00:00:00Z');
    expect(res2.created).toHaveLength(0);
    expect(res2.interest.id).toBe(res1.interest.id);
    expect(res2.insurance.id).toBe(res1.insurance.id);
  });

  it('keeps 0% bullet principal out of plan when unlinked while still syncing insurance', () => {
    const dAcc = makeAccount('acc-d1', 'Zero Bullet', 'debt', 'BOB', '0.00');
    const profile = makeDebtProfile({
      id: 'debt-b',
      account_id: 'acc-d1',
      principal_amount: '6000.00',
      annual_interest_rate: '0',
      term_months: 3,
      schedule_type: 'bullet',
      insurance_mode: 'fixed_monthly',
      insurance_value: '25',
      first_payment_date: '2026-06-01T12:00:00.000Z',
      principal_category_id: 'cat-d1',
      insurance_category_id: 'cat-ins',
      link_goal_on_payment: false,
    });

    const res = buildAnnualPlanSyncBatchForDebts({
      userId: 'u1',
      debtProfiles: [profile],
      accounts: [dAcc],
      transactions: [],
      existingPlans: [],
      baseCurrency: 'BOB',
      exchangeRates: [],
    });

    expect(res.records.find((r) => r.category_id === 'cat-d1')).toBeUndefined();
    const insJun = res.records.find((r) => r.category_id === 'cat-ins' && r.month === 6);
    expect(insJun?.planned_amount).toBe('75.00'); // 25 * 3 months
  });

  it('buildDebtDeletionWrites deletes profile, account, subcategory, linked txs, and recalculates shared plans', () => {
    const d1Acc = makeAccount('acc-d1', 'Loan A', 'debt', 'BOB', '1000.00');
    const d2Acc = makeAccount('acc-d2', 'Loan B', 'debt', 'BOB', '2000.00');
    const makeCat = (id: string, name: string, type: Category['type']): Category => ({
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
    });
    const catD1 = makeCat('cat-d1', 'Loan A', 'debt');
    const catD2 = makeCat('cat-d2', 'Loan B', 'debt');
    const catInt = makeCat('cat-int', 'Loan Interest', 'expense');
    const catIns = makeCat('cat-ins', 'Debt Insurance', 'expense');

    const p1 = makeDebtProfile({
      id: 'd1',
      account_id: 'acc-d1',
      status: 'active',
      principal_amount: '1000.00',
      annual_interest_rate: '0',
      term_months: 1,
      schedule_type: 'equal_installments',
      insurance_mode: 'fixed_monthly',
      insurance_value: '20',
      first_payment_date: '2026-04-01T12:00:00.000Z',
      principal_category_id: 'cat-d1',
      interest_category_id: 'cat-int',
      insurance_category_id: 'cat-ins',
      link_goal_on_payment: true,
    });
    const p2 = makeDebtProfile({
      id: 'd2',
      account_id: 'acc-d2',
      status: 'active',
      principal_amount: '2000.00',
      annual_interest_rate: '0',
      term_months: 1,
      schedule_type: 'equal_installments',
      insurance_mode: 'fixed_monthly',
      insurance_value: '50',
      first_payment_date: '2026-04-01T12:00:00.000Z',
      principal_category_id: 'cat-d2',
      interest_category_id: 'cat-int',
      insurance_category_id: 'cat-ins',
      link_goal_on_payment: true,
    });

    const tx1: Transaction = {
      id: 'tx-1',
      user_id: 'u1',
      type: 'transfer',
      account_id: 'bank',
      to_account_id: 'acc-d1',
      category_id: 'cat-d1',
      amount: '100.00',
      to_amount: '100.00',
      frozen_exchange_rate: '1',
      implicit_rate: null,
      transaction_date: '2026-03-01T12:00:00Z',
      note: 'Payment',
      recurring_template_id: null,
      debt_profile_id: 'd1',
      debt_payment_group_id: 'g1',
      debt_component: 'principal',
      created_at: '2026-03-01T00:00:00Z',
      updated_at: '2026-03-01T00:00:00Z',
      deleted_at: null,
    };

    const existingPlans: AnnualPlan[] = [
      {
        id: 'pl-d1',
        user_id: 'u1',
        category_id: 'cat-d1',
        year: 2026,
        month: 4,
        planned_amount: '900.00',
        is_override: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        deleted_at: null,
      },
      {
        id: 'pl-ins',
        user_id: 'u1',
        category_id: 'cat-ins',
        year: 2026,
        month: 4,
        planned_amount: '70.00',
        is_override: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        deleted_at: null,
      },
    ];

    const res = buildDebtDeletionWrites({
      userId: 'u1',
      profile: p1,
      mode: 'delete_all',
      accounts: [d1Acc, d2Acc],
      categories: [catD1, catD2, catInt, catIns],
      debtProfiles: [p1, p2],
      annualPlans: existingPlans,
      transactions: [tx1],
      baseCurrency: 'BOB',
      exchangeRates: [],
      now: '2026-03-15T00:00:00Z',
    });

    expect(res.deletedAccount).toBe(true);
    expect(res.deletedCategory).toBe(true);
    expect(res.deletedTransactionCount).toBe(1);
    expect(res.writes.find((w) => w.table === 'accounts' && w.record.id === 'acc-d1')?.record.deleted_at).not.toBeNull();
    expect(res.writes.find((w) => w.table === 'categories' && w.record.id === 'cat-d1')?.record.deleted_at).not.toBeNull();
    expect(res.writes.find((w) => w.table === 'transactions' && w.record.id === 'tx-1')?.record.deleted_at).not.toBeNull();
    expect(res.writes.find((w) => w.table === 'annualPlans' && w.record.id === 'pl-d1')?.record.deleted_at).not.toBeNull();

    // Shared insurance keeps Loan B's 50 BOB
    const updatedIns = res.writes.find((w) => w.table === 'annualPlans' && w.record.id === 'pl-ins')?.record as AnnualPlan;
    expect(updatedIns.planned_amount).toBe('50.00');

    // Archive mode preserves transactions and settles profile
    const arch = buildDebtDeletionWrites({
      userId: 'u1',
      profile: p1,
      mode: 'archive',
      accounts: [d1Acc, d2Acc],
      categories: [catD1, catD2, catInt, catIns],
      debtProfiles: [p1, p2],
      annualPlans: existingPlans,
      transactions: [tx1],
      baseCurrency: 'BOB',
      exchangeRates: [],
      currentYearMonth: { year: 2026, month: 3 },
      now: '2026-03-15T00:00:00Z',
    });
    expect(arch.deletedTransactionCount).toBe(0);
    expect((arch.writes.find((w) => w.table === 'debtProfiles')?.record as DebtProfile).status).toBe('settled');
    expect((arch.writes.find((w) => w.table === 'accounts')?.record as Account).is_archived).toBe(true);
    expect((arch.writes.find((w) => w.table === 'annualPlans' && w.record.id === 'pl-d1')?.record as AnnualPlan).planned_amount).toBe('0.00');
  });
});
