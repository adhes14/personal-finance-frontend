import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Landmark,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { db } from '../db/database';
import { saveLocalRecord, saveLocalRecordsBatch } from '../db/mutations';
import {
  buildAnnualPlanIndex,
  buildCopyYearBatch,
  buildDefaultPlanBatch,
  buildMonthOverrideRecord,
  computeAnnualGridSummaries,
  MONTH_LABELS_FULL,
  MONTH_LABELS_SHORT,
  type AnnualCategoryRow,
} from '../domain/annualPlan';
import { CATEGORY_TYPE_META } from '../domain/currencies';
import { computePlannedDisbursementsByMonth } from '../domain/debts';
import { formatAmount, validateDecimalInput } from '../domain/decimal';
import type { Category, CategoryType } from '../types/domain';

type TypeFilter = 'all' | CategoryType;

const PLAN_TYPE_ORDER: CategoryType[] = ['income', 'expense', 'savings', 'investment', 'debt'];

interface EditingCell {
  category: Category;
  month: number; // 1..12
  value: string;
  isOverride: boolean;
  monthlyDefault: number | null;
}

interface DefaultDialogState {
  category: Category;
  amount: string;
  overwriteOverrides: boolean;
  overrideCount: number;
}

function formatCompactGridNumber(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '—';
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function PlanningPage() {
  const { user } = useAuth();
  const baseCurrency = user?.base_currency ?? 'USD';

  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [collapsedParents, setCollapsedParents] = useState<Set<string>>(() => new Set());
  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const [defaultModal, setDefaultModal] = useState<DefaultDialogState | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const defaultDialogRef = useRef<HTMLDialogElement | null>(null);

  const categories = useLiveQuery(
    () => db.categories.filter((c) => c.deleted_at === null && !c.is_archived).toArray(),
    [],
    [],
  );

  const allPlans = useLiveQuery(
    () => db.annualPlans.filter((p) => p.deleted_at === null).toArray(),
    [],
    [],
  );

  const debtProfiles = useLiveQuery(
    () => db.debtProfiles.filter((d) => d.deleted_at === null).toArray(),
    [],
    [],
  );

  const accounts = useLiveQuery(
    () => db.accounts.filter((a) => a.deleted_at === null).toArray(),
    [],
    [],
  );

  const exchangeRates = useLiveQuery(
    () => db.exchangeRates.filter((r) => r.deleted_at === null).toArray(),
    [],
    [],
  );

  const planIndex = useMemo(() => buildAnnualPlanIndex(allPlans, year), [allPlans, year]);
  const summaries = useMemo(
    () => computeAnnualGridSummaries(categories, planIndex),
    [categories, planIndex],
  );
  const plannedDisbursements = useMemo(
    () =>
      computePlannedDisbursementsByMonth(
        debtProfiles,
        accounts,
        year,
        baseCurrency,
        exchangeRates,
      ),
    [debtProfiles, accounts, year, baseCurrency, exchangeRates],
  );

  const prevYearCount = useMemo(
    () => allPlans.filter((p) => p.deleted_at === null && p.year === year - 1).length,
    [allPlans, year],
  );

  useEffect(() => {
    const dialog = defaultDialogRef.current;
    if (!dialog) return;
    if (defaultModal) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [defaultModal]);

  const visibleTypes = useMemo(
    () => (typeFilter === 'all' ? PLAN_TYPE_ORDER : [typeFilter]),
    [typeFilter],
  );

  function toggleParent(id: string) {
    setCollapsedParents((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function startEditCell(row: AnnualCategoryRow, monthIndex: number) {
    const existing = row.monthPlans[monthIndex];
    const currentValue = existing ? Number(existing.planned_amount) : 0;
    setEditingCell({
      category: row.category,
      month: monthIndex + 1,
      value: currentValue === 0 ? '' : String(currentValue),
      isOverride: Boolean(existing?.is_override),
      monthlyDefault: row.monthlyDefault,
    });
  }

  async function commitCellEdit(overrideFlag = true, valueOverride?: string) {
    if (!user || !editingCell) return;
    const raw = (valueOverride ?? editingCell.value).trim() || '0';
    const err = validateDecimalInput(raw, 2, { allowNegative: false, allowZero: true });
    if (err) {
      setNotice({ kind: 'warning', text: `${editingCell.category.name}: ${err}` });
      return;
    }

    const existing = planIndex.get(editingCell.category.id)?.get(editingCell.month);
    const record = buildMonthOverrideRecord({
      userId: user.id,
      categoryId: editingCell.category.id,
      year,
      month: editingCell.month,
      amount: raw,
      existing,
      isOverride: overrideFlag,
      precision: 2,
    });

    setSaving(true);
    try {
      await saveLocalRecord('annualPlans', record);
      setNotice({
        kind: 'info',
        text: overrideFlag
          ? `Set ${MONTH_LABELS_FULL[editingCell.month - 1]} ${year} override for "${editingCell.category.name}".`
          : `Reset ${MONTH_LABELS_FULL[editingCell.month - 1]} ${year} for "${editingCell.category.name}" to default.`,
      });
      setEditingCell(null);
    } finally {
      setSaving(false);
    }
  }

  function openDefaultModal(row: AnnualCategoryRow) {
    const byMonth = planIndex.get(row.category.id);
    const overrideCount = byMonth
      ? Array.from(byMonth.values()).filter((p) => p.is_override).length
      : 0;
    setDefaultModal({
      category: row.category,
      amount: row.monthlyDefault !== null ? String(row.monthlyDefault) : '',
      overwriteOverrides: false,
      overrideCount,
    });
  }

  async function handleSaveDefault(e: FormEvent) {
    e.preventDefault();
    if (!user || !defaultModal) return;
    const raw = defaultModal.amount.trim() || '0';
    const err = validateDecimalInput(raw, 2, { allowNegative: false, allowZero: true });
    if (err) {
      setNotice({ kind: 'warning', text: err });
      return;
    }

    const batch = buildDefaultPlanBatch({
      userId: user.id,
      categoryId: defaultModal.category.id,
      year,
      amount: raw,
      existingPlans: allPlans,
      overwriteOverrides: defaultModal.overwriteOverrides,
      precision: 2,
    });

    setSaving(true);
    try {
      await saveLocalRecordsBatch('annualPlans', batch);
      setNotice({
        kind: 'info',
        text: `Applied monthly default (${formatAmount(raw, 2, baseCurrency)}) across ${batch.length} ${batch.length === 1 ? 'month' : 'months'} for "${defaultModal.category.name}".`,
      });
      setDefaultModal(null);
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyPrevYear() {
    if (!user) return;
    const batch = buildCopyYearBatch({
      userId: user.id,
      sourceYear: year - 1,
      targetYear: year,
      allPlans,
      overwriteExisting: false,
    });
    if (batch.length === 0) {
      setNotice({
        kind: 'warning',
        text: `Nothing new to copy from ${year - 1} (either empty or ${year} cells already exist).`,
      });
      return;
    }
    setSaving(true);
    try {
      await saveLocalRecordsBatch('annualPlans', batch);
      setNotice({
        kind: 'info',
        text: `Copied ${batch.length} planned monthly entries from ${year - 1} into ${year}.`,
      });
    } finally {
      setSaving(false);
    }
  }

  function renderLeafRow(row: AnnualCategoryRow, isSubcategory: boolean) {
    return (
      <tr
        key={row.category.id}
        className="border-b border-slate-800/60 transition hover:bg-slate-900/50"
      >
        <th
          scope="row"
          className={`sticky left-0 z-10 border-r border-slate-800/80 bg-slate-950 px-3 py-2 text-left text-xs font-medium text-slate-200 ${
            isSubcategory ? 'pl-8 text-slate-300' : ''
          }`}
        >
          <span className="block truncate max-w-[180px]" title={row.category.name}>
            {isSubcategory ? `↳ ${row.category.name}` : row.category.name}
          </span>
        </th>

        <td className="border-r border-slate-800/70 px-2 py-1.5 text-right whitespace-nowrap">
          <button
            type="button"
            onClick={() => openDefaultModal(row)}
            title="Set recurring monthly default for all 12 months"
            className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900/80 px-2 py-1 font-mono text-[11px] text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
          >
            <SlidersHorizontal className="h-3 w-3 text-slate-500" />
            <span>{row.monthlyDefault !== null ? formatCompactGridNumber(row.monthlyDefault) : 'Set'}</span>
          </button>
        </td>

        {row.months.map((val, idx) => {
          const plan = row.monthPlans[idx];
          const isOverride = Boolean(plan?.is_override);
          const isEditing =
            editingCell?.category.id === row.category.id && editingCell.month === idx + 1;

          return (
            <td
              key={idx}
              className={`border-r border-slate-800/40 px-1 py-1 text-right font-mono text-[11px] whitespace-nowrap ${
                isOverride ? 'bg-amber-500/5' : ''
              }`}
            >
              {isEditing ? (
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    inputMode="decimal"
                    autoFocus
                    aria-label={`${row.category.name} ${MONTH_LABELS_FULL[idx]} amount`}
                    value={editingCell.value}
                    onChange={(e) =>
                      setEditingCell((prev) => (prev ? { ...prev, value: e.target.value } : null))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void commitCellEdit(true);
                      } else if (e.key === 'Escape') {
                        setEditingCell(null);
                      }
                    }}
                    onBlur={() => void commitCellEdit(true)}
                    className="w-20 rounded border border-emerald-500 bg-slate-900 px-1.5 py-0.5 text-right font-mono text-[11px] text-slate-100 outline-none"
                  />
                  {editingCell.isOverride && editingCell.monthlyDefault !== null && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() =>
                        void commitCellEdit(false, String(editingCell.monthlyDefault ?? 0))
                      }
                      title={`Reset to default (${editingCell.monthlyDefault})`}
                      className="rounded p-0.5 text-amber-400 hover:bg-amber-500/15"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => startEditCell(row, idx)}
                  title={
                    isOverride
                      ? `Monthly override (${MONTH_LABELS_FULL[idx]}) — click to edit`
                      : `Click to override ${MONTH_LABELS_FULL[idx]}`
                  }
                  className={`inline-flex w-full items-center justify-end gap-1 rounded px-1.5 py-1 transition hover:bg-slate-800/80 ${
                    val > 0 ? 'text-slate-200' : 'text-slate-600'
                  }`}
                >
                  {isOverride && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                      aria-label="override"
                    />
                  )}
                  <span>{formatCompactGridNumber(val)}</span>
                </button>
              )}
            </td>
          );
        })}

        <td className="px-3 py-2 text-right font-mono text-xs font-semibold text-slate-100 whitespace-nowrap">
          {formatCompactGridNumber(row.yearTotal)}
        </td>
      </tr>
    );
  }

  return (
    <AppLayout>
      <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">Annual Planning</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Plan 12 months in {baseCurrency}. Set a recurring monthly default or click any cell for a monthly override.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-xl border border-slate-800 bg-slate-900/80 p-1">
              <button
                type="button"
                onClick={() => setYear((y) => y - 1)}
                aria-label="Previous year"
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-3 font-mono text-sm font-semibold text-slate-100">{year}</span>
              <button
                type="button"
                onClick={() => setYear((y) => y + 1)}
                aria-label="Next year"
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            {prevYearCount > 0 && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleCopyPrevYear()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-60"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy from {year - 1}
              </button>
            )}
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">Planned Income ({year})</p>
            <p className="mt-1 font-mono text-lg font-semibold text-emerald-300">
              {formatAmount(summaries.annualIncome, 2, baseCurrency)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">Planned Expenses ({year})</p>
            <p className="mt-1 font-mono text-lg font-semibold text-rose-300">
              {formatAmount(summaries.annualExpenses, 2, baseCurrency)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">Savings / Invest / Debt</p>
            <p className="mt-1 font-mono text-lg font-semibold text-sky-300">
              {formatAmount(summaries.annualAllocations, 2, baseCurrency)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">Planned Unallocated Net</p>
            <p
              className={`mt-1 font-mono text-lg font-semibold ${
                summaries.annualNetCashflow >= 0 ? 'text-emerald-300' : 'text-amber-300'
              }`}
            >
              {formatAmount(summaries.annualNetCashflow, 2, baseCurrency)}
            </p>
          </div>
        </div>

        {/* Planned Loan Disbursements (Informational — Not counted as Income) */}
        {plannedDisbursements.entries.length > 0 && (
          <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Landmark className="h-4 w-4 text-sky-300" />
                <div>
                  <p className="text-xs font-semibold text-sky-200">
                    Planned Loan Disbursements ({year})
                    <span className="ml-2 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                      Not counted as Income
                    </span>
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Expected inflows total:{' '}
                    <span className="font-mono text-sky-200">
                      +{formatAmount(plannedDisbursements.annualTotal, 2, baseCurrency)}
                    </span>
                    {plannedDisbursements.missingRateUnits.length > 0 && (
                      <span className="ml-2 text-amber-300">
                        (missing FX rate for {plannedDisbursements.missingRateUnits.join(', ')})
                      </span>
                    )}
                  </p>
                </div>
              </div>
              <Link
                to="/debts"
                className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/20"
              >
                Manage / Confirm
              </Link>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-1.5 sm:grid-cols-6 lg:grid-cols-12">
              {MONTH_LABELS_SHORT.map((label, idx) => {
                const amt = plannedDisbursements.monthlyTotals[idx];
                return (
                  <div
                    key={label}
                    className={`rounded-lg border px-2 py-1 text-center font-mono text-[10px] ${
                      amt > 0
                        ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                        : 'border-slate-800/70 bg-slate-950/40 text-slate-600'
                    }`}
                  >
                    <div className="font-sans text-[9px] uppercase text-slate-400">{label}</div>
                    <div>{amt > 0 ? `+${formatAmount(amt, 0)}` : '—'}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {notice && (
          <div
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              notice.kind === 'warning'
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss notice"
              className="opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Filter Chips */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {(['all', ...PLAN_TYPE_ORDER] as TypeFilter[]).map((t) => (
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
                {t === 'all' ? 'All Types' : CATEGORY_TYPE_META[t].label}
              </button>
            ))}
          </div>
          <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            Amber dot indicates a monthly override (independent months, no rollover).
          </p>
        </div>

        {/* 12-Month Scrollable Grid with Sticky Headers */}
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-950">
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="annual-plan-caption"
            className="max-h-[70vh] overflow-auto"
          >
            <table className="w-full min-w-[1160px] border-separate border-spacing-0 text-left">
              <caption id="annual-plan-caption" className="sr-only">
                Annual budget planning grid for {year} in {baseCurrency}
              </caption>
              <thead className="sticky top-0 z-20 bg-slate-900">
                <tr className="border-b border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th
                    scope="col"
                    className="sticky left-0 z-30 border-r border-b border-slate-800 bg-slate-900 px-3 py-2.5 text-left"
                  >
                    Category
                  </th>
                  <th
                    scope="col"
                    className="border-r border-b border-slate-800 px-2 py-2.5 text-right whitespace-nowrap"
                  >
                    Default / mo
                  </th>
                  {MONTH_LABELS_SHORT.map((m) => (
                    <th
                      key={m}
                      scope="col"
                      className="border-r border-b border-slate-800 px-2 py-2.5 text-right whitespace-nowrap"
                    >
                      {m}
                    </th>
                  ))}
                  <th scope="col" className="border-b border-slate-800 px-3 py-2.5 text-right">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleTypes.map((type) => {
                  const section = summaries.byType[type];
                  const meta = CATEGORY_TYPE_META[type];

                  return (
                    <Fragment key={type}>
                      <tr className="bg-slate-900/90">
                        <th
                          scope="row"
                          className="sticky left-0 z-10 border-r border-b border-slate-800 bg-slate-900 px-3 py-2 text-left"
                        >
                          <span
                            className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                        </th>
                        <td className="border-r border-b border-slate-800 px-2 py-2 text-right text-[11px] text-slate-500">
                          —
                        </td>
                        {section.monthlyTotals.map((total, idx) => (
                          <td
                            key={idx}
                            className="border-r border-b border-slate-800 px-2 py-2 text-right font-mono text-[11px] font-semibold text-slate-200 whitespace-nowrap"
                          >
                            {formatCompactGridNumber(total)}
                          </td>
                        ))}
                        <td className="border-b border-slate-800 px-3 py-2 text-right font-mono text-xs font-bold text-slate-100 whitespace-nowrap">
                          {formatCompactGridNumber(section.yearTotal)}
                        </td>
                      </tr>

                      {section.rows.length === 0 ? (
                        <tr className="border-b border-slate-800/60">
                          <td
                            colSpan={15}
                            className="px-4 py-3 text-xs text-slate-500 italic"
                          >
                            No active {meta.label.toLowerCase()} categories. Add them in Categories.
                          </td>
                        </tr>
                      ) : (
                        section.rows.map((row) => {
                          if (!row.hasChildren) {
                            return renderLeafRow(row, false);
                          }
                          const isCollapsed = collapsedParents.has(row.category.id);
                          return (
                            <Fragment key={row.category.id}>
                              <tr className="border-b border-slate-800/70 bg-slate-900/35">
                                <th
                                  scope="row"
                                  className="sticky left-0 z-10 border-r border-slate-800/80 bg-slate-950/95 px-2 py-2 text-left text-xs font-semibold text-slate-100"
                                >
                                  <button
                                    type="button"
                                    onClick={() => toggleParent(row.category.id)}
                                    className="flex w-full items-center gap-1.5 text-left hover:text-emerald-300"
                                  >
                                    {isCollapsed ? (
                                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                                    ) : (
                                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                                    )}
                                    <span className="truncate max-w-[165px]">{row.category.name}</span>
                                  </button>
                                </th>
                                <td className="border-r border-slate-800/70 px-2 py-2 text-right text-[10px] text-slate-500 italic">
                                  Rollup
                                </td>
                                {row.months.map((val, idx) => (
                                  <td
                                    key={idx}
                                    className="border-r border-slate-800/40 px-2 py-2 text-right font-mono text-[11px] font-medium text-slate-300 whitespace-nowrap"
                                  >
                                    {formatCompactGridNumber(val)}
                                  </td>
                                ))}
                                <td className="px-3 py-2 text-right font-mono text-xs font-semibold text-slate-100 whitespace-nowrap">
                                  {formatCompactGridNumber(row.yearTotal)}
                                </td>
                              </tr>
                              {!isCollapsed && row.children.map((child) => renderLeafRow(child, true))}
                            </Fragment>
                          );
                        })
                      )}
                    </Fragment>
                  );
                })}

                {typeFilter === 'all' && (
                  <tr className="bg-slate-900 font-semibold">
                    <th
                      scope="row"
                      className="sticky left-0 z-10 border-r border-t border-slate-700 bg-slate-900 px-3 py-2.5 text-left text-xs text-slate-100"
                    >
                      Net Planned Cashflow
                    </th>
                    <td className="border-r border-t border-slate-700 px-2 py-2.5 text-right text-[11px] text-slate-500">
                      —
                    </td>
                    {summaries.monthlyNetCashflow.map((val, idx) => (
                      <td
                        key={idx}
                        className={`border-r border-t border-slate-700 px-2 py-2.5 text-right font-mono text-[11px] whitespace-nowrap ${
                          val > 0
                            ? 'text-emerald-300'
                            : val < 0
                              ? 'text-rose-300'
                              : 'text-slate-500'
                        }`}
                      >
                        {formatCompactGridNumber(val)}
                      </td>
                    ))}
                    <td
                      className={`border-t border-slate-700 px-3 py-2.5 text-right font-mono text-xs whitespace-nowrap ${
                        summaries.annualNetCashflow >= 0 ? 'text-emerald-300' : 'text-rose-300'
                      }`}
                    >
                      {formatCompactGridNumber(summaries.annualNetCashflow)}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Monthly Default Modal */}
      <dialog
        ref={defaultDialogRef}
        aria-labelledby="default-plan-title"
        onClose={() => setDefaultModal(null)}
        {...({ closedby: 'any' } as Record<string, unknown>)}
        className="m-auto w-[min(92vw,26rem)] rounded-2xl border border-slate-800 bg-slate-900 p-0 text-slate-100 shadow-2xl"
      >
        {defaultModal && (
          <form onSubmit={handleSaveDefault} className="space-y-4 p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h1 id="default-plan-title" className="text-base font-semibold text-slate-100">
                  Monthly Default — {defaultModal.category.name}
                </h1>
                <p className="mt-0.5 text-xs text-slate-400">
                  Auto-populates all 12 months of {year} in {baseCurrency}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDefaultModal(null)}
                aria-label="Close"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label htmlFor="default-amt" className="mb-1 block text-xs font-medium text-slate-300">
                Recurring Monthly Amount ({baseCurrency})
              </label>
              <input
                id="default-amt"
                type="text"
                inputMode="decimal"
                autoFocus
                required
                value={defaultModal.amount}
                onChange={(e) =>
                  setDefaultModal((prev) => (prev ? { ...prev, amount: e.target.value } : null))
                }
                placeholder="0.00"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            {defaultModal.overrideCount > 0 && (
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200">
                <input
                  type="checkbox"
                  checked={defaultModal.overwriteOverrides}
                  onChange={(e) =>
                    setDefaultModal((prev) =>
                      prev ? { ...prev, overwriteOverrides: e.target.checked } : null,
                    )
                  }
                  className="mt-0.5 accent-amber-400"
                />
                <span>
                  Overwrite {defaultModal.overrideCount} existing monthly{' '}
                  {defaultModal.overrideCount === 1 ? 'override' : 'overrides'} in {year}. Leave unchecked to preserve custom months.
                </span>
              </label>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDefaultModal(null)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
              >
                {saving ? 'Applying...' : 'Apply to Year'}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </AppLayout>
  );
}
