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
