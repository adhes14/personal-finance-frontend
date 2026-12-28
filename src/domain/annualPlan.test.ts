import { describe, expect, it } from 'vitest';
import type { AnnualPlan, Category } from '../types/domain';
import {
  buildAnnualPlanIndex,
  buildCopyYearBatch,
  buildDefaultPlanBatch,
  buildMonthOverrideRecord,
  computeAnnualGridSummaries,
} from './annualPlan';

function makeCat(
  id: string,
  name: string,
  type: Category['type'],
  parentId: string | null = null,
  sortOrder = 10,
): Category {
  return {
    id,
    user_id: 'u1',
    parent_id: parentId,
    name,
    type,
    sort_order: sortOrder,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  };
}

describe('annualPlan domain logic', () => {
  it('creates 12 default entries and preserves overrides unless overwriteOverrides is true', () => {
    const initial = buildDefaultPlanBatch({
      userId: 'u1',
      categoryId: 'cat-rent',
      year: 2026,
      amount: '1200',
      existingPlans: [],
    });
    expect(initial).toHaveLength(12);
    expect(initial.every((p) => p.planned_amount === '1200.00' && !p.is_override)).toBe(true);

    const jun = initial.find((p) => p.month === 6)!;
    const overrideJun = buildMonthOverrideRecord({
      userId: 'u1',
      categoryId: 'cat-rent',
      year: 2026,
      month: 6,
      amount: '1500',
      existing: jun,
      isOverride: true,
    });
    const updatedPlans = initial.map((p) => (p.month === 6 ? overrideJun : p));

    // Preserve overrides by default
    const preservedBatch = buildDefaultPlanBatch({
      userId: 'u1',
      categoryId: 'cat-rent',
      year: 2026,
      amount: '1300',
      existingPlans: updatedPlans,
      overwriteOverrides: false,
    });
    expect(preservedBatch).toHaveLength(11);
    expect(preservedBatch.find((p) => p.month === 6)).toBeUndefined();

    // Overwrite overrides when explicitly requested
    const overwriteBatch = buildDefaultPlanBatch({
      userId: 'u1',
      categoryId: 'cat-rent',
      year: 2026,
      amount: '1350',
      existingPlans: updatedPlans,
      overwriteOverrides: true,
    });
    expect(overwriteBatch).toHaveLength(12);
    expect(overwriteBatch.find((p) => p.month === 6)?.is_override).toBe(false);
    expect(overwriteBatch.find((p) => p.month === 6)?.planned_amount).toBe('1350.00');
  });

  it('rolls up parent categories with children without double counting', () => {
    const categories: Category[] = [
      makeCat('inc-salary', 'Salary', 'income', null, 10),
      makeCat('exp-home', 'Housing', 'expense', null, 10),
      makeCat('exp-rent', 'Rent', 'expense', 'exp-home', 10),
      makeCat('exp-utils', 'Utilities', 'expense', 'exp-home', 20),
      makeCat('sav-ef', 'Emergency Fund', 'savings', null, 10),
    ];

    const plans: AnnualPlan[] = [
      ...buildDefaultPlanBatch({
        userId: 'u1',
        categoryId: 'inc-salary',
        year: 2026,
        amount: '3000',
        existingPlans: [],
      }),
      // Stale plan on parent category must be ignored in rollup to avoid double counting
      ...buildDefaultPlanBatch({
        userId: 'u1',
        categoryId: 'exp-home',
        year: 2026,
        amount: '9999',
        existingPlans: [],
      }),
      ...buildDefaultPlanBatch({
        userId: 'u1',
        categoryId: 'exp-rent',
        year: 2026,
        amount: '1000',
        existingPlans: [],
      }),
      ...buildDefaultPlanBatch({
        userId: 'u1',
        categoryId: 'exp-utils',
        year: 2026,
        amount: '200',
        existingPlans: [],
      }),
      ...buildDefaultPlanBatch({
        userId: 'u1',
        categoryId: 'sav-ef',
        year: 2026,
        amount: '500',
        existingPlans: [],
      }),
    ];

    const index = buildAnnualPlanIndex(plans, 2026);
    const summary = computeAnnualGridSummaries(categories, index);

    expect(summary.annualIncome).toBe(36000);
    expect(summary.annualExpenses).toBe(14400);
    expect(summary.annualAllocations).toBe(6000);
    expect(summary.annualNetCashflow).toBe(15600);
    expect(summary.byType.expense.rows[0].hasChildren).toBe(true);
    expect(summary.byType.expense.rows[0].months[0]).toBe(1200);
  });

  it('copies plans from previous year without overwriting existing cells by default', () => {
    const source = buildDefaultPlanBatch({
      userId: 'u1',
      categoryId: 'cat-1',
      year: 2025,
      amount: '400',
      existingPlans: [],
    });
    const existingTarget = [
      buildMonthOverrideRecord({
        userId: 'u1',
        categoryId: 'cat-1',
        year: 2026,
        month: 1,
        amount: '450',
      }),
    ];

    const copied = buildCopyYearBatch({
      userId: 'u1',
      sourceYear: 2025,
      targetYear: 2026,
      allPlans: [...source, ...existingTarget],
      overwriteExisting: false,
    });

    expect(copied).toHaveLength(11);
    expect(copied.every((p) => p.year === 2026)).toBe(true);
    expect(copied.find((p) => p.month === 1)).toBeUndefined();
  });
});
