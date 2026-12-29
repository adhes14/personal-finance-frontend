export type SupportedLocale = 'en' | 'es-419' | 'it';

export type LanguagePreference = 'auto' | SupportedLocale;

export type TranslationParams = Record<string, string | number>;

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = ['en', 'es-419', 'it'] as const;

export const INTL_LOCALE_MAP: Record<SupportedLocale, string> = {
  en: 'en-US',
  'es-419': 'es-419',
  it: 'it-IT',
};

export const NATIVE_LOCALE_NAMES: Record<SupportedLocale, string> = {
  en: 'English',
  'es-419': 'Español (Latinoamérica)',
  it: 'Italiano',
};

export const SHORT_LOCALE_CODES: Record<SupportedLocale, string> = {
  en: 'EN',
  'es-419': 'ES',
  it: 'IT',
};
