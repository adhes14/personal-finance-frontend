import {
  detectDeviceLocale,
  getActiveLocale,
  getIntlLocale,
  getLanguagePreference,
  LANGUAGE_PREF_KEY,
  refreshLocaleFromEnvironment,
  resetI18nStateForTests,
  resolveSupportedLocale,
  setLanguagePreference,
  subscribeLocaleChange,
} from './locale';
import { en, type TranslationKey } from './locales/en';
import { es419 } from './locales/es-419';
import { it } from './locales/it';
import {
  INTL_LOCALE_MAP,
  NATIVE_LOCALE_NAMES,
  SHORT_LOCALE_CODES,
  SUPPORTED_LOCALES,
  type LanguagePreference,
  type SupportedLocale,
  type TranslationParams,
} from './types';

export const DICTIONARIES: Record<SupportedLocale, Record<TranslationKey, string>> = {
  en,
  'es-419': es419,
  it,
};

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (match, token: string) => {
    if (Object.hasOwn(params, token)) {
      return String(params[token]);
    }
    return match;
  });
}

/**
 * Translates a key into the active (or overridden) locale with optional `{{var}}` interpolation.
 * Falls back to English if a key is somehow missing.
 */
export function t(
  key: TranslationKey,
  params?: TranslationParams,
  localeOverride?: SupportedLocale,
): string {
  const locale = localeOverride ?? getActiveLocale();
  const dict = DICTIONARIES[locale] ?? DICTIONARIES.en;
  const template = dict[key] ?? DICTIONARIES.en[key] ?? key;
  return interpolate(template, params);
}

export {
  detectDeviceLocale,
  getActiveLocale,
  getIntlLocale,
  getLanguagePreference,
  INTL_LOCALE_MAP,
  LANGUAGE_PREF_KEY,
  NATIVE_LOCALE_NAMES,
  refreshLocaleFromEnvironment,
  resetI18nStateForTests,
  resolveSupportedLocale,
  setLanguagePreference,
  SHORT_LOCALE_CODES,
  subscribeLocaleChange,
  SUPPORTED_LOCALES,
};
export type { LanguagePreference, SupportedLocale, TranslationKey, TranslationParams };
