// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageSelector } from '../components/LanguageSelector';
import {
  DICTIONARIES,
  LANGUAGE_PREF_KEY,
  detectDeviceLocale,
  getActiveLocale,
  getIntlLocale,
  getLanguagePreference,
  refreshLocaleFromEnvironment,
  resetI18nStateForTests,
  resolveSupportedLocale,
  setLanguagePreference,
  t,
  type TranslationKey,
} from './index';
import { I18nProvider, useI18n } from './I18nContext';

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{\{(\w+)\}\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

function setNavigatorLanguages(languages: string[], language = languages[0] ?? 'en-US') {
  Object.defineProperty(window.navigator, 'languages', {
    configurable: true,
    value: languages,
  });
  Object.defineProperty(window.navigator, 'language', {
    configurable: true,
    value: language,
  });
}

function Probe() {
  const { locale, preference, t: translate } = useI18n();
  return (
    <div>
      <LanguageSelector />
      <span data-testid="active-locale">{locale}</span>
      <span data-testid="active-pref">{preference}</span>
      <span data-testid="greeting">{translate('nav.dashboard')}</span>
    </div>
  );
}

describe('i18n locale resolution & persistence', () => {
  const originalLanguages = Object.getOwnPropertyDescriptor(window.navigator, 'languages');
  const originalLanguage = Object.getOwnPropertyDescriptor(window.navigator, 'language');

  beforeEach(() => {
    window.localStorage.clear();
    setNavigatorLanguages(['en-US'], 'en-US');
    resetI18nStateForTests('auto');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    if (originalLanguages) {
      Object.defineProperty(window.navigator, 'languages', originalLanguages);
    }
    if (originalLanguage) {
      Object.defineProperty(window.navigator, 'language', originalLanguage);
    }
    window.localStorage.clear();
    resetI18nStateForTests('auto');
  });

  it('maps raw BCP 47 device locales to supported locales', () => {
    expect(resolveSupportedLocale('es-BO')).toBe('es-419');
    expect(resolveSupportedLocale('es-MX')).toBe('es-419');
    expect(resolveSupportedLocale('es-AR')).toBe('es-419');
    expect(resolveSupportedLocale('es_419')).toBe('es-419');
    expect(resolveSupportedLocale('es')).toBe('es-419');
    expect(resolveSupportedLocale('it-IT')).toBe('it');
    expect(resolveSupportedLocale('it-CH')).toBe('it');
    expect(resolveSupportedLocale('en-US')).toBe('en');
    expect(resolveSupportedLocale('en-GB')).toBe('en');
    expect(resolveSupportedLocale('fr-FR')).toBeNull();
    expect(resolveSupportedLocale('')).toBeNull();
    expect(resolveSupportedLocale(undefined)).toBeNull();
  });

  it('detects device locale with fallback to English', () => {
    setNavigatorLanguages(['fr-FR', 'es-BO'], 'fr-FR');
    expect(detectDeviceLocale()).toBe('es-419');

    setNavigatorLanguages(['de-DE', 'it-IT'], 'de-DE');
    expect(detectDeviceLocale()).toBe('it');

    setNavigatorLanguages(['ja-JP', 'fr-FR'], 'ja-JP');
    expect(detectDeviceLocale()).toBe('en');
  });

  it('persists manual preference in localStorage and supports restoring auto', () => {
    setNavigatorLanguages(['es-BO'], 'es-BO');
    resetI18nStateForTests('auto');
    expect(getActiveLocale()).toBe('es-419');
    expect(getIntlLocale()).toBe('es-419');

    setLanguagePreference('it');
    expect(window.localStorage.getItem(LANGUAGE_PREF_KEY)).toBe('it');
    expect(getLanguagePreference()).toBe('it');
    expect(getActiveLocale()).toBe('it');
    expect(getIntlLocale()).toBe('it-IT');

    setLanguagePreference('auto');
    expect(window.localStorage.getItem(LANGUAGE_PREF_KEY)).toBe('auto');
    expect(getActiveLocale()).toBe('es-419');

    setNavigatorLanguages(['en-US'], 'en-US');
    refreshLocaleFromEnvironment();
    expect(getActiveLocale()).toBe('en');
    expect(getIntlLocale()).toBe('en-US');
  });

  it('interpolates {{vars}} and supports explicit locale overrides', () => {
    expect(t('planning.copyFrom', { year: 2025 }, 'en')).toBe('Copy from 2025');
    expect(t('planning.copyFrom', { year: 2025 }, 'es-419')).toContain('2025');
    expect(t('planning.copyFrom', { year: 2025 }, 'it')).toContain('2025');
    expect(t('planning.copyFrom', {}, 'en')).toBe('Copy from {{year}}');
  });
});

describe('i18n dictionary parity', () => {
  it('keeps identical non-empty keys and placeholder tokens across en, es-419, and it', () => {
    const enKeys = Object.keys(DICTIONARIES.en).sort() as TranslationKey[];
    const esKeys = Object.keys(DICTIONARIES['es-419']).sort() as TranslationKey[];
    const itKeys = Object.keys(DICTIONARIES.it).sort() as TranslationKey[];

    expect(esKeys).toEqual(enKeys);
    expect(itKeys).toEqual(enKeys);

    for (const key of enKeys) {
      const enVal = DICTIONARIES.en[key];
      const esVal = DICTIONARIES['es-419'][key];
      const itVal = DICTIONARIES.it[key];

      expect(enVal.trim().length, `Empty en value for ${key}`).toBeGreaterThan(0);
      expect(esVal.trim().length, `Empty es-419 value for ${key}`).toBeGreaterThan(0);
      expect(itVal.trim().length, `Empty it value for ${key}`).toBeGreaterThan(0);

      const enTokens = extractPlaceholders(enVal);
      expect(extractPlaceholders(esVal), `Placeholder mismatch in es-419 for ${key}`).toEqual(
        enTokens,
      );
      expect(extractPlaceholders(itVal), `Placeholder mismatch in it for ${key}`).toEqual(enTokens);
    }
  });
});

describe('LanguageSelector & I18nProvider integration', () => {
  const originalLanguages = Object.getOwnPropertyDescriptor(window.navigator, 'languages');
  const originalLanguage = Object.getOwnPropertyDescriptor(window.navigator, 'language');

  beforeEach(() => {
    window.localStorage.clear();
    setNavigatorLanguages(['es-BO'], 'es-BO');
    resetI18nStateForTests('auto');
  });

  afterEach(() => {
    cleanup();
    if (originalLanguages) {
      Object.defineProperty(window.navigator, 'languages', originalLanguages);
    }
    if (originalLanguage) {
      Object.defineProperty(window.navigator, 'language', originalLanguage);
    }
    window.localStorage.clear();
    resetI18nStateForTests('auto');
  });

  it('defaults to device language, updates live, syncs html lang/title, and persists choice', () => {
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );

    expect(screen.getByTestId('active-locale').textContent).toBe('es-419');
    expect(screen.getByTestId('active-pref').textContent).toBe('auto');
    expect(document.documentElement.lang).toBe('es-419');
    expect(document.title).toBe(DICTIONARIES['es-419']['app.title']);

    const select = screen.getByRole('combobox', {
      name: DICTIONARIES['es-419']['language.selectAria'],
    }) as HTMLSelectElement;
    expect(select.value).toBe('auto');

    fireEvent.change(select, { target: { value: 'it' } });
    expect(screen.getByTestId('active-locale').textContent).toBe('it');
    expect(screen.getByTestId('active-pref').textContent).toBe('it');
    expect(screen.getByTestId('greeting').textContent).toBe(DICTIONARIES.it['nav.dashboard']);
    expect(document.documentElement.lang).toBe('it');
    expect(document.title).toBe(DICTIONARIES.it['app.title']);
    expect(window.localStorage.getItem(LANGUAGE_PREF_KEY)).toBe('it');

    fireEvent.change(select, { target: { value: 'en' } });
    expect(screen.getByTestId('active-locale').textContent).toBe('en');
    expect(screen.getByTestId('greeting').textContent).toBe(DICTIONARIES.en['nav.dashboard']);
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe(DICTIONARIES.en['app.title']);
    expect(window.localStorage.getItem(LANGUAGE_PREF_KEY)).toBe('en');

    fireEvent.change(select, { target: { value: 'auto' } });
    expect(screen.getByTestId('active-locale').textContent).toBe('es-419');
    expect(window.localStorage.getItem(LANGUAGE_PREF_KEY)).toBe('auto');
  });

  it('reacts to browser languagechange events when set to auto', () => {
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );

    expect(screen.getByTestId('active-locale').textContent).toBe('es-419');

    setNavigatorLanguages(['it-IT'], 'it-IT');
    act(() => {
      fireEvent(window, new Event('languagechange'));
    });

    expect(screen.getByTestId('active-locale').textContent).toBe('it');
    expect(document.documentElement.lang).toBe('it');

    // Manual override ignores subsequent languagechange events
    act(() => {
      setLanguagePreference('en');
    });
    setNavigatorLanguages(['es-MX'], 'es-MX');
    act(() => {
      fireEvent(window, new Event('languagechange'));
    });
    expect(screen.getByTestId('active-locale').textContent).toBe('en');
  });
});
