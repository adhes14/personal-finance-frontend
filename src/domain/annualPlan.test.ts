import { describe, expect, it } from 'vitest';
import type { AnnualPlan, Category } from '../types/domain';
import {
  buildAnnualPlanIndex,
  buildClearCategoryYearBatch,
  buildCopyYearBatch,
  buildDefaultPlanBatch,
  buildMonthOverrideRecord,
  computeAnnualGridSummaries,
  computePlannedSavingsProjection,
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

  it('creates default entries only from startMonth through December when starting mid-year', () => {
    const midYear = buildDefaultPlanBatch({
      userId: 'u1',
      categoryId: 'cat-food',
      year: 2026,
      amount: '400',
      existingPlans: [],
      startMonth: 7,
    });
    expect(midYear).toHaveLength(6);
    expect(midYear.map((p) => p.month)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(midYear.every((p) => p.planned_amount === '400.00')).toBe(true);
  });

  it('rolls up parent categories with children without double counting', () => {
    const categories: Category[] = [
      makeCat('inc-salary-parent', 'Salary', 'income', null, 10),
      makeCat('inc-salary', 'Primary Salary', 'income', 'inc-salary-parent', 10),
      makeCat('exp-home', 'Housing', 'expense', null, 10),
      makeCat('exp-rent', 'Rent', 'expense', 'exp-home', 10),
      makeCat('exp-utils', 'Utilities', 'expense', 'exp-home', 20),
      makeCat('sav-ef-parent', 'Emergency Fund', 'savings', null, 10),
      makeCat('sav-ef', 'Emergency Fund', 'savings', 'sav-ef-parent', 10),
      makeCat('exp-empty-parent', 'Empty Group', 'expense', null, 20),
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
    // Savings categories represent liquid-to-liquid allocations and do NOT reduce net liquid cashflow
    expect(summary.annualAllocations).toBe(0);
    expect(summary.annualNetCashflow).toBe(21600);
    expect(summary.byType.expense.rows[0].hasChildren).toBe(true);
    expect(summary.byType.expense.rows[0].months[0]).toBe(1200);
    // Childless parent stays a non-editable grouper with zero total
    expect(summary.byType.expense.rows[1].category.id).toBe('exp-empty-parent');
    expect(summary.byType.expense.rows[1].hasChildren).toBe(true);
    expect(summary.byType.expense.rows[1].children).toHaveLength(0);
    expect(summary.byType.expense.rows[1].yearTotal).toBe(0);
  });

  it('tracks directional investment withdrawals (+), contributions (−), and debt payments (−) in capital net', () => {
    const categories: Category[] = [
      makeCat('inc-p', 'Income', 'income', null, 10),
      makeCat('inc-sal', 'Salary', 'income', 'inc-p', 10),
      makeCat('exp-p', 'Living', 'expense', null, 10),
      makeCat('exp-rent', 'Rent', 'expense', 'exp-p', 10),
      makeCat('inv-p', 'Portfolio', 'investment', null, 10),
      makeCat('inv-etf', 'ETF', 'investment', 'inv-p', 10),
      makeCat('debt-p', 'Loans', 'debt', null, 10),
      makeCat('debt-car', 'Car Loan', 'debt', 'debt-p', 10),
    ];

    const plans: AnnualPlan[] = [
      ...buildDefaultPlanBatch({ userId: 'u1', categoryId: 'inc-sal', year: 2026, amount: '5000', existingPlans: [] }),
      ...buildDefaultPlanBatch({ userId: 'u1', categoryId: 'exp-rent', year: 2026, amount: '2000', existingPlans: [] }),
      ...buildDefaultPlanBatch({
        userId: 'u1',
        categoryId: 'inv-etf',
        year: 2026,
        amount: '600',
        existingPlans: [],
        flowDirection: 'default',
      }),
      buildMonthOverrideRecord({
        userId: 'u1',
        categoryId: 'inv-etf',
        year: 2026,
        month: 6,
        amount: '1500',
        flowDirection: 'inflow',
      }),
      ...buildDefaultPlanBatch({ userId: 'u1', categoryId: 'debt-car', year: 2026, amount: '400', existingPlans: [] }),
    ];

    const defaultIndex = buildAnnualPlanIndex(plans, 2026, 'default');
    const inflowIndex = buildAnnualPlanIndex(plans, 2026, 'inflow');
    const summary = computeAnnualGridSummaries(categories, defaultIndex, {
      inflowPlanIndex: inflowIndex,
    });

    // Jan (index 0): Operating = 5000 - 2000 = +3000; Capital = -600 - 400 = -1000; Net = +2000
    expect(summary.monthlyOperatingNet[0]).toBe(3000);
    expect(summary.monthlyCapitalNet[0]).toBe(-1000);
    expect(summary.monthlyNetCashflow[0]).toBe(2000);

    // Jun (index 5): Operating = +3000; Capital = +1500 - 600 - 400 = +500; Net = +3500
    expect(summary.investmentInflows.monthlyTotals[5]).toBe(1500);
    expect(summary.monthlyCapitalNet[5]).toBe(500);
    expect(summary.monthlyNetCashflow[5]).toBe(3500);

    // Annual capital net: 1500 - (600*12) - (400*12) = 1500 - 7200 - 4800 = -10500
    expect(summary.annualCapitalNet).toBe(-10500);
    expect(summary.annualNetCashflow).toBe(36000 - 10500);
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

  it('clears a category year back to 0 and wipes overrides', () => {
    const initial = buildDefaultPlanBatch({
      userId: 'u1',
      categoryId: 'cat-food',
      year: 2026,
      amount: '500',
      existingPlans: [],
    });
    const plans = initial.map((p) =>
      p.month === 3 ? { ...p, planned_amount: '800.00', is_override: true } : p,
    );

    const cleared = buildClearCategoryYearBatch({
      userId: 'u1',
      categoryId: 'cat-food',
      year: 2026,
      existingPlans: plans,
    });

    expect(cleared).toHaveLength(12);
    expect(cleared.every((p) => p.planned_amount === '0.00' && p.is_override === false)).toBe(true);
  });

  it('projects savings balance across months and flags shortfalls', () => {
    const categories: Category[] = [
      makeCat('inc-parent', 'Salary', 'income', null, 10),
      makeCat('inc', 'Salary', 'income', 'inc-parent', 10),
      makeCat('exp-parent', 'Expenses', 'expense', null, 10),
      makeCat('exp', 'Expenses', 'expense', 'exp-parent', 10),
      makeCat('sav-parent', 'Savings', 'savings', null, 10),
      makeCat('sav', 'Savings', 'savings', 'sav-parent', 10),
    ];
    const plans: AnnualPlan[] = [
      ...buildDefaultPlanBatch({ userId: 'u1', categoryId: 'inc', year: 2026, amount: '1000', existingPlans: [] }),
      ...buildDefaultPlanBatch({ userId: 'u1', categoryId: 'exp', year: 2026, amount: '1200', existingPlans: [] }),
      ...buildDefaultPlanBatch({ userId: 'u1', categoryId: 'sav', year: 2026, amount: '100', existingPlans: [] }),
    ];
    const index = buildAnnualPlanIndex(plans, 2026);
    const summaries = computeAnnualGridSummaries(categories, index);

    // Starting liquid savings = 500; monthly net flow = 1000 - 1200 = -200/mo (savings category is neutral)
    const proj = computePlannedSavingsProjection(500, summaries);
    expect(proj.projectedBalanceMonths[0]).toBe(300); // Jan
    expect(proj.projectedBalanceMonths[1]).toBe(100); // Feb
    expect(proj.projectedBalanceMonths[2]).toBe(-100); // Mar -> shortfall!
    expect(proj.hasShortfallMonths[2]).toBe(true);
    expect(proj.shortfallMonthCount).toBe(10); // Mar..Dec
    expect(proj.endingBalance).toBe(-1900);
  });
});
