import { Globe } from 'lucide-react';
import {
  NATIVE_LOCALE_NAMES,
  SHORT_LOCALE_CODES,
  SUPPORTED_LOCALES,
  type LanguagePreference,
} from '../i18n';
import { useI18n } from '../i18n/I18nContext';

interface LanguageSelectorProps {
  compact?: boolean;
  className?: string;
}

export function LanguageSelector({ compact = false, className = '' }: LanguageSelectorProps) {
  const { preference, detectedLocale, setPreference, t } = useI18n();

  const detectedCode = SHORT_LOCALE_CODES[detectedLocale];
  const detectedName = NATIVE_LOCALE_NAMES[detectedLocale];

  return (
    <div
      className={`inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 text-xs text-slate-300 transition focus-within:border-emerald-500 ${
        compact ? 'min-h-9 px-2 py-1 sm:min-h-0 sm:px-2 sm:py-1' : 'px-2.5 py-1.5'
      } ${className}`}
      title={
        preference === 'auto'
          ? t('language.autoTitle', { language: detectedName })
          : t('language.label')
      }
    >
      <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
      <select
        aria-label={t('language.selectAria')}
        value={preference}
        onChange={(e) => setPreference(e.target.value as LanguagePreference)}
        className={`cursor-pointer bg-transparent text-xs font-medium text-slate-200 outline-none ${
          compact ? 'max-w-[78px] sm:max-w-[140px]' : ''
        }`}
      >
        <option value="auto" className="bg-slate-900 text-slate-100">
          {t('language.auto', { code: detectedCode })}
        </option>
        {SUPPORTED_LOCALES.map((loc) => (
          <option key={loc} value={loc} className="bg-slate-900 text-slate-100">
            {compact ? `${SHORT_LOCALE_CODES[loc]} · ${NATIVE_LOCALE_NAMES[loc]}` : NATIVE_LOCALE_NAMES[loc]}
          </option>
        ))}
      </select>
    </div>
  );
}
