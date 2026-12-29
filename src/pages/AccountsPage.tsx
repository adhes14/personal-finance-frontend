import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Pencil,
  Plus,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { db } from '../db/database';
import { saveLocalRecord } from '../db/mutations';
import { deleteOrArchiveAccount } from '../domain/categoryRules';
import {
  ACCOUNT_TYPE_META,
  ACCOUNT_TYPES_ORDERED,
  ALL_CURRENCY_PRESETS,
  getDefaultPrecisionForUnit,
} from '../domain/currencies';
import {
  clampPrecision,
  convertToBaseCurrency,
  formatAmount,
  normalizeDecimalString,
  validateDecimalInput,
} from '../domain/decimal';
import { computeReservedSavingsByAccount } from '../domain/monthlyClose';
import { computeAccountBalances } from '../domain/transactions';
import type { Account, AccountType } from '../types/domain';

type TypeFilter = 'all' | AccountType;

interface AccountFormState {
  name: string;
  type: AccountType;
  unitPreset: string;
  customUnit: string;
  precision: number;
  initialBalance: string;
}

const CUSTOM_UNIT_OPTION = '__CUSTOM__';

function makeDefaultForm(baseCurrency: string): AccountFormState {
  const isPreset = ALL_CURRENCY_PRESETS.some((p) => p.code === baseCurrency.toUpperCase());
  return {
    name: '',
    type: 'bank',
    unitPreset: isPreset ? baseCurrency.toUpperCase() : CUSTOM_UNIT_OPTION,
    customUnit: isPreset ? '' : baseCurrency.toUpperCase(),
    precision: getDefaultPrecisionForUnit(baseCurrency),
    initialBalance: '0.00',
  };
}

export function AccountsPage() {
  const { user } = useAuth();
  const baseCurrency = user?.base_currency ?? 'USD';

  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [form, setForm] = useState<AccountFormState>(() => makeDefaultForm(baseCurrency));
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const allAccounts = useLiveQuery(
    () => db.accounts.filter((a) => a.deleted_at === null).toArray(),
    [],
    [],
  );

  const exchangeRates = useLiveQuery(
    () => db.exchangeRates.filter((r) => r.deleted_at === null).toArray(),
    [],
    [],
  );

  const transactions = useLiveQuery(
    () => db.transactions.filter((t) => t.deleted_at === null).toArray(),
    [],
    [],
  );

  const categories = useLiveQuery(
    () => db.categories.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );

  const liveBalances = useMemo(
    () => computeAccountBalances(allAccounts, transactions),
    [allAccounts, transactions],
  );

  const reservedByAcc = useMemo(
    () => computeReservedSavingsByAccount(allAccounts, categories, transactions),
    [allAccounts, categories, transactions],
  );

  const summary = useMemo(() => {
    let assets = 0;
    let debt = 0;
    const missingUnits = new Set<string>();
    const activeAccounts = allAccounts.filter((a) => !a.is_archived);

    for (const acc of activeAccounts) {
      const currentBalance = liveBalances.get(acc.id) ?? Number(acc.initial_balance);
      const conv = convertToBaseCurrency(currentBalance, acc.currency_unit, baseCurrency, exchangeRates);
      if (conv.missingRate || conv.converted === null) {
        missingUnits.add(acc.currency_unit.toUpperCase());
        continue;
      }
      if (acc.type === 'debt') {
        debt += Math.abs(conv.converted);
      } else {
        assets += conv.converted;
      }
    }

    return {
      activeCount: activeAccounts.length,
      archivedCount: allAccounts.length - activeAccounts.length,
      assets,
      debt,
      netWorth: assets - debt,
      missingUnits: Array.from(missingUnits).sort(),
    };
  }, [allAccounts, liveBalances, baseCurrency, exchangeRates]);

  const filteredAccounts = useMemo(() => {
    return allAccounts
      .filter((a) => (showArchived ? true : !a.is_archived))
      .filter((a) => (typeFilter === 'all' ? true : a.type === typeFilter))
      .sort((a, b) => {
        if (a.is_archived !== b.is_archived) return a.is_archived ? 1 : -1;
        const typeOrder = ACCOUNT_TYPES_ORDERED.indexOf(a.type) - ACCOUNT_TYPES_ORDERED.indexOf(b.type);
        if (typeOrder !== 0) return typeOrder;
        return a.name.localeCompare(b.name);
      });
  }, [allAccounts, showArchived, typeFilter]);

  function openCreateModal() {
    setEditingAccount(null);
    setForm(makeDefaultForm(baseCurrency));
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(account: Account) {
    const unitUpper = account.currency_unit.toUpperCase();
    const isPreset = ALL_CURRENCY_PRESETS.some((p) => p.code === unitUpper);
    setEditingAccount(account);
    setForm({
      name: account.name,
      type: account.type,
      unitPreset: isPreset ? unitUpper : CUSTOM_UNIT_OPTION,
      customUnit: isPreset ? '' : unitUpper,
      precision: clampPrecision(account.precision),
      initialBalance: normalizeDecimalString(account.initial_balance, account.precision),
    });
    setFormError(null);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditingAccount(null);
    setFormError(null);
  }

  function handlePresetChange(value: string) {
    if (value === CUSTOM_UNIT_OPTION) {
      setForm((prev) => ({ ...prev, unitPreset: value }));
      return;
    }
    const defaultPrec = getDefaultPrecisionForUnit(value);
    setForm((prev) => ({
      ...prev,
      unitPreset: value,
      precision: defaultPrec,
    }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setFormError(null);

    const name = form.name.trim();
    if (!name) {
      setFormError('Account name is required.');
      return;
    }

    const resolvedUnit = (
      form.unitPreset === CUSTOM_UNIT_OPTION ? form.customUnit : form.unitPreset
    )
      .trim()
      .toUpperCase();

    if (!/^[A-Z0-9_-]{2,10}$/.test(resolvedUnit)) {
      setFormError('Currency or asset unit must be 2 to 10 characters (A-Z, 0-9, -, _).');
      return;
    }

    const precision = clampPrecision(form.precision);
    const balanceError = validateDecimalInput(form.initialBalance, precision, {
      allowNegative: true,
      allowZero: true,
    });
    if (balanceError) {
      setFormError(balanceError);
      return;
    }

    const normalizedBalance = normalizeDecimalString(form.initialBalance, precision);
    const now = new Date().toISOString();

    setSaving(true);
    try {
      const record: Account = editingAccount
        ? {
            ...editingAccount,
            name,
            type: form.type,
            currency_unit: resolvedUnit,
            precision,
            initial_balance: normalizedBalance,
          }
        : {
            id: crypto.randomUUID(),
            user_id: user.id,
            name,
            type: form.type,
            currency_unit: resolvedUnit,
            precision,
            initial_balance: normalizedBalance,
            is_archived: false,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          };

      await saveLocalRecord('accounts', record);
      setNotice({
        kind: 'info',
        text: editingAccount
          ? `Updated account "${name}". Changes queued for sync.`
          : `Created account "${name}". Changes queued for sync.`,
      });
      closeModal();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save account.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleArchive(account: Account) {
    await saveLocalRecord('accounts', { ...account, is_archived: !account.is_archived });
    setNotice({
      kind: 'info',
      text: account.is_archived
        ? `Restored account "${account.name}".`
        : `Archived account "${account.name}".`,
    });
  }

  async function handleDelete(account: Account) {
    const result = await deleteOrArchiveAccount(account.id);
    if (result === 'archived') {
      setNotice({
        kind: 'warning',
        text: `"${account.name}" has existing transactions or reconciliations, so it was archived instead of deleted to preserve history.`,
      });
    } else if (result === 'deleted') {
      setNotice({
        kind: 'info',
        text: `Deleted account "${account.name}".`,
      });
    }
  }

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-100">Accounts &amp; Assets</h2>
            <p className="mt-1 text-sm text-slate-400">
              Manage fiat accounts, savings, debt liabilities, and investment/crypto holdings with up to 8 decimals.
            </p>
          </div>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            <Plus className="h-4 w-4" />
            New Account
          </button>
        </div>

        <section className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">Total Assets ({baseCurrency})</p>
            <p className="mt-1 font-mono text-lg font-semibold text-emerald-300">
              {formatAmount(summary.assets, 2, baseCurrency)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">Total Debt ({baseCurrency})</p>
            <p className="mt-1 font-mono text-lg font-semibold text-rose-300">
              {formatAmount(summary.debt, 2, baseCurrency)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">Estimated Net Worth ({baseCurrency})</p>
            <p className="mt-1 font-mono text-lg font-semibold text-slate-100">
              {formatAmount(summary.netWorth, 2, baseCurrency)}
            </p>
          </div>
        </section>

        {summary.missingUnits.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                No exchange rate found to <strong>{baseCurrency}</strong> for:{' '}
                <strong>{summary.missingUnits.join(', ')}</strong>. Consolidated totals exclude those accounts until you add a rate.
              </span>
            </div>
            <Link
              to="/currencies"
              className="font-semibold text-amber-300 underline decoration-amber-400/50 underline-offset-2 hover:text-amber-200"
            >
              Configure rates
            </Link>
          </div>
        )}

        {notice && (
          <div
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
              notice.kind === 'warning'
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="rounded p-0.5 hover:bg-white/10"
              aria-label="Dismiss notice"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setTypeFilter('all')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                typeFilter === 'all'
                  ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                  : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-100'
              }`}
            >
              All ({showArchived ? allAccounts.length : summary.activeCount})
            </button>
            {ACCOUNT_TYPES_ORDERED.map((t) => {
              const count = allAccounts.filter(
                (a) => a.type === t && (showArchived ? true : !a.is_archived),
              ).length;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTypeFilter(t)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    typeFilter === t
                      ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                      : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {ACCOUNT_TYPE_META[t].label} ({count})
                </button>
              );
            })}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-400">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 accent-emerald-500"
            />
            Show archived ({summary.archivedCount})
          </label>
        </div>

        {filteredAccounts.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 px-6 py-12 text-center">
            <Wallet className="mx-auto h-8 w-8 text-slate-600" />
            <h3 className="mt-3 text-sm font-semibold text-slate-200">No accounts found</h3>
            <p className="mt-1 text-xs text-slate-400">
              {allAccounts.length === 0
                ? 'Create your first Cash, Bank, Savings, Investment, or Debt account to get started.'
                : 'No accounts match the current filter.'}
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Account
            </button>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {filteredAccounts.map((account) => {
              const meta = ACCOUNT_TYPE_META[account.type];
              const currentBalance = liveBalances.get(account.id) ?? Number(account.initial_balance);
              const initialBalanceNum = Number(account.initial_balance);
              const hasTxDelta = Math.abs(currentBalance - initialBalanceNum) > 1e-9;
              const conv = convertToBaseCurrency(
                currentBalance,
                account.currency_unit,
                baseCurrency,
                exchangeRates,
              );
              const isBase = account.currency_unit.toUpperCase() === baseCurrency.toUpperCase();

              return (
                <article
                  key={account.id}
                  className={`rounded-2xl border p-4 transition ${
                    account.is_archived
                      ? 'border-slate-800/70 bg-slate-900/30 opacity-75'
                      : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-slate-100">
                          {account.name}
                        </h3>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        {account.is_archived && (
                          <span className="inline-flex items-center rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                            Archived
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">
                        Unit: <span className="font-mono text-slate-300">{account.currency_unit}</span> · Precision:{' '}
                        {account.precision} {account.precision === 1 ? 'decimal' : 'decimals'}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditModal(account)}
                        className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                        title="Edit account"
                        aria-label={`Edit ${account.name}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleArchive(account)}
                        className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-amber-300"
                        title={account.is_archived ? 'Restore account' : 'Archive account'}
                        aria-label={account.is_archived ? `Restore ${account.name}` : `Archive ${account.name}`}
                      >
                        {account.is_archived ? (
                          <ArchiveRestore className="h-3.5 w-3.5" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(account)}
                        className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-400"
                        title="Delete account (auto-archives if referenced)"
                        aria-label={`Delete ${account.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-end justify-between gap-2 border-t border-slate-800/80 pt-3">
                    <div>
                      <p className="text-[11px] text-slate-500">Current Balance</p>
                      <p className="font-mono text-base font-semibold text-slate-100">
                        {formatAmount(currentBalance, account.precision, account.currency_unit)}
                      </p>
                      {(account.type === 'bank' || account.type === 'cash') &&
                        (reservedByAcc.get(account.id) ?? 0) > 0 && (
                          <p className="mt-1 font-mono text-[10px] text-sky-300">
                            Reserved: {formatAmount(reservedByAcc.get(account.id) ?? 0, account.precision, account.currency_unit)}
                            {' · '}
                            <span className="text-slate-300">
                              Available: {formatAmount(currentBalance - (reservedByAcc.get(account.id) ?? 0), account.precision, account.currency_unit)}
                            </span>
                          </p>
                        )}
                      {hasTxDelta && (
                        <p className="font-mono text-[10px] text-slate-500">
                          Initial: {formatAmount(account.initial_balance, account.precision, account.currency_unit)}
                        </p>
                      )}
                    </div>

                    {!isBase && (
                      <div className="text-right">
                        <p className="text-[11px] text-slate-500">{baseCurrency} Equivalent</p>
                        {conv.missingRate || conv.converted === null ? (
                          <Link
                            to="/currencies"
                            className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20"
                          >
                            No rate
                          </Link>
                        ) : (
                          <p className="font-mono text-sm font-medium text-slate-300">
                            ≈ {formatAmount(conv.converted, 2, baseCurrency)}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {modalOpen && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-modal-title"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 id="account-modal-title" className="text-base font-semibold text-slate-100">
                {editingAccount ? 'Edit Account' : 'Create Account'}
              </h3>
              <button
                type="button"
                onClick={closeModal}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {formError && (
              <div className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {formError}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="acct-name" className="mb-1 block text-xs font-medium text-slate-300">
                  Account Name
                </label>
                <input
                  id="acct-name"
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="e.g. Main Checking, Hardware Wallet BTC"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label htmlFor="acct-type" className="mb-1 block text-xs font-medium text-slate-300">
                  Account Type
                </label>
                <select
                  id="acct-type"
                  value={form.type}
                  onChange={(e) => setForm((prev) => ({ ...prev, type: e.target.value as AccountType }))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                >
                  {ACCOUNT_TYPES_ORDERED.map((t) => (
                    <option key={t} value={t}>
                      {ACCOUNT_TYPE_META[t].label} — {ACCOUNT_TYPE_META[t].description}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="acct-unit" className="mb-1 block text-xs font-medium text-slate-300">
                    Currency / Asset Unit
                  </label>
                  <select
                    id="acct-unit"
                    value={form.unitPreset}
                    onChange={(e) => handlePresetChange(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  >
                    <optgroup label="Fiat Currencies">
                      {ALL_CURRENCY_PRESETS.filter((c) => c.kind === 'fiat').map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} — {c.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Crypto / Assets">
                      {ALL_CURRENCY_PRESETS.filter((c) => c.kind === 'asset').map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} — {c.label}
                        </option>
                      ))}
                    </optgroup>
                    <option value={CUSTOM_UNIT_OPTION}>Custom ticker / unit...</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="acct-precision" className="mb-1 block text-xs font-medium text-slate-300">
                    Decimal Precision (0–8)
                  </label>
                  <input
                    id="acct-precision"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={8}
                    value={form.precision}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        precision: clampPrecision(Number(e.target.value)),
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {form.unitPreset === CUSTOM_UNIT_OPTION && (
                <div>
                  <label htmlFor="acct-custom-unit" className="mb-1 block text-xs font-medium text-slate-300">
                    Custom Unit Code
                  </label>
                  <input
                    id="acct-custom-unit"
                    type="text"
                    required
                    maxLength={10}
                    value={form.customUnit}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, customUnit: e.target.value.toUpperCase() }))
                    }
                    placeholder="e.g. VOO, AAPL, GOLD"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm uppercase text-slate-100 outline-none focus:border-emerald-500"
                  />
                </div>
              )}

              <div>
                <label htmlFor="acct-balance" className="mb-1 block text-xs font-medium text-slate-300">
                  Initial Balance
                </label>
                <input
                  id="acct-balance"
                  type="text"
                  inputMode="decimal"
                  value={form.initialBalance}
                  onChange={(e) => setForm((prev) => ({ ...prev, initialBalance: e.target.value }))}
                  placeholder={form.precision > 0 ? `0.${'0'.repeat(Math.min(form.precision, 8))}` : '0'}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  {form.type === 'debt'
                    ? 'Enter your current balance owed (positive reduces Net Worth; negative reflects overpayment/credit).'
                    : `Supports up to ${form.precision} decimal ${form.precision === 1 ? 'place' : 'places'}.`}
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                >
                  {saving ? 'Saving...' : editingAccount ? 'Save Changes' : 'Create Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppLayout>
  );
}
