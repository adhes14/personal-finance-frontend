import { useMemo, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Database,
  Download,
  Landmark,
  Scale,
  ShieldCheck,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { getErrorMessage } from '../api/errors';
import { useAuth } from '../auth/AuthContext';
import { AnnualEvolutionChart } from '../components/AnnualEvolutionChart';
import { AppLayout } from '../components/AppLayout';
import { useQuickAdd } from '../components/QuickAddContext';
import { db } from '../db/database';
import { getMonthLabelsFull } from '../domain/annualPlan';
import { getAccountTypeLabel } from '../domain/currencies';
import {
  computeDashboardMetrics,
  type CategoryExecutionRow,
  type DashboardPeriodMode,
  type TrafficLight,
} from '../domain/dashboard';
import { formatAmount } from '../domain/decimal';
import { exportWorkspaceToJsonFile } from '../domain/exportJson';
import {
  computeOnboardingChecklist,
  readOnboardingPrefs,
  writeOnboardingPrefs,
} from '../domain/onboarding';
import { getCurrentYearMonth } from '../domain/transactions';
import type { TranslationKey } from '../i18n';
import { useI18n } from '../i18n/I18nContext';
import { useSync } from '../sync/SyncContext';
import type { CategoryType } from '../types/domain';
import { HealthBadge } from './ReconcilePage';

const EXECUTION_TABS: Array<{ type: CategoryType; labelKey: TranslationKey }> = [
  { type: 'expense', labelKey: 'dashboard.tabExpenses' },
  { type: 'savings', labelKey: 'dashboard.tabSavings' },
  { type: 'investment', labelKey: 'dashboard.tabInvestments' },
  { type: 'debt', labelKey: 'dashboard.tabDebt' },
  { type: 'income', labelKey: 'dashboard.tabIncome' },
];

const TRAFFIC_LIGHT_BAR: Record<TrafficLight, string> = {
  green: 'bg-emerald-400',
  yellow: 'bg-amber-400',
  red: 'bg-rose-400',
  neutral: 'bg-slate-600',
};

const TRAFFIC_LIGHT_TEXT: Record<TrafficLight, string> = {
  green: 'text-emerald-300',
  yellow: 'text-amber-300',
  red: 'text-rose-300',
  neutral: 'text-slate-400',
};

function ExecutionProgressBar({
  row,
  baseCurrency,
  isExpanded,
  onToggleExpand,
}: {
  row: CategoryExecutionRow;
  baseCurrency: string;
  isExpanded: boolean;
  onToggleExpand?: () => void;
}) {
  const { t } = useI18n();
  const widthPct =
    row.percent !== null ? Math.min(100, Math.max(0, row.percent)) : row.actual > 0 ? 100 : 0;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          {row.hasChildren && onToggleExpand ? (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-expanded={isExpanded}
              aria-label={`${isExpanded ? t('common.collapse') : t('common.expand')} ${row.category.name}`}
              className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
          ) : (
            <span className="inline-block w-4" aria-hidden="true" />
          )}
          <span className="truncate font-medium text-slate-100">
            {row.category.name}
            {row.category.is_archived && (
              <span className="ml-1.5 text-[10px] font-normal text-slate-500">
                {t('common.archivedParen')}
              </span>
            )}
          </span>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px]">
          <span className="text-slate-200">{formatAmount(row.actual, 2, baseCurrency)}</span>
          <span className="text-slate-500">/ {formatAmount(row.planned, 2)}</span>
          <span
            className={`min-w-[46px] text-right font-semibold ${TRAFFIC_LIGHT_TEXT[row.trafficLight]}`}
          >
            {row.percent !== null
              ? `${Math.round(row.percent)}%`
              : row.actual > 0
                ? t('common.noPlan')
                : '—'}
          </span>
        </div>
      </div>

      <div className="ml-5 h-2 overflow-hidden rounded-full bg-slate-800/90">
        <div
          className={`h-full rounded-full transition-all duration-300 ${TRAFFIC_LIGHT_BAR[row.trafficLight]}`}
          style={{ width: `${widthPct}%` }}
        />
      </div>

      {row.hasChildren && isExpanded && (
        <div className="ml-6 space-y-2.5 border-l border-slate-800 pl-3 pt-1">
          {row.children.map((child) => (
            <ExecutionProgressBar
              key={child.category.id}
              row={child}
              baseCurrency={baseCurrency}
              isExpanded={false}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function WorkspaceHomePage() {
  const { user } = useAuth();
  const { isOnline, lastSyncedAt, pendingCount, lastError } = useSync();
  const { t, locale, intlLocale } = useI18n();
  const { openCreate: openQuickAdd } = useQuickAdd();
  const baseCurrency = user?.base_currency ?? 'USD';

  const currentYM = useMemo(() => getCurrentYearMonth(), []);
  const [periodMode, setPeriodMode] = useState<DashboardPeriodMode>('current_month');
  const [selectedYear, setSelectedYear] = useState(currentYM.year);
  const [selectedMonth, setSelectedMonth] = useState(currentYM.month);
  const [activeTab, setActiveTab] = useState<CategoryType>('expense');
  const [expandedParents, setExpandedParents] = useState<Record<string, boolean>>({});
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [onboardingPrefs, setOnboardingPrefs] = useState(() => readOnboardingPrefs(user?.id));

  const monthLabelsFull = useMemo(() => getMonthLabelsFull(locale), [locale]);

  const accounts = useLiveQuery(() => db.accounts.toArray(), [], []);
  const categories = useLiveQuery(() => db.categories.toArray(), [], []);
  const annualPlans = useLiveQuery(() => db.annualPlans.toArray(), [], []);
  const transactions = useLiveQuery(() => db.transactions.toArray(), [], []);
  const debtProfiles = useLiveQuery(() => db.debtProfiles.toArray(), [], []);
  const exchangeRates = useLiveQuery(() => db.exchangeRates.toArray(), [], []);
  const reconciliationCheckpoints = useLiveQuery(
    () => db.reconciliationCheckpoints.toArray(),
    [],
    [],
  );

  const period = useMemo(() => {
    if (periodMode === 'current_month') {
      return { mode: 'current_month' as const, year: currentYM.year, month: currentYM.month };
    }
    if (periodMode === 'specific_month') {
      return { mode: 'specific_month' as const, year: selectedYear, month: selectedMonth };
    }
    return { mode: 'ytd' as const, year: selectedYear, month: selectedMonth };
  }, [periodMode, currentYM.year, currentYM.month, selectedYear, selectedMonth]);

  const metrics = useMemo(
    () =>
      computeDashboardMetrics({
        period,
        baseCurrency,
        accounts,
        categories,
        annualPlans,
        transactions,
        debtProfiles,
        exchangeRates,
        reconciliationCheckpoints,
      }),
    [
      period,
      baseCurrency,
      accounts,
      categories,
      annualPlans,
      transactions,
      debtProfiles,
      exchangeRates,
      reconciliationCheckpoints,
      locale,
    ],
  );

  const availableYears = useMemo(() => {
    const years = new Set<number>([currentYM.year - 1, currentYM.year, currentYM.year + 1]);
    for (const p of annualPlans) {
      if (p.deleted_at === null) years.add(p.year);
    }
    for (const tx of transactions) {
      if (tx.deleted_at === null) {
        const y = Number(tx.transaction_date.slice(0, 4));
        if (Number.isFinite(y) && y >= 2000 && y <= 2100) years.add(y);
      }
    }
    return Array.from(years).sort((a, b) => a - b);
  }, [annualPlans, transactions, currentYM.year]);

  function toggleParent(id: string) {
    setExpandedParents((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function handleTabKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const idx = EXECUTION_TABS.findIndex((tab) => tab.type === activeTab);
    if (idx < 0) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % EXECUTION_TABS.length;
    else if (e.key === 'ArrowLeft')
      nextIdx = (idx - 1 + EXECUTION_TABS.length) % EXECUTION_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = EXECUTION_TABS.length - 1;

    if (nextIdx >= 0) {
      e.preventDefault();
      const nextTab = EXECUTION_TABS[nextIdx];
      setActiveTab(nextTab.type);
      document.getElementById(`exec-tab-${nextTab.type}`)?.focus();
    }
  }

  async function handleExportJson() {
    if (!user) return;
    setExporting(true);
    setExportStatus(null);
    try {
      const { filename, totalRecords } = await exportWorkspaceToJsonFile(user, db);
      setExportStatus(t('dashboard.exportedStatus', { count: totalRecords, filename }));
    } catch (err) {
      setExportStatus(t('dashboard.exportFailed', { error: getErrorMessage(err) }));
    } finally {
      setExporting(false);
    }
  }

  const onboarding = useMemo(
    () =>
      computeOnboardingChecklist({
        baseCurrencyConfirmed: onboardingPrefs.baseCurrencyConfirmed,
        accounts,
        annualPlans,
        transactions,
        reconciliationCheckpoints,
        year: currentYM.year,
      }),
    [
      onboardingPrefs.baseCurrencyConfirmed,
      accounts,
      annualPlans,
      transactions,
      reconciliationCheckpoints,
      currentYM.year,
    ],
  );

  function handleConfirmBaseCurrency() {
    if (!user) return;
    const next = { ...onboardingPrefs, baseCurrencyConfirmed: true };
    setOnboardingPrefs(next);
    writeOnboardingPrefs(user.id, next);
  }

  function handleDismissOnboarding() {
    if (!user) return;
    const next = { ...onboardingPrefs, dismissed: true };
    setOnboardingPrefs(next);
    writeOnboardingPrefs(user.id, next);
  }

  const activeExecution = metrics.executionByType[activeTab];
  const { kpis } = metrics;

  const incomePct =
    kpis.incomePlanned > 0 ? Math.round((kpis.incomeActual / kpis.incomePlanned) * 100) : null;
  const expensePct =
    kpis.expensePlanned > 0 ? Math.round((kpis.expenseActual / kpis.expensePlanned) * 100) : null;

  const activeTabMeta = EXECUTION_TABS.find((tab) => tab.type === activeTab);

  return (
    <AppLayout>
      <div className="space-y-6">
        {/* Global Period Selector + JSON Export */}
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-slate-100">{t('dashboard.title')}</h2>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                {metrics.periodLabel}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">{t('dashboard.subtitle')}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label={t('dashboard.periodModeAria')}
              className="inline-flex rounded-xl border border-slate-800 bg-slate-950/80 p-1 text-xs"
            >
              {(
                [
                  ['current_month', t('dashboard.currentMonth')],
                  ['specific_month', t('dashboard.month')],
                  ['ytd', t('dashboard.ytd')],
                ] as Array<[DashboardPeriodMode, string]>
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setPeriodMode(mode)}
                  className={`rounded-lg px-2.5 py-1.5 font-medium transition ${
                    periodMode === mode
                      ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-inset ring-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {periodMode === 'specific_month' && (
              <select
                aria-label={t('dashboard.selectMonth')}
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-200 outline-none focus:border-emerald-500"
              >
                {monthLabelsFull.map((label, idx) => (
                  <option key={idx} value={idx + 1}>
                    {label}
                  </option>
                ))}
              </select>
            )}

            {(periodMode === 'specific_month' || periodMode === 'ytd') && (
              <select
                aria-label={t('dashboard.selectYear')}
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-xs text-slate-200 outline-none focus:border-emerald-500"
              >
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => void handleExportJson()}
              disabled={exporting || !user}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {exporting ? t('dashboard.exporting') : t('dashboard.exportJson')}
            </button>
          </div>
        </section>

        {exportStatus && (
          <div
            role="status"
            className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200"
          >
            {exportStatus}
          </div>
        )}

        {user && !onboardingPrefs.dismissed && !onboarding.allCompleted && (
          <section
            aria-label={t('onboarding.aria')}
            className="rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/10 via-slate-900/80 to-slate-900/70 p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-100">{t('onboarding.title')}</h3>
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-300">
                    {t('onboarding.progress', {
                      done: onboarding.completedCount,
                      total: onboarding.totalCount,
                    })}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">{t('onboarding.subtitle')}</p>
              </div>
              <button
                type="button"
                onClick={handleDismissOnboarding}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-[11px] font-medium text-slate-400 transition hover:text-slate-200"
              >
                <X className="h-3 w-3" />
                {t('onboarding.dismiss')}
              </button>
            </div>

            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                style={{
                  width: `${Math.round((onboarding.completedCount / onboarding.totalCount) * 100)}%`,
                }}
              />
            </div>

            <ul className="mt-4 grid gap-2.5 sm:grid-cols-2">
              {onboarding.steps.map((step) => {
                const isDone = step.completed;
                return (
                  <li
                    key={step.id}
                    className={`flex items-start justify-between gap-3 rounded-xl border p-3 transition ${
                      isDone
                        ? 'border-emerald-500/20 bg-emerald-500/5 opacity-80'
                        : 'border-slate-800 bg-slate-950/70'
                    }`}
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      {isDone ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      ) : (
                        <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                      )}
                      <div className="min-w-0">
                        <p
                          className={`text-xs font-semibold ${
                            isDone ? 'text-emerald-200 line-through decoration-emerald-500/40' : 'text-slate-100'
                          }`}
                        >
                          {step.id === 'currency'
                            ? t('onboarding.stepCurrencyTitle', { base: baseCurrency })
                            : step.id === 'accounts'
                              ? t('onboarding.stepAccountsTitle')
                              : step.id === 'planning'
                                ? t('onboarding.stepPlanningTitle')
                                : t('onboarding.stepFirstRecordTitle')}
                        </p>
                        <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                          {step.id === 'currency'
                            ? t('onboarding.stepCurrencyDesc')
                            : step.id === 'accounts'
                              ? t('onboarding.stepAccountsDesc')
                              : step.id === 'planning'
                                ? t('onboarding.stepPlanningDesc')
                                : t('onboarding.stepFirstRecordDesc')}
                        </p>
                      </div>
                    </div>

                    {!isDone && (
                      <div className="shrink-0">
                        {step.id === 'currency' ? (
                          <div className="flex flex-col items-end gap-1">
                            <button
                              type="button"
                              onClick={handleConfirmBaseCurrency}
                              className="rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-emerald-400"
                            >
                              {t('onboarding.confirmCurrency', { base: baseCurrency })}
                            </button>
                            <Link
                              to="/currencies"
                              className="text-[10px] text-slate-400 underline hover:text-emerald-300"
                            >
                              {t('onboarding.changeCurrency')}
                            </Link>
                          </div>
                        ) : step.id === 'accounts' ? (
                          <Link
                            to="/accounts"
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-emerald-400"
                          >
                            {t('onboarding.openAccounts')}
                          </Link>
                        ) : step.id === 'planning' ? (
                          <Link
                            to="/planning"
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-500/20"
                          >
                            {t('onboarding.openPlanning')}
                          </Link>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openQuickAdd({ defaultType: 'expense' })}
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-500/20"
                          >
                            {t('onboarding.addFirstTx')}
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>

            <p className="mt-3 text-[11px] text-slate-400">
              {t('onboarding.categoriesHintPrefix')}{' '}
              <Link to="/categories" className="font-medium text-emerald-400 underline hover:text-emerald-300">
                {t('nav.categories')}
              </Link>{' '}
              ·{' '}
              <Link to="/reconcile" className="font-medium text-emerald-400 underline hover:text-emerald-300">
                {t('nav.reconcile')}
              </Link>
            </p>
          </section>
        )}

        {kpis.missingRateUnits.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                {t('dashboard.missingRatesPrefix', { base: baseCurrency })}{' '}
                <strong>{kpis.missingRateUnits.join(', ')}</strong>.{' '}
                {t('dashboard.missingRatesSuffix')}
              </span>
            </div>
            <Link
              to="/currencies"
              className="font-semibold text-amber-300 underline decoration-amber-400/50 underline-offset-2 hover:text-amber-200"
            >
              {t('dashboard.addRates')}
            </Link>
          </div>
        )}

        {/* Module 1: KPI Summary Cards */}
        <section aria-label={t('dashboard.kpisAria')} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">{t('dashboard.netWorth')}</p>
            <p className="mt-1.5 font-mono text-xl font-semibold text-slate-100">
              {formatAmount(kpis.netWorth, 2, baseCurrency)}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {t('dashboard.assetsAndDebt', {
                assets: formatAmount(kpis.totalAssets, 0),
                debt: formatAmount(kpis.totalDebt, 0),
              })}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-400">{t('dashboard.incomeCard')}</p>
              {incomePct !== null && (
                <span className="font-mono text-[11px] font-semibold text-emerald-300">
                  {incomePct}%
                </span>
              )}
            </div>
            <p className="mt-1.5 font-mono text-xl font-semibold text-emerald-300">
              {formatAmount(kpis.incomeActual, 2, baseCurrency)}
            </p>
            <p className="mt-1 font-mono text-[11px] text-slate-500">
              {t('dashboard.planValue', { value: formatAmount(kpis.incomePlanned, 2, baseCurrency) })}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-400">{t('dashboard.expensesCard')}</p>
              {expensePct !== null && (
                <span
                  className={`font-mono text-[11px] font-semibold ${
                    TRAFFIC_LIGHT_TEXT[metrics.executionByType.expense.trafficLight]
                  }`}
                >
                  {expensePct}%
                </span>
              )}
            </div>
            <p className="mt-1.5 font-mono text-xl font-semibold text-rose-300">
              {formatAmount(kpis.expenseActual, 2, baseCurrency)}
            </p>
            <p className="mt-1 font-mono text-[11px] text-slate-500">
              {t('dashboard.planValue', { value: formatAmount(kpis.expensePlanned, 2, baseCurrency) })}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">{t('dashboard.netBalanceCard')}</p>
            <p
              className={`mt-1.5 font-mono text-xl font-semibold ${
                kpis.netBalanceActual >= 0 ? 'text-sky-300' : 'text-rose-300'
              }`}
            >
              {formatAmount(kpis.netBalanceActual, 2, baseCurrency)}
            </p>
            <p className="mt-1 font-mono text-[11px] text-slate-500">
              {t('dashboard.afterAlloc')}{' '}
              <span
                className={
                  kpis.cashflowAfterAllocationsActual >= 0 ? 'text-emerald-300' : 'text-amber-300'
                }
              >
                {formatAmount(kpis.cashflowAfterAllocationsActual, 2, baseCurrency)}
              </span>{' '}
              · {t('dashboard.planValue', { value: formatAmount(kpis.cashflowAfterAllocationsPlanned, 2) })}
            </p>
          </div>
        </section>

        {/* Debt Overview Module */}
        {(metrics.debtOverview.activeCount > 0 ||
          metrics.debtOverview.plannedCount > 0 ||
          metrics.debtOverview.settledCount > 0 ||
          metrics.debtOverview.periodPrincipalPaid > 0 ||
          metrics.debtOverview.periodInterestPaid > 0 ||
          metrics.debtOverview.periodInsurancePaid > 0) && (
          <section
            aria-label={t('dashboard.debtOverviewAria')}
            className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Landmark className="h-4 w-4 text-amber-300" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    {t('dashboard.debtOverview')}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {t('dashboard.debtCounts', {
                      active: metrics.debtOverview.activeCount,
                      planned: metrics.debtOverview.plannedCount,
                      settled: metrics.debtOverview.settledCount,
                    })}
                  </p>
                </div>
              </div>
              <Link
                to="/debts"
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300 hover:text-emerald-200"
              >
                {t('dashboard.manageDebts')}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">{t('dashboard.repaymentProgress')}</span>
                  <span className="font-mono font-semibold text-emerald-300">
                    {Math.round(metrics.debtOverview.overallProgressPercent)}%
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                    style={{ width: `${metrics.debtOverview.overallProgressPercent}%` }}
                  />
                </div>
                <p className="font-mono text-[11px] text-slate-400">
                  {t('dashboard.paidRatio', {
                    paid: formatAmount(metrics.debtOverview.totalPrincipalPaid, 2, baseCurrency),
                    total: formatAmount(metrics.debtOverview.totalOriginalPrincipal, 2),
                  })}
                </p>
              </div>

              <div className="space-y-1.5 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3.5">
                <p className="text-xs text-slate-400">
                  {t('dashboard.paidInPeriod', { period: metrics.periodLabel })}
                </p>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">{t('common.principal')}</span>
                  <span className="font-mono font-semibold text-sky-300">
                    {formatAmount(metrics.debtOverview.periodPrincipalPaid, 2, baseCurrency)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">{t('dashboard.interestPlusInsurance')}</span>
                  <span className="font-mono font-semibold text-rose-300">
                    {formatAmount(
                      metrics.debtOverview.periodInterestPaid +
                        metrics.debtOverview.periodInsurancePaid,
                      2,
                      baseCurrency,
                    )}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3.5">
                <p className="text-xs text-slate-400">{t('dashboard.next30Days')}</p>
                {metrics.debtOverview.upcomingPayments.length === 0 &&
                metrics.debtOverview.upcomingDisbursements.length === 0 ? (
                  <p className="text-[11px] text-slate-500">{t('dashboard.noUpcomingDebt')}</p>
                ) : (
                  <ul className="space-y-1 text-[11px]">
                    {metrics.debtOverview.upcomingPayments.slice(0, 2).map((ev) => (
                      <li key={`p-${ev.profileId}`} className="flex items-center justify-between gap-2">
                        <span className="truncate text-slate-200">
                          {t('dashboard.payItem', { name: ev.name })}{' '}
                          <span className="text-slate-500">({ev.date})</span>
                        </span>
                        <span className="shrink-0 font-mono text-amber-300">
                          {ev.baseAmount !== null
                            ? formatAmount(ev.baseAmount, 2, baseCurrency)
                            : formatAmount(ev.nativeAmount, 2, ev.currencyUnit)}
                        </span>
                      </li>
                    ))}
                    {metrics.debtOverview.upcomingDisbursements.slice(0, 2).map((ev) => (
                      <li key={`d-${ev.profileId}`} className="flex items-center justify-between gap-2">
                        <span className="truncate text-slate-200">
                          {t('dashboard.disburseItem', { name: ev.name })}{' '}
                          <span className="text-slate-500">({ev.date})</span>
                        </span>
                        <span className="shrink-0 font-mono text-sky-300">
                          +{ev.baseAmount !== null
                            ? formatAmount(ev.baseAmount, 2, baseCurrency)
                            : formatAmount(ev.nativeAmount, 2, ev.currencyUnit)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Module 2: Category Execution Breakdown with Accessible Tabs & Traffic Lights */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                {t('dashboard.executionTitle')}
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                {t('dashboard.executionSubtitle', { period: metrics.periodLabel })}
              </p>
            </div>
            <Link
              to="/planning"
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300"
            >
              {t('dashboard.editAnnualPlan')} <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div
            role="tablist"
            aria-label={t('dashboard.executionTabsAria')}
            onKeyDown={handleTabKeyDown}
            className="flex gap-1 overflow-x-auto border-b border-slate-800 pb-0"
          >
            {EXECUTION_TABS.map(({ type, labelKey }) => {
              const selected = activeTab === type;
              const summary = metrics.executionByType[type];
              return (
                <button
                  key={type}
                  id={`exec-tab-${type}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveTab(type)}
                  className={`relative inline-flex shrink-0 items-center gap-2 px-3.5 py-2.5 text-xs font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                    selected ? 'text-emerald-300' : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  <span>{t(labelKey)}</span>
                  <span
                    className={`h-2 w-2 rounded-full ${TRAFFIC_LIGHT_BAR[summary.trafficLight]}`}
                    aria-hidden="true"
                  />
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 border-b-2 border-emerald-400"
                    />
                  )}
                </button>
              );
            })}
          </div>

          <div
            role="tabpanel"
            aria-labelledby={`exec-tab-${activeTab}`}
            className="pt-4"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-950/60 px-4 py-2.5 text-xs">
              <span className="font-medium text-slate-300">
                {t('dashboard.totalSection', { label: activeTabMeta ? t(activeTabMeta.labelKey) : '' })}
              </span>
              <div className="flex items-center gap-3 font-mono">
                <span className="font-semibold text-slate-100">
                  {formatAmount(activeExecution.actual, 2, baseCurrency)}
                </span>
                <span className="text-slate-500">
                  / {formatAmount(activeExecution.planned, 2, baseCurrency)}
                </span>
                <span
                  className={`font-semibold ${TRAFFIC_LIGHT_TEXT[activeExecution.trafficLight]}`}
                >
                  {activeExecution.percent !== null
                    ? `${Math.round(activeExecution.percent)}%`
                    : activeExecution.actual > 0
                      ? t('common.noPlan')
                      : '—'}
                </span>
              </div>
            </div>

            {activeExecution.rows.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {t('dashboard.noCategoriesSection')}
              </p>
            ) : (
              <div className="space-y-4">
                {activeExecution.rows.map((row) => (
                  <ExecutionProgressBar
                    key={row.category.id}
                    row={row}
                    baseCurrency={baseCurrency}
                    isExpanded={Boolean(expandedParents[row.category.id])}
                    onToggleExpand={
                      row.hasChildren ? () => toggleParent(row.category.id) : undefined
                    }
                  />
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Module 3: 12-Month Annual Evolution Chart */}
        <AnnualEvolutionChart
          data={metrics.annualEvolution}
          baseCurrency={baseCurrency}
          year={period.year}
          highlightedMonths={metrics.monthsIncluded}
        />

        {/* Module 4: Accounts & Reconciliation Health */}
        <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-5 py-3.5">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                {t('dashboard.accountsHealthTitle')}
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                {t('dashboard.accountsHealthSubtitle', { base: baseCurrency })}
              </p>
            </div>
            <Link
              to="/reconcile"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20"
            >
              <Scale className="h-3.5 w-3.5" />
              {t('dashboard.openReconcile')}
            </Link>
          </div>

          {metrics.accountHealth.length === 0 ? (
            <div className="px-6 py-10 text-center text-xs text-slate-500">
              {t('dashboard.noActiveAccounts')}{' '}
              <Link to="/accounts" className="font-medium text-emerald-400 underline">
                {t('dashboard.createFirstAccount')}
              </Link>
              .
            </div>
          ) : (
            <ul className="divide-y divide-slate-800/70">
              {metrics.accountHealth.map((item) => {
                const isSameCurrency =
                  item.account.currency_unit.trim().toUpperCase() ===
                  baseCurrency.trim().toUpperCase();
                return (
                  <li
                    key={item.account.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 transition hover:bg-slate-900/80"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-slate-100">
                          {item.account.name}
                        </span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-slate-400">
                          {getAccountTypeLabel(item.account.type, locale)}
                        </span>
                        <HealthBadge status={item.health.status} label={item.health.label} />
                      </div>
                      {item.lastCheckpoint && (
                        <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {t('dashboard.lastCheckpoint', {
                            date: item.lastCheckpoint.reconciled_at.slice(0, 10),
                          })}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <p className="font-mono text-sm font-semibold text-slate-100">
                          {formatAmount(
                            item.nativeBalance,
                            item.account.precision,
                            item.account.currency_unit,
                          )}
                        </p>
                        {!isSameCurrency && (
                          <p className="font-mono text-[11px] text-slate-400">
                            {item.missingRate || item.baseBalance === null
                              ? t('common.missingRate')
                              : `≈ ${formatAmount(item.baseBalance, 2, baseCurrency)}`}
                          </p>
                        )}
                      </div>
                      <Link
                        to={`/reconcile?account=${encodeURIComponent(item.account.id)}`}
                        className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
                      >
                        {t('dashboard.reconcileBtn')}
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Compact Local Sync & Privacy Footer */}
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/40 px-5 py-3 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-300">
              <Database className="h-3.5 w-3.5 text-emerald-400" />
              {t('dashboard.syncFooterTitle')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              {isOnline ? (
                <>
                  <Wifi className="h-3.5 w-3.5 text-emerald-400" /> {t('sync.online')}
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-amber-400" /> {t('sync.offline')}
                </>
              )}
            </span>
            <span>{t('dashboard.outboxQueued', { count: pendingCount })}</span>
            <span>
              {t('dashboard.lastSync', {
                value: lastSyncedAt
                  ? new Date(lastSyncedAt).toLocaleString(intlLocale)
                  : t('common.never'),
              })}
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-emerald-300/90">
            <ShieldCheck className="h-3.5 w-3.5" />
            {t('dashboard.autoWipe')}
          </span>
          {lastError && (
            <p className="w-full text-[11px] text-rose-300">
              {t('dashboard.lastSyncError', { error: lastError })}
            </p>
          )}
        </section>
      </div>
    </AppLayout>
  );
}
