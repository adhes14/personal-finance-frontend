import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  detectDeviceLocale,
  getActiveLocale,
  getIntlLocale,
  getLanguagePreference,
  refreshLocaleFromEnvironment,
  setLanguagePreference,
  subscribeLocaleChange,
  t as translate,
  type LanguagePreference,
  type SupportedLocale,
  type TranslationKey,
  type TranslationParams,
} from './index';

interface I18nContextValue {
  locale: SupportedLocale;
  intlLocale: string;
  preference: LanguagePreference;
  detectedLocale: SupportedLocale;
  setPreference: (pref: LanguagePreference) => void;
  t: (key: TranslationKey, params?: TranslationParams) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const preference = useSyncExternalStore(
    subscribeLocaleChange,
    getLanguagePreference,
    (): LanguagePreference => 'auto',
  );
  const locale = useSyncExternalStore(
    subscribeLocaleChange,
    getActiveLocale,
    (): SupportedLocale => 'en',
  );

  useEffect(() => {
    function handleLanguageChange() {
      if (getLanguagePreference() === 'auto') {
        refreshLocaleFromEnvironment();
      }
    }
    window.addEventListener('languagechange', handleLanguageChange);
    return () => {
      window.removeEventListener('languagechange', handleLanguageChange);
    };
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
      document.title = translate('app.title', undefined, locale);
    }
  }, [locale]);

  const setPreference = useCallback((pref: LanguagePreference) => {
    setLanguagePreference(pref);
  }, []);

  const t = useCallback(
    (key: TranslationKey, params?: TranslationParams) => translate(key, params, locale),
    [locale],
  );

  const detectedLocale = useMemo(() => detectDeviceLocale(), [locale, preference]);
  const intlLocale = getIntlLocale(locale);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      intlLocale,
      preference,
      detectedLocale,
      setPreference,
      t,
    }),
    [locale, intlLocale, preference, detectedLocale, setPreference, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}
