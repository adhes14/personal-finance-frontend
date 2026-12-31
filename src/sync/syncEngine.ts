import { getErrorMessage } from '../api/errors';
import type { FinanceDatabase } from '../db/database';
import type { SyncableRecord } from '../types/domain';
import {
  EMPTY_SYNC_PAYLOAD,
  type DomainTableName,
  type SyncPayload,
  type SyncRequest,
  type SyncResponse,
  type SyncState,
} from '../types/sync';

const LAST_SYNCED_KEY = 'last_synced_at';
const DEFAULT_DEBOUNCE_MS = 30_000;

const TABLE_TO_PAYLOAD_KEY: Record<DomainTableName, keyof SyncPayload> = {
  accounts: 'accounts',
  exchangeRates: 'exchange_rates',
  categories: 'categories',
  annualPlans: 'annual_plans',
  transactions: 'transactions',
  debtProfiles: 'debt_profiles',
  recurringTemplates: 'recurring_templates',
  reconciliationCheckpoints: 'reconciliation_checkpoints',
  monthlyClosings: 'monthly_closings',
};

const PAYLOAD_KEY_TO_TABLE: Array<[keyof SyncPayload, DomainTableName]> = [
  ['accounts', 'accounts'],
  ['exchange_rates', 'exchangeRates'],
  ['categories', 'categories'],
  ['annual_plans', 'annualPlans'],
  ['transactions', 'transactions'],
  ['debt_profiles', 'debtProfiles'],
  ['recurring_templates', 'recurringTemplates'],
  ['reconciliation_checkpoints', 'reconciliationCheckpoints'],
  ['monthly_closings', 'monthlyClosings'],
];

export type SyncTransport = (req: SyncRequest) => Promise<SyncResponse>;
export type StateListener = (state: SyncState) => void;

export interface SyncEngineOptions {
  debounceMs?: number;
  isOnline?: () => boolean;
}

export class SyncEngine {
  private readonly database: FinanceDatabase;
  private readonly transport: SyncTransport;
  private readonly debounceMs: number;
  private readonly checkOnline: () => boolean;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<boolean> | null = null;
  private active = false;
  private listeners = new Set<StateListener>();

  private state: SyncState = {
    status: 'synced',
    pendingCount: 0,
    lastSyncedAt: null,
    lastError: null,
    isOnline: true,
  };

  constructor(database: FinanceDatabase, transport: SyncTransport, options: SyncEngineOptions = {}) {
    this.database = database;
    this.transport = transport;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.checkOnline = options.isOnline ?? (() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
    this.state.isOnline = this.checkOnline();
    if (!this.state.isOnline) {
      this.state.status = 'offline';
    }
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener({ ...this.state });
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): SyncState {
    return { ...this.state };
  }

  private emit(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch };
    const snapshot = { ...this.state };
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.cancelPendingTimer();
    }
  }

  cancelPendingTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  async refreshMeta(): Promise<void> {
    const [pendingCount, lastMeta] = await Promise.all([
      this.database.syncOutbox.count(),
      this.database.syncMeta.get(LAST_SYNCED_KEY),
    ]);
    const isOnline = this.checkOnline();
    let status = this.state.status;
    if (this.inFlight) {
      status = 'syncing';
    } else if (!isOnline) {
      status = 'offline';
    } else if (pendingCount > 0) {
      status = 'pending';
    } else {
      status = 'synced';
    }

    this.emit({
      pendingCount,
      lastSyncedAt: lastMeta?.value ?? null,
      isOnline,
      status,
    });
  }

  handleOnlineStatusChange(isOnline: boolean): void {
    this.emit({
      isOnline,
      status: isOnline ? (this.state.pendingCount > 0 ? 'pending' : 'synced') : 'offline',
    });
    if (isOnline && this.active) {
      void this.syncNow();
    }
  }

  scheduleDebouncedSync(): void {
    void this.refreshMeta();
    if (!this.active) {
      return;
    }
    this.cancelPendingTimer();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow();
    }, this.debounceMs);
  }

  /**
   * Executes a single batched POST /sync round-trip (push local deltas + pull server deltas).
   * Safe against mutations queued while a sync request is in flight because it only clears
   * outbox entries up to the maxSeq captured before sending.
   */
  async syncNow(): Promise<boolean> {
    if (!this.active) {
      return false;
    }

    this.cancelPendingTimer();

    if (this.inFlight) {
      return this.inFlight;
    }

    const isOnline = this.checkOnline();
    if (!isOnline) {
      const pendingCount = await this.database.syncOutbox.count();
      this.emit({ isOnline: false, pendingCount, status: 'offline' });
      return false;
    }

    const task = this.runSyncCycle();
    this.inFlight = task;
    try {
      return await task;
    } finally {
      this.inFlight = null;
    }
  }

  private async runSyncCycle(): Promise<boolean> {
    const outboxEntries = await this.database.syncOutbox.orderBy('seq').toArray();
    const lastMeta = await this.database.syncMeta.get(LAST_SYNCED_KEY);

    this.emit({
      status: 'syncing',
      isOnline: true,
      pendingCount: outboxEntries.length,
      lastError: null,
    });

    // Capture maxSeq so mutations appended mid-flight are preserved for the next sync.
    let maxSeq = 0;
    const dedupMap = new Map<DomainTableName, Set<string>>();
    for (const entry of outboxEntries) {
      if (entry.seq !== undefined && entry.seq > maxSeq) {
        maxSeq = entry.seq;
      }
      let ids = dedupMap.get(entry.table);
      if (!ids) {
        ids = new Set<string>();
        dedupMap.set(entry.table, ids);
      }
      ids.add(entry.recordId);
    }

    const pushPayload = EMPTY_SYNC_PAYLOAD();
    for (const [tableName, ids] of dedupMap.entries()) {
      const table = this.database[tableName] as unknown as {
        bulkGet(keys: string[]): Promise<Array<SyncableRecord | undefined>>;
      };
      const rows = await table.bulkGet(Array.from(ids));
      const validRows = rows.filter((r): r is SyncableRecord => r !== undefined);
      const payloadKey = TABLE_TO_PAYLOAD_KEY[tableName];
      // Assign typed slice dynamically.
      (pushPayload[payloadKey] as SyncableRecord[]) = validRows;
    }

    try {
      const response = await this.transport({
        last_synced_at: lastMeta?.value ?? null,
        push: pushPayload,
      });

      const allTables = [
        ...PAYLOAD_KEY_TO_TABLE.map(([, tableName]) => this.database[tableName]),
        this.database.syncOutbox,
        this.database.syncMeta,
      ];

      await this.database.transaction('rw', allTables, async () => {
        for (const [payloadKey, tableName] of PAYLOAD_KEY_TO_TABLE) {
          const incoming = response.pull[payloadKey] as SyncableRecord[];
          if (!incoming || incoming.length === 0) {
            continue;
          }
          const table = this.database[tableName] as unknown as {
            get(id: string): Promise<SyncableRecord | undefined>;
            put(item: SyncableRecord): Promise<string>;
          };
          for (const remote of incoming) {
            const local = await table.get(remote.id);
            if (!local || Date.parse(remote.updated_at) >= Date.parse(local.updated_at)) {
              await table.put(remote);
            }
          }
        }

        if (maxSeq > 0) {
          await this.database.syncOutbox.where('seq').belowOrEqual(maxSeq).delete();
        }

        await this.database.syncMeta.put({
          key: LAST_SYNCED_KEY,
          value: response.server_time,
        });
      });

      const remaining = await this.database.syncOutbox.count();
      this.emit({
        status: remaining > 0 ? 'pending' : 'synced',
        pendingCount: remaining,
        lastSyncedAt: response.server_time,
        lastError: null,
        isOnline: true,
      });

      if (remaining > 0) {
        this.scheduleDebouncedSync();
      }
      return true;
    } catch (err) {
      const remaining = await this.database.syncOutbox.count();
      const online = this.checkOnline();
      const message = getErrorMessage(err, 'Synchronization failed.');
      this.emit({
        status: online ? 'error' : 'offline',
        pendingCount: remaining,
        lastError: message,
        isOnline: online,
      });
      return false;
    }
  }
}
