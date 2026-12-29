import { t, type SupportedLocale, type TranslationKey } from '../i18n';
import type { AccountType, CategoryType } from '../types/domain';

export interface CurrencyPreset {
  code: string;
  label: string;
  kind: 'fiat' | 'asset';
  defaultPrecision: number;
}

export const FIAT_CURRENCIES: CurrencyPreset[] = [
  { code: 'USD', label: 'US Dollar', kind: 'fiat', defaultPrecision: 2 },
  { code: 'BOB', label: 'Boliviano', kind: 'fiat', defaultPrecision: 2 },
  { code: 'EUR', label: 'Euro', kind: 'fiat', defaultPrecision: 2 },
  { code: 'ARS', label: 'Argentine Peso', kind: 'fiat', defaultPrecision: 2 },
  { code: 'CLP', label: 'Chilean Peso', kind: 'fiat', defaultPrecision: 2 },
  { code: 'COP', label: 'Colombian Peso', kind: 'fiat', defaultPrecision: 2 },
  { code: 'MXN', label: 'Mexican Peso', kind: 'fiat', defaultPrecision: 2 },
  { code: 'PEN', label: 'Peruvian Sol', kind: 'fiat', defaultPrecision: 2 },
  { code: 'BRL', label: 'Brazilian Real', kind: 'fiat', defaultPrecision: 2 },
  { code: 'GBP', label: 'British Pound', kind: 'fiat', defaultPrecision: 2 },
];

export const ASSET_CURRENCIES: CurrencyPreset[] = [
  { code: 'BTC', label: 'Bitcoin', kind: 'asset', defaultPrecision: 8 },
  { code: 'ETH', label: 'Ethereum', kind: 'asset', defaultPrecision: 8 },
  { code: 'USDC', label: 'USD Coin', kind: 'asset', defaultPrecision: 6 },
  { code: 'USDT', label: 'Tether', kind: 'asset', defaultPrecision: 6 },
  { code: 'SOL', label: 'Solana', kind: 'asset', defaultPrecision: 8 },
];

export const ALL_CURRENCY_PRESETS: CurrencyPreset[] = [...FIAT_CURRENCIES, ...ASSET_CURRENCIES];

export function getDefaultPrecisionForUnit(unit: string): number {
  const normalized = unit.trim().toUpperCase();
  const preset = ALL_CURRENCY_PRESETS.find((c) => c.code === normalized);
  return preset ? preset.defaultPrecision : 2;
}

export interface TypeMeta<T extends string> {
  value: T;
  label: string;
  description: string;
  badgeClass: string;
}

export const ACCOUNT_TYPE_META: Record<AccountType, TypeMeta<AccountType>> = {
  cash: {
    value: 'cash',
    label: 'Cash',
    description: 'Physical bills and wallet money',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  },
  bank: {
    value: 'bank',
    label: 'Bank',
    description: 'Checking or debit accounts',
    badgeClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  },
  savings: {
    value: 'savings',
    label: 'Savings',
    description: 'Dedicated savings or emergency reserves',
    badgeClass: 'border-teal-500/30 bg-teal-500/10 text-teal-300',
  },
  investment: {
    value: 'investment',
    label: 'Investment',
    description: 'Stocks, ETFs, crypto, or brokerage accounts',
    badgeClass: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
  },
  debt: {
    value: 'debt',
    label: 'Debt / Credit',
    description: 'Credit cards, loans, or liabilities',
    badgeClass: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  },
};

export const ACCOUNT_TYPES_ORDERED: AccountType[] = ['cash', 'bank', 'savings', 'investment', 'debt'];

export const CATEGORY_TYPE_META: Record<CategoryType, TypeMeta<CategoryType>> = {
  expense: {
    value: 'expense',
    label: 'Expense',
    description: 'Day-to-day spending and fixed bills',
    badgeClass: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  },
  income: {
    value: 'income',
    label: 'Income',
    description: 'Salary, freelance, and passive earnings',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  },
  savings: {
    value: 'savings',
    label: 'Savings',
    description: 'Transfers toward savings goals',
    badgeClass: 'border-teal-500/30 bg-teal-500/10 text-teal-300',
  },
  investment: {
    value: 'investment',
    label: 'Investment',
    description: 'Capital allocated to investment assets',
    badgeClass: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
  },
  debt: {
    value: 'debt',
    label: 'Debt',
    description: 'Principal payments toward debts and loans',
    badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  },
};

export const CATEGORY_TYPES_ORDERED: CategoryType[] = ['expense', 'income', 'savings', 'investment', 'debt'];

export function getCurrencyLabel(code: string, localeOverride?: SupportedLocale): string {
  const normalized = code.trim().toUpperCase();
  const key = `currency.${normalized}` as TranslationKey;
  const preset = ALL_CURRENCY_PRESETS.find((c) => c.code === normalized);
  return preset ? t(key, undefined, localeOverride) : normalized;
}

export function getAccountTypeLabel(type: AccountType, localeOverride?: SupportedLocale): string {
  return t(`accountType.${type}.label` as TranslationKey, undefined, localeOverride);
}

export function getAccountTypeDescription(type: AccountType, localeOverride?: SupportedLocale): string {
  return t(`accountType.${type}.description` as TranslationKey, undefined, localeOverride);
}

export function getCategoryTypeLabel(type: CategoryType, localeOverride?: SupportedLocale): string {
  return t(`categoryType.${type}.label` as TranslationKey, undefined, localeOverride);
}

export function getCategoryTypeDescription(type: CategoryType, localeOverride?: SupportedLocale): string {
  return t(`categoryType.${type}.description` as TranslationKey, undefined, localeOverride);
}
