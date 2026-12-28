import { beforeEach, describe, expect, it } from 'vitest';
import { FinanceDatabase } from './database';
import {
  saveLocalRecord,
  saveLocalRecordsMultiTable,
  softDeleteLocalRecord,
  softDeleteReconciliationAtomically,
  softDeleteTransactionsByIdsAtomically,
} from './mutations';
import { wipeLocalDatabase } from './wipe';
import type { Account, DebtProfile, ReconciliationCheckpoint, Transaction } from '../types/domain';

describe('local mutations and wipe', () => {
  let testDb: FinanceDatabase;

  beforeEach(async () => {
    testDb = new FinanceDatabase(`pf-mutations-${crypto.randomUUID()}`);
    await testDb.open();
  });

  it('writes record and enqueues syncOutbox entry atomically', async () => {
    const account: Account = {
      id: crypto.randomUUID(),
      user_id: crypto.randomUUID(),
      name: 'Main Bank',
      type: 'bank',
      currency_unit: 'USD',
      precision: 2,
      initial_balance: '1500.00',
      is_archived: false,
      created_at: '',
      updated_at: '',
      deleted_at: null,
    };

    const saved = await saveLocalRecord('accounts', account, testDb);
    expect(saved.created_at).not.toBe('');
    expect(saved.updated_at).not.toBe('');

    const stored = await testDb.accounts.get(account.id);
    expect(stored?.name).toBe('Main Bank');

    const outbox = await testDb.syncOutbox.toArray();
    expect(outbox).toHaveLength(1);
    expect(outbox[0].table).toBe('accounts');
    expect(outbox[0].recordId).toBe(account.id);
  });

  it('soft-deletes records and queues update in syncOutbox', async () => {
    const account: Account = {
      id: crypto.randomUUID(),
      user_id: crypto.randomUUID(),
      name: 'Cash Wallet',
      type: 'cash',
      currency_unit: 'BOB',
      precision: 2,
      initial_balance: '200.00',
      is_archived: false,
      created_at: '',
      updated_at: '',
      deleted_at: null,
    };

    await saveLocalRecord('accounts', account, testDb);
    await softDeleteLocalRecord('accounts', account.id, testDb);

    const stored = await testDb.accounts.get(account.id);
    expect(stored?.deleted_at).not.toBeNull();

    const outbox = await testDb.syncOutbox.toArray();
    expect(outbox).toHaveLength(2);
  });

  it('wipes all IndexedDB tables and cached session on logout', async () => {
    const account: Account = {
      id: crypto.randomUUID(),
      user_id: crypto.randomUUID(),
      name: 'Savings',
      type: 'savings',
      currency_unit: 'USD',
      precision: 2,
      initial_balance: '5000.00',
      is_archived: false,
      created_at: '',
      updated_at: '',
      deleted_at: null,
    };
    window.localStorage.setItem('pf_user_session', '{"id":"123"}');
    await saveLocalRecord('accounts', account, testDb);
    await testDb.syncMeta.put({ key: 'last_synced_at', value: '2026-01-01T00:00:00.000Z' });

    await wipeLocalDatabase(testDb);

    expect(await testDb.accounts.count()).toBe(0);
    expect(await testDb.syncOutbox.count()).toBe(0);
    expect(await testDb.syncMeta.count()).toBe(0);
    expect(window.localStorage.getItem('pf_user_session')).toBeNull();
  });

  it('saves and soft-deletes reconciliation checkpoint and adjustment transaction atomically', async () => {
    const userId = crypto.randomUUID();
    const accountId = crypto.randomUUID();
    const txId = crypto.randomUUID();
    const cpId = crypto.randomUUID();
    const now = new Date().toISOString();

    const tx: Transaction = {
      id: txId,
      user_id: userId,
      type: 'adjustment',
      account_id: accountId,
      to_account_id: null,
      category_id: null,
      amount: '-15.00',
      to_amount: null,
      frozen_exchange_rate: '1.00000000',
      implicit_rate: null,
      transaction_date: now,
      note: 'Auto-adjustment',
      recurring_template_id: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    const checkpoint: ReconciliationCheckpoint = {
      id: cpId,
      user_id: userId,
      account_id: accountId,
      reconciled_at: now,
      system_balance: '100.00',
      actual_balance: '85.00',
      difference: '-15.00',
      adjustment_transaction_id: txId,
      note: 'Bank fee',
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    await saveLocalRecordsMultiTable(
      [
        { table: 'transactions', record: tx },
        { table: 'reconciliationCheckpoints', record: checkpoint },
      ],
      testDb,
    );

    expect(await testDb.transactions.get(txId)).toBeDefined();
    expect(await testDb.reconciliationCheckpoints.get(cpId)).toBeDefined();
    expect(await testDb.syncOutbox.count()).toBe(2);

    await softDeleteReconciliationAtomically(cpId, txId, testDb);

    expect((await testDb.transactions.get(txId))?.deleted_at).not.toBeNull();
    expect((await testDb.reconciliationCheckpoints.get(cpId))?.deleted_at).not.toBeNull();
    expect(await testDb.syncOutbox.count()).toBe(4);
  });

  it('soft-deletes grouped debt payment transactions and reverts debt status atomically', async () => {
    const userId = crypto.randomUUID();
    const now = new Date().toISOString();
    const tx1Id = crypto.randomUUID();
    const tx2Id = crypto.randomUUID();
    const dpId = crypto.randomUUID();

    const tx1: Transaction = {
      id: tx1Id,
      user_id: userId,
      type: 'transfer',
      account_id: 'bank',
      to_account_id: 'debt',
      category_id: 'cat-p',
      amount: '1000.00',
      to_amount: '1000.00',
      frozen_exchange_rate: '1.00000000',
      implicit_rate: null,
      transaction_date: now,
      note: 'Principal',
      recurring_template_id: null,
      debt_profile_id: dpId,
      debt_payment_group_id: 'grp1',
      debt_component: 'principal',
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    const tx2: Transaction = {
      id: tx2Id,
      user_id: userId,
      type: 'expense',
      account_id: 'bank',
      to_account_id: null,
      category_id: 'cat-i',
      amount: '50.00',
      to_amount: null,
      frozen_exchange_rate: '1.00000000',
      implicit_rate: null,
      transaction_date: now,
      note: 'Interest',
      recurring_template_id: null,
      debt_profile_id: dpId,
      debt_payment_group_id: 'grp1',
      debt_component: 'interest',
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    const dp: DebtProfile = {
      id: dpId,
      user_id: userId,
      account_id: 'debt',
      name: 'Loan',
      status: 'settled',
      principal_amount: '1000.00',
      annual_interest_rate: '12',
      term_months: 1,
      schedule_type: 'bullet',
      insurance_mode: 'none',
      insurance_value: '0',
      prepayment_mode: 'reduce_installment',
      disbursement_date: now,
      first_payment_date: now,
      disbursement_account_id: 'bank',
      principal_category_id: 'cat-p',
      interest_category_id: 'cat-i',
      insurance_category_id: null,
      link_goal_on_payment: true,
      auto_sync_plan: true,
      settled_at: now,
      note: '',
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    await saveLocalRecordsMultiTable(
      [
        { table: 'transactions', record: tx1 },
        { table: 'transactions', record: tx2 },
        { table: 'debtProfiles', record: dp },
      ],
      testDb,
    );

    const existingDp = (await testDb.debtProfiles.get(dpId))!;
    const revertedDp: DebtProfile = { ...existingDp, status: 'active', settled_at: null };
    await softDeleteTransactionsByIdsAtomically(
      [tx1Id, tx2Id],
      [{ table: 'debtProfiles', record: revertedDp }],
      testDb,
    );

    expect((await testDb.transactions.get(tx1Id))?.deleted_at).not.toBeNull();
    expect((await testDb.transactions.get(tx2Id))?.deleted_at).not.toBeNull();
    expect((await testDb.debtProfiles.get(dpId))?.status).toBe('active');
    expect((await testDb.debtProfiles.get(dpId))?.settled_at).toBeNull();
  });
});

