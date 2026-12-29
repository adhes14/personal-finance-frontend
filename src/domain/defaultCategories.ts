import type { FinanceDatabase } from '../db/database';
import { db } from '../db/database';
import { saveLocalRecordsBatch } from '../db/mutations';
import type { Category, CategoryType } from '../types/domain';

export interface DefaultCategorySpec {
  type: CategoryType;
  name: string;
  subcategories?: string[];
}

/**
 * Mirrors backend internal/auth/seed_categories.go so existing Phase 1 users
 * without categories can load the exact same starter taxonomy offline.
 */
export const DEFAULT_CATEGORY_TAXONOMY: DefaultCategorySpec[] = [
  // Income
  { type: 'income', name: 'Salary & Wages', subcategories: ['Primary Salary', 'Bonus & Overtime'] },
  { type: 'income', name: 'Freelance & Business' },
  { type: 'income', name: 'Investment Income', subcategories: ['Dividends', 'Interest'] },
  { type: 'income', name: 'Other Income' },

  // Expense
  { type: 'expense', name: 'Housing', subcategories: ['Rent / Mortgage', 'Utilities', 'Internet & Phone', 'Maintenance'] },
  { type: 'expense', name: 'Food & Dining', subcategories: ['Groceries', 'Restaurants & Cafes'] },
  { type: 'expense', name: 'Transportation', subcategories: ['Fuel', 'Public Transit', 'Vehicle Maintenance'] },
  { type: 'expense', name: 'Health & Wellness', subcategories: ['Medical & Pharmacy', 'Gym & Sports'] },
  { type: 'expense', name: 'Personal & Lifestyle', subcategories: ['Clothing', 'Entertainment', 'Subscriptions'] },
  { type: 'expense', name: 'Education' },
  { type: 'expense', name: 'Taxes & Fees' },
  { type: 'expense', name: 'Financing Costs', subcategories: ['Loan Interest', 'Debt Insurance'] },
  { type: 'expense', name: 'Other Expenses' },

  // Savings
  { type: 'savings', name: 'Emergency Fund' },
  { type: 'savings', name: 'Short-Term Goals', subcategories: ['Travel', 'Major Purchases'] },
  { type: 'savings', name: 'General Savings' },

  // Investment
  { type: 'investment', name: 'Stocks & ETFs' },
  { type: 'investment', name: 'Crypto Assets' },
  { type: 'investment', name: 'Fixed Income & Bonds' },
  { type: 'investment', name: 'Real Estate & Other' },

  // Debt
  { type: 'debt', name: 'Credit Cards' },
  { type: 'debt', name: 'Personal Loans' },
  { type: 'debt', name: 'Mortgage / Auto Loan' },
  { type: 'debt', name: 'Other Debt' },
];

export async function seedStarterCategoriesLocally(
  userId: string,
  database: FinanceDatabase = db,
): Promise<Category[]> {
  const now = new Date().toISOString();
  const parentOrder: Record<CategoryType, number> = {
    income: 0,
    expense: 0,
    savings: 0,
    investment: 0,
    debt: 0,
  };

  const rows: Category[] = [];

  for (const spec of DEFAULT_CATEGORY_TAXONOMY) {
    parentOrder[spec.type] += 10;
    const parentId = crypto.randomUUID();
    rows.push({
      id: parentId,
      user_id: userId,
      parent_id: null,
      name: spec.name,
      type: spec.type,
      sort_order: parentOrder[spec.type],
      is_archived: false,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });

    if (spec.subcategories) {
      spec.subcategories.forEach((subName, idx) => {
        rows.push({
          id: crypto.randomUUID(),
          user_id: userId,
          parent_id: parentId,
          name: subName,
          type: spec.type,
          sort_order: (idx + 1) * 10,
          is_archived: false,
          created_at: now,
          updated_at: now,
          deleted_at: null,
        });
      });
    }
  }

  return saveLocalRecordsBatch('categories', rows, database);
}

/**
 * Pure helper that resolves or constructs "Financing Costs" -> "Loan Interest" & "Debt Insurance"
 * expense categories without performing DB writes, so callers can persist them atomically
 * alongside debt profiles or payments.
 */
export function resolveOrBuildFinancingCostCategories(
  userId: string,
  existingCategories: Category[],
  now = new Date().toISOString(),
): {
  parent: Category;
  interest: Category;
  insurance: Category;
  created: Category[];
} {
  const active = existingCategories.filter((c) => c.deleted_at === null && c.type === 'expense');
  const norm = (s: string) => s.trim().toLowerCase();
  const created: Category[] = [];

  let parent = active.find((c) => c.parent_id === null && norm(c.name) === 'financing costs');
  if (!parent) {
    const maxOrder = active
      .filter((c) => c.parent_id === null)
      .reduce((max, c) => Math.max(max, c.sort_order), 0);
    parent = {
      id: crypto.randomUUID(),
      user_id: userId,
      parent_id: null,
      name: 'Financing Costs',
      type: 'expense',
      sort_order: maxOrder + 10,
      is_archived: false,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    created.push(parent);
  } else if (parent.is_archived) {
    parent = { ...parent, is_archived: false, updated_at: now };
    created.push(parent);
  }

  let interest = active.find(
    (c) => c.parent_id === parent!.id && norm(c.name) === 'loan interest',
  );
  if (!interest) {
    interest = {
      id: crypto.randomUUID(),
      user_id: userId,
      parent_id: parent.id,
      name: 'Loan Interest',
      type: 'expense',
      sort_order: 10,
      is_archived: false,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    created.push(interest);
  } else if (interest.is_archived) {
    interest = { ...interest, is_archived: false, updated_at: now };
    created.push(interest);
  }

  let insurance = active.find(
    (c) => c.parent_id === parent!.id && norm(c.name) === 'debt insurance',
  );
  if (!insurance) {
    insurance = {
      id: crypto.randomUUID(),
      user_id: userId,
      parent_id: parent.id,
      name: 'Debt Insurance',
      type: 'expense',
      sort_order: 20,
      is_archived: false,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    created.push(insurance);
  } else if (insurance.is_archived) {
    insurance = { ...insurance, is_archived: false, updated_at: now };
    created.push(insurance);
  }

  return { parent, interest, insurance, created };
}

/**
 * Ensures "Financing Costs" -> "Loan Interest" & "Debt Insurance" expense categories exist
 * for users registered before debt management was added.
 */
export async function ensureFinancingCostCategories(
  userId: string,
  existingCategories: Category[],
  database: FinanceDatabase = db,
): Promise<{
  parent: Category;
  interest: Category;
  insurance: Category;
  created: Category[];
}> {
  const result = resolveOrBuildFinancingCostCategories(userId, existingCategories);

  if (result.created.length > 0) {
    await saveLocalRecordsBatch('categories', result.created, database);
  }

  return result;
}


