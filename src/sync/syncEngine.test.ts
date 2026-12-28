import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FinanceDatabase } from '../db/database';
import { saveLocalRecord } from '../db/mutations';
import { EMPTY_SYNC_PAYLOAD, type SyncRequest, type SyncResponse } from '../types/sync';
import type { Account, DebtProfile } from '../types/domain';
import { SyncEngine } from './syncEngine';

function makeAccount(overrides: Partial<Account> = {}): Account {
  const now = new Date('2026-01-10T10:00:00.000Z').toISOString();
  return {
    id: crypto.randomUUID(),
    user_id: crypto.randomUUID(),
    name: 'Checking',
    type: 'bank',
    currency_unit: 'USD',
    precision: 2,
    initial_balance: '100.00',
    is_archived: false,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    ...overrides,
  };
}

describe('SyncEngine', () => {
  let testDb: FinanceDatabase;

  beforeEach(async () => {
    testDb = new FinanceDatabase(`pf-sync-${crypto.randomUUID()}`);
    await testDb.open();
  });

  it('pushes deduplicated outbox deltas, applies LWW pulls, and updates last_synced_at', async () => {
    const account = await saveLocalRecord('accounts', makeAccount({ name: 'v1' }), testDb);
    await saveLocalRecord('accounts', { ...account, name: 'v2' }, testDb);

    const remoteNew = makeAccount({ name: 'Remote BTC', type: 'investment', currency_unit: 'BTC', precision: 8 });
    const serverTime = '2026-01-10T12:00:00.000Z';

    const transport = vi.fn(async (req: SyncRequest): Promise<SyncResponse> => {
      // Two local edits to the same record must be deduplicated into one push entry.
      expect(req.push.accounts).toHaveLength(1);
      expect(req.push.accounts[0].name).toBe('v2');
      return {
        server_time: serverTime,
        pull: {
          ...EMPTY_SYNC_PAYLOAD(),
          accounts: [
            remoteNew,
            // Stale remote version of local account must NOT overwrite newer local record.
            { ...account, name: 'Stale Remote', updated_at: '2020-01-01T00:00:00.000Z' },
          ],
        },
        stats: { pushed_accepted: 1, pushed_ignored: 0, pulled_total: 2 },
      };
    });

    const engine = new SyncEngine(testDb, transport, { isOnline: () => true });
    engine.setActive(true);

    const ok = await engine.syncNow();
    expect(ok).toBe(true);
    expect(transport).toHaveBeenCalledTimes(1);

    expect(await testDb.syncOutbox.count()).toBe(0);
    expect((await testDb.syncMeta.get('last_synced_at'))?.value).toBe(serverTime);
    expect((await testDb.accounts.get(account.id))?.name).toBe('v2');
    expect((await testDb.accounts.get(remoteNew.id))?.name).toBe('Remote BTC');
    expect(engine.getState().status).toBe('synced');
  });

  it('preserves outbox mutations queued while a sync request is in flight', async () => {
    const first = await saveLocalRecord('accounts', makeAccount({ name: 'First' }), testDb);
    let midFlightAccountId = '';

    const transport = vi.fn(async (): Promise<SyncResponse> => {
      // Simulate user editing another record while network request is in flight.
      const second = await saveLocalRecord('accounts', makeAccount({ name: 'Second' }), testDb);
      midFlightAccountId = second.id;
      return {
        server_time: '2026-01-10T12:05:00.000Z',
        pull: EMPTY_SYNC_PAYLOAD(),
        stats: { pushed_accepted: 1, pushed_ignored: 0, pulled_total: 0 },
      };
    });

    const engine = new SyncEngine(testDb, transport, { isOnline: () => true, debounceMs: 60_000 });
    engine.setActive(true);
    await engine.syncNow();
    engine.cancelPendingTimer();

    const remaining = await testDb.syncOutbox.toArray();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].recordId).toBe(midFlightAccountId);
    expect(remaining[0].recordId).not.toBe(first.id);
    expect(engine.getState().status).toBe('pending');
  });

  it('transitions to offline status without calling transport when offline', async () => {
    await saveLocalRecord('accounts', makeAccount(), testDb);
    const transport = vi.fn();

    const engine = new SyncEngine(testDb, transport, { isOnline: () => false });
    engine.setActive(true);

    const ok = await engine.syncNow();
    expect(ok).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    expect(engine.getState().status).toBe('offline');
    expect(engine.getState().pendingCount).toBe(1);
  });

  it('waits 30 seconds of inactivity before firing a debounced sync', async () => {
    await saveLocalRecord('accounts', makeAccount(), testDb);
    const transport = vi.fn(async (): Promise<SyncResponse> => ({
      server_time: '2026-01-10T12:10:00.000Z',
      pull: EMPTY_SYNC_PAYLOAD(),
      stats: { pushed_accepted: 1, pushed_ignored: 0, pulled_total: 0 },
    }));

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const engine = new SyncEngine(testDb, transport, { isOnline: () => true });
      engine.setActive(true);
      engine.scheduleDebouncedSync();

      vi.advanceTimersByTime(15_000);
      expect(transport).not.toHaveBeenCalled();

      vi.advanceTimersByTime(14_999);
      expect(transport).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      await vi.waitFor(() => {
        expect(transport).toHaveBeenCalledTimes(1);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stores only a clean single-line error message when sync fails', async () => {
    const transport = vi.fn(async () => {
      throw new Error('Synchronization failed\ninternal stack trace line');
    });

    const engine = new SyncEngine(testDb, transport, { isOnline: () => true });
    engine.setActive(true);

    const ok = await engine.syncNow();
    expect(ok).toBe(false);
    expect(engine.getState().status).toBe('error');
    expect(engine.getState().lastError).toBe('Synchronization failed');
  });

  it('pushes and pulls debtProfiles cleanly through delta sync', async () => {
    const now = new Date('2026-01-10T10:00:00.000Z').toISOString();
    const dpInput: DebtProfile = {
        id: crypto.randomUUID(),
        user_id: crypto.randomUUID(),
        account_id: crypto.randomUUID(),
        name: 'Short-term 8500',
        status: 'planned',
        principal_amount: '8500.00',
        annual_interest_rate: '0',
        term_months: 3,
        schedule_type: 'bullet',
        insurance_mode: 'none',
        insurance_value: '0',
        prepayment_mode: 'reduce_installment',
        disbursement_date: now,
        first_payment_date: now,
        disbursement_account_id: null,
        principal_category_id: crypto.randomUUID(),
        interest_category_id: null,
        insurance_category_id: null,
        link_goal_on_payment: false,
        auto_sync_plan: true,
        settled_at: null,
        note: '',
        created_at: now,
        updated_at: now,
        deleted_at: null,
    };
    const dp = await saveLocalRecord<DebtProfile>('debtProfiles', dpInput, testDb);

    const remoteUpdatedAt = new Date(Date.parse(dp.updated_at) + 60_000).toISOString();
    const transport = vi.fn(async (req: SyncRequest): Promise<SyncResponse> => {
      expect(req.push.debt_profiles).toHaveLength(1);
      expect(req.push.debt_profiles[0].name).toBe('Short-term 8500');
      return {
        server_time: remoteUpdatedAt,
        pull: {
          ...EMPTY_SYNC_PAYLOAD(),
          debt_profiles: [{ ...dp, status: 'active', updated_at: remoteUpdatedAt }],
        },
        stats: { pushed_accepted: 1, pushed_ignored: 0, pulled_total: 1 },
      };
    });

    const engine = new SyncEngine(testDb, transport, { isOnline: () => true });
    engine.setActive(true);
    expect(await engine.syncNow()).toBe(true);
    expect((await testDb.debtProfiles.get(dp.id))?.status).toBe('active');
  });
});
