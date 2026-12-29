import {
  INTL_LOCALE_MAP,
  type LanguagePreference,
  type SupportedLocale,
} from './types';

export const LANGUAGE_PREF_KEY = 'pf_language_pref';

type Listener = () => void;

const listeners = new Set<Listener>();

function isSupportedLocale(value: string): value is SupportedLocale {
  return value === 'en' || value === 'es-419' || value === 'it';
}

export function isLanguagePreference(value: string | null | undefined): value is LanguagePreference {
  if (!value) return false;
  return value === 'auto' || isSupportedLocale(value);
}

/**
 * Maps a raw BCP 47 browser/device locale string to a supported app locale.
 * - Any `es*` tag (es, es-BO, es-MX, es-AR, es-419, es-ES, etc.) maps to `es-419`.
 * - Any `it*` tag maps to `it`.
 * - Any `en*` tag maps to `en`.
 * Returns `null` when unsupported.
 */
export function resolveSupportedLocale(rawLocale: string | undefined | null): SupportedLocale | null {
  if (!rawLocale) return null;
  const primary = rawLocale.trim().toLowerCase().split(/[-_]/)[0];
  if (primary === 'es') return 'es-419';
  if (primary === 'it') return 'it';
  if (primary === 'en') return 'en';
  return null;
}

/**
 * Detects the best supported locale from the device/browser language settings,
 * falling back to English (`en`).
 */
export function detectDeviceLocale(): SupportedLocale {
  if (typeof navigator === 'undefined') return 'en';
  const candidates =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language];

  for (const candidate of candidates) {
    const match = resolveSupportedLocale(candidate);
    if (match) return match;
  }

  return 'en';
}

export function readStoredPreference(): LanguagePreference {
  if (typeof window === 'undefined' || !window.localStorage) {
    return 'auto';
  }
  try {
    const raw = window.localStorage.getItem(LANGUAGE_PREF_KEY);
    return isLanguagePreference(raw) ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

export function writeStoredPreference(pref: LanguagePreference): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(LANGUAGE_PREF_KEY, pref);
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export function resolveActiveLocale(pref: LanguagePreference): SupportedLocale {
  return pref === 'auto' ? detectDeviceLocale() : pref;
}

let currentPreference: LanguagePreference = readStoredPreference();
let currentLocale: SupportedLocale = resolveActiveLocale(currentPreference);

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeLocaleChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLanguagePreference(): LanguagePreference {
  return currentPreference;
}

export function getActiveLocale(): SupportedLocale {
  return currentLocale;
}

export function getIntlLocale(localeOverride?: SupportedLocale): string {
  return INTL_LOCALE_MAP[localeOverride ?? currentLocale];
}

export function setLanguagePreference(pref: LanguagePreference): void {
  writeStoredPreference(pref);
  const nextLocale = resolveActiveLocale(pref);
  const changed = pref !== currentPreference || nextLocale !== currentLocale;
  currentPreference = pref;
  currentLocale = nextLocale;
  if (changed) {
    emitChange();
  }
}

/**
 * Re-reads the device language when preference is set to `auto`.
 * Called on window `languagechange` events and in tests.
 */
export function refreshLocaleFromEnvironment(): void {
  const storedPref = readStoredPreference();
  const nextLocale = resolveActiveLocale(storedPref);
  const changed = storedPref !== currentPreference || nextLocale !== currentLocale;
  currentPreference = storedPref;
  currentLocale = nextLocale;
  if (changed) {
    emitChange();
  }
}

/**
 * Helper for tests to reset module state cleanly.
 */
export function resetI18nStateForTests(pref?: LanguagePreference): void {
  if (pref !== undefined) {
    writeStoredPreference(pref);
    currentPreference = pref;
  } else {
    currentPreference = readStoredPreference();
  }
  currentLocale = resolveActiveLocale(currentPreference);
  emitChange();
}
