import type { FinanceDatabase } from '../db/database';
import { db } from '../db/database';
import { saveLocalRecord, saveLocalRecordsBatch, softDeleteLocalRecord } from '../db/mutations';
import type { Category, CategoryType } from '../types/domain';

export interface CategoryHierarchyInput {
  id?: string;
  name: string;
  type: CategoryType;
  parent_id: string | null;
}

/**
 * Enforces PRD Section 4.2 rules: strictly 2-level hierarchy (parent + optional subcategory),
 * matching types between parent and child, and preventing demoting/retyping a parent with children.
 */
export function validateCategoryHierarchy(
  input: CategoryHierarchyInput,
  allCategories: Category[],
): string | null {
  if (!input.name.trim()) {
    return 'Category name is required.';
  }

  const active = allCategories.filter((c) => c.deleted_at === null);

  if (input.parent_id !== null) {
    if (input.id && input.parent_id === input.id) {
      return 'A category cannot be its own parent.';
    }
    const parent = active.find((c) => c.id === input.parent_id);
    if (!parent) {
      return 'Selected parent category does not exist.';
    }
    if (parent.parent_id !== null) {
      return 'Only 2 hierarchy levels are supported (Parent → Subcategory).';
    }
    if (parent.type !== input.type) {
      return 'Subcategory type must match its parent category type.';
    }
  }

  if (input.id) {
    const children = active.filter((c) => c.parent_id === input.id);
    if (children.length > 0) {
      if (input.parent_id !== null) {
        return 'Cannot move a parent category with subcategories under another parent.';
      }
      if (children.some((child) => child.type !== input.type)) {
        return 'Cannot change the type of a parent category that has subcategories.';
      }
    }
  }

  return null;
}

/**
 * Archives a category (and its active children) if referenced in transactions or annual_plans,
 * preserving historical reports. Otherwise performs a soft-delete propagated via LWW sync.
 */
export async function deleteOrArchiveCategory(
  categoryId: string,
  database: FinanceDatabase = db,
): Promise<'archived' | 'deleted' | 'not_found'> {
  const target = await database.categories.get(categoryId);
  if (!target || target.deleted_at !== null) {
    return 'not_found';
  }

  const children = await database.categories
    .where('parent_id')
    .equals(categoryId)
    .filter((c) => c.deleted_at === null)
    .toArray();

  const idsToCheck = new Set<string>([categoryId, ...children.map((c) => c.id)]);

  const [txCount, planCount] = await Promise.all([
    database.transactions
      .filter((t) => t.deleted_at === null && t.category_id !== null && idsToCheck.has(t.category_id))
      .count(),
    database.annualPlans
      .filter((p) => p.deleted_at === null && idsToCheck.has(p.category_id))
      .count(),
  ]);

  if (txCount > 0 || planCount > 0) {
    const toArchive: Category[] = [target, ...children].map((c) => ({
      ...c,
      is_archived: true,
    }));
    await saveLocalRecordsBatch('categories', toArchive, database);
    return 'archived';
  }

  for (const child of children) {
    await softDeleteLocalRecord('categories', child.id, database);
  }
  await softDeleteLocalRecord('categories', categoryId, database);
  return 'deleted';
}

/**
 * Reorders sibling categories and assigns sequential sort_order values (10, 20, 30...).
 */
export async function reorderSiblingCategories(
  siblings: Category[],
  fromIndex: number,
  toIndex: number,
  database: FinanceDatabase = db,
): Promise<void> {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= siblings.length ||
    toIndex >= siblings.length
  ) {
    return;
  }

  const reordered = [...siblings];
  const [moved] = reordered.splice(fromIndex, 1);
  reordered.splice(toIndex, 0, moved);

  const updated: Category[] = reordered.map((cat, idx) => ({
    ...cat,
    sort_order: (idx + 1) * 10,
  }));

  await saveLocalRecordsBatch('categories', updated, database);
}

/**
 * Archives an account if referenced in transactions or reconciliation checkpoints;
 * otherwise performs a soft-delete.
 */
export async function deleteOrArchiveAccount(
  accountId: string,
  database: FinanceDatabase = db,
): Promise<'archived' | 'deleted' | 'not_found'> {
  const target = await database.accounts.get(accountId);
  if (!target || target.deleted_at !== null) {
    return 'not_found';
  }

  const [txCount, reconCount] = await Promise.all([
    database.transactions
      .filter(
        (t) =>
          t.deleted_at === null &&
          (t.account_id === accountId || t.to_account_id === accountId),
      )
      .count(),
    database.reconciliationCheckpoints
      .filter((c) => c.deleted_at === null && c.account_id === accountId)
      .count(),
  ]);

  if (txCount > 0 || reconCount > 0) {
    await saveLocalRecord('accounts', { ...target, is_archived: true }, database);
    return 'archived';
  }

  await softDeleteLocalRecord('accounts', accountId, database);
  return 'deleted';
}
