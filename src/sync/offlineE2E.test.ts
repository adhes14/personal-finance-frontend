import { describe, expect, it, vi } from 'vitest';
import { FinanceDatabase } from '../db/database';
import { saveLocalRecord } from '../db/mutations';
import { wipeLocalDatabase } from '../db/wipe';
import { computeDashboardMetrics } from '../domain/dashboard';
import type {
  Account,
  AnnualPlan,
  Category,
  DebtProfile,
  ReconciliationCheckpoint,
  SyncableRecord,
  Transaction,
} from '../types/domain';
import { EMPTY_SYNC_PAYLOAD, type SyncPayload, type SyncRequest, type SyncResponse } from '../types/sync';
import { SyncEngine } from './syncEngine';

const PAYLOAD_KEYS: Array<keyof SyncPayload> = [
  'accounts',
  'exchange_rates',
  'categories',
  'annual_plans',
  'transactions',
  'debt_profiles',
  'recurring_templates',
  'reconciliation_checkpoints',
];

/**
 * In-memory LWW server mirroring the Go backend's POST /api/v1/sync semantics:
 * - Record-level Last-Write-Wins based on UTC updated_at timestamp.
 * - Tracks server_updated_at monotonically so pull returns deltas since last_synced_at.
 * - Strictly isolated per user.
 */
class InMemoryLwwServer {
  private clockMs = Date.parse('2026-06-01T10:00:00.000Z');
  private stores = new Map<keyof SyncPayload, Map<string, SyncableRecord>>();
  public requestCount = 0;
  public lastRequest: SyncRequest | null = null;

  constructor() {
    for (const key of PAYLOAD_KEYS) {
      this.stores.set(key, new Map());
    }
  }

  private nextServerTime(): string {
    this.clockMs += 1000;
    return new Date(this.clockMs).toISOString();
  }

  sync(req: SyncRequest): SyncResponse {
    this.requestCount += 1;
    this.lastRequest = req;

    const serverTime = this.nextServerTime();
    let accepted = 0;
    let ignored = 0;

    for (const key of PAYLOAD_KEYS) {
      const store = this.stores.get(key)!;
      const incoming = req.push[key] as SyncableRecord[];
      for (const item of incoming) {
        const existing = store.get(item.id);
        if (!existing || Date.parse(item.updated_at) >= Date.parse(existing.updated_at)) {
          store.set(item.id, { ...item, server_updated_at: serverTime });
          accepted += 1;
        } else {
          ignored += 1;
        }
      }
    }

    const sinceMs = req.last_synced_at ? Date.parse(req.last_synced_at) : -Infinity;
    const pull = EMPTY_SYNC_PAYLOAD();
    let pulledTotal = 0;

    for (const key of PAYLOAD_KEYS) {
      const store = this.stores.get(key)!;
      const rows: SyncableRecord[] = [];
      for (const record of store.values()) {
        const serverMs = Date.parse(record.server_updated_at ?? record.updated_at);
        if (serverMs > sinceMs) {
          rows.push({ ...record });
        }
      }
      (pull[key] as SyncableRecord[]) = rows;
      pulledTotal += rows.length;
    }

    return {
      server_time: serverTime,
      pull,
      stats: {
        pushed_accepted: accepted,
        pushed_ignored: ignored,
        pulled_total: pulledTotal,
      },
    };
  }
}

function makeDb(): FinanceDatabase {
  return new FinanceDatabase(`pf-e2e-${crypto.randomUUID()}`);
}

describe('Phase 5 Offline QA & Multi-Device LWW E2E', () => {
  it('supports full airplane-mode authoring, client-side dashboard math, and batched sync on reconnect', async () => {
    const server = new InMemoryLwwServer();
    const db = makeDb();
    await db.open();

    let online = false;
    const transport = vi.fn(async (req: SyncRequest) => server.sync(req));
    const engine = new SyncEngine(db, transport, {
      isOnline: () => online,
      debounceMs: 60_000,
    });
    engine.setActive(true);

    const userId = crypto.randomUUID();
    const t0 = '2026-06-01T12:00:00.000Z';

    // Offline mutations across accounts, categories, annual plans, transactions, debts, checkpoints.
    const bank = await saveLocalRecord<Account>(
      'accounts',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        name: 'Primary Bank',
        type: 'bank',
        currency_unit: 'USD',
        precision: 2,
        initial_balance: '1000.00',
        is_archived: false,
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    const debtAcc = await saveLocalRecord<Account>(
      'accounts',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        name: 'Laptop Loan',
        type: 'debt',
        currency_unit: 'USD',
        precision: 2,
        initial_balance: '0.00',
        is_archived: false,
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    const salaryCat = await saveLocalRecord<Category>(
      'categories',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        parent_id: null,
        name: 'Salary',
        type: 'income',
        sort_order: 1,
        is_archived: false,
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    const foodCat = await saveLocalRecord<Category>(
      'categories',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        parent_id: null,
        name: 'Food',
        type: 'expense',
        sort_order: 2,
        is_archived: false,
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    const debtCat = await saveLocalRecord<Category>(
      'categories',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        parent_id: null,
        name: 'Personal Loans',
        type: 'debt',
        sort_order: 3,
        is_archived: false,
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    await saveLocalRecord<AnnualPlan>(
      'annualPlans',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        category_id: salaryCat.id,
        year: 2026,
        month: 6,
        planned_amount: '2500.00',
        is_override: false,
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    await saveLocalRecord<AnnualPlan>(
      'annualPlans',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        category_id: foodCat.id,
        year: 2026,
        month: 6,
        planned_amount: '500.00',
        is_override: false,
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    const incomeTx = await saveLocalRecord<Transaction>(
      'transactions',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        type: 'income',
        account_id: bank.id,
        to_account_id: null,
        category_id: salaryCat.id,
        amount: '2500.00',
        to_amount: null,
        frozen_exchange_rate: '1',
        implicit_rate: null,
        transaction_date: '2026-06-02',
        note: 'June Salary',
        recurring_template_id: null,
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    await saveLocalRecord<Transaction>(
      'transactions',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        type: 'expense',
        account_id: bank.id,
        to_account_id: null,
        category_id: foodCat.id,
        amount: '150.00',
        to_amount: null,
        frozen_exchange_rate: '1',
        implicit_rate: null,
        transaction_date: '2026-06-03',
        note: 'Groceries',
        recurring_template_id: null,
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    // Edit same account twice offline to assert deduplication on reconnect.
    await saveLocalRecord<Account>('accounts', { ...bank, name: 'Primary Checking (edited)' }, db);

    await saveLocalRecord<DebtProfile>(
      'debtProfiles',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        account_id: debtAcc.id,
        name: 'Laptop Loan',
        status: 'planned',
        principal_amount: '1200.00',
        annual_interest_rate: '0',
        term_months: 6,
        schedule_type: 'equal_installments',
        insurance_mode: 'none',
        insurance_value: '0',
        prepayment_mode: 'reduce_installment',
        disbursement_date: '2026-06-15',
        first_payment_date: '2026-07-15',
        disbursement_account_id: bank.id,
        principal_category_id: debtCat.id,
        interest_category_id: null,
        insurance_category_id: null,
        link_goal_on_payment: true,
        auto_sync_plan: true,
        settled_at: null,
        note: '',
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    await saveLocalRecord<ReconciliationCheckpoint>(
      'reconciliationCheckpoints',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        account_id: bank.id,
        reconciled_at: t0,
        system_balance: '3350.00',
        actual_balance: '3350.00',
        difference: '0.00',
        adjustment_transaction_id: null,
        note: 'All good offline',
        created_at: t0,
        updated_at: t0,
        deleted_at: null,
      },
      db,
    );

    // Attempt manual sync while offline: must NOT call backend.
    const syncedOffline = await engine.syncNow();
    expect(syncedOffline).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    expect(engine.getState().status).toBe('offline');
    expect(engine.getState().pendingCount).toBe(12);

    // Dashboard computation must work 100% client-side while offline.
    const metrics = computeDashboardMetrics({
      period: { mode: 'specific_month', year: 2026, month: 6 },
      baseCurrency: 'USD',
      accounts: await db.accounts.toArray(),
      categories: await db.categories.toArray(),
      annualPlans: await db.annualPlans.toArray(),
      transactions: await db.transactions.toArray(),
      debtProfiles: await db.debtProfiles.toArray(),
      exchangeRates: [],
      reconciliationCheckpoints: await db.reconciliationCheckpoints.toArray(),
      now: new Date('2026-06-05T00:00:00.000Z'),
    });
    expect(metrics.kpis.incomeActual).toBe(2500);
    expect(metrics.kpis.expenseActual).toBe(150);
    expect(metrics.kpis.netBalanceActual).toBe(2350);
    expect(incomeTx.amount).toBe('2500.00');

    // Reconnect: triggers a single batched POST /sync with deduplicated account edit.
    online = true;
    engine.handleOnlineStatusChange(true);
    await vi.waitFor(() => {
      expect(engine.getState().status).toBe('synced');
    });

    expect(transport).toHaveBeenCalledTimes(1);
    expect(server.requestCount).toBe(1);
    expect(server.lastRequest?.push.accounts).toHaveLength(2);
    expect(
      server.lastRequest?.push.accounts.find((a) => a.id === bank.id)?.name,
    ).toBe('Primary Checking (edited)');
    expect(await db.syncOutbox.count()).toBe(0);
    expect((await db.syncMeta.get('last_synced_at'))?.value).toBeTruthy();
  });

  it('converges across two offline devices using record-level LWW and tombstone precedence', async () => {
    const server = new InMemoryLwwServer();
    const dbA = makeDb();
    const dbB = makeDb();
    await Promise.all([dbA.open(), dbB.open()]);

    const engineA = new SyncEngine(dbA, async (req) => server.sync(req), {
      isOnline: () => true,
      debounceMs: 60_000,
    });
    const engineB = new SyncEngine(dbB, async (req) => server.sync(req), {
      isOnline: () => true,
      debounceMs: 60_000,
    });
    engineA.setActive(true);
    engineB.setActive(true);

    const userId = crypto.randomUUID();
    const baseTime = '2026-06-01T08:00:00.000Z';

    // Device A creates initial account & transaction, syncs to server, Device B pulls them.
    const account = await saveLocalRecord<Account>(
      'accounts',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        name: 'Shared Wallet',
        type: 'cash',
        currency_unit: 'USD',
        precision: 2,
        initial_balance: '100.00',
        is_archived: false,
        created_at: baseTime,
        updated_at: baseTime,
        deleted_at: null,
      },
      dbA,
    );
    const tx = await saveLocalRecord<Transaction>(
      'transactions',
      {
        id: crypto.randomUUID(),
        user_id: userId,
        type: 'expense',
        account_id: account.id,
        to_account_id: null,
        category_id: null,
        amount: '20.00',
        to_amount: null,
        frozen_exchange_rate: '1',
        implicit_rate: null,
        transaction_date: '2026-06-01',
        note: 'Coffee',
        recurring_template_id: null,
        created_at: baseTime,
        updated_at: baseTime,
        deleted_at: null,
      },
      dbA,
    );

    await engineA.syncNow();
    await engineB.syncNow();

    expect((await dbB.accounts.get(account.id))?.name).toBe('Shared Wallet');
    expect((await dbB.transactions.get(tx.id))?.note).toBe('Coffee');

    const createdMs = Math.max(Date.parse(account.updated_at), Date.parse(tx.updated_at));
    const ts = (offsetSec: number) => new Date(createdMs + offsetSec * 1000).toISOString();
    const tAEditAcc = ts(60);
    const tBEditTx = ts(120);
    const tBEditAcc = ts(300);
    const tADelTx = ts(600);

    // Both devices go offline logically and make conflicting edits:
    // - Account: Device B edits LATER (+300s) than Device A (+60s) -> Device B wins.
    // - Transaction: Device A soft-deletes LATER (+600s) than Device B edits (+120s) -> tombstone wins.
    const accA: Account = {
      ...account,
      name: 'Device A Edit (older)',
      updated_at: tAEditAcc,
    };
    await dbA.accounts.put(accA);
    await dbA.syncOutbox.add({ table: 'accounts', recordId: accA.id, queuedAt: accA.updated_at });

    const accB: Account = {
      ...account,
      name: 'Device B Edit (newer)',
      updated_at: tBEditAcc,
    };
    await dbB.accounts.put(accB);
    await dbB.syncOutbox.add({ table: 'accounts', recordId: accB.id, queuedAt: accB.updated_at });

    const txB: Transaction = {
      ...tx,
      note: 'Coffee edited on B (older)',
      updated_at: tBEditTx,
    };
    await dbB.transactions.put(txB);
    await dbB.syncOutbox.add({ table: 'transactions', recordId: txB.id, queuedAt: txB.updated_at });

    const txADel: Transaction = {
      ...tx,
      updated_at: tADelTx,
      deleted_at: tADelTx,
    };
    await dbA.transactions.put(txADel);
    await dbA.syncOutbox.add({ table: 'transactions', recordId: txADel.id, queuedAt: txADel.updated_at });

    // Sync Device A first, then Device B, then Device A pulls final convergence.
    await engineA.syncNow();
    await engineB.syncNow();
    await engineA.syncNow();

    expect((await dbA.accounts.get(account.id))?.name).toBe('Device B Edit (newer)');
    expect((await dbB.accounts.get(account.id))?.name).toBe('Device B Edit (newer)');
    expect((await dbA.transactions.get(tx.id))?.deleted_at).toBe(tADelTx);
    expect((await dbB.transactions.get(tx.id))?.deleted_at).toBe(tADelTx);
  });

  it('wipes all IndexedDB tables and outbox entries immediately on logout even with pending offline edits', async () => {
    const db = makeDb();
    await db.open();

    await saveLocalRecord<Account>(
      'accounts',
      {
        id: crypto.randomUUID(),
        user_id: crypto.randomUUID(),
        name: 'Private Offline Account',
        type: 'bank',
        currency_unit: 'BOB',
        precision: 2,
        initial_balance: '5000.00',
        is_archived: false,
        created_at: '2026-06-01T08:00:00.000Z',
        updated_at: '2026-06-01T08:00:00.000Z',
        deleted_at: null,
      },
      db,
    );
    await db.syncMeta.put({ key: 'last_synced_at', value: '2026-06-01T08:00:00.000Z' });

    expect(await db.accounts.count()).toBe(1);
    expect(await db.syncOutbox.count()).toBe(1);
    expect(await db.syncMeta.count()).toBe(1);

    await wipeLocalDatabase(db);

    expect(await db.accounts.count()).toBe(0);
    expect(await db.syncOutbox.count()).toBe(0);
    expect(await db.syncMeta.count()).toBe(0);
  });
});
