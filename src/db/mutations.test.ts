import { beforeEach, describe, expect, it } from 'vitest';
import { FinanceDatabase } from './database';
import { saveLocalRecord, softDeleteLocalRecord } from './mutations';
import { wipeLocalDatabase } from './wipe';
import type { Account } from '../types/domain';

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
});
