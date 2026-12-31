import type { FinanceDatabase } from '../db/database';
import { db } from '../db/database';
import { saveLocalRecordsBatch } from '../db/mutations';
import { getActiveLocale } from '../i18n/locale';
import type { SupportedLocale } from '../i18n/types';
import type { Category, CategoryType } from '../types/domain';

export const SYSTEM_CATEGORY_KEYS = {
  FINANCING_COSTS: 'financing_costs',
  LOAN_INTEREST: 'loan_interest',
  DEBT_INSURANCE: 'debt_insurance',
} as const;

export type SystemCategoryKey = (typeof SYSTEM_CATEGORY_KEYS)[keyof typeof SYSTEM_CATEGORY_KEYS];

export interface DefaultSubcategorySpec {
  name: string;
  systemKey?: SystemCategoryKey;
}

export interface DefaultCategorySpec {
  type: CategoryType;
  name: string;
  systemKey?: SystemCategoryKey;
  subcategories?: DefaultSubcategorySpec[];
}

const KNOWN_FINANCING_NAMES: Record<SystemCategoryKey, string[]> = {
  [SYSTEM_CATEGORY_KEYS.FINANCING_COSTS]: [
    'financing costs',
    'costos financieros',
    'costi di finanziamento',
  ],
  [SYSTEM_CATEGORY_KEYS.LOAN_INTEREST]: [
    'loan interest',
    'intereses de préstamos',
    'intereses de prestamos',
    'interessi sui prestiti',
  ],
  [SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE]: [
    'debt insurance',
    'seguro de desgravamen',
    'assicurazione sul debito',
  ],
};

const FINANCING_LABELS: Record<SupportedLocale, Record<SystemCategoryKey, string>> = {
  en: {
    financing_costs: 'Financing Costs',
    loan_interest: 'Loan Interest',
    debt_insurance: 'Debt Insurance',
  },
  'es-419': {
    financing_costs: 'Costos financieros',
    loan_interest: 'Intereses de préstamos',
    debt_insurance: 'Seguro de desgravamen',
  },
  it: {
    financing_costs: 'Costi di finanziamento',
    loan_interest: 'Interessi sui prestiti',
    debt_insurance: 'Assicurazione sul debito',
  },
};

/**
 * Mirrors backend internal/auth/seed_categories.go so users can load the exact
 * same localized starter taxonomy offline without creating duplicates.
 */
export const DEFAULT_CATEGORY_TAXONOMIES: Record<SupportedLocale, DefaultCategorySpec[]> = {
  en: [
    // Income
    { type: 'income', name: 'Salary & Wages', subcategories: [{ name: 'Primary Salary' }, { name: 'Bonus & Overtime' }] },
    { type: 'income', name: 'Freelance & Business', subcategories: [{ name: 'Freelance & Business' }] },
    { type: 'income', name: 'Investment Income', subcategories: [{ name: 'Dividends' }, { name: 'Interest' }] },
    { type: 'income', name: 'Other Income', subcategories: [{ name: 'Other Income' }] },

    // Expense
    { type: 'expense', name: 'Housing', subcategories: [{ name: 'Rent / Mortgage' }, { name: 'Utilities' }, { name: 'Internet & Phone' }, { name: 'Maintenance' }] },
    { type: 'expense', name: 'Food & Dining', subcategories: [{ name: 'Groceries' }, { name: 'Restaurants & Cafes' }] },
    { type: 'expense', name: 'Transportation', subcategories: [{ name: 'Fuel' }, { name: 'Public Transit' }, { name: 'Vehicle Maintenance' }] },
    { type: 'expense', name: 'Health & Wellness', subcategories: [{ name: 'Medical & Pharmacy' }, { name: 'Gym & Sports' }] },
    { type: 'expense', name: 'Personal & Lifestyle', subcategories: [{ name: 'Clothing' }, { name: 'Entertainment' }, { name: 'Subscriptions' }] },
    { type: 'expense', name: 'Education', subcategories: [{ name: 'Education' }] },
    { type: 'expense', name: 'Taxes & Fees', subcategories: [{ name: 'Taxes & Fees' }] },
    {
      type: 'expense',
      name: 'Financing Costs',
      systemKey: SYSTEM_CATEGORY_KEYS.FINANCING_COSTS,
      subcategories: [
        { name: 'Loan Interest', systemKey: SYSTEM_CATEGORY_KEYS.LOAN_INTEREST },
        { name: 'Debt Insurance', systemKey: SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE },
      ],
    },
    { type: 'expense', name: 'Other Expenses', subcategories: [{ name: 'Other Expenses' }] },

    // Savings
    { type: 'savings', name: 'Emergency Fund', subcategories: [{ name: 'Emergency Fund' }] },
    { type: 'savings', name: 'Short-Term Goals', subcategories: [{ name: 'Travel' }, { name: 'Major Purchases' }] },
    { type: 'savings', name: 'General Savings', subcategories: [{ name: 'General Savings' }] },

    // Investment
    { type: 'investment', name: 'Stocks & ETFs', subcategories: [{ name: 'Stocks & ETFs' }] },
    { type: 'investment', name: 'Crypto Assets', subcategories: [{ name: 'Crypto Assets' }] },
    { type: 'investment', name: 'Fixed Income & Bonds', subcategories: [{ name: 'Fixed Income & Bonds' }] },
    { type: 'investment', name: 'Real Estate & Other', subcategories: [{ name: 'Real Estate & Other' }] },

    // Debt
    { type: 'debt', name: 'Credit Cards', subcategories: [{ name: 'Credit Cards' }] },
    { type: 'debt', name: 'Personal Loans', subcategories: [{ name: 'Personal Loans' }] },
    { type: 'debt', name: 'Mortgage / Auto Loan', subcategories: [{ name: 'Mortgage / Auto Loan' }] },
    { type: 'debt', name: 'Other Debt', subcategories: [{ name: 'Other Debt' }] },
  ],
  'es-419': [
    // Income
    { type: 'income', name: 'Sueldo y salarios', subcategories: [{ name: 'Salario principal' }, { name: 'Bonos y horas extra' }] },
    { type: 'income', name: 'Freelance y negocios', subcategories: [{ name: 'Freelance y negocios' }] },
    { type: 'income', name: 'Ingresos por inversiones', subcategories: [{ name: 'Dividendos' }, { name: 'Intereses' }] },
    { type: 'income', name: 'Otros ingresos', subcategories: [{ name: 'Otros ingresos' }] },

    // Expense
    { type: 'expense', name: 'Vivienda', subcategories: [{ name: 'Alquiler / Hipoteca' }, { name: 'Servicios básicos' }, { name: 'Internet y telefonía' }, { name: 'Mantenimiento' }] },
    { type: 'expense', name: 'Alimentación', subcategories: [{ name: 'Supermercado' }, { name: 'Restaurantes y cafés' }] },
    { type: 'expense', name: 'Transporte', subcategories: [{ name: 'Combustible' }, { name: 'Transporte público' }, { name: 'Mantenimiento de vehículo' }] },
    { type: 'expense', name: 'Salud y bienestar', subcategories: [{ name: 'Médicos y farmacia' }, { name: 'Gimnasio y deportes' }] },
    { type: 'expense', name: 'Personal y estilo de vida', subcategories: [{ name: 'Ropa' }, { name: 'Entretenimiento' }, { name: 'Suscripciones' }] },
    { type: 'expense', name: 'Educación', subcategories: [{ name: 'Educación' }] },
    { type: 'expense', name: 'Impuestos y comisiones', subcategories: [{ name: 'Impuestos y comisiones' }] },
    {
      type: 'expense',
      name: 'Costos financieros',
      systemKey: SYSTEM_CATEGORY_KEYS.FINANCING_COSTS,
      subcategories: [
        { name: 'Intereses de préstamos', systemKey: SYSTEM_CATEGORY_KEYS.LOAN_INTEREST },
        { name: 'Seguro de desgravamen', systemKey: SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE },
      ],
    },
    { type: 'expense', name: 'Otros gastos', subcategories: [{ name: 'Otros gastos' }] },

    // Savings
    { type: 'savings', name: 'Fondo de emergencia', subcategories: [{ name: 'Fondo de emergencia' }] },
    { type: 'savings', name: 'Metas a corto plazo', subcategories: [{ name: 'Viajes' }, { name: 'Compras mayores' }] },
    { type: 'savings', name: 'Ahorro general', subcategories: [{ name: 'Ahorro general' }] },

    // Investment
    { type: 'investment', name: 'Acciones y ETFs', subcategories: [{ name: 'Acciones y ETFs' }] },
    { type: 'investment', name: 'Criptoactivos', subcategories: [{ name: 'Criptoactivos' }] },
    { type: 'investment', name: 'Renta fija y bonos', subcategories: [{ name: 'Renta fija y bonos' }] },
    { type: 'investment', name: 'Bienes raíces y otros', subcategories: [{ name: 'Bienes raíces y otros' }] },

    // Debt
    { type: 'debt', name: 'Tarjetas de crédito', subcategories: [{ name: 'Tarjetas de crédito' }] },
    { type: 'debt', name: 'Préstamos personales', subcategories: [{ name: 'Préstamos personales' }] },
    { type: 'debt', name: 'Hipoteca / Crédito vehicular', subcategories: [{ name: 'Hipoteca / Crédito vehicular' }] },
    { type: 'debt', name: 'Otras deudas', subcategories: [{ name: 'Otras deudas' }] },
  ],
  it: [
    // Income
    { type: 'income', name: 'Stipendio e salari', subcategories: [{ name: 'Stipendio principale' }, { name: 'Bonus e straordinari' }] },
    { type: 'income', name: 'Freelance e attività', subcategories: [{ name: 'Freelance e attività' }] },
    { type: 'income', name: 'Redditi da investimenti', subcategories: [{ name: 'Dividendi' }, { name: 'Interessi' }] },
    { type: 'income', name: 'Altre entrate', subcategories: [{ name: 'Altre entrate' }] },

    // Expense
    { type: 'expense', name: 'Casa', subcategories: [{ name: 'Affitto / Mutuo' }, { name: 'Utenze' }, { name: 'Internet e telefono' }, { name: 'Manutenzione' }] },
    { type: 'expense', name: 'Cibo e ristorazione', subcategories: [{ name: 'Spesa alimentare' }, { name: 'Ristoranti e bar' }] },
    { type: 'expense', name: 'Trasporti', subcategories: [{ name: 'Carburante' }, { name: 'Trasporto pubblico' }, { name: 'Manutenzione veicolo' }] },
    { type: 'expense', name: 'Salute e benessere', subcategories: [{ name: 'Medici e farmacia' }, { name: 'Palestra e sport' }] },
    { type: 'expense', name: 'Persona e tempo libero', subcategories: [{ name: 'Abbigliamento' }, { name: 'Intrattenimento' }, { name: 'Abbonamenti' }] },
    { type: 'expense', name: 'Istruzione', subcategories: [{ name: 'Istruzione' }] },
    { type: 'expense', name: 'Tasse e commissioni', subcategories: [{ name: 'Tasse e commissioni' }] },
    {
      type: 'expense',
      name: 'Costi di finanziamento',
      systemKey: SYSTEM_CATEGORY_KEYS.FINANCING_COSTS,
      subcategories: [
        { name: 'Interessi sui prestiti', systemKey: SYSTEM_CATEGORY_KEYS.LOAN_INTEREST },
        { name: 'Assicurazione sul debito', systemKey: SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE },
      ],
    },
    { type: 'expense', name: 'Altre spese', subcategories: [{ name: 'Altre spese' }] },

    // Savings
    { type: 'savings', name: 'Fondo di emergenza', subcategories: [{ name: 'Fondo di emergenza' }] },
    { type: 'savings', name: 'Obiettivi a breve termine', subcategories: [{ name: 'Viaggi' }, { name: 'Grandi acquisti' }] },
    { type: 'savings', name: 'Risparmi generali', subcategories: [{ name: 'Risparmi generali' }] },

    // Investment
    { type: 'investment', name: 'Azioni ed ETF', subcategories: [{ name: 'Azioni ed ETF' }] },
    { type: 'investment', name: 'Criptoasset', subcategories: [{ name: 'Criptoasset' }] },
    { type: 'investment', name: 'Reddito fisso e obbligazioni', subcategories: [{ name: 'Reddito fisso e obbligazioni' }] },
    { type: 'investment', name: 'Immobili e altro', subcategories: [{ name: 'Immobili e altro' }] },

    // Debt
    { type: 'debt', name: 'Carte di credito', subcategories: [{ name: 'Carte di credito' }] },
    { type: 'debt', name: 'Prestiti personali', subcategories: [{ name: 'Prestiti personali' }] },
    { type: 'debt', name: 'Mutuo / Prestito auto', subcategories: [{ name: 'Mutuo / Prestito auto' }] },
    { type: 'debt', name: 'Altri debiti', subcategories: [{ name: 'Altri debiti' }] },
  ],
};

// Backwards-compatible alias for English taxonomy consumers.
export const DEFAULT_CATEGORY_TAXONOMY = DEFAULT_CATEGORY_TAXONOMIES.en;

function norm(s: string): string {
  return s.trim().toLowerCase();
}

export async function seedStarterCategoriesLocally(
  userId: string,
  database: FinanceDatabase = db,
  locale: SupportedLocale = getActiveLocale(),
): Promise<Category[]> {
  const taxonomy = DEFAULT_CATEGORY_TAXONOMIES[locale] ?? DEFAULT_CATEGORY_TAXONOMIES.en;
  const existing = await database.categories.filter((c) => c.deleted_at === null).toArray();

  const existingBySystemKey = new Map<string, Category>();
  const existingParentByKey = new Map<string, Category>();
  const existingChildByKey = new Map<string, Category>();

  for (const cat of existing) {
    if (cat.system_key) {
      existingBySystemKey.set(cat.system_key, cat);
    }
    if (cat.parent_id === null) {
      existingParentByKey.set(`${cat.type}::${norm(cat.name)}`, cat);
    } else {
      existingChildByKey.set(`${cat.type}::${cat.parent_id}::${norm(cat.name)}`, cat);
    }
  }

  const now = new Date().toISOString();
  const parentOrder: Record<CategoryType, number> = {
    income: 0,
    expense: 0,
    savings: 0,
    investment: 0,
    debt: 0,
  };

  for (const cat of existing) {
    if (cat.parent_id === null) {
      parentOrder[cat.type] = Math.max(parentOrder[cat.type], cat.sort_order);
    }
  }

  const toSave: Category[] = [];

  for (const spec of taxonomy) {
    let parent =
      (spec.systemKey ? existingBySystemKey.get(spec.systemKey) : undefined) ??
      existingParentByKey.get(`${spec.type}::${norm(spec.name)}`);

    if (!parent) {
      parentOrder[spec.type] += 10;
      parent = {
        id: crypto.randomUUID(),
        user_id: userId,
        parent_id: null,
        name: spec.name,
        type: spec.type,
        sort_order: parentOrder[spec.type],
        is_archived: false,
        system_key: spec.systemKey ?? null,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      toSave.push(parent);
      existingParentByKey.set(`${spec.type}::${norm(spec.name)}`, parent);
      if (spec.systemKey) {
        existingBySystemKey.set(spec.systemKey, parent);
      }
    }

    if (spec.subcategories) {
      for (let idx = 0; idx < spec.subcategories.length; idx++) {
        const sub = spec.subcategories[idx];
        const existingSub =
          (sub.systemKey ? existingBySystemKey.get(sub.systemKey) : undefined) ??
          existingChildByKey.get(`${spec.type}::${parent.id}::${norm(sub.name)}`);

        if (!existingSub) {
          const child: Category = {
            id: crypto.randomUUID(),
            user_id: userId,
            parent_id: parent.id,
            name: sub.name,
            type: spec.type,
            sort_order: (idx + 1) * 10,
            is_archived: false,
            system_key: sub.systemKey ?? null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          };
          toSave.push(child);
          existingChildByKey.set(`${spec.type}::${parent.id}::${norm(sub.name)}`, child);
          if (sub.systemKey) {
            existingBySystemKey.set(sub.systemKey, child);
          }
        }
      }
    }
  }

  if (toSave.length === 0) {
    return [];
  }

  return saveLocalRecordsBatch('categories', toSave, database);
}

function findFinancingCategory(
  activeExpenses: Category[],
  key: SystemCategoryKey,
  parentId: string | null,
): Category | undefined {
  const bySystemKey = activeExpenses.find(
    (c) => c.system_key === key && (parentId === null ? c.parent_id === null : c.parent_id === parentId),
  );
  if (bySystemKey) return bySystemKey;

  // Fallback for legacy users or renamed categories matching any starter language.
  const allowedNames = KNOWN_FINANCING_NAMES[key];
  return activeExpenses.find(
    (c) =>
      (parentId === null ? c.parent_id === null : c.parent_id === parentId) &&
      allowedNames.includes(norm(c.name)),
  );
}

/**
 * Pure helper that resolves existing Financing Costs / Loan Interest / Debt Insurance
 * expense categories (preferring stable system_key so renamed categories stay linked)
 * or constructs them in the user's active locale when missing.
 */
export function resolveOrBuildFinancingCostCategories(
  userId: string,
  existingCategories: Category[],
  now = new Date().toISOString(),
  locale: SupportedLocale = getActiveLocale(),
): {
  parent: Category;
  interest: Category;
  insurance: Category;
  created: Category[];
} {
  const active = existingCategories.filter((c) => c.deleted_at === null && c.type === 'expense');
  const labels = FINANCING_LABELS[locale] ?? FINANCING_LABELS.en;
  const created: Category[] = [];

  let parent = findFinancingCategory(active, SYSTEM_CATEGORY_KEYS.FINANCING_COSTS, null);
  if (!parent) {
    const maxOrder = active
      .filter((c) => c.parent_id === null)
      .reduce((max, c) => Math.max(max, c.sort_order), 0);
    parent = {
      id: crypto.randomUUID(),
      user_id: userId,
      parent_id: null,
      name: labels.financing_costs,
      type: 'expense',
      sort_order: maxOrder + 10,
      is_archived: false,
      system_key: SYSTEM_CATEGORY_KEYS.FINANCING_COSTS,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    created.push(parent);
  } else if (parent.is_archived || parent.system_key !== SYSTEM_CATEGORY_KEYS.FINANCING_COSTS) {
    parent = {
      ...parent,
      is_archived: false,
      system_key: SYSTEM_CATEGORY_KEYS.FINANCING_COSTS,
      updated_at: now,
    };
    created.push(parent);
  }

  let interest = findFinancingCategory(active, SYSTEM_CATEGORY_KEYS.LOAN_INTEREST, parent.id);
  if (!interest) {
    interest = {
      id: crypto.randomUUID(),
      user_id: userId,
      parent_id: parent.id,
      name: labels.loan_interest,
      type: 'expense',
      sort_order: 10,
      is_archived: false,
      system_key: SYSTEM_CATEGORY_KEYS.LOAN_INTEREST,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    created.push(interest);
  } else if (interest.is_archived || interest.system_key !== SYSTEM_CATEGORY_KEYS.LOAN_INTEREST) {
    interest = {
      ...interest,
      is_archived: false,
      system_key: SYSTEM_CATEGORY_KEYS.LOAN_INTEREST,
      updated_at: now,
    };
    created.push(interest);
  }

  let insurance = findFinancingCategory(active, SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE, parent.id);
  if (!insurance) {
    insurance = {
      id: crypto.randomUUID(),
      user_id: userId,
      parent_id: parent.id,
      name: labels.debt_insurance,
      type: 'expense',
      sort_order: 20,
      is_archived: false,
      system_key: SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    created.push(insurance);
  } else if (insurance.is_archived || insurance.system_key !== SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE) {
    insurance = {
      ...insurance,
      is_archived: false,
      system_key: SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE,
      updated_at: now,
    };
    created.push(insurance);
  }

  return { parent, interest, insurance, created };
}

/**
 * Convenience lookup used by DebtsPage to check whether financing cost categories exist
 * (even when renamed by the user).
 */
export function hasFinancingCostCategories(existingCategories: Category[]): boolean {
  const active = existingCategories.filter((c) => c.deleted_at === null && c.type === 'expense');
  const parent = findFinancingCategory(active, SYSTEM_CATEGORY_KEYS.FINANCING_COSTS, null);
  if (!parent) return false;
  const interest = findFinancingCategory(active, SYSTEM_CATEGORY_KEYS.LOAN_INTEREST, parent.id);
  const insurance = findFinancingCategory(active, SYSTEM_CATEGORY_KEYS.DEBT_INSURANCE, parent.id);
  return Boolean(interest && insurance);
}

/**
 * Ensures localized Financing Costs -> Loan Interest & Debt Insurance expense categories exist.
 */
export async function ensureFinancingCostCategories(
  userId: string,
  existingCategories: Category[],
  database: FinanceDatabase = db,
  locale: SupportedLocale = getActiveLocale(),
): Promise<{
  parent: Category;
  interest: Category;
  insurance: Category;
  created: Category[];
}> {
  const result = resolveOrBuildFinancingCostCategories(
    userId,
    existingCategories,
    new Date().toISOString(),
    locale,
  );

  if (result.created.length > 0) {
    await saveLocalRecordsBatch('categories', result.created, database);
  }

  return result;
}
