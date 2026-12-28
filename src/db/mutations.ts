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
