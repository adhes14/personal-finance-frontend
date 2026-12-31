import { describe, expect, it } from 'vitest';
import { FinanceDatabase } from '../db/database';
import type { Category } from '../types/domain';
import {
  DEFAULT_CATEGORY_TAXONOMIES,
  hasFinancingCostCategories,
  resolveOrBuildFinancingCostCategories,
  seedStarterCategoriesLocally,
  SYSTEM_CATEGORY_KEYS,
} from './defaultCategories';

describe('defaultCategories localization, system_key, and deduplication', () => {
  it('defines all 5 types and required system_keys in en, es-419, and it', () => {
    for (const locale of ['en', 'es-419', 'it'] as const) {
      const specs = DEFAULT_CATEGORY_TAXONOMIES[locale];
      const types = new Set(specs.map((s) => s.type));
      expect(types).toEqual(new Set(['income', 'expense', 'savings', 'investment', 'debt']));

      const keys = new Set<string>();
      for (const spec of specs) {
        expect(spec.subcategories?.length ?? 0).toBeGreaterThan(0);
        if (spec.systemKey) keys.add(spec.systemKey);
        for (const sub of spec.subcategories ?? []) {
          if (sub.systemKey) keys.add(sub.systemKey);
        }
      }
      expect(keys.has(SYSTEM_CATEGORY_KEYS.FINANCING_COSTS)).toBe(true);
      expect(keys.has(SYSTEM_CATEGORY_KEYS.LOAN_INTEREST)).toBe(true);
      expect(keys.has(SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE)).toBe(true);
    }
  });

  it('deduplicates repeated starter seeding for the same locale', async () => {
    const testDb = new FinanceDatabase(`test-seed-${crypto.randomUUID()}`);
    try {
      const first = await seedStarterCategoriesLocally('u-1', testDb, 'es-419');
      expect(first.length).toBeGreaterThan(0);
      expect(first.some((c) => c.name === 'Costos financieros')).toBe(true);
      expect(first.some((c) => c.system_key === SYSTEM_CATEGORY_KEYS.LOAN_INTEREST)).toBe(true);

      const second = await seedStarterCategoriesLocally('u-1', testDb, 'es-419');
      expect(second).toHaveLength(0);

      const stored = await testDb.categories.toArray();
      expect(stored).toHaveLength(first.length);
    } finally {
      await testDb.delete();
    }
  });

  it('recognizes renamed financing categories by system_key without creating duplicates', () => {
    const now = '2026-07-01T12:00:00.000Z';
    const renamed: Category[] = [
      {
        id: 'p-1',
        user_id: 'u-1',
        parent_id: null,
        name: 'Gastos del banco',
        type: 'expense',
        sort_order: 10,
        is_archived: false,
        system_key: SYSTEM_CATEGORY_KEYS.FINANCING_COSTS,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      },
      {
        id: 'c-1',
        user_id: 'u-1',
        parent_id: 'p-1',
        name: 'Interés tarjeta',
        type: 'expense',
        sort_order: 10,
        is_archived: false,
        system_key: SYSTEM_CATEGORY_KEYS.LOAN_INTEREST,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      },
      {
        id: 'c-2',
        user_id: 'u-1',
        parent_id: 'p-1',
        name: 'Seguro mensual',
        type: 'expense',
        sort_order: 20,
        is_archived: false,
        system_key: SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      },
    ];

    expect(hasFinancingCostCategories(renamed)).toBe(true);

    const resolved = resolveOrBuildFinancingCostCategories('u-1', renamed, now, 'es-419');
    expect(resolved.created).toHaveLength(0);
    expect(resolved.parent.name).toBe('Gastos del banco');
    expect(resolved.interest.name).toBe('Interés tarjeta');
    expect(resolved.insurance.name).toBe('Seguro mensual');
  });

  it('builds localized financing categories when missing', () => {
    const resolved = resolveOrBuildFinancingCostCategories('u-1', [], '2026-07-01T12:00:00.000Z', 'es-419');
    expect(resolved.created).toHaveLength(3);
    expect(resolved.parent.name).toBe('Costos financieros');
    expect(resolved.interest.name).toBe('Intereses de préstamos');
    expect(resolved.insurance.name).toBe('Seguro de desgravamen');
  });
});
