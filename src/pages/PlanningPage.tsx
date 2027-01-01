import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CalendarCheck2,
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
import { MonthlyCloseModal } from '../components/MonthlyCloseModal';
import { db } from '../db/database';
import { saveLocalRecord, saveLocalRecordsBatch } from '../db/mutations';
import {
  buildAnnualPlanIndex,
  buildClearCategoryYearBatch,
  buildCopyYearBatch,
  buildDefaultPlanBatch,
  buildMonthOverrideRecord,
  computeAnnualGridSummaries,
  computePlannedSavingsProjection,
  getMonthLabelsFull,
  getMonthLabelsShort,
  type AnnualCategoryRow,
} from '../domain/annualPlan';
import { computeAnnualLiquidSeries } from '../domain/cashflow';
import { CATEGORY_TYPE_META, getCategoryTypeLabel } from '../domain/currencies';
import type { TrafficLight } from '../domain/dashboard';
import { computePlannedDisbursementsByMonth } from '../domain/debts';
import { formatAmount, validateDecimalInput } from '../domain/decimal';
import {
  buildAnnualExecutionIndex,
  computeAnnualComparisonGrid,
  type CapitalSyntheticRow,
  type ComparisonCategoryRow,
} from '../domain/executionGrid';
import {
  buildMonthlyCloseSnapshot,
  detectMonthlyClosingDrift,
  indexMonthlyClosingsForYear,
} from '../domain/monthlyClose';
import { getTransactionBaseAmount, toDateInputValue } from '../domain/transactions';
import { getIntlLocale } from '../i18n';
import { useI18n } from '../i18n/I18nContext';
import type { Category, CategoryType, Transaction } from '../types/domain';

type TypeFilter = 'all' | CategoryType;
type ViewMode = 'plan' | 'execution' | 'comparison';

const PLAN_TYPE_ORDER: CategoryType[] = ['income', 'expense', 'investment', 'debt', 'savings'];

interface EditingCell {
  category: Category;
  month: number; // 1..12
  value: string;
  isOverride: boolean;
  monthlyDefault: number | null;
  flowDirection: 'default' | 'inflow';
}

interface DefaultDialogState {
  category: Category;
  amount: string;
  startMonth: number;
  overwriteOverrides: boolean;
  overrideCount: number;
  error: string | null;
  flowDirection: 'default' | 'inflow';
}

interface DrilldownState {
  title: string;
  subtitle: string;
  month: number; // 1..12
  planned: number;
  actual: number;
  variance: number;
  percent: number | null;
  trafficLight: TrafficLight;
  transactions: Transaction[];
}

function formatCompactGridNumber(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 0.005) return '—';
  return new Intl.NumberFormat(getIntlLocale(), {
    minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatSignedCompact(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 0.005) return '0';
  const sign = value > 0 ? '+' : '−';
  return `${sign}${new Intl.NumberFormat(getIntlLocale(), {
    minimumFractionDigits: Math.abs(value) % 1 === 0 ? 0 : 1,
    maximumFractionDigits: 1,
  }).format(Math.abs(value))}`;
}

function trafficTextClass(light: TrafficLight): string {
  switch (light) {
    case 'green':
      return 'text-emerald-300';
    case 'yellow':
      return 'text-amber-300';
    case 'red':
      return 'text-rose-300';
    default:
      return 'text-slate-500';
  }
}

function trafficBgClass(light: TrafficLight): string {
  switch (light) {
    case 'green':
      return 'bg-emerald-500/5';
    case 'yellow':
      return 'bg-amber-500/8';
    case 'red':
      return 'bg-rose-500/10';
    default:
      return '';
  }
}

export function PlanningPage() {
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const baseCurrency = user?.base_currency ?? 'USD';
  const monthLabelsFull = useMemo(() => getMonthLabelsFull(locale), [locale]);
  const monthLabelsShort = useMemo(() => getMonthLabelsShort(locale), [locale]);

  const currentDate = new Date();
  const currentYear = currentDate.getFullYear();
  const currentMonth = currentDate.getMonth() + 1;
  const [year, setYear] = useState(currentYear);
  const [viewMode, setViewMode] = useState<ViewMode>('plan');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [collapsedParents, setCollapsedParents] = useState<Set<string>>(() => new Set());
  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const [defaultModal, setDefaultModal] = useState<DefaultDialogState | null>(null);
  const [drilldown, setDrilldown] = useState<DrilldownState | null>(null);
  const [closeMonthTarget, setCloseMonthTarget] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const defaultDialogRef = useRef<HTMLDialogElement | null>(null);
  const drilldownDialogRef = useRef<HTMLDialogElement | null>(null);

  const allCategories = useLiveQuery(
    () => db.categories.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );

  const categories = useMemo(
    () => allCategories.filter((c) => !c.is_archived),
    [allCategories],
  );

  const allPlans = useLiveQuery(
    () => db.annualPlans.filter((p) => p.deleted_at === null).toArray(),
    [],
    [],
  );

  const transactions = useLiveQuery(
    () => db.transactions.filter((t) => t.deleted_at === null).toArray(),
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

  const monthlyClosings = useLiveQuery(
    () => db.monthlyClosings.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );

  const reconciliationCheckpoints = useLiveQuery(
    () => db.reconciliationCheckpoints.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const planIndex = useMemo(() => buildAnnualPlanIndex(allPlans, year, 'default'), [allPlans, year]);
  const inflowPlanIndex = useMemo(
    () => buildAnnualPlanIndex(allPlans, year, 'inflow'),
    [allPlans, year],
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
  const annualLiquidSeries = useMemo(
    () => computeAnnualLiquidSeries(year, accounts, transactions, baseCurrency, exchangeRates),
    [year, accounts, transactions, baseCurrency, exchangeRates],
  );
  const summaries = useMemo(
    () =>
      computeAnnualGridSummaries(categories, planIndex, {
        inflowPlanIndex,
        plannedDebtDisbursementsMonths: plannedDisbursements.monthlyTotals,
      }),
    [categories, planIndex, inflowPlanIndex, plannedDisbursements.monthlyTotals],
  );
  const executionIndex = useMemo(
    () => buildAnnualExecutionIndex(transactions, allCategories, year, accounts, baseCurrency),
    [transactions, allCategories, year, accounts, baseCurrency],
  );
  const comparison = useMemo(
    () =>
      computeAnnualComparisonGrid(allCategories, planIndex, executionIndex, {
        inflowPlanIndex,
        plannedDebtDisbursementsMonths: plannedDisbursements.monthlyTotals,
        annualLiquidSeries,
      }),
    [
      allCategories,
      planIndex,
      executionIndex,
      inflowPlanIndex,
      plannedDisbursements.monthlyTotals,
      annualLiquidSeries,
    ],
  );
  const savingsProjection = useMemo(
    () => computePlannedSavingsProjection(annualLiquidSeries.openingYearSavings, summaries),
    [annualLiquidSeries.openingYearSavings, summaries],
  );
  const closingsForYear = useMemo(
    () => indexMonthlyClosingsForYear(monthlyClosings, year),
    [monthlyClosings, year],
  );
  const driftedMonths = useMemo(() => {
    const set = new Set<number>();
    for (const [m, closing] of closingsForYear.entries()) {
      const snap = buildMonthlyCloseSnapshot({
        year,
        month: m,
        accounts,
        transactions,
        baseCurrency,
        exchangeRates,
        reconciliationCheckpoints,
      });
      if (detectMonthlyClosingDrift(closing, snap).hasDrift) {
        set.add(m);
      }
    }
    return set;
  }, [
    closingsForYear,
    year,
    accounts,
    transactions,
    baseCurrency,
    exchangeRates,
    reconciliationCheckpoints,
  ]);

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

  useEffect(() => {
    const dialog = drilldownDialogRef.current;
    if (!dialog) return;
    if (drilldown) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [drilldown]);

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
      flowDirection: row.flowDirection ?? 'default',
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

    const activeIndex = editingCell.flowDirection === 'inflow' ? inflowPlanIndex : planIndex;
    const existing = activeIndex.get(editingCell.category.id)?.get(editingCell.month);
    const record = buildMonthOverrideRecord({
      userId: user.id,
      categoryId: editingCell.category.id,
      year,
      month: editingCell.month,
      amount: raw,
      existing,
      isOverride: overrideFlag,
      precision: 2,
      flowDirection: editingCell.flowDirection,
    });

    setSaving(true);
    try {
      await saveLocalRecord('annualPlans', record);
      setNotice({
        kind: 'info',
        text: overrideFlag
          ? t('planning.noticeOverrideSet', {
              month: monthLabelsFull[editingCell.month - 1],
              year,
              name: editingCell.category.name,
            })
          : t('planning.noticeOverrideReset', {
              month: monthLabelsFull[editingCell.month - 1],
              year,
              name: editingCell.category.name,
            }),
      });
      setEditingCell(null);
    } finally {
      setSaving(false);
    }
  }

  function openDefaultModal(row: AnnualCategoryRow) {
    const dir = row.flowDirection ?? 'default';
    const activeIndex = dir === 'inflow' ? inflowPlanIndex : planIndex;
    const byMonth = activeIndex.get(row.category.id);
    const overrideCount = byMonth
      ? Array.from(byMonth.values()).filter((p) => p.is_override).length
      : 0;
    const defaultStartMonth = year === currentYear && planIndex.size === 0 ? currentMonth : 1;
    setDefaultModal({
      category: row.category,
      amount: row.monthlyDefault !== null ? String(row.monthlyDefault) : '',
      startMonth: defaultStartMonth,
      overwriteOverrides: false,
      overrideCount,
      error: null,
      flowDirection: dir,
    });
  }

  async function handleSaveDefault(e: FormEvent) {
    e.preventDefault();
    if (!user || !defaultModal) return;
    const raw = defaultModal.amount.trim() || '0';
    const err = validateDecimalInput(raw, 2, { allowNegative: false, allowZero: true });
    if (err) {
      setDefaultModal((prev) => (prev ? { ...prev, error: err } : null));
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
      startMonth: defaultModal.startMonth,
      flowDirection: defaultModal.flowDirection,
    });

    setSaving(true);
    try {
      await saveLocalRecordsBatch('annualPlans', batch);
      setNotice({
        kind: 'info',
        text: t(
          batch.length === 1
            ? 'planning.noticeDefaultAppliedOne'
            : 'planning.noticeDefaultAppliedMany',
          {
            amount: formatAmount(raw, 2, baseCurrency),
            count: batch.length,
            name: defaultModal.category.name,
          },
        ),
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
        text: t('planning.noticeNothingToCopy', {
          prevYear: year - 1,
          year,
        }),
      });
      return;
    }
    setSaving(true);
    try {
      await saveLocalRecordsBatch('annualPlans', batch);
      setNotice({
        kind: 'info',
        text: t('planning.noticeCopied', {
          count: batch.length,
          prevYear: year - 1,
          year,
        }),
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleResetLineToZero() {
    if (!user || !defaultModal) return;
    const batch = buildClearCategoryYearBatch({
      userId: user.id,
      categoryId: defaultModal.category.id,
      year,
      existingPlans: allPlans,
      precision: 2,
      flowDirection: defaultModal.flowDirection,
    });

    if (batch.length === 0) {
      setNotice({
        kind: 'info',
        text: t('planning.noticeAlreadyZero', {
          name: defaultModal.category.name,
          year,
        }),
      });
      setDefaultModal(null);
      return;
    }

    setSaving(true);
    try {
      await saveLocalRecordsBatch('annualPlans', batch);
      setNotice({
        kind: 'info',
        text: t('planning.noticeResetZero', {
          name: defaultModal.category.name,
          year,
          count: batch.length,
        }),
      });
      setDefaultModal(null);
    } finally {
      setSaving(false);
    }
  }

  function openDrilldown(row: ComparisonCategoryRow, monthIdx: number, subtitleOverride?: string) {
    setDrilldown({
      title: row.category.name,
      subtitle:
        subtitleOverride ??
        t('planning.drilldownSubtitle', {
          type: getCategoryTypeLabel(row.category.type, locale),
          base: baseCurrency,
        }),
      month: monthIdx + 1,
      planned: row.plannedMonths[monthIdx],
      actual: row.actualMonths[monthIdx],
      variance: row.varianceMonths[monthIdx],
      percent: row.percentMonths[monthIdx],
      trafficLight: row.trafficLightMonths[monthIdx],
      transactions: row.txsByMonth.get(monthIdx + 1) ?? [],
    });
  }

  function openSyntheticDrilldown(title: string, row: CapitalSyntheticRow, monthIdx: number) {
    const planned = row.plannedMonths[monthIdx];
    const actual = row.actualMonths[monthIdx];
    setDrilldown({
      title,
      subtitle: t('planning.capitalDrilldownSubtitle', { base: baseCurrency }),
      month: monthIdx + 1,
      planned,
      actual,
      variance: actual - planned,
      percent: planned > 0 ? (actual / planned) * 100 : null,
      trafficLight: actual > 0 ? 'green' : 'neutral',
      transactions: row.txsByMonth.get(monthIdx + 1) ?? [],
    });
  }

  function renderComparisonLeafRow(
    row: ComparisonCategoryRow,
    isSubcategory: boolean,
    keyPrefix = '',
    subtitleOverride?: string,
  ) {
    return (
      <tr
        key={`${keyPrefix}${row.category.id}`}
        className="border-b border-slate-800/60 transition hover:bg-slate-900/50"
      >
        <th
          scope="row"
          className={`sticky left-0 z-10 border-r border-slate-800/80 bg-slate-950 px-3 py-2 text-left text-xs font-medium text-slate-200 ${
            isSubcategory ? 'pl-8 text-slate-300' : ''
          }`}
        >
          <span className="block truncate" title={row.category.name}>
            {isSubcategory ? `↳ ${row.category.name}` : row.category.name}
            {row.category.is_archived && (
              <span className="ml-1 text-[9px] text-slate-500">{t('common.archivedParen')}</span>
            )}
          </span>
        </th>

        <td className="border-r border-slate-800/70 px-2 py-1.5 text-right font-mono text-[10px] text-slate-400 whitespace-nowrap">
          {formatCompactGridNumber(row.plannedYearTotal)}
        </td>

        {row.actualMonths.map((actual, idx) => {
          const planned = row.plannedMonths[idx];
          const variance = row.varianceMonths[idx];
          const pct = row.percentMonths[idx];
          const light = row.trafficLightMonths[idx];
          const txCount = row.txsByMonth.get(idx + 1)?.length ?? 0;
          const hasAny = planned > 0 || actual > 0 || txCount > 0;
          const tooltip = `${row.category.name} · ${monthLabelsFull[idx]} ${year}\n${t('common.plan')}: ${formatAmount(planned, 2, baseCurrency)}\n${t('common.actual')}: ${formatAmount(actual, 2, baseCurrency)}\n${t('common.diff')}: ${formatSignedCompact(variance)}${pct !== null ? ` (${pct.toFixed(0)}%)` : ''}${txCount > 0 ? `\n${t('planning.tooltipInspect', { count: txCount })}` : ''}`;

          return (
            <td
              key={idx}
              className={`border-r border-slate-800/40 px-1 py-1 text-right font-mono text-[11px] whitespace-nowrap ${
                viewMode === 'comparison' && hasAny ? trafficBgClass(light) : ''
              }`}
            >
              <button
                type="button"
                onClick={() => openDrilldown(row, idx, subtitleOverride)}
                title={tooltip}
                className="flex w-full flex-col items-end rounded px-1.5 py-0.5 transition hover:bg-slate-800/80"
              >
                <span className={actual > 0 ? 'text-slate-100' : 'text-slate-600'}>
                  {formatCompactGridNumber(actual)}
                </span>
                {viewMode === 'comparison' && hasAny && (
                  <span className={`text-[9px] leading-tight ${trafficTextClass(light)}`}>
                    {pct !== null ? `${pct.toFixed(0)}%` : formatSignedCompact(variance)}
                  </span>
                )}
              </button>
            </td>
          );
        })}

        <td className="px-3 py-1.5 text-right font-mono text-xs whitespace-nowrap">
          <div className="font-semibold text-slate-100">
            {formatCompactGridNumber(row.actualYearTotal)}
          </div>
          {viewMode === 'comparison' && (row.plannedYearTotal > 0 || row.actualYearTotal > 0) && (
            <div className={`text-[9px] font-normal ${trafficTextClass(row.trafficLightYear)}`}>
              {row.percentYearTotal !== null
                ? `${row.percentYearTotal.toFixed(0)}%`
                : formatSignedCompact(row.varianceYearTotal)}
            </div>
          )}
        </td>
      </tr>
    );
  }

  function renderLeafRow(row: AnnualCategoryRow, isSubcategory: boolean, keyPrefix = '') {
    const dir = row.flowDirection ?? 'default';
    return (
      <tr
        key={`${keyPrefix}${row.category.id}`}
        className="border-b border-slate-800/60 transition hover:bg-slate-900/50"
      >
        <th
          scope="row"
          className={`sticky left-0 z-10 border-r border-slate-800/80 bg-slate-950 px-3 py-2 text-left text-xs font-medium text-slate-200 ${
            isSubcategory ? 'pl-8 text-slate-300' : ''
          }`}
        >
          <span className="block truncate" title={row.category.name}>
            {isSubcategory ? `↳ ${row.category.name}` : row.category.name}
          </span>
        </th>

        <td className="border-r border-slate-800/70 px-1 py-1.5 text-right whitespace-nowrap">
          <button
            type="button"
            onClick={() => openDefaultModal(row)}
            title={t('planning.setDefaultTitle')}
            className="inline-flex max-w-full items-center gap-1 rounded-md border border-slate-800 bg-slate-900/80 px-1.5 py-1 font-mono text-[11px] text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
          >
            <SlidersHorizontal className="h-3 w-3 text-slate-500" />
            <span>
              {row.monthlyDefault !== null
                ? formatCompactGridNumber(row.monthlyDefault)
                : t('planning.setBtn')}
            </span>
          </button>
        </td>

        {row.months.map((val, idx) => {
          const plan = row.monthPlans[idx];
          const isOverride = Boolean(plan?.is_override);
          const isEditing =
            editingCell?.category.id === row.category.id &&
            editingCell.month === idx + 1 &&
            editingCell.flowDirection === dir;

          return (
            <td
              key={idx}
              className={`border-r border-slate-800/40 px-1 py-1 text-right font-mono text-[11px] whitespace-nowrap ${
                isOverride ? 'bg-amber-500/5' : ''
              }`}
            >
              {isEditing ? (
                <div className="flex w-full min-w-0 items-center gap-0.5">
                  <input
                    type="text"
                    inputMode="decimal"
                    autoFocus
                    aria-label={t('planning.cellAria', {
                      category: row.category.name,
                      month: monthLabelsFull[idx],
                    })}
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
                    className="w-full min-w-0 rounded border border-emerald-500 bg-slate-900 px-1 py-0.5 text-right font-mono text-[11px] text-slate-100 outline-none"
                  />
                  {editingCell.isOverride && editingCell.monthlyDefault !== null && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() =>
                        void commitCellEdit(false, String(editingCell.monthlyDefault ?? 0))
                      }
                      title={t('planning.resetToDefaultTitle', {
                        value: editingCell.monthlyDefault,
                      })}
                      className="shrink-0 rounded p-0.5 text-amber-400 hover:bg-amber-500/15"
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
                      ? t('planning.overrideTitle', { month: monthLabelsFull[idx] })
                      : t('planning.clickOverrideTitle', { month: monthLabelsFull[idx] })
                  }
                  className={`inline-flex w-full items-center justify-end gap-1 rounded px-1.5 py-1 transition hover:bg-slate-800/80 ${
                    val > 0 ? 'text-slate-200' : 'text-slate-600'
                  }`}
                >
                  {isOverride && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                      aria-label={t('planning.overrideAria')}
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

  const activeMonthForClose =
    closeMonthTarget ?? (year === currentYear ? currentDate.getMonth() + 1 : 12);

  return (
    <AppLayout wide>
      <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              {viewMode === 'plan'
                ? t('planning.titlePlan')
                : viewMode === 'execution'
                  ? t('planning.titleExecution')
                  : t('planning.titleComparison')}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {viewMode === 'plan'
                ? t('planning.subtitlePlan', { base: baseCurrency })
                : viewMode === 'execution'
                  ? t('planning.subtitleExecution', { base: baseCurrency })
                  : t('planning.subtitleComparison', { base: baseCurrency })}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* View Mode Switcher */}
            <div className="inline-flex items-center rounded-xl border border-slate-800 bg-slate-900/80 p-1 text-xs">
              {(
                [
                  { id: 'plan', label: t('planning.tabPlan') },
                  { id: 'execution', label: t('planning.tabExecution') },
                  { id: 'comparison', label: t('planning.tabComparison') },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setViewMode(tab.id)}
                  className={`rounded-lg px-2.5 py-1.5 font-medium transition ${
                    viewMode === tab.id
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center rounded-xl border border-slate-800 bg-slate-900/80 p-1">
              <button
                type="button"
                onClick={() => setYear((y) => y - 1)}
                aria-label={t('common.previousYear')}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-3 font-mono text-sm font-semibold text-slate-100">{year}</span>
              <button
                type="button"
                onClick={() => setYear((y) => y + 1)}
                aria-label={t('common.nextYear')}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            {viewMode === 'plan' && prevYearCount > 0 && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleCopyPrevYear()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-60"
              >
                <Copy className="h-3.5 w-3.5" />
                {t('planning.copyFrom', { year: year - 1 })}
              </button>
            )}

            {viewMode !== 'plan' && (
              <button
                type="button"
                onClick={() =>
                  setCloseMonthTarget(year === currentYear ? currentDate.getMonth() + 1 : 12)
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20"
              >
                <CalendarCheck2 className="h-3.5 w-3.5" />
                {t('planning.closeMonth')}
              </button>
            )}
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {viewMode === 'plan' ? (
            <>
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                <p className="text-xs text-slate-400">{t('planning.plannedIncome', { year })}</p>
                <p className="mt-1 font-mono text-lg font-semibold text-emerald-300">
                  {formatAmount(summaries.annualIncome, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                <p className="text-xs text-slate-400">{t('planning.plannedExpenses', { year })}</p>
                <p className="mt-1 font-mono text-lg font-semibold text-rose-300">
                  {formatAmount(summaries.annualExpenses, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                <p className="text-xs text-slate-400">{t('planning.plannedCapitalNet')}</p>
                <p
                  className={`mt-1 font-mono text-lg font-semibold ${
                    summaries.annualCapitalNet >= 0 ? 'text-sky-300' : 'text-amber-300'
                  }`}
                >
                  {summaries.annualCapitalNet > 0 ? '+' : ''}
                  {formatAmount(summaries.annualCapitalNet, 2, baseCurrency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                <p className="text-xs text-slate-400">{t('planning.plannedNet')}</p>
                <p
                  className={`mt-1 font-mono text-lg font-semibold ${
                    summaries.annualNetCashflow >= 0 ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  {summaries.annualNetCashflow > 0 ? '+' : ''}
                  {formatAmount(summaries.annualNetCashflow, 2, baseCurrency)}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                  {t('planning.liquidSavingsPool', {
                    amount: formatAmount(
                      annualLiquidSeries.currentLiquidSavingsTotal,
                      2,
                      baseCurrency,
                    ),
                  })}
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                <p className="text-xs text-slate-400">{t('planning.actualIncome', { year })}</p>
                <p className="mt-1 font-mono text-lg font-semibold text-emerald-300">
                  {formatAmount(comparison.annualActualIncome, 2, baseCurrency)}
                </p>
                {viewMode === 'comparison' && (
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                    {t('common.plan')}: {formatAmount(summaries.annualIncome, 2, baseCurrency)}
                  </p>
                )}
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                <p className="text-xs text-slate-400">{t('planning.actualExpenses', { year })}</p>
                <p className="mt-1 font-mono text-lg font-semibold text-rose-300">
                  {formatAmount(comparison.annualActualExpenses, 2, baseCurrency)}
                </p>
                {viewMode === 'comparison' && (
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                    {t('common.plan')}: {formatAmount(summaries.annualExpenses, 2, baseCurrency)}
                  </p>
                )}
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                <p className="text-xs text-slate-400">{t('planning.actualCapitalNet')}</p>
                <p
                  className={`mt-1 font-mono text-lg font-semibold ${
                    comparison.actualCapitalNetAnnual >= 0 ? 'text-sky-300' : 'text-amber-300'
                  }`}
                >
                  {comparison.actualCapitalNetAnnual > 0 ? '+' : ''}
                  {formatAmount(comparison.actualCapitalNetAnnual, 2, baseCurrency)}
                </p>
                {viewMode === 'comparison' && (
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                    {t('common.plan')}: {formatAmount(summaries.annualCapitalNet, 2, baseCurrency)}
                  </p>
                )}
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                <p className="text-xs text-slate-400">{t('planning.actualNet')}</p>
                <p
                  className={`mt-1 font-mono text-lg font-semibold ${
                    comparison.actualNetCashflowAnnual >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {comparison.actualNetCashflowAnnual > 0 ? '+' : ''}
                  {formatAmount(comparison.actualNetCashflowAnnual, 2, baseCurrency)}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-emerald-400/90">
                  {t('planning.liquidSavingsPool', {
                    amount: formatAmount(
                      annualLiquidSeries.currentLiquidSavingsTotal,
                      2,
                      baseCurrency,
                    ),
                  })}
                </p>
              </div>
            </>
          )}
        </div>

        {/* Shortfall Warning in Plan Mode */}
        {viewMode === 'plan' && savingsProjection.shortfallMonthCount > 0 && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
            <span>
              {t('planning.shortfallBanner', {
                months: t(
                  savingsProjection.shortfallMonthCount === 1
                    ? 'planning.shortfallOne'
                    : 'planning.shortfallMany',
                  { count: savingsProjection.shortfallMonthCount },
                ),
                year,
                pool: formatAmount(annualLiquidSeries.openingYearSavings, 2, baseCurrency),
              })}
            </span>
          </div>
        )}

        {/* Planned Loan Disbursements (Capital Flow + — Not counted as Income) */}
        {viewMode === 'plan' && plannedDisbursements.entries.length > 0 && (
          <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Landmark className="h-4 w-4 text-sky-300" />
                <div>
                  <p className="text-xs font-semibold text-sky-200">
                    {t('planning.plannedDisbTitle', { year })}
                    <span className="ml-2 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                      {t('planning.notCountedIncome')}
                    </span>
                  </p>
                  <p className="text-[11px] text-slate-400">
                    {t('planning.expectedInflows')}{' '}
                    <span className="font-mono text-sky-200">
                      +{formatAmount(plannedDisbursements.annualTotal, 2, baseCurrency)}
                    </span>
                    {plannedDisbursements.missingRateUnits.length > 0 && (
                      <span className="ml-2 text-amber-300">
                        {t('planning.missingFxInline', {
                          units: plannedDisbursements.missingRateUnits.join(', '),
                        })}
                      </span>
                    )}
                  </p>
                </div>
              </div>
              <Link
                to="/debts"
                className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/20"
              >
                {t('planning.manageConfirm')}
              </Link>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-1.5 sm:grid-cols-6 lg:grid-cols-12">
              {monthLabelsShort.map((label, idx) => {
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

        {viewMode === 'plan' && planIndex.size === 0 && (
          <div className="flex flex-wrap items-start gap-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-4 py-3 text-xs text-emerald-100">
            <SlidersHorizontal className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <div className="space-y-0.5">
              <p className="font-semibold text-emerald-200">{t('planning.emptyYearTitle', { year })}</p>
              <p className="text-emerald-100/80">{t('planning.emptyYearSubtitle')}</p>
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
              aria-label={t('common.dismissNotice')}
              className="opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Filter Chips */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {(['all', ...PLAN_TYPE_ORDER] as TypeFilter[]).map((filterType) => (
              <button
                key={filterType}
                type="button"
                onClick={() => setTypeFilter(filterType)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  typeFilter === filterType
                    ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                    : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-100'
                }`}
              >
                {filterType === 'all'
                  ? t('planning.allTypes')
                  : getCategoryTypeLabel(filterType, locale)}
              </button>
            ))}
          </div>
          {viewMode === 'plan' ? (
            <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              {t('planning.overrideLegend', {
                amount: formatAmount(annualLiquidSeries.openingYearSavings, 2, baseCurrency),
              })}
            </p>
          ) : (
            <p className="text-[11px] text-slate-500">{t('planning.drilldownHint')}</p>
          )}
        </div>

        {/* 12-Month Scrollable Grid with Sticky Headers */}
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-950">
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="annual-plan-caption"
            className="max-h-[70vh] overflow-auto"
          >
            <table className="w-full min-w-[1280px] table-fixed border-separate border-spacing-0 text-left">
              <colgroup>
                <col className="w-[210px] 2xl:w-[240px]" />
                <col className="w-[96px] 2xl:w-[106px]" />
                {monthLabelsShort.map((m) => (
                  <col key={m} />
                ))}
                <col className="w-[98px] 2xl:w-[114px]" />
              </colgroup>
              <caption id="annual-plan-caption" className="sr-only">
                {viewMode === 'plan'
                  ? t('planning.captionPlan', { year, base: baseCurrency })
                  : viewMode === 'execution'
                    ? t('planning.captionExecution', { year, base: baseCurrency })
                    : t('planning.captionComparison', { year, base: baseCurrency })}
              </caption>
              <thead className="sticky top-0 z-20 bg-slate-900">
                <tr className="border-b border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th
                    scope="col"
                    className="sticky left-0 z-30 border-r border-b border-slate-800 bg-slate-900 px-3 py-2.5 text-left"
                  >
                    {t('common.category')}
                  </th>
                  <th
                    scope="col"
                    className="border-r border-b border-slate-800 px-2 py-2.5 text-right whitespace-nowrap"
                  >
                    {viewMode === 'plan' ? t('planning.colDefaultMo') : t('planning.colYearPlan')}
                  </th>
                  {monthLabelsShort.map((m, idx) => {
                    const monthNum = idx + 1;
                    const isClosed = closingsForYear.has(monthNum);
                    const hasDrift = driftedMonths.has(monthNum);
                    return (
                      <th
                        key={m}
                        scope="col"
                        className="border-r border-b border-slate-800 px-2 py-2.5 text-right whitespace-nowrap"
                      >
                        {viewMode === 'plan' ? (
                          <span>{m}</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setCloseMonthTarget(monthNum)}
                            title={
                              hasDrift
                                ? t('planning.closedDriftMonthTitle', { month: m, year })
                                : isClosed
                                  ? t('planning.closedMonthTitle', { month: m, year })
                                  : t('planning.closeMonthTitle', { month: m, year })
                            }
                            className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition hover:bg-slate-800 hover:text-emerald-300"
                          >
                            {isClosed && (
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  hasDrift ? 'bg-amber-400' : 'bg-emerald-400'
                                }`}
                                aria-label={t('planning.closedAria')}
                              />
                            )}
                            <span>{m}</span>
                          </button>
                        )}
                      </th>
                    );
                  })}
                  <th scope="col" className="border-b border-slate-800 px-3 py-2.5 text-right">
                    {t('common.total')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {viewMode === 'plan'
                  ? visibleTypes.map((type) => {
                      const section = summaries.byType[type];
                      const meta = CATEGORY_TYPE_META[type];
                      const typeLabel = getCategoryTypeLabel(type, locale);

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
                                {typeLabel}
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
                                {t('planning.emptyActiveType', { type: typeLabel.toLowerCase() })}
                              </td>
                            </tr>
                          ) : (
                            section.rows.map((row) => {
                              if (!row.hasChildren) {
                                return renderLeafRow(row, false);
                              }
                              if (row.children.length === 0) {
                                return (
                                  <tr
                                    key={row.category.id}
                                    className="border-b border-slate-800/70 bg-slate-900/25"
                                  >
                                    <th
                                      scope="row"
                                      className="sticky left-0 z-10 border-r border-slate-800/80 bg-slate-950/95 px-3 py-2 text-left text-xs font-semibold text-slate-300"
                                    >
                                      <span className="block truncate" title={row.category.name}>
                                        {row.category.name}
                                      </span>
                                    </th>
                                    <td
                                      colSpan={14}
                                      className="px-3 py-2 text-[11px] text-slate-500 italic"
                                    >
                                      <span>{t('planning.noSubcategories')} </span>
                                      <Link
                                        to="/categories"
                                        className="not-italic font-medium text-emerald-400 hover:underline"
                                      >
                                        {t('planning.addSubcategoryLink')}
                                      </Link>
                                    </td>
                                  </tr>
                                );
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
                                        <span className="truncate" title={row.category.name}>
                                          {row.category.name}
                                        </span>
                                      </button>
                                    </th>
                                    <td className="border-r border-slate-800/70 px-2 py-2 text-right text-[10px] text-slate-500 italic">
                                      {t('planning.rollup')}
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
                                  {!isCollapsed &&
                                    row.children.map((child) => renderLeafRow(child, true))}
                                </Fragment>
                              );
                            })
                          )}
                        </Fragment>
                      );
                    })
                  : visibleTypes.map((type) => {
                      const section = comparison.byType[type];
                      const meta = CATEGORY_TYPE_META[type];
                      const typeLabel = getCategoryTypeLabel(type, locale);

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
                                {typeLabel}
                              </span>
                            </th>
                            <td className="border-r border-b border-slate-800 px-2 py-2 text-right font-mono text-[10px] text-slate-400">
                              {formatCompactGridNumber(section.plannedYearTotal)}
                            </td>
                            {section.actualMonthlyTotals.map((actual, idx) => (
                              <td
                                key={idx}
                                className="border-r border-b border-slate-800 px-2 py-2 text-right font-mono text-[11px] font-semibold text-slate-200 whitespace-nowrap"
                              >
                                <div>{formatCompactGridNumber(actual)}</div>
                                {viewMode === 'comparison' &&
                                  (section.plannedMonthlyTotals[idx] > 0 || actual > 0) && (
                                    <div
                                      className={`text-[9px] font-normal ${trafficTextClass(
                                        section.trafficLightMonths[idx],
                                      )}`}
                                    >
                                      {formatSignedCompact(section.varianceMonthlyTotals[idx])}
                                    </div>
                                  )}
                              </td>
                            ))}
                            <td className="border-b border-slate-800 px-3 py-2 text-right font-mono text-xs font-bold text-slate-100 whitespace-nowrap">
                              {formatCompactGridNumber(section.actualYearTotal)}
                            </td>
                          </tr>

                          {section.rows.length === 0 ? (
                            <tr className="border-b border-slate-800/60">
                              <td
                                colSpan={15}
                                className="px-4 py-3 text-xs text-slate-500 italic"
                              >
                                {t('planning.emptyDataType', { type: typeLabel.toLowerCase() })}
                              </td>
                            </tr>
                          ) : (
                            section.rows.map((row) => {
                              if (!row.hasChildren) {
                                return renderComparisonLeafRow(row, false);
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
                                        <span className="truncate max-w-[165px]">
                                          {row.category.name}
                                        </span>
                                      </button>
                                    </th>
                                    <td className="border-r border-slate-800/70 px-2 py-2 text-right font-mono text-[10px] text-slate-400">
                                      {formatCompactGridNumber(row.plannedYearTotal)}
                                    </td>
                                    {row.actualMonths.map((actual, idx) => (
                                      <td
                                        key={idx}
                                        className="border-r border-slate-800/40 px-1 py-1 text-right font-mono text-[11px] font-medium text-slate-300 whitespace-nowrap"
                                      >
                                        <button
                                          type="button"
                                          onClick={() => openDrilldown(row, idx)}
                                          className="flex w-full flex-col items-end rounded px-1.5 py-0.5 hover:bg-slate-800/80"
                                        >
                                          <span>{formatCompactGridNumber(actual)}</span>
                                          {viewMode === 'comparison' &&
                                            (row.plannedMonths[idx] > 0 || actual > 0) && (
                                              <span
                                                className={`text-[9px] font-normal ${trafficTextClass(
                                                  row.trafficLightMonths[idx],
                                                )}`}
                                              >
                                                {row.percentMonths[idx] !== null
                                                  ? `${row.percentMonths[idx]!.toFixed(0)}%`
                                                  : formatSignedCompact(row.varianceMonths[idx])}
                                              </span>
                                            )}
                                        </button>
                                      </td>
                                    ))}
                                    <td className="px-3 py-2 text-right font-mono text-xs font-semibold text-slate-100 whitespace-nowrap">
                                      {formatCompactGridNumber(row.actualYearTotal)}
                                    </td>
                                  </tr>
                                  {!isCollapsed &&
                                    row.children.map((child) =>
                                      renderComparisonLeafRow(child, true),
                                    )}
                                </Fragment>
                              );
                            })
                          )}
                        </Fragment>
                      );
                    })}

                {/* Investment Withdrawals / Closures (+) section in Plan Mode */}
                {viewMode === 'plan' &&
                  (typeFilter === 'all' || typeFilter === 'investment') &&
                  summaries.investmentInflows.rows.length > 0 && (
                    <Fragment key="investment-inflows-plan">
                      <tr className="bg-slate-900/90">
                        <th
                          scope="row"
                          className="sticky left-0 z-10 border-r border-b border-slate-800 bg-slate-900 px-3 py-2 text-left"
                        >
                          <span className="inline-flex rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                            {t('planning.invWithdrawalsHeader')}
                          </span>
                        </th>
                        <td className="border-r border-b border-slate-800 px-2 py-2 text-right text-[11px] text-slate-500">
                          —
                        </td>
                        {summaries.investmentInflows.monthlyTotals.map((total, idx) => (
                          <td
                            key={idx}
                            className="border-r border-b border-slate-800 px-2 py-2 text-right font-mono text-[11px] font-semibold text-emerald-300 whitespace-nowrap"
                          >
                            {total > 0 ? `+${formatCompactGridNumber(total)}` : '—'}
                          </td>
                        ))}
                        <td className="border-b border-slate-800 px-3 py-2 text-right font-mono text-xs font-bold text-emerald-300 whitespace-nowrap">
                          {summaries.investmentInflows.yearTotal > 0
                            ? `+${formatCompactGridNumber(summaries.investmentInflows.yearTotal)}`
                            : '—'}
                        </td>
                      </tr>
                      {summaries.investmentInflows.rows.map((row) => {
                        if (!row.hasChildren) {
                          return renderLeafRow(row, false, 'inv-in-');
                        }
                        const collapseKey = `inv-in-${row.category.id}`;
                        const isCollapsed = collapsedParents.has(collapseKey);
                        return (
                          <Fragment key={collapseKey}>
                            <tr className="border-b border-slate-800/70 bg-slate-900/35">
                              <th
                                scope="row"
                                className="sticky left-0 z-10 border-r border-slate-800/80 bg-slate-950/95 px-2 py-2 text-left text-xs font-semibold text-slate-100"
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleParent(collapseKey)}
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
                              <td className="border-r border-slate-800/70 px-2 py-2 text-right text-[10px] text-slate-500">
                                —
                              </td>
                              {row.months.map((val, idx) => (
                                <td
                                  key={idx}
                                  className="border-r border-slate-800/40 px-2 py-2 text-right font-mono text-[11px] font-medium text-emerald-300/90 whitespace-nowrap"
                                >
                                  {formatCompactGridNumber(val)}
                                </td>
                              ))}
                              <td className="px-3 py-2 text-right font-mono text-xs font-semibold text-emerald-300 whitespace-nowrap">
                                {formatCompactGridNumber(row.yearTotal)}
                              </td>
                            </tr>
                            {!isCollapsed &&
                              row.children.map((child) => renderLeafRow(child, true, 'inv-in-'))}
                          </Fragment>
                        );
                      })}
                    </Fragment>
                  )}

                {/* Capital Inflows (Investment Withdrawals + & Debt Disbursements +) in Execution / Comparison Mode */}
                {viewMode !== 'plan' &&
                  (typeFilter === 'all' || typeFilter === 'investment') &&
                  (comparison.investmentInflows.actualYearTotal > 0 ||
                    comparison.investmentInflows.plannedYearTotal > 0 ||
                    comparison.unassignedInvestmentInflows.actualYearTotal > 0) && (
                    <Fragment key="investment-inflows-exec">
                      <tr className="bg-slate-900/90">
                        <th
                          scope="row"
                          className="sticky left-0 z-10 border-r border-b border-slate-800 bg-slate-900 px-3 py-2 text-left"
                        >
                          <span className="inline-flex rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                            {t('planning.invWithdrawalsHeader')}
                          </span>
                        </th>
                        <td className="border-r border-b border-slate-800 px-2 py-2 text-right font-mono text-[10px] text-slate-400">
                          {formatCompactGridNumber(comparison.investmentInflows.plannedYearTotal)}
                        </td>
                        {comparison.investmentInflows.actualMonthlyTotals.map((actual, idx) => {
                          const total = actual + comparison.unassignedInvestmentInflows.actualMonths[idx];
                          return (
                            <td
                              key={idx}
                              className="border-r border-b border-slate-800 px-2 py-2 text-right font-mono text-[11px] font-semibold text-emerald-300 whitespace-nowrap"
                            >
                              {total > 0 ? `+${formatCompactGridNumber(total)}` : '—'}
                            </td>
                          );
                        })}
                        <td className="border-b border-slate-800 px-3 py-2 text-right font-mono text-xs font-bold text-emerald-300 whitespace-nowrap">
                          {formatCompactGridNumber(
                            comparison.investmentInflows.actualYearTotal +
                              comparison.unassignedInvestmentInflows.actualYearTotal,
                          )}
                        </td>
                      </tr>
                      {comparison.investmentInflows.rows.map((row) => {
                        if (!row.hasChildren) {
                          return renderComparisonLeafRow(
                            row,
                            false,
                            'inv-in-exec-',
                            t('planning.invWithdrawalsHeader'),
                          );
                        }
                        const collapseKey = `inv-in-exec-${row.category.id}`;
                        const isCollapsed = collapsedParents.has(collapseKey);
                        return (
                          <Fragment key={collapseKey}>
                            <tr className="border-b border-slate-800/70 bg-slate-900/35">
                              <th
                                scope="row"
                                className="sticky left-0 z-10 border-r border-slate-800/80 bg-slate-950/95 px-2 py-2 text-left text-xs font-semibold text-slate-100"
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleParent(collapseKey)}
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
                              <td className="border-r border-slate-800/70 px-2 py-2 text-right font-mono text-[10px] text-slate-400">
                                {formatCompactGridNumber(row.plannedYearTotal)}
                              </td>
                              {row.actualMonths.map((actual, idx) => (
                                <td
                                  key={idx}
                                  className="border-r border-slate-800/40 px-1 py-1 text-right font-mono text-[11px] font-medium text-emerald-300 whitespace-nowrap"
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openDrilldown(row, idx, t('planning.invWithdrawalsHeader'))
                                    }
                                    className="flex w-full flex-col items-end rounded px-1.5 py-0.5 hover:bg-slate-800/80"
                                  >
                                    <span>{formatCompactGridNumber(actual)}</span>
                                  </button>
                                </td>
                              ))}
                              <td className="px-3 py-2 text-right font-mono text-xs font-semibold text-emerald-300 whitespace-nowrap">
                                {formatCompactGridNumber(row.actualYearTotal)}
                              </td>
                            </tr>
                            {!isCollapsed &&
                              row.children.map((child) =>
                                renderComparisonLeafRow(
                                  child,
                                  true,
                                  'inv-in-exec-',
                                  t('planning.invWithdrawalsHeader'),
                                ),
                              )}
                          </Fragment>
                        );
                      })}
                      {comparison.unassignedInvestmentInflows.actualYearTotal > 0 && (
                        <tr className="border-b border-slate-800/60 hover:bg-slate-900/50">
                          <th
                            scope="row"
                            className="sticky left-0 z-10 border-r border-slate-800/80 bg-slate-950 px-3 py-2 text-left text-xs font-medium text-slate-300"
                          >
                            {t('planning.uncategorizedInvWithdrawals')}
                          </th>
                          <td className="border-r border-slate-800/70 px-2 py-1.5 text-right font-mono text-[10px] text-slate-500">
                            —
                          </td>
                          {comparison.unassignedInvestmentInflows.actualMonths.map((actual, idx) => (
                            <td
                              key={idx}
                              className="border-r border-slate-800/40 px-1 py-1 text-right font-mono text-[11px] whitespace-nowrap"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  openSyntheticDrilldown(
                                    t('planning.uncategorizedInvWithdrawals'),
                                    comparison.unassignedInvestmentInflows,
                                    idx,
                                  )
                                }
                                className="w-full rounded px-1.5 py-0.5 text-right text-emerald-300 hover:bg-slate-800/80"
                              >
                                {formatCompactGridNumber(actual)}
                              </button>
                            </td>
                          ))}
                          <td className="px-3 py-1.5 text-right font-mono text-xs font-semibold text-emerald-300">
                            {formatCompactGridNumber(
                              comparison.unassignedInvestmentInflows.actualYearTotal,
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )}

                {/* Debt Disbursements (+) Row in Execution / Comparison Mode */}
                {viewMode !== 'plan' &&
                  (typeFilter === 'all' || typeFilter === 'debt') &&
                  (comparison.debtDisbursements.actualYearTotal > 0 ||
                    comparison.debtDisbursements.plannedYearTotal > 0) && (
                    <tr className="border-b border-slate-800 bg-sky-500/5 hover:bg-sky-500/10">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-r border-slate-800 bg-slate-950 px-3 py-2 text-left text-xs font-semibold text-sky-300"
                      >
                        {t('planning.debtDisbursementsRow')}
                      </th>
                      <td className="border-r border-slate-800 px-2 py-1.5 text-right font-mono text-[10px] text-slate-400">
                        {formatCompactGridNumber(comparison.debtDisbursements.plannedYearTotal)}
                      </td>
                      {comparison.debtDisbursements.actualMonths.map((actual, idx) => (
                        <td
                          key={idx}
                          className="border-r border-slate-800/40 px-1 py-1 text-right font-mono text-[11px] whitespace-nowrap"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              openSyntheticDrilldown(
                                t('planning.debtDisbursementsRow'),
                                comparison.debtDisbursements,
                                idx,
                              )
                            }
                            className="w-full rounded px-1.5 py-0.5 text-right text-sky-300 hover:bg-slate-800/80"
                          >
                            {actual > 0 ? `+${formatCompactGridNumber(actual)}` : '—'}
                          </button>
                        </td>
                      ))}
                      <td className="px-3 py-1.5 text-right font-mono text-xs font-semibold text-sky-300">
                        +{formatCompactGridNumber(comparison.debtDisbursements.actualYearTotal)}
                      </td>
                    </tr>
                  )}

                {typeFilter === 'all' && viewMode === 'plan' && (
                  <>
                    <tr className="bg-slate-900/70">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-r border-t border-slate-800 bg-slate-900 px-3 py-2 text-left text-[11px] font-medium text-slate-300"
                      >
                        {t('planning.operatingFlowRow')}
                      </th>
                      <td className="border-r border-t border-slate-800 px-2 py-2 text-right text-[10px] text-slate-500">
                        —
                      </td>
                      {summaries.monthlyOperatingNet.map((val, idx) => (
                        <td
                          key={idx}
                          className={`border-r border-t border-slate-800 px-2 py-2 text-right font-mono text-[11px] whitespace-nowrap ${
                            val > 0 ? 'text-emerald-300' : val < 0 ? 'text-rose-300' : 'text-slate-500'
                          }`}
                        >
                          {formatSignedCompact(val)}
                        </td>
                      ))}
                      <td
                        className={`border-t border-slate-800 px-3 py-2 text-right font-mono text-xs font-semibold whitespace-nowrap ${
                          summaries.annualOperatingNet >= 0 ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {formatSignedCompact(summaries.annualOperatingNet)}
                      </td>
                    </tr>

                    <tr className="bg-slate-900/70">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-r border-t border-slate-800 bg-slate-900 px-3 py-2 text-left text-[11px] font-medium text-sky-300"
                      >
                        {t('planning.capitalFlowRow')}
                      </th>
                      <td className="border-r border-t border-slate-800 px-2 py-2 text-right text-[10px] text-slate-500">
                        —
                      </td>
                      {summaries.monthlyCapitalNet.map((val, idx) => (
                        <td
                          key={idx}
                          className={`border-r border-t border-slate-800 px-2 py-2 text-right font-mono text-[11px] whitespace-nowrap ${
                            val > 0 ? 'text-sky-300' : val < 0 ? 'text-amber-300' : 'text-slate-500'
                          }`}
                        >
                          {formatSignedCompact(val)}
                        </td>
                      ))}
                      <td
                        className={`border-t border-slate-800 px-3 py-2 text-right font-mono text-xs font-semibold whitespace-nowrap ${
                          summaries.annualCapitalNet >= 0 ? 'text-sky-300' : 'text-amber-300'
                        }`}
                      >
                        {formatSignedCompact(summaries.annualCapitalNet)}
                      </td>
                    </tr>

                    <tr className="bg-slate-900 font-semibold">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-r border-t border-slate-700 bg-slate-900 px-3 py-2.5 text-left text-xs text-slate-100"
                      >
                        {t('planning.netPlannedCashflow')}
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
                          {formatSignedCompact(val)}
                        </td>
                      ))}
                      <td
                        className={`border-t border-slate-700 px-3 py-2.5 text-right font-mono text-xs whitespace-nowrap ${
                          summaries.annualNetCashflow >= 0 ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {formatSignedCompact(summaries.annualNetCashflow)}
                      </td>
                    </tr>

                    <tr className="bg-slate-950 font-semibold">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-r border-t border-slate-800 bg-slate-950 px-3 py-2.5 text-left text-xs text-slate-200"
                      >
                        {t('planning.projectedSavingsBalance')}
                      </th>
                      <td
                        title={t('planning.startingPoolTitle')}
                        className="border-r border-t border-slate-800 px-2 py-2.5 text-right font-mono text-[10px] font-normal text-slate-400 whitespace-nowrap"
                      >
                        {formatCompactGridNumber(savingsProjection.startingBalance)}
                      </td>
                      {savingsProjection.projectedBalanceMonths.map((bal, idx) => {
                        const shortfall = savingsProjection.hasShortfallMonths[idx];
                        return (
                          <td
                            key={idx}
                            title={
                              shortfall
                                ? t('planning.shortfallTitle')
                                : t('planning.projectedAfterMonth', { month: monthLabelsFull[idx] })
                            }
                            className={`border-r border-t border-slate-800 px-2 py-2.5 text-right font-mono text-[11px] whitespace-nowrap ${
                              shortfall
                                ? 'bg-rose-500/15 text-rose-300'
                                : 'text-slate-100'
                            }`}
                          >
                            {formatCompactGridNumber(bal)}
                          </td>
                        );
                      })}
                      <td
                        className={`border-t border-slate-800 px-3 py-2.5 text-right font-mono text-xs whitespace-nowrap ${
                          savingsProjection.endingBalance < 0 ? 'text-rose-300' : 'text-emerald-300'
                        }`}
                      >
                        {formatCompactGridNumber(savingsProjection.endingBalance)}
                      </td>
                    </tr>
                  </>
                )}

                {typeFilter === 'all' && viewMode !== 'plan' && (
                  <>
                    <tr className="bg-slate-900/70">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-r border-t border-slate-800 bg-slate-900 px-3 py-2 text-left text-[11px] font-medium text-slate-300"
                      >
                        {t('planning.operatingFlowRow')}
                      </th>
                      <td className="border-r border-t border-slate-800 px-2 py-2 text-right font-mono text-[10px] text-slate-400">
                        {formatSignedCompact(comparison.plannedOperatingNetAnnual)}
                      </td>
                      {comparison.actualOperatingNetMonths.map((val, idx) => (
                        <td
                          key={idx}
                          className={`border-r border-t border-slate-800 px-2 py-2 text-right font-mono text-[11px] whitespace-nowrap ${
                            val > 0 ? 'text-emerald-300' : val < 0 ? 'text-rose-300' : 'text-slate-500'
                          }`}
                        >
                          {formatSignedCompact(val)}
                        </td>
                      ))}
                      <td
                        className={`border-t border-slate-800 px-3 py-2 text-right font-mono text-xs font-semibold whitespace-nowrap ${
                          comparison.actualOperatingNetAnnual >= 0
                            ? 'text-emerald-300'
                            : 'text-rose-300'
                        }`}
                      >
                        {formatSignedCompact(comparison.actualOperatingNetAnnual)}
                      </td>
                    </tr>

                    <tr className="bg-slate-900/70">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-r border-t border-slate-800 bg-slate-900 px-3 py-2 text-left text-[11px] font-medium text-sky-300"
                      >
                        {t('planning.capitalFlowRow')}
                      </th>
                      <td className="border-r border-t border-slate-800 px-2 py-2 text-right font-mono text-[10px] text-slate-400">
                        {formatSignedCompact(comparison.plannedCapitalNetAnnual)}
                      </td>
                      {comparison.actualCapitalNetMonths.map((val, idx) => (
                        <td
                          key={idx}
                          className={`border-r border-t border-slate-800 px-2 py-2 text-right font-mono text-[11px] whitespace-nowrap ${
                            val > 0 ? 'text-sky-300' : val < 0 ? 'text-amber-300' : 'text-slate-500'
                          }`}
                        >
                          {formatSignedCompact(val)}
                        </td>
                      ))}
                      <td
                        className={`border-t border-slate-800 px-3 py-2 text-right font-mono text-xs font-semibold whitespace-nowrap ${
                          comparison.actualCapitalNetAnnual >= 0 ? 'text-sky-300' : 'text-amber-300'
                        }`}
                      >
                        {formatSignedCompact(comparison.actualCapitalNetAnnual)}
                      </td>
                    </tr>

                    <tr className="bg-slate-900 font-semibold">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-r border-t border-slate-700 bg-slate-900 px-3 py-2.5 text-left text-xs text-slate-100"
                      >
                        {t('planning.netActualCashflow')}
                      </th>
                      <td className="border-r border-t border-slate-700 px-2 py-2.5 text-right font-mono text-[10px] font-normal text-slate-400">
                        {formatSignedCompact(comparison.plannedNetCashflowAnnual)}
                      </td>
                      {comparison.actualNetCashflowMonths.map((val, idx) => (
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
                          {formatSignedCompact(val)}
                        </td>
                      ))}
                      <td
                        className={`border-t border-slate-700 px-3 py-2.5 text-right font-mono text-xs whitespace-nowrap ${
                          comparison.actualNetCashflowAnnual >= 0
                            ? 'text-emerald-300'
                            : 'text-rose-300'
                        }`}
                      >
                        {formatSignedCompact(comparison.actualNetCashflowAnnual)}
                      </td>
                    </tr>

                    <tr className="bg-slate-950 font-semibold">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-r border-t border-slate-800 bg-slate-950 px-3 py-2.5 text-left text-xs text-emerald-300"
                      >
                        {t('planning.actualAccumulatedSavings')}
                      </th>
                      <td
                        title={t('planning.startingPoolTitle')}
                        className="border-r border-t border-slate-800 px-2 py-2.5 text-right font-mono text-[10px] font-normal text-slate-400 whitespace-nowrap"
                      >
                        {formatCompactGridNumber(annualLiquidSeries.openingYearSavings)}
                      </td>
                      {comparison.actualAccumulatedSavingsMonths.map((bal, idx) => (
                        <td
                          key={idx}
                          className={`border-r border-t border-slate-800 px-2 py-2.5 text-right font-mono text-[11px] whitespace-nowrap ${
                            bal < 0 ? 'text-rose-300' : 'text-slate-100'
                          }`}
                        >
                          {formatCompactGridNumber(bal)}
                        </td>
                      ))}
                      <td
                        className={`border-t border-slate-800 px-3 py-2.5 text-right font-mono text-xs whitespace-nowrap ${
                          (comparison.actualAccumulatedSavingsMonths[11] ?? 0) < 0
                            ? 'text-rose-300'
                            : 'text-emerald-300'
                        }`}
                      >
                        {formatCompactGridNumber(comparison.actualAccumulatedSavingsMonths[11] ?? 0)}
                      </td>
                    </tr>
                  </>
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
                  {t('planning.defaultModalTitle', { name: defaultModal.category.name })}
                </h1>
                <p className="mt-0.5 text-xs text-slate-400">
                  {t('planning.defaultModalSubtitle', { year, base: baseCurrency })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDefaultModal(null)}
                aria-label={t('common.close')}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {defaultModal.error && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {defaultModal.error}
              </div>
            )}

            <div>
              <label htmlFor="default-amt" className="mb-1 block text-xs font-medium text-slate-300">
                {t('planning.defaultAmountLabel', { base: baseCurrency })}
              </label>
              <input
                id="default-amt"
                type="text"
                inputMode="decimal"
                autoFocus
                required
                value={defaultModal.amount}
                onChange={(e) =>
                  setDefaultModal((prev) =>
                    prev ? { ...prev, amount: e.target.value, error: null } : null,
                  )
                }
                placeholder="0.00"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="default-start-month" className="text-xs font-medium text-slate-300">
                  {t('planning.applyFromMonthLabel')}
                </label>
                {year === currentYear && currentMonth > 1 && defaultModal.startMonth !== currentMonth && (
                  <button
                    type="button"
                    onClick={() =>
                      setDefaultModal((prev) => (prev ? { ...prev, startMonth: currentMonth } : null))
                    }
                    className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
                  >
                    {t('planning.fromCurrentMonthToDec', {
                      month: monthLabelsShort[currentMonth - 1],
                    })}
                  </button>
                )}
              </div>
              <select
                id="default-start-month"
                value={defaultModal.startMonth}
                onChange={(e) =>
                  setDefaultModal((prev) =>
                    prev ? { ...prev, startMonth: Number(e.target.value) } : null,
                  )
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
              >
                {monthLabelsFull.map((label, idx) => (
                  <option key={idx + 1} value={idx + 1}>
                    {idx + 1 === 1
                      ? t('planning.monthRangeAllYear', { month: label })
                      : t('planning.monthRangeFromToDec', { month: label })}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-500">
                {t('planning.applyFromMonthHint')}
              </p>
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
                  {t(
                    defaultModal.overrideCount === 1
                      ? 'planning.overwriteOne'
                      : 'planning.overwriteMany',
                    { count: defaultModal.overrideCount, year },
                  )}
                </span>
              </label>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleResetLineToZero()}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-60"
                title={t('planning.resetLineTitle')}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('planning.resetLineZero')}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDefaultModal(null)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
                >
                  {saving
                    ? t('planning.applying')
                    : defaultModal.startMonth === 1
                      ? t('planning.applyToYear')
                      : t('planning.applyFromMonthBtn', {
                          month: monthLabelsShort[defaultModal.startMonth - 1],
                        })}
                </button>
              </div>
            </div>
          </form>
        )}
      </dialog>

      {/* Cell Transactions Drill-Down Modal */}
      <dialog
        ref={drilldownDialogRef}
        aria-labelledby="drilldown-modal-title"
        onClose={() => setDrilldown(null)}
        {...({ closedby: 'any' } as Record<string, unknown>)}
        className="m-auto w-[min(94vw,34rem)] rounded-2xl border border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl backdrop:bg-slate-950/75"
      >
        {drilldown && (
          <div className="flex max-h-[82vh] flex-col">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 py-4">
              <div>
                <h1 id="drilldown-modal-title" className="text-sm font-semibold text-slate-100">
                  {drilldown.title} · {monthLabelsFull[drilldown.month - 1]} {year}
                </h1>
                <p className="mt-0.5 text-[11px] text-slate-400">{drilldown.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setDrilldown(null)}
                aria-label={t('common.close')}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 border-b border-slate-800 bg-slate-950/60 px-5 py-3 text-xs">
              <div>
                <p className="text-[10px] uppercase text-slate-500">{t('planning.plannedCol')}</p>
                <p className="font-mono font-semibold text-slate-200">
                  {formatAmount(drilldown.planned, 2, baseCurrency)}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500">{t('common.actual')}</p>
                <p className="font-mono font-semibold text-slate-100">
                  {formatAmount(drilldown.actual, 2, baseCurrency)}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500">{t('common.diff')}</p>
                <p className={`font-mono font-semibold ${trafficTextClass(drilldown.trafficLight)}`}>
                  {formatSignedCompact(drilldown.variance)}
                  {drilldown.percent !== null ? ` (${drilldown.percent.toFixed(0)}%)` : ''}
                </p>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {drilldown.transactions.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  {t('planning.drilldownEmpty', {
                    month: monthLabelsFull[drilldown.month - 1],
                    year,
                  })}
                </p>
              ) : (
                <ul className="divide-y divide-slate-800/70">
                  {drilldown.transactions
                    .slice()
                    .sort((a, b) => b.transaction_date.localeCompare(a.transaction_date))
                    .map((tx) => {
                      const acc = accountById.get(tx.account_id);
                      const baseVal = getTransactionBaseAmount(tx);
                      return (
                        <li
                          key={tx.id}
                          className="flex items-center justify-between gap-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-slate-100">
                              {tx.note || t('common.noNote')}
                            </p>
                            <p className="text-[11px] text-slate-400">
                              {toDateInputValue(tx.transaction_date)} ·{' '}
                              {acc?.name ?? t('common.account')}
                            </p>
                          </div>
                          <div className="shrink-0 text-right font-mono">
                            <p className="font-semibold text-slate-100">
                              {formatAmount(baseVal, 2, baseCurrency)}
                            </p>
                            {acc && acc.currency_unit.toUpperCase() !== baseCurrency.toUpperCase() && (
                              <p className="text-[10px] text-slate-400">
                                {formatAmount(tx.amount, acc.precision, acc.currency_unit)}
                              </p>
                            )}
                          </div>
                        </li>
                      );
                    })}
                </ul>
              )}
            </div>
          </div>
        )}
      </dialog>

      {/* Monthly Close Modal */}
      <MonthlyCloseModal
        isOpen={closeMonthTarget !== null}
        year={year}
        month={activeMonthForClose}
        accounts={accounts}
        categories={allCategories}
        annualPlans={allPlans}
        transactions={transactions}
        exchangeRates={exchangeRates}
        monthlyClosings={monthlyClosings}
        reconciliationCheckpoints={reconciliationCheckpoints}
        onClose={() => setCloseMonthTarget(null)}
        onSaved={(text) => setNotice({ kind: 'info', text })}
      />
    </AppLayout>
  );
}
