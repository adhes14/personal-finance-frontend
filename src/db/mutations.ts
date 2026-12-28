import type { SyncableRecord } from '../types/domain';
import type { DomainTableName } from '../types/sync';
import { db, type FinanceDatabase } from './database';

type MutationListener = () => void;
const mutationListeners = new Set<MutationListener>();

export function onLocalMutation(listener: MutationListener): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

function notifyLocalMutation(): void {
  for (const listener of mutationListeners) {
    listener();
  }
}

/**
 * Atomically saves a domain record to IndexedDB and enqueues it in syncOutbox
 * within a single Dexie read-write transaction.
 */
export async function saveLocalRecord<T extends SyncableRecord>(
  tableName: DomainTableName,
  record: T,
  database: FinanceDatabase = db,
): Promise<T> {
  const now = new Date().toISOString();
  const normalized: T = {
    ...record,
    created_at: record.created_at || now,
    updated_at: now,
    deleted_at: record.deleted_at ?? null,
  };

  const table = database[tableName] as unknown as {
    put(item: T): Promise<string>;
  };

  await database.transaction('rw', [database[tableName], database.syncOutbox], async () => {
    await table.put(normalized);
    await database.syncOutbox.add({
      table: tableName,
      recordId: normalized.id,
      queuedAt: now,
    });
  });

  if (database === db) {
    notifyLocalMutation();
  }

  return normalized;
}

/**
 * Atomically saves multiple domain records to IndexedDB and enqueues all of them
 * in syncOutbox within a single Dexie read-write transaction.
 */
export async function saveLocalRecordsBatch<T extends SyncableRecord>(
  tableName: DomainTableName,
  records: T[],
  database: FinanceDatabase = db,
): Promise<T[]> {
  if (records.length === 0) {
    return [];
  }

  const now = new Date().toISOString();
  const normalized: T[] = records.map((record) => ({
    ...record,
    created_at: record.created_at || now,
    updated_at: now,
    deleted_at: record.deleted_at ?? null,
  }));

  const table = database[tableName] as unknown as {
    bulkPut(items: T[]): Promise<string>;
  };

  await database.transaction('rw', [database[tableName], database.syncOutbox], async () => {
    await table.bulkPut(normalized);
    await database.syncOutbox.bulkAdd(
      normalized.map((item) => ({
        table: tableName,
        recordId: item.id,
        queuedAt: now,
      })),
    );
  });

  if (database === db) {
    notifyLocalMutation();
  }

  return normalized;
}

/**
 * Soft-deletes a domain record (setting deleted_at and updated_at) and enqueues it
 * in syncOutbox so deletion propagates across devices via LWW.
 */
export async function softDeleteLocalRecord(
  tableName: DomainTableName,
  recordId: string,
  database: FinanceDatabase = db,
): Promise<void> {
  const now = new Date().toISOString();
  const table = database[tableName] as unknown as {
    get(id: string): Promise<SyncableRecord | undefined>;
    put(item: SyncableRecord): Promise<string>;
  };

  await database.transaction('rw', [database[tableName], database.syncOutbox], async () => {
    const existing = await table.get(recordId);
    if (!existing) {
      return;
    }
    const deleted: SyncableRecord = {
      ...existing,
      updated_at: now,
      deleted_at: now,
    };
    await table.put(deleted);
    await database.syncOutbox.add({
      table: tableName,
      recordId,
      queuedAt: now,
    });
  });

  if (database === db) {
    notifyLocalMutation();
  }
}

export interface MultiTableWrite {
  table: DomainTableName;
  record: SyncableRecord;
}

/**
 * Atomically writes records across multiple domain tables and enqueues all of them
 * in syncOutbox within a single Dexie read-write transaction (e.g. a reconciliation
 * checkpoint plus its auto-adjustment or valuation transaction).
 */
export async function saveLocalRecordsMultiTable(
  writes: MultiTableWrite[],
  database: FinanceDatabase = db,
): Promise<SyncableRecord[]> {
  if (writes.length === 0) {
    return [];
  }

  const now = new Date().toISOString();
  const normalized = writes.map(({ table, record }) => ({
    table,
    record: {
      ...record,
      created_at: record.created_at || now,
      updated_at: now,
      deleted_at: record.deleted_at ?? null,
    },
  }));

  const uniqueTables = Array.from(new Set(normalized.map((w) => w.table)));
  const txTables = [...uniqueTables.map((name) => database[name]), database.syncOutbox];

  await database.transaction('rw', txTables, async () => {
    for (const item of normalized) {
      const table = database[item.table] as unknown as {
        put(rec: SyncableRecord): Promise<string>;
      };
      await table.put(item.record);
      await database.syncOutbox.add({
        table: item.table,
        recordId: item.record.id,
        queuedAt: now,
      });
    }
  });

  if (database === db) {
    notifyLocalMutation();
  }

  return normalized.map((w) => w.record);
}

/**
 * Atomically soft-deletes a reconciliation checkpoint and (optionally) its linked
 * auto-adjustment or valuation transaction in a single Dexie read-write transaction.
 */
export async function softDeleteReconciliationAtomically(
  checkpointId: string,
  adjustmentTransactionId: string | null,
  database: FinanceDatabase = db,
): Promise<void> {
  const now = new Date().toISOString();
  const txTables = adjustmentTransactionId
    ? [database.reconciliationCheckpoints, database.transactions, database.syncOutbox]
    : [database.reconciliationCheckpoints, database.syncOutbox];

  await database.transaction('rw', txTables, async () => {
    const existingCp = await database.reconciliationCheckpoints.get(checkpointId);
    if (existingCp) {
      await database.reconciliationCheckpoints.put({
        ...existingCp,
        updated_at: now,
        deleted_at: now,
      });
      await database.syncOutbox.add({
        table: 'reconciliationCheckpoints',
        recordId: checkpointId,
        queuedAt: now,
      });
    }

    if (adjustmentTransactionId) {
      const existingTx = await database.transactions.get(adjustmentTransactionId);
      if (existingTx && existingTx.deleted_at === null) {
        await database.transactions.put({
          ...existingTx,
          updated_at: now,
          deleted_at: now,
        });
        await database.syncOutbox.add({
          table: 'transactions',
          recordId: adjustmentTransactionId,
          queuedAt: now,
        });
      }
    }
  });

  if (database === db) {
    notifyLocalMutation();
  }
}

/**
 * Atomically soft-deletes one or more transactions (e.g. a grouped debt payment)
 * and optionally applies related writes (such as reverting a settled debt back to active)
 * in a single Dexie read-write transaction.
 */
export async function softDeleteTransactionsByIdsAtomically(
  transactionIds: string[],
  extraWrites: MultiTableWrite[] = [],
  database: FinanceDatabase = db,
): Promise<void> {
  if (transactionIds.length === 0 && extraWrites.length === 0) {
    return;
  }

  const now = new Date().toISOString();
  const normalizedExtra = extraWrites.map(({ table, record }) => ({
    table,
    record: {
      ...record,
      created_at: record.created_at || now,
      updated_at: now,
      deleted_at: record.deleted_at ?? null,
    },
  }));

  const uniqueTables = new Set<DomainTableName>(['transactions']);
  for (const w of normalizedExtra) {
    uniqueTables.add(w.table);
  }
  const txTables = [
    ...Array.from(uniqueTables).map((name) => database[name]),
    database.syncOutbox,
  ];

  await database.transaction('rw', txTables, async () => {
    for (const id of transactionIds) {
      const existing = await database.transactions.get(id);
      if (existing && existing.deleted_at === null) {
        await database.transactions.put({
          ...existing,
          updated_at: now,
          deleted_at: now,
        });
        await database.syncOutbox.add({
          table: 'transactions',
          recordId: id,
          queuedAt: now,
        });
      }
    }

    for (const item of normalizedExtra) {
      const table = database[item.table] as unknown as {
        put(rec: SyncableRecord): Promise<string>;
      };
      await table.put(item.record);
      await database.syncOutbox.add({
        table: item.table,
        recordId: item.record.id,
        queuedAt: now,
      });
    }
  });

  if (database === db) {
    notifyLocalMutation();
  }
}


