import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { CheckCircle2, TrendingUp } from 'lucide-react';
import { apiClient, getErrorMessage } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { LanguageSelector } from '../components/LanguageSelector';
import { FIAT_CURRENCIES, getCurrencyLabel } from '../domain/currencies';
import {
  NATIVE_LOCALE_NAMES,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from '../i18n';
import { useI18n } from '../i18n/I18nContext';

export function RequestAccessPage() {
  const { user } = useAuth();
  const { t, locale, setPreference } = useI18n();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [baseCurrency, setBaseCurrency] = useState('USD');
  const [selectedLocale, setSelectedLocale] = useState<SupportedLocale>(locale);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  if (user) {
    return <Navigate to={user.must_change_password ? '/change-password' : '/'} replace />;
  }

  function handleLocaleChange(next: SupportedLocale) {
    setSelectedLocale(next);
    setPreference(next);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await apiClient.requestAccess(
        email.trim(),
        fullName.trim(),
        baseCurrency,
        note.trim(),
        selectedLocale,
      );
      setSubmitted(true);
    } catch (err) {
      setError(getErrorMessage(err, t('access.submitFailed')));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12">
      <div className="absolute top-4 right-4">
        <LanguageSelector />
      </div>
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/70 p-8 shadow-xl">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <TrendingUp className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-slate-100">{t('access.title')}</h1>
            <p className="text-xs text-slate-400">{t('access.subtitle')}</p>
          </div>
        </div>

        {submitted ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                <div className="space-y-1">
                  <p className="font-semibold text-emerald-100">{t('access.submittedTitle')}</p>
                  <p className="text-xs leading-relaxed text-emerald-200/90">
                    {t('access.submittedBody')}
                  </p>
                </div>
              </div>
            </div>
            <Link
              to="/login"
              className="block w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-center text-sm font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              {t('auth.returnToSignIn')}
            </Link>
          </div>
        ) : (
          <>
            {error && (
              <div className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="fullName" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('access.fullName')}
                </label>
                <input
                  id="fullName"
                  type="text"
                  required
                  minLength={2}
                  maxLength={120}
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  placeholder={t('access.fullNamePlaceholder')}
                />
              </div>

              <div>
                <label htmlFor="email" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('auth.email')}
                </label>
                <input
                  id="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  placeholder={t('auth.emailPlaceholder')}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="baseCurrency" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('auth.baseCurrency')}
                  </label>
                  <select
                    id="baseCurrency"
                    value={baseCurrency}
                    onChange={(e) => setBaseCurrency(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  >
                    {FIAT_CURRENCIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} — {getCurrencyLabel(c.code, locale)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="preferredLocale" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('access.languageLabel')}
                  </label>
                  <select
                    id="preferredLocale"
                    value={selectedLocale}
                    onChange={(e) => handleLocaleChange(e.target.value as SupportedLocale)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  >
                    {SUPPORTED_LOCALES.map((loc) => (
                      <option key={loc} value={loc}>
                        {NATIVE_LOCALE_NAMES[loc]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <p className="-mt-2 text-[11px] text-slate-500">{t('access.languageHint')}</p>

              <div>
                <label htmlFor="note" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('access.noteLabel')}
                </label>
                <textarea
                  id="note"
                  rows={3}
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  placeholder={t('access.notePlaceholder')}
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting ? t('access.submitting') : t('access.submit')}
              </button>
            </form>

            <p className="mt-6 text-center text-xs text-slate-400">
              {t('auth.alreadyHaveAccount')}{' '}
              <Link to="/login" className="font-medium text-emerald-400 hover:text-emerald-300">
                {t('auth.signIn')}
              </Link>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
