import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { useConfirm } from '../components/ConfirmDialogContext';
import { db } from '../db/database';
import { saveLocalRecord, saveLocalRecordsBatch, softDeleteLocalRecord } from '../db/mutations';
import { getMonthLabelFull } from '../domain/annualPlan';
import { getCategoryTypeLabel } from '../domain/currencies';
import {
  formatAmount,
  formatDecimalForInput,
  normalizeDecimalString,
  validateDecimalInput,
} from '../domain/decimal';
import {
  buildRecurringConfirmationBatch,
  clampDayOfMonth,
  getConfirmedTemplatesForMonth,
} from '../domain/recurring';
import {
  buildGroupedAccountOptions,
  buildGroupedCategoryOptions,
  formatCategoryPath,
  getCurrentYearMonth,
  getTransferCategoryContext,
  isDualUnitTransfer,
} from '../domain/transactions';
import type { TranslationKey } from '../i18n';
import { useI18n } from '../i18n/I18nContext';
import type { CategoryType, RecurringTemplate, RecurringType } from '../types/domain';
import { AccountCombobox } from '../components/AccountCombobox';
import { CategoryCombobox } from '../components/CategoryCombobox';

interface DraftOverride {
  selected: boolean;
  amount: string;
  toAmount: string;
  date: string;
}

interface TemplateFormState {
  name: string;
  type: RecurringType;
  accountId: string;
  toAccountId: string;
  categoryId: string;
  defaultAmount: string;
  dayOfMonth: number;
  note: string;
}

export function RecurringPage() {
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const baseCurrency = user?.base_currency ?? 'USD';

  const [selectedYM, setSelectedYM] = useState(getCurrentYearMonth);
  const [drafts, setDrafts] = useState<Record<string, DraftOverride>>({});
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning'; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<RecurringTemplate | null>(null);
  const [form, setForm] = useState<TemplateFormState>({
    name: '',
    type: 'expense',
    accountId: '',
    toAccountId: '',
    categoryId: '',
    defaultAmount: '',
    dayOfMonth: 1,
    note: '',
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const accounts = useLiveQuery(
    () => db.accounts.filter((a) => a.deleted_at === null).toArray(),
    [],
    [],
  );
  const categories = useLiveQuery(
    () => db.categories.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );
  const exchangeRates = useLiveQuery(
    () => db.exchangeRates.filter((r) => r.deleted_at === null).toArray(),
    [],
    [],
  );
  const templates = useLiveQuery(
    () => db.recurringTemplates.filter((r) => r.deleted_at === null).toArray(),
    [],
    [],
  );
  const transactions = useLiveQuery(
    () => db.transactions.filter((tx) => tx.deleted_at === null).toArray(),
    [],
    [],
  );

  const activeAccounts = useMemo(
    () => accounts.filter((a) => !a.is_archived).sort((a, b) => a.name.localeCompare(b.name)),
    [accounts],
  );
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const sortedTemplates = useMemo(
    () =>
      [...templates].sort((a, b) => {
        if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
        if (a.day_of_month !== b.day_of_month) return a.day_of_month - b.day_of_month;
        return a.name.localeCompare(b.name);
      }),
    [templates],
  );

  const activeTemplates = useMemo(
    () => sortedTemplates.filter((tpl) => tpl.is_active),
    [sortedTemplates],
  );

  const confirmedMap = useMemo(
    () => getConfirmedTemplatesForMonth(transactions, selectedYM.year, selectedYM.month),
    [transactions, selectedYM],
  );

  // Initialize draft values for pending templates whenever month or template list changes
  useEffect(() => {
    setDrafts((prev) => {
      const next: Record<string, DraftOverride> = {};
      for (const tpl of activeTemplates) {
        const existing = prev[tpl.id];
        const expectedDate = clampDayOfMonth(selectedYM.year, selectedYM.month, tpl.day_of_month);
        if (existing && existing.date.slice(0, 7) === expectedDate.slice(0, 7)) {
          next[tpl.id] = existing;
        } else {
          const fromAcc = accountById.get(tpl.account_id);
          next[tpl.id] = {
            selected: !confirmedMap.has(tpl.id),
            amount: formatDecimalForInput(tpl.default_amount, fromAcc?.precision),
            toAmount: '',
            date: expectedDate,
          };
        }
      }
      return next;
    });
  }, [activeTemplates, selectedYM, confirmedMap, accountById]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (modalOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [modalOpen]);

  const pendingSelectedCount = useMemo(
    () =>
      activeTemplates.filter(
        (tpl) => !confirmedMap.has(tpl.id) && drafts[tpl.id]?.selected,
      ).length,
    [activeTemplates, confirmedMap, drafts],
  );

  function shiftMonth(delta: number) {
    setSelectedYM((prev) => {
      const d = new Date(Date.UTC(prev.year, prev.month - 1 + delta, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
    });
  }

  const selectedMonthName = getMonthLabelFull(selectedYM.month, locale);

  async function handleConfirmBatch() {
    if (!user) return;
    const selectedItems = activeTemplates
      .filter((tpl) => !confirmedMap.has(tpl.id) && drafts[tpl.id]?.selected)
      .map((tpl) => {
        const d = drafts[tpl.id];
        return {
          template: tpl,
          amount: d.amount,
          toAmount: d.toAmount || undefined,
          transactionDate: d.date,
        };
      });

    if (selectedItems.length === 0) return;

    const result = buildRecurringConfirmationBatch(user.id, selectedItems, {
      accounts,
      categories,
      exchangeRates,
      baseCurrency,
    });

    if (result.errors.length > 0) {
      setNotice({
        kind: 'warning',
        text: result.errors.map((e) => `${e.templateName}: ${e.message}`).join(' · '),
      });
      return;
    }

    setConfirming(true);
    try {
      await saveLocalRecordsBatch('transactions', result.transactions);
      setNotice({
        kind: 'info',
        text: t(
          result.transactions.length === 1
            ? 'recurring.noticeConfirmedOne'
            : 'recurring.noticeConfirmedMany',
          {
            count: result.transactions.length,
            month: selectedMonthName,
            year: selectedYM.year,
          },
        ),
      });
    } finally {
      setConfirming(false);
    }
  }

  function openCreateModal() {
    const defaultSourceOptions = buildGroupedAccountOptions(activeAccounts, {
      excludeTypes: ['investment'],
    }).flatMap((g) => g.options);
    const defaultFrom = defaultSourceOptions[0]?.id ?? '';
    const defaultTo = activeAccounts.find((a) => a.id !== defaultFrom)?.id ?? '';
    setEditingTemplate(null);
    setForm({
      name: '',
      type: 'expense',
      accountId: defaultFrom,
      toAccountId: defaultTo,
      categoryId: '',
      defaultAmount: '',
      dayOfMonth: 1,
      note: '',
    });
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(tpl: RecurringTemplate) {
    const fromAcc = accountById.get(tpl.account_id);
    setEditingTemplate(tpl);
    setForm({
      name: tpl.name,
      type: tpl.type,
      accountId: tpl.account_id,
      toAccountId: tpl.to_account_id ?? '',
      categoryId: tpl.category_id ?? '',
      defaultAmount: formatDecimalForInput(tpl.default_amount, fromAcc?.precision),
      dayOfMonth: tpl.day_of_month,
      note: tpl.note,
    });
    setFormError(null);
    setModalOpen(true);
  }

  const formSourceAccountGroups = useMemo(() => {
    const includeIds: string[] = [];
    if (editingTemplate?.account_id) includeIds.push(editingTemplate.account_id);
    return buildGroupedAccountOptions(accounts, {
      includeIds,
      excludeTypes: form.type === 'expense' ? ['investment'] : undefined,
    });
  }, [accounts, editingTemplate?.account_id, form.type, locale]);

  const formSourceAccountOptions = useMemo(
    () => formSourceAccountGroups.flatMap((g) => g.options),
    [formSourceAccountGroups],
  );

  const formDestAccountGroups = useMemo(() => {
    const includeIds: string[] = [];
    if (editingTemplate?.to_account_id) includeIds.push(editingTemplate.to_account_id);
    return buildGroupedAccountOptions(accounts, {
      includeIds,
      excludeIds: form.accountId ? [form.accountId] : undefined,
    });
  }, [accounts, editingTemplate?.to_account_id, form.accountId, locale]);

  const formDestAccountOptions = useMemo(
    () => formDestAccountGroups.flatMap((g) => g.options),
    [formDestAccountGroups],
  );

  useEffect(() => {
    if (!modalOpen || formSourceAccountOptions.length === 0) return;
    if (!form.accountId || !formSourceAccountOptions.some((opt) => opt.id === form.accountId)) {
      setForm((p) => ({ ...p, accountId: formSourceAccountOptions[0].id }));
    }
  }, [modalOpen, formSourceAccountOptions, form.accountId]);

  useEffect(() => {
    if (!modalOpen || form.type !== 'transfer') return;
    if (!form.toAccountId || form.toAccountId === form.accountId) {
      const nextDest = formDestAccountOptions[0]?.id ?? '';
      if (nextDest !== form.toAccountId) {
        setForm((p) => ({ ...p, toAccountId: nextDest, categoryId: '' }));
      }
    }
  }, [modalOpen, form.type, form.accountId, form.toAccountId, formDestAccountOptions]);

  const formFromAcc = accountById.get(form.accountId) ?? null;
  const formToAcc = form.toAccountId ? (accountById.get(form.toAccountId) ?? null) : null;
  const formGoalType: CategoryType | null =
    form.type === 'transfer'
      ? (getTransferCategoryContext(formFromAcc, formToAcc)?.categoryType ?? null)
      : null;
  const formCategoryTypeNeeded: CategoryType | null =
    form.type === 'transfer' ? formGoalType : form.type;

  const formCategoryGroups = useMemo(() => {
    if (!formCategoryTypeNeeded) return [];
    const includeArchived = editingTemplate?.category_id ? [editingTemplate.category_id] : [];
    return buildGroupedCategoryOptions(categories, formCategoryTypeNeeded, includeArchived);
  }, [categories, formCategoryTypeNeeded, editingTemplate?.category_id, locale]);

  async function handleSaveTemplate(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setFormError(null);

    const name = form.name.trim();
    if (!name) {
      setFormError(t('recurring.errNameRequired'));
      return;
    }
    const fromAcc = accountById.get(form.accountId);
    if (!fromAcc) {
      setFormError(t('recurring.errSelectAccount'));
      return;
    }

    const amtErr = validateDecimalInput(form.defaultAmount, fromAcc.precision, {
      allowNegative: false,
      allowZero: false,
    });
    if (amtErr) {
      setFormError(t('recurring.errDefaultAmount', { error: amtErr }));
      return;
    }
    const normalizedAmount = normalizeDecimalString(form.defaultAmount, fromAcc.precision);

    let toAccountId: string | null = null;
    let categoryId: string | null = null;

    if (form.type === 'transfer') {
      if (!form.toAccountId || form.toAccountId === form.accountId) {
        setFormError(t('recurring.errDifferentDest'));
        return;
      }
      toAccountId = form.toAccountId;
      categoryId = formGoalType && form.categoryId ? form.categoryId : null;
    } else {
      if (!form.categoryId) {
        setFormError(
          t('recurring.errSelectCategory', {
            type: getCategoryTypeLabel(form.type, locale).toLowerCase(),
          }),
        );
        return;
      }
      categoryId = form.categoryId;
    }

    const day = Math.max(1, Math.min(31, Math.trunc(Number(form.dayOfMonth) || 1)));
    const now = new Date().toISOString();

    const record: RecurringTemplate = editingTemplate
      ? {
          ...editingTemplate,
          name,
          type: form.type,
          account_id: form.accountId,
          to_account_id: toAccountId,
          category_id: categoryId,
          default_amount: normalizedAmount,
          day_of_month: day,
          note: form.note.trim(),
        }
      : {
          id: crypto.randomUUID(),
          user_id: user.id,
          name,
          type: form.type,
          account_id: form.accountId,
          to_account_id: toAccountId,
          category_id: categoryId,
          default_amount: normalizedAmount,
          day_of_month: day,
          note: form.note.trim(),
          is_active: true,
          created_at: now,
          updated_at: now,
          deleted_at: null,
        };

    setSaving(true);
    try {
      await saveLocalRecord('recurringTemplates', record);
      setNotice({
        kind: 'info',
        text: t(editingTemplate ? 'recurring.noticeUpdated' : 'recurring.noticeCreated', { name }),
      });
      setModalOpen(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">{t('recurring.title')}</h2>
            <p className="mt-0.5 text-xs text-slate-400">{t('recurring.subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('recurring.newTemplate')}
          </button>
        </div>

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
              aria-label={t('common.dismiss')}
              className="opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Monthly Batch Confirmation */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
            <div className="flex items-center gap-3">
              <div className="inline-flex items-center rounded-xl border border-slate-700 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => shiftMonth(-1)}
                  aria-label={t('common.previousMonth')}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span className="min-w-[130px] px-2 text-center text-xs font-semibold text-slate-100">
                  {selectedMonthName} {selectedYM.year}
                </span>
                <button
                  type="button"
                  onClick={() => shiftMonth(1)}
                  aria-label={t('common.nextMonth')}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
              <span className="hidden text-xs text-slate-400 sm:inline">
                {t('recurring.tweakHint')}
              </span>
            </div>

            <button
              type="button"
              disabled={pendingSelectedCount === 0 || confirming}
              onClick={() => void handleConfirmBatch()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {confirming
                ? t('common.confirming')
                : t('recurring.confirmSelected', { count: pendingSelectedCount })}
            </button>
          </div>

          {activeTemplates.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              {t('recurring.emptyActive')}
            </div>
          ) : (
            <ul className="divide-y divide-slate-800/70">
              {activeTemplates.map((tpl) => {
                const confirmedTx = confirmedMap.get(tpl.id);
                const fromAcc = accountById.get(tpl.account_id);
                const toAcc = tpl.to_account_id ? accountById.get(tpl.to_account_id) : undefined;
                const dualUnit = tpl.type === 'transfer' && isDualUnitTransfer(fromAcc, toAcc);
                const draft = drafts[tpl.id] ?? {
                  selected: false,
                  amount: tpl.default_amount,
                  toAmount: '',
                  date: clampDayOfMonth(selectedYM.year, selectedYM.month, tpl.day_of_month),
                };

                return (
                  <li
                    key={tpl.id}
                    className={`flex flex-wrap items-center justify-between gap-3 py-3 ${
                      confirmedTx ? 'opacity-65' : ''
                    }`}
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <input
                        type="checkbox"
                        disabled={Boolean(confirmedTx)}
                        checked={confirmedTx ? true : draft.selected}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [tpl.id]: { ...draft, selected: e.target.checked },
                          }))
                        }
                        aria-label={t('recurring.selectAria', { name: tpl.name })}
                        className="mt-1 h-4 w-4 accent-emerald-500"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-slate-100">{tpl.name}</span>
                          {confirmedTx ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              {t('recurring.confirmed')}
                            </span>
                          ) : (
                            <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                              {t('recurring.pending')}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-slate-400">
                          {fromAcc?.name ?? t('common.account')}
                          {tpl.type === 'transfer' && toAcc ? ` → ${toAcc.name}` : ''}
                          {tpl.category_id
                            ? ` · ${formatCategoryPath(tpl.category_id, categories)}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    {confirmedTx ? (
                      <div className="text-right font-mono text-xs text-emerald-300">
                        <p>
                          {formatAmount(
                            confirmedTx.amount,
                            fromAcc?.precision ?? 2,
                            fromAcc?.currency_unit,
                          )}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {confirmedTx.transaction_date.slice(0, 10)}
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="date"
                          aria-label={t('recurring.dateAria', { name: tpl.name })}
                          value={draft.date}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [tpl.id]: { ...draft, date: e.target.value },
                            }))
                          }
                          className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-emerald-500"
                        />
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={t('recurring.amountAria', { name: tpl.name })}
                            value={draft.amount}
                            onChange={(e) =>
                              setDrafts((prev) => ({
                                ...prev,
                                [tpl.id]: { ...draft, amount: e.target.value },
                              }))
                            }
                            className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-right font-mono text-xs text-slate-100 outline-none focus:border-emerald-500"
                          />
                          <span className="text-[11px] font-mono text-slate-500">
                            {fromAcc?.currency_unit.toUpperCase()}
                          </span>
                        </div>
                        {dualUnit && toAcc && (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              placeholder={t('recurring.receivedPlaceholder', {
                                unit: toAcc.currency_unit.toUpperCase(),
                              })}
                              aria-label={t('recurring.receivedAria', { name: tpl.name })}
                              value={draft.toAmount}
                              onChange={(e) =>
                                setDrafts((prev) => ({
                                  ...prev,
                                  [tpl.id]: { ...draft, toAmount: e.target.value },
                                }))
                              }
                              className="w-28 rounded-lg border border-sky-500/40 bg-slate-950 px-2 py-1.5 text-right font-mono text-xs text-slate-100 outline-none focus:border-sky-400"
                            />
                            <span className="text-[11px] font-mono text-sky-400">
                              {toAcc.currency_unit.toUpperCase()}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* All Templates Catalog */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/40 p-5">
          <div className="mb-3 flex items-center gap-2">
            <Repeat className="h-4 w-4 text-violet-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              {t('recurring.allTemplates', { count: sortedTemplates.length })}
            </h3>
          </div>

          {sortedTemplates.length === 0 ? (
            <p className="text-xs text-slate-500">{t('recurring.emptyCatalog')}</p>
          ) : (
            <ul className="divide-y divide-slate-800/70">
              {sortedTemplates.map((tpl) => {
                const fromAcc = accountById.get(tpl.account_id);
                const toAcc = tpl.to_account_id ? accountById.get(tpl.to_account_id) : undefined;
                return (
                  <li
                    key={tpl.id}
                    className={`flex flex-wrap items-center justify-between gap-3 py-3 ${
                      !tpl.is_active ? 'opacity-60' : ''
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-slate-100">{tpl.name}</span>
                        <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                          {t(`txType.${tpl.type}` as TranslationKey)}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {t('recurring.dayOfMonthLabel', { day: tpl.day_of_month })}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-400">
                        {fromAcc?.name ?? t('common.account')}
                        {tpl.type === 'transfer' && toAcc ? ` → ${toAcc.name}` : ''}
                        {tpl.category_id
                          ? ` · ${formatCategoryPath(tpl.category_id, categories)}`
                          : ''}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-200">
                        {formatAmount(
                          tpl.default_amount,
                          fromAcc?.precision ?? 2,
                          fromAcc?.currency_unit,
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void saveLocalRecord('recurringTemplates', {
                            ...tpl,
                            is_active: !tpl.is_active,
                          })
                        }
                        title={tpl.is_active ? t('recurring.pauseTitle') : t('recurring.resumeTitle')}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      >
                        {tpl.is_active ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(tpl)}
                        aria-label={t('common.editItem', { name: tpl.name })}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void (async () => {
                            const ok = await confirm({
                              title: t('confirm.deleteRecurringTitle'),
                              message: t('confirm.deleteRecurringMessage', { name: tpl.name }),
                              confirmLabel: t('common.delete'),
                              cancelLabel: t('common.cancel'),
                              variant: 'danger',
                            });
                            if (!ok) return;
                            await softDeleteLocalRecord('recurringTemplates', tpl.id);
                          })();
                        }}
                        aria-label={t('common.deleteItem', { name: tpl.name })}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Create/Edit Template Modal */}
      <dialog
        ref={dialogRef}
        aria-labelledby="tpl-modal-title"
        onClose={() => setModalOpen(false)}
        {...({ closedby: 'any' } as Record<string, unknown>)}
        className="m-auto w-[min(94vw,30rem)] rounded-2xl border border-slate-800 bg-slate-900 p-0 text-slate-100 shadow-2xl"
      >
        <form onSubmit={handleSaveTemplate} className="space-y-4 p-5">
          <div className="flex items-center justify-between">
            <h1 id="tpl-modal-title" className="text-base font-semibold text-slate-100">
              {editingTemplate ? t('recurring.editModalTitle') : t('recurring.newModalTitle')}
            </h1>
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              aria-label={t('common.close')}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {formError && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{formError}</span>
            </div>
          )}

          <div>
            <label htmlFor="tpl-name" className="mb-1 block text-xs font-medium text-slate-300">
              {t('recurring.nameLabel')}
            </label>
            <input
              id="tpl-name"
              type="text"
              autoFocus
              required
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              placeholder={t('recurring.namePlaceholder')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="tpl-type" className="mb-1 block text-xs font-medium text-slate-300">
                {t('common.type')}
              </label>
              <select
                id="tpl-type"
                value={form.type}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    type: e.target.value as RecurringType,
                    categoryId: '',
                  }))
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
              >
                <option value="expense">{t('txType.expense')}</option>
                <option value="income">{t('txType.income')}</option>
                <option value="transfer">{t('txType.transfer')}</option>
              </select>
            </div>
            <div>
              <label htmlFor="tpl-day" className="mb-1 block text-xs font-medium text-slate-300">
                {t('recurring.dayInputLabel')}
              </label>
              <input
                id="tpl-day"
                type="number"
                inputMode="numeric"
                min={1}
                max={31}
                value={form.dayOfMonth}
                onChange={(e) =>
                  setForm((p) => ({ ...p, dayOfMonth: Number(e.target.value) || 1 }))
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="tpl-amount" className="mb-1 block text-xs font-medium text-slate-300">
                {t('recurring.defaultAmountLabel')}{' '}
                {formFromAcc ? `(${formFromAcc.currency_unit.toUpperCase()})` : ''}
              </label>
              <input
                id="tpl-amount"
                type="text"
                inputMode="decimal"
                required
                value={form.defaultAmount}
                onChange={(e) => setForm((p) => ({ ...p, defaultAmount: e.target.value }))}
                placeholder="0.00"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label htmlFor="tpl-account" className="mb-1 block text-xs font-medium text-slate-300">
                {form.type === 'transfer' ? t('recurring.fromAccount') : t('common.account')}
              </label>
              <AccountCombobox
                id="tpl-account"
                required
                groups={formSourceAccountGroups}
                value={form.accountId}
                onChange={(val) => setForm((p) => ({ ...p, accountId: val }))}
                placeholder={t('quickAdd.selectAccount')}
              />
            </div>
          </div>

          {form.type === 'transfer' && (
            <div>
              <label htmlFor="tpl-to-account" className="mb-1 block text-xs font-medium text-slate-300">
                {t('recurring.toAccount')}
              </label>
              <AccountCombobox
                id="tpl-to-account"
                required
                groups={formDestAccountGroups}
                value={form.toAccountId}
                onChange={(val) => setForm((p) => ({ ...p, toAccountId: val, categoryId: '' }))}
                placeholder={t('quickAdd.selectAccount')}
              />
            </div>
          )}

          {formCategoryTypeNeeded && (
            <div>
              <label htmlFor="tpl-cat" className="mb-1 block text-xs font-medium text-slate-300">
                {form.type === 'transfer'
                  ? t('recurring.goalCategoryLabel', {
                      type: getCategoryTypeLabel(formCategoryTypeNeeded, locale),
                    })
                  : t('common.category')}
              </label>
              <CategoryCombobox
                id="tpl-cat"
                required={form.type !== 'transfer'}
                allowEmpty={form.type === 'transfer'}
                emptyLabel={t('recurring.noGoalLink')}
                groups={formCategoryGroups}
                value={form.categoryId}
                onChange={(val) => setForm((p) => ({ ...p, categoryId: val }))}
                placeholder={
                  form.type === 'transfer'
                    ? t('recurring.noGoalLink')
                    : t('recurring.selectCategory')
                }
              />
            </div>
          )}

          <div>
            <label htmlFor="tpl-note" className="mb-1 block text-xs font-medium text-slate-300">
              {t('common.note')} <span className="text-slate-500">({t('common.optional')})</span>
            </label>
            <input
              id="tpl-note"
              type="text"
              value={form.note}
              onChange={(e) => setForm((p) => ({ ...p, note: e.target.value }))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
            >
              {saving
                ? t('common.saving')
                : editingTemplate
                  ? t('common.saveChanges')
                  : t('recurring.createTemplate')}
            </button>
          </div>
        </form>
      </dialog>
    </AppLayout>
  );
}
