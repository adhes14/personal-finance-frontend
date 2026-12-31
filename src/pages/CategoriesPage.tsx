import { useMemo, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  FolderTree,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { useConfirm } from '../components/ConfirmDialogContext';
import { db } from '../db/database';
import { saveLocalRecord, saveLocalRecordsBatch } from '../db/mutations';
import {
  deleteOrArchiveCategory,
  reorderSiblingCategories,
  validateCategoryHierarchy,
} from '../domain/categoryRules';
import { CATEGORY_TYPES_ORDERED, getCategoryTypeLabel } from '../domain/currencies';
import { seedStarterCategoriesLocally } from '../domain/defaultCategories';
import { useI18n } from '../i18n/I18nContext';
import { useSync } from '../sync/SyncContext';
import type { Category, CategoryType } from '../types/domain';

interface CategoryFormState {
  name: string;
  type: CategoryType;
  parentId: string;
  createDefaultSub: boolean;
}

export function CategoriesPage() {
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const { status: syncStatus, lastSyncedAt, isOnline } = useSync();
  const confirm = useConfirm();

  const [activeType, setActiveType] = useState<CategoryType>('expense');
  const [showArchived, setShowArchived] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [form, setForm] = useState<CategoryFormState>({
    name: '',
    type: 'expense',
    parentId: '',
    createDefaultSub: true,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);

  const allCategories = useLiveQuery(
    () => db.categories.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );

  const countsByType = useMemo(() => {
    const map: Record<CategoryType, number> = {
      expense: 0,
      income: 0,
      savings: 0,
      investment: 0,
      debt: 0,
    };
    for (const c of allCategories) {
      if (!c.is_archived) {
        map[c.type] += 1;
      }
    }
    return map;
  }, [allCategories]);

  const sortCategories = (list: Category[]) =>
    [...list].sort((a, b) => {
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      return a.name.localeCompare(b.name);
    });

  const tree = useMemo(() => {
    const ofType = allCategories.filter((c) => c.type === activeType);
    const parents = sortCategories(
      ofType.filter((c) => c.parent_id === null && (showArchived ? true : !c.is_archived)),
    );
    return parents.map((parent) => ({
      parent,
      children: sortCategories(
        ofType.filter((c) => c.parent_id === parent.id && (showArchived ? true : !c.is_archived)),
      ),
    }));
  }, [allCategories, activeType, showArchived]);

  const archivedCount = useMemo(
    () => allCategories.filter((c) => c.type === activeType && c.is_archived).length,
    [allCategories, activeType],
  );

  const availableParents = useMemo(() => {
    return sortCategories(
      allCategories.filter(
        (c) =>
          c.type === form.type &&
          c.parent_id === null &&
          !c.is_archived &&
          c.id !== editingCategory?.id,
      ),
    );
  }, [allCategories, form.type, editingCategory]);

  const editingHasChildren = useMemo(() => {
    if (!editingCategory) return false;
    return allCategories.some((c) => c.parent_id === editingCategory.id);
  }, [allCategories, editingCategory]);

  function openCreateParentModal(type: CategoryType = activeType) {
    setEditingCategory(null);
    setForm({ name: '', type, parentId: '', createDefaultSub: true });
    setFormError(null);
    setModalOpen(true);
  }

  function openCreateSubcategoryModal(parent: Category) {
    setEditingCategory(null);
    setForm({ name: '', type: parent.type, parentId: parent.id, createDefaultSub: false });
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(category: Category) {
    setEditingCategory(category);
    setForm({
      name: category.name,
      type: category.type,
      parentId: category.parent_id ?? '',
      createDefaultSub: false,
    });
    setFormError(null);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditingCategory(null);
    setFormError(null);
  }

  const awaitingInitialSync =
    allCategories.length === 0 &&
    lastSyncedAt === null &&
    (syncStatus === 'syncing' || (isOnline && syncStatus !== 'error'));

  async function handleSeedStarter() {
    if (!user || awaitingInitialSync) return;
    setSeeding(true);
    try {
      const created = await seedStarterCategoriesLocally(user.id, db, locale);
      setNotice({
        kind: 'info',
        text: t('categories.noticeSeeded', { count: created.length }),
      });
    } finally {
      setSeeding(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setFormError(null);

    const parentId = form.parentId ? form.parentId : null;
    const validationError = validateCategoryHierarchy(
      {
        id: editingCategory?.id,
        name: form.name,
        type: form.type,
        parent_id: parentId,
      },
      allCategories,
    );

    if (validationError) {
      setFormError(validationError);
      return;
    }

    const siblings = allCategories.filter((c) => c.type === form.type && c.parent_id === parentId);
    const maxOrder = siblings.reduce((max, s) => Math.max(max, s.sort_order), 0);
    const now = new Date().toISOString();

    setSaving(true);
    try {
      const record: Category = editingCategory
        ? {
            ...editingCategory,
            name: form.name.trim(),
            type: form.type,
            parent_id: parentId,
          }
        : {
            id: crypto.randomUUID(),
            user_id: user.id,
            parent_id: parentId,
            name: form.name.trim(),
            type: form.type,
            sort_order: maxOrder + 10,
            is_archived: false,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          };

      if (!editingCategory && !parentId && form.createDefaultSub) {
        const subRecord: Category = {
          id: crypto.randomUUID(),
          user_id: user.id,
          parent_id: record.id,
          name: record.name,
          type: record.type,
          sort_order: 10,
          is_archived: false,
          created_at: now,
          updated_at: now,
          deleted_at: null,
        };
        await saveLocalRecordsBatch('categories', [record, subRecord]);
      } else {
        await saveLocalRecord('categories', record);
      }
      setActiveType(form.type);
      setNotice({
        kind: 'info',
        text: editingCategory
          ? t('categories.noticeUpdated', { name: record.name })
          : t(parentId ? 'categories.noticeCreatedSubcategory' : 'categories.noticeCreatedCategory', {
              name: record.name,
            }),
      });
      closeModal();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('categories.errSaveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleArchive(category: Category) {
    if (!category.is_archived) {
      const ok = await confirm({
        title: t('confirm.archiveCategoryTitle'),
        message: t('confirm.archiveCategoryMessage', { name: category.name }),
        confirmLabel: t('common.archive'),
        cancelLabel: t('common.cancel'),
        variant: 'warning',
      });
      if (!ok) return;
    }
    await saveLocalRecord('categories', { ...category, is_archived: !category.is_archived });
    setNotice({
      kind: 'info',
      text: t(category.is_archived ? 'categories.noticeRestored' : 'categories.noticeArchived', {
        name: category.name,
      }),
    });
  }

  async function handleDelete(category: Category) {
    const ok = await confirm({
      title: t('confirm.deleteCategoryTitle'),
      message: t('confirm.deleteCategoryMessage', { name: category.name }),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
    });
    if (!ok) return;
    const result = await deleteOrArchiveCategory(category.id);
    if (result === 'archived') {
      setNotice({
        kind: 'warning',
        text: t('categories.noticeAutoArchived', { name: category.name }),
      });
    } else if (result === 'deleted') {
      setNotice({
        kind: 'info',
        text: t('categories.noticeDeleted', { name: category.name }),
      });
    }
  }

  const parentList = tree.map((node) => node.parent);

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-100">{t('categories.title')}</h2>
            <p className="mt-1 text-sm text-slate-400">{t('categories.subtitle')}</p>
          </div>
          <div className="flex items-center gap-2">
            {allCategories.length === 0 && !awaitingInitialSync && (
              <button
                type="button"
                onClick={() => void handleSeedStarter()}
                disabled={seeding}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-60"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {seeding ? t('common.loading') : t('categories.loadStarter')}
              </button>
            )}
            <button
              type="button"
              onClick={() => openCreateParentModal(activeType)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              <Plus className="h-4 w-4" />
              {t('categories.newCategory')}
            </button>
          </div>
        </div>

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
              aria-label={t('common.dismissNotice')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={t('categories.typesAria')}>
            {CATEGORY_TYPES_ORDERED.map((catType) => (
              <button
                key={catType}
                type="button"
                role="tab"
                aria-selected={activeType === catType}
                onClick={() => setActiveType(catType)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  activeType === catType
                    ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                    : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-100'
                }`}
              >
                {getCategoryTypeLabel(catType, locale)} ({countsByType[catType]})
              </button>
            ))}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-400">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 accent-emerald-500"
            />
            {t('common.showArchived', { count: archivedCount })}
          </label>
        </div>

        {allCategories.length === 0 ? (
          awaitingInitialSync ? (
            <div className="rounded-2xl border border-dashed border-emerald-500/30 bg-emerald-500/5 px-6 py-12 text-center">
              <span className="mx-auto block h-6 w-6 animate-spin rounded-full border-2 border-emerald-400 border-t-transparent" />
              <h3 className="mt-3 text-sm font-semibold text-slate-200">
                {t('categories.syncingInitialTitle')}
              </h3>
              <p className="mt-1 text-xs text-slate-400">{t('categories.syncingInitialSubtitle')}</p>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 px-6 py-12 text-center">
              <FolderTree className="mx-auto h-8 w-8 text-slate-600" />
              <h3 className="mt-3 text-sm font-semibold text-slate-200">{t('categories.emptyTitle')}</h3>
              <p className="mt-1 text-xs text-slate-400">{t('categories.emptySubtitle')}</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSeedStarter()}
                  disabled={seeding}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {seeding ? t('common.loading') : t('categories.loadStarter')}
                </button>
                <button
                  type="button"
                  onClick={() => openCreateParentModal(activeType)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('categories.createManually')}
                </button>
              </div>
            </div>
          )
        ) : tree.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 px-6 py-10 text-center">
            <p className="text-sm font-medium text-slate-300">
              {t('categories.emptyType', {
                type: getCategoryTypeLabel(activeType, locale).toLowerCase(),
              })}
            </p>
            <button
              type="button"
              onClick={() => openCreateParentModal(activeType)}
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('categories.addTypeCategory', { type: getCategoryTypeLabel(activeType, locale) })}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {tree.map(({ parent, children }, pIdx) => (
              <div
                key={parent.id}
                className={`rounded-2xl border transition ${
                  parent.is_archived
                    ? 'border-slate-800/70 bg-slate-900/30 opacity-75'
                    : 'border-slate-800 bg-slate-900/60'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="truncate text-sm font-semibold text-slate-100">{parent.name}</span>
                    <span className="rounded-full border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-400">
                      {t(children.length === 1 ? 'categories.subOne' : 'categories.subMany', {
                        count: children.length,
                      })}
                    </span>
                    {parent.is_archived && (
                      <span className="rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                        {t('common.archived')}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={pIdx === 0}
                      onClick={() => void reorderSiblingCategories(parentList, pIdx, pIdx - 1)}
                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
                      title={t('common.moveUp')}
                      aria-label={t('categories.moveUpAria', { name: parent.name })}
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={pIdx === parentList.length - 1}
                      onClick={() => void reorderSiblingCategories(parentList, pIdx, pIdx + 1)}
                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
                      title={t('common.moveDown')}
                      aria-label={t('categories.moveDownAria', { name: parent.name })}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    {!parent.is_archived && (
                      <button
                        type="button"
                        onClick={() => openCreateSubcategoryModal(parent)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
                        title={t('categories.addSubTooltip')}
                      >
                        <Plus className="h-3 w-3" />
                        {t('categories.subButton')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditModal(parent)}
                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                      title={t('categories.editCatTooltip')}
                      aria-label={t('common.editItem', { name: parent.name })}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleArchive(parent)}
                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-amber-300"
                      title={
                        parent.is_archived
                          ? t('categories.restoreCatTooltip')
                          : t('categories.archiveCatTooltip')
                      }
                      aria-label={t(
                        parent.is_archived ? 'common.restoreItem' : 'common.archiveItem',
                        { name: parent.name },
                      )}
                    >
                      {parent.is_archived ? (
                        <ArchiveRestore className="h-3.5 w-3.5" />
                      ) : (
                        <Archive className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(parent)}
                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-400"
                      title={t('categories.deleteCatTooltip')}
                      aria-label={t('common.deleteItem', { name: parent.name })}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {children.length > 0 && (
                  <ul className="border-t border-slate-800/80 divide-y divide-slate-800/60">
                    {children.map((sub, cIdx) => (
                      <li
                        key={sub.id}
                        className={`flex flex-wrap items-center justify-between gap-2 py-2.5 pl-8 pr-4 text-xs ${
                          sub.is_archived ? 'opacity-70' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="h-1.5 w-1.5 rounded-full bg-slate-600" />
                          <span className="text-slate-200">{sub.name}</span>
                          {sub.is_archived && (
                            <span className="rounded-full border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {t('common.archived')}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={cIdx === 0}
                            onClick={() => void reorderSiblingCategories(children, cIdx, cIdx - 1)}
                            className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
                            title={t('common.moveUp')}
                            aria-label={t('categories.moveUpAria', { name: sub.name })}
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={cIdx === children.length - 1}
                            onClick={() => void reorderSiblingCategories(children, cIdx, cIdx + 1)}
                            className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
                            title={t('common.moveDown')}
                            aria-label={t('categories.moveDownAria', { name: sub.name })}
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(sub)}
                            className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-100"
                            title={t('categories.editSubTooltip')}
                            aria-label={t('common.editItem', { name: sub.name })}
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleArchive(sub)}
                            className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-amber-300"
                            title={
                              sub.is_archived
                                ? t('categories.restoreSubTooltip')
                                : t('categories.archiveSubTooltip')
                            }
                            aria-label={t(
                              sub.is_archived ? 'common.restoreItem' : 'common.archiveItem',
                              { name: sub.name },
                            )}
                          >
                            {sub.is_archived ? (
                              <ArchiveRestore className="h-3 w-3" />
                            ) : (
                              <Archive className="h-3 w-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(sub)}
                            className="rounded p-1 text-slate-500 hover:bg-rose-500/10 hover:text-rose-400"
                            title={t('categories.deleteSubTooltip')}
                            aria-label={t('common.deleteItem', { name: sub.name })}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {modalOpen && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="category-modal-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 id="category-modal-title" className="text-base font-semibold text-slate-100">
                {editingCategory
                  ? t('categories.editCategory')
                  : form.parentId
                    ? t('categories.newSubcategory')
                    : t('categories.newCategory')}
              </h3>
              <button
                type="button"
                onClick={closeModal}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                aria-label={t('common.closeModal')}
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
                <label htmlFor="cat-name" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('categories.nameLabel')}
                </label>
                <input
                  id="cat-name"
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder={t('categories.namePlaceholder')}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label htmlFor="cat-type" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('common.type')}
                </label>
                <select
                  id="cat-type"
                  value={form.type}
                  disabled={Boolean(form.parentId) || editingHasChildren}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      type: e.target.value as CategoryType,
                      parentId: '',
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-60"
                >
                  {CATEGORY_TYPES_ORDERED.map((catType) => (
                    <option key={catType} value={catType}>
                      {getCategoryTypeLabel(catType, locale)}
                    </option>
                  ))}
                </select>
                {editingHasChildren && (
                  <p className="mt-1 text-[11px] text-slate-500">{t('categories.typeLockedHint')}</p>
                )}
              </div>

              <div>
                <label htmlFor="cat-parent" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('categories.parentLabel')}
                </label>
                <select
                  id="cat-parent"
                  value={form.parentId}
                  disabled={editingHasChildren}
                  onChange={(e) => setForm((prev) => ({ ...prev, parentId: e.target.value }))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-60"
                >
                  <option value="">{t('categories.parentNone')}</option>
                  {availableParents.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">{t('categories.parentHint')}</p>
              </div>

              {!editingCategory && !form.parentId && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={form.createDefaultSub}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, createDefaultSub: e.target.checked }))
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500 accent-emerald-500"
                  />
                  <span>
                    <span className="block font-medium text-slate-100">
                      {t('categories.createDefaultSubLabel')}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-slate-400">
                      {t('categories.createDefaultSubHint')}
                    </span>
                  </span>
                </label>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                >
                  {saving
                    ? t('common.saving')
                    : editingCategory
                      ? t('common.saveChanges')
                      : t('common.create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppLayout>
  );
}
