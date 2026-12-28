import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CalendarRange,
  Coins,
  Database,
  FolderTree,
  Repeat,
  ShieldCheck,
  Wallet,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { db } from '../db/database';
import { convertToBaseCurrency, formatAmount } from '../domain/decimal';
import { computeAccountBalances } from '../domain/transactions';
import { useSync } from '../sync/SyncContext';

export function WorkspaceHomePage() {
  const { user } = useAuth();
  const { isOnline, lastSyncedAt, pendingCount, lastError } = useSync();

  const baseCurrency = user?.base_currency ?? 'USD';

  const accounts = useLiveQuery(
    () => db.accounts.filter((a) => a.deleted_at === null && !a.is_archived).toArray(),
    [],
    [],
  );

  const transactions = useLiveQuery(
    () => db.transactions.filter((t) => t.deleted_at === null).toArray(),
    [],
    [],
  );

  const exchangeRates = useLiveQuery(
    () => db.exchangeRates.filter((r) => r.deleted_at === null).toArray(),
    [],
    [],
  );

  const tableCounts = useLiveQuery(
    async () => {
      const [acc, rates, cats, plans, txs, rec, recon, outbox] = await Promise.all([
        db.accounts.filter((r) => r.deleted_at === null && !r.is_archived).count(),
        db.exchangeRates.filter((r) => r.deleted_at === null).count(),
        db.categories.filter((r) => r.deleted_at === null && !r.is_archived).count(),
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

  const liveBalances = computeAccountBalances(accounts, transactions);

  let totalAssets = 0;
  let totalDebt = 0;
  const missingUnits = new Set<string>();

  for (const account of accounts) {
    const currentBalance = liveBalances.get(account.id) ?? Number(account.initial_balance);
    const conv = convertToBaseCurrency(currentBalance, account.currency_unit, baseCurrency, exchangeRates);
    if (conv.missingRate || conv.converted === null) {
      missingUnits.add(account.currency_unit.toUpperCase());
      continue;
    }
    if (account.type === 'debt') {
      totalDebt += Math.abs(conv.converted);
    } else {
      totalAssets += conv.converted;
    }
  }

  const netWorth = totalAssets - totalDebt;

  return (
    <AppLayout>
      <div className="space-y-6">
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-100">Finance Workspace Overview</h2>
              <p className="mt-1 text-sm text-slate-400">
                Plan your year, log daily transactions, confirm recurring templates, and track live balances offline-first.
              </p>
            </div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              Auto-wipe on logout enabled
            </div>
          </div>

          <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <p className="text-xs text-slate-400">Estimated Net Worth</p>
              <p className="mt-1.5 font-mono text-lg font-semibold text-slate-100">
                {formatAmount(netWorth, 2, baseCurrency)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Live balances + manual reference rates
              </p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <p className="text-xs text-slate-400">Active Accounts</p>
              <p className="mt-1.5 text-lg font-semibold text-slate-100">{tableCounts.acc}</p>
              <Link
                to="/accounts"
                className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
              >
                Manage accounts <ArrowRight className="h-3 w-3" />
              </Link>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <p className="text-xs text-slate-400">Transactions Logged</p>
              <p className="mt-1.5 text-lg font-semibold text-slate-100">{tableCounts.txs}</p>
              <Link
                to="/transactions"
                className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
              >
                Open ledger <ArrowRight className="h-3 w-3" />
              </Link>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <p className="text-xs text-slate-400">Base Currency</p>
              <p className="mt-1.5 text-lg font-semibold text-slate-100">{baseCurrency}</p>
              <Link
                to="/currencies"
                className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
              >
                {tableCounts.rates} manual {tableCounts.rates === 1 ? 'rate' : 'rates'} <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          </div>

          {missingUnits.size > 0 && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <span>
                  Missing exchange rates to {baseCurrency} for:{' '}
                  <strong>{Array.from(missingUnits).join(', ')}</strong>. Those accounts are excluded from Net Worth.
                </span>
              </div>
              <Link
                to="/currencies"
                className="font-semibold text-amber-300 underline decoration-amber-400/50 underline-offset-2 hover:text-amber-200"
              >
                Add rates
              </Link>
            </div>
          )}

          {lastError && (
            <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              Last sync error: {lastError}
            </div>
          )}
        </section>

        <section className="grid gap-4 md:grid-cols-3">
          <Link
            to="/planning"
            className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-emerald-500/40 hover:bg-slate-900"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
              <CalendarRange className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-sm font-semibold text-slate-100 group-hover:text-emerald-300">
              Annual Planning
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Edit your 12-month budget grid with recurring defaults and per-month overrides.
            </p>
          </Link>

          <Link
            to="/transactions"
            className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-emerald-500/40 hover:bg-slate-900"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <ArrowLeftRight className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-sm font-semibold text-slate-100 group-hover:text-emerald-300">
              Transactions Ledger
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Review monthly income, expenses, goal transfers, and dual-unit implicit rates.
            </p>
          </Link>

          <Link
            to="/recurring"
            className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-emerald-500/40 hover:bg-slate-900"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/15 text-violet-400">
              <Repeat className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-sm font-semibold text-slate-100 group-hover:text-emerald-300">
              Recurring Templates
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Manage repeating bills and salaries, and confirm them all in one click each month.
            </p>
          </Link>

          <Link
            to="/accounts"
            className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-emerald-500/40 hover:bg-slate-900"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
              <Wallet className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-sm font-semibold text-slate-100 group-hover:text-emerald-300">
              Accounts &amp; Assets
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Create Cash, Bank, Savings, Investment, and Debt accounts with up to 8 decimal precision.
            </p>
          </Link>

          <Link
            to="/currencies"
            className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-emerald-500/40 hover:bg-slate-900"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-500/15 text-teal-400">
              <Coins className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-sm font-semibold text-slate-100 group-hover:text-emerald-300">
              Currencies &amp; Rates
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Configure your base reporting currency and maintain manual reference exchange rates.
            </p>
          </Link>

          <Link
            to="/categories"
            className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-emerald-500/40 hover:bg-slate-900"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
              <FolderTree className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-sm font-semibold text-slate-100 group-hover:text-emerald-300">
              Categories Taxonomy
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Customize parent categories and subcategories across Income, Expense, Savings, Investment, and Debt.
            </p>
          </Link>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-slate-100">Local Sync &amp; IndexedDB Status</h3>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                {isOnline ? (
                  <>
                    <Wifi className="h-3.5 w-3.5 text-emerald-400" />
                    Online
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3.5 w-3.5 text-amber-400" />
                    Offline
                  </>
                )}
              </span>
              <span>Outbox: {pendingCount} queued</span>
              <span>Last sync: {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Never'}</span>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            {[
              ['Active Accounts', tableCounts.acc],
              ['Exchange Rates', tableCounts.rates],
              ['Active Categories', tableCounts.cats],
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
        </section>
      </div>
    </AppLayout>
  );
}
