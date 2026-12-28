import { useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Database, Plus, ShieldCheck, Trash2, Wifi, WifiOff } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { db } from '../db/database';
import { saveLocalRecord, softDeleteLocalRecord } from '../db/mutations';
import { useSync } from '../sync/SyncContext';
import type { Account, AccountType } from '../types/domain';

const ACCOUNT_TYPES: AccountType[] = ['cash', 'bank', 'savings', 'investment', 'debt'];

export function WorkspaceHomePage() {
  const { user } = useAuth();
  const { isOnline, lastSyncedAt, pendingCount, lastError } = useSync();

  const [name, setName] = useState('');
  const [type, setType] = useState<AccountType>('bank');
  const [unit, setUnit] = useState(user?.base_currency || 'USD');
  const [balance, setBalance] = useState('0.00');

  const accounts = useLiveQuery(
    () => db.accounts.filter((a) => a.deleted_at === null).toArray(),
    [],
    [],
  );

  const tableCounts = useLiveQuery(
    async () => {
      const [
        acc,
        rates,
        cats,
        plans,
        txs,
        rec,
        recon,
        outbox,
      ] = await Promise.all([
        db.accounts.filter((r) => r.deleted_at === null).count(),
        db.exchangeRates.filter((r) => r.deleted_at === null).count(),
        db.categories.filter((r) => r.deleted_at === null).count(),
        db.annualPlans.filter((r) => r.deleted_at === null).count(),
        db.transactions.filter((r) => r.deleted_at === null).count(),
        db.recurringTemplates.filter((r) => r.deleted_at === null).count(),
        db.reconciliationCheckpoints.filter((r) => r.deleted_at === null).count(),
        db.syncOutbox.count(),
      ]);
      return { acc, rates, cats, plans, txs, rec, recon, outbox };
    },
    [],
    { acc: 0, rates: 0, cats: 0, plans: 0, txs: 0, rec: 0, recon: 0, outbox: 0 },
  );

  async function handleAddSampleAccount(e: FormEvent) {
    e.preventDefault();
    if (!user || !name.trim()) return;
    const now = new Date().toISOString();
    const isCrypto = ['BTC', 'ETH', 'USDC', 'USDT'].includes(unit.trim().toUpperCase());

    const record: Account = {
      id: crypto.randomUUID(),
      user_id: user.id,
      name: name.trim(),
      type,
      currency_unit: unit.trim().toUpperCase() || user.base_currency,
      precision: isCrypto ? 8 : 2,
      initial_balance: balance.trim() || '0',
      is_archived: false,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    await saveLocalRecord('accounts', record);
    setName('');
    setBalance('0.00');
  }

  return (
    <AppLayout>
      <div className="space-y-6">
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-100">Phase 1 Foundation Workspace</h2>
              <p className="mt-1 text-sm text-slate-400">
                Local-first IndexedDB storage, authenticated session isolation, and batched LWW delta synchronization are active.
              </p>
            </div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              Auto-wipe on logout enabled
            </div>
          </div>

          <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <p className="text-xs text-slate-400">Network Status</p>
              <div className="mt-1.5 flex items-center gap-2 text-sm font-semibold text-slate-100">
                {isOnline ? (
                  <>
                    <Wifi className="h-4 w-4 text-emerald-400" />
                    Online
                  </>
                ) : (
                  <>
                    <WifiOff className="h-4 w-4 text-amber-400" />
                    Offline Mode
                  </>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <p className="text-xs text-slate-400">Base Currency</p>
              <p className="mt-1.5 text-sm font-semibold text-slate-100">{user?.base_currency ?? '—'}</p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <p className="text-xs text-slate-400">Outbox Pending</p>
              <p className="mt-1.5 text-sm font-semibold text-slate-100">{pendingCount} queued</p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <p className="text-xs text-slate-400">Last Synced</p>
              <p className="mt-1.5 text-sm font-semibold text-slate-100">
                {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Never'}
              </p>
            </div>
          </div>

          {lastError && (
            <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              Last sync error: {lastError}
            </div>
          )}
        </section>

        <section className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <div className="mb-4 flex items-center gap-2">
              <Database className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-slate-100">IndexedDB Stores (Dexie.js)</h3>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                ['Accounts', tableCounts.acc],
                ['Exchange Rates', tableCounts.rates],
                ['Categories', tableCounts.cats],
                ['Annual Plans', tableCounts.plans],
                ['Transactions', tableCounts.txs],
                ['Recurring Templates', tableCounts.rec],
                ['Reconciliations', tableCounts.recon],
                ['Sync Outbox', tableCounts.outbox],
              ].map(([label, count]) => (
                <div
                  key={label as string}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2"
                >
                  <span className="text-slate-400">{label}</span>
                  <span className="font-mono font-semibold text-slate-200">{count}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <h3 className="text-sm font-semibold text-slate-100">Quick Sync Smoke Test</h3>
            <p className="mt-1 text-xs text-slate-400">
              Writes immediately to IndexedDB (&lt;100ms) and queues a debounced 10s batch sync.
            </p>

            <form onSubmit={handleAddSampleAccount} className="mt-4 grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                required
                placeholder="Account name (e.g. Main Bank)"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500 sm:col-span-2"
              />
              <select
                value={type}
                onChange={(e) => setType(e.target.value as AccountType)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
              >
                {ACCOUNT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  placeholder="Unit"
                  className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs uppercase text-slate-100 outline-none focus:border-emerald-500"
                />
                <input
                  type="text"
                  inputMode="decimal"
                  value={balance}
                  onChange={(e) => setBalance(e.target.value)}
                  placeholder="Balance"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 sm:col-span-2"
              >
                <Plus className="h-3.5 w-3.5" />
                Save Locally &amp; Queue Sync
              </button>
            </form>

            {accounts.length > 0 && (
              <ul className="mt-4 max-h-48 space-y-2 overflow-y-auto">
                {accounts.map((acct) => (
                  <li
                    key={acct.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                  >
                    <div>
                      <p className="font-medium text-slate-200">{acct.name}</p>
                      <p className="text-[11px] text-slate-400">
                        {acct.type} · {acct.initial_balance} {acct.currency_unit}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void softDeleteLocalRecord('accounts', acct.id)}
                      className="rounded p-1 text-slate-500 transition hover:bg-rose-500/10 hover:text-rose-400"
                      title="Soft delete record"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </AppLayout>
  );
}
