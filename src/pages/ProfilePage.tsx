import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Coins,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
  Sparkles,
  UserCircle,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { getErrorMessage } from '../api/errors';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { LanguageSelector } from '../components/LanguageSelector';
import { evaluatePasswordPolicy, isStrongPassword } from '../domain/passwordPolicy';
import { useI18n } from '../i18n/I18nContext';
import { useSync } from '../sync/SyncContext';

export function ProfilePage() {
  const { user, aiConfigured, aiStatus, changePassword } = useAuth();
  const { isOnline } = useSync();
  const { t } = useI18n();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!user) return null;

  const checks = evaluatePasswordPolicy(newPassword);
  const strongEnough = isStrongPassword(newPassword);
  const passwordsMatch = confirmPassword.length > 0 && newPassword === confirmPassword;
  const sameAsCurrent = currentPassword.length > 0 && newPassword === currentPassword;

  const aiReady = Boolean(user.ai_enabled) && aiConfigured && aiStatus?.reason !== 'daily_limit_reached';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!currentPassword) {
      setError(t('profile.errCurrentRequired'));
      return;
    }
    if (!strongEnough) {
      setError(t('profile.errPolicy'));
      return;
    }
    if (sameAsCurrent) {
      setError(t('profile.errSamePassword'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('profile.errMismatch'));
      return;
    }

    setSubmitting(true);
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccess(t('profile.noticePasswordUpdated'));
    } catch (err) {
      setError(getErrorMessage(err, t('profile.errUpdateFailed')));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AppLayout>
      <div className="space-y-6">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">{t('profile.title')}</h2>
          <p className="mt-1 text-sm text-slate-400">{t('profile.subtitle')}</p>
        </div>

        <div className="grid gap-6 lg:grid-cols-5">
          {/* Account Info Card */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-2">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                <UserCircle className="h-6 w-6" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-slate-100">
                  {user.full_name || user.email}
                </h3>
                <p className="truncate text-xs text-slate-400">{user.email}</p>
              </div>
            </div>

            <dl className="mt-5 space-y-3 border-t border-slate-800 pt-4 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-400">{t('profile.roleLabel')}</dt>
                <dd className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 font-medium text-slate-200 capitalize">
                  <ShieldCheck className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                  {user.role === 'admin' ? t('profile.roleAdmin') : t('profile.roleUser')}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-400">{t('profile.baseCurrencyLabel')}</dt>
                <dd className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-mono font-semibold text-slate-100">
                    <Coins className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                    {user.base_currency}
                  </span>
                  <Link
                    to="/currencies"
                    className="text-[11px] font-medium text-emerald-400 underline-offset-2 hover:underline"
                  >
                    {t('profile.manageCurrency')}
                  </Link>
                </dd>
              </div>

              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-400">{t('profile.aiLabel')}</dt>
                <dd>
                  {user.ai_enabled ? (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        aiReady
                          ? 'border border-violet-500/30 bg-violet-500/10 text-violet-200'
                          : 'border border-amber-500/30 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      <Sparkles className="h-3 w-3" aria-hidden="true" />
                      {aiReady ? t('profile.aiEnabledReady') : t('profile.aiEnabledUnavailable')}
                    </span>
                  ) : (
                    <span className="rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 text-[11px] text-slate-400">
                      {t('profile.aiDisabled')}
                    </span>
                  )}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-400">{t('profile.languageLabel')}</dt>
                <dd>
                  <LanguageSelector />
                </dd>
              </div>
            </dl>
          </section>

          {/* Change Password Card */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-3">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-slate-100">{t('profile.passwordTitle')}</h3>
            </div>
            <p className="mt-1 text-xs text-slate-400">{t('profile.passwordSubtitle')}</p>

            {!isOnline && (
              <div className="mt-4 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('profile.offlineWarning')}</span>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {error}
              </div>
            )}

            {success && (
              <div
                role="status"
                className="mt-4 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
              >
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>{success}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              <div>
                <label htmlFor="profile-current-password" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('profile.currentPassword')}
                </label>
                <div className="relative">
                  <input
                    id="profile-current-password"
                    type={showCurrent ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    disabled={!isOnline || submitting}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 pr-10 text-sm text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrent((v) => !v)}
                    aria-label={showCurrent ? t('profile.hidePassword') : t('profile.showPassword')}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-200"
                  >
                    {showCurrent ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="profile-new-password" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('profile.newPassword')}
                  </label>
                  <div className="relative">
                    <input
                      id="profile-new-password"
                      type={showNew ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      disabled={!isOnline || submitting}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 pr-10 text-sm text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNew((v) => !v)}
                      aria-label={showNew ? t('profile.hidePassword') : t('profile.showPassword')}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-200"
                    >
                      {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="profile-confirm-password" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('profile.confirmPassword')}
                  </label>
                  <div className="relative">
                    <input
                      id="profile-confirm-password"
                      type={showConfirm ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      disabled={!isOnline || submitting}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 pr-10 text-sm text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirm((v) => !v)}
                      aria-label={showConfirm ? t('profile.hidePassword') : t('profile.showPassword')}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-200"
                    >
                      {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <ul className="grid grid-cols-1 gap-1.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-[11px] sm:grid-cols-2">
                {[
                  { ok: checks.minLength, label: t('passwordPolicy.minLength') },
                  { ok: checks.hasUpper, label: t('passwordPolicy.upper') },
                  { ok: checks.hasLower, label: t('passwordPolicy.lower') },
                  { ok: checks.hasDigit, label: t('passwordPolicy.digit') },
                  { ok: checks.hasSpecial, label: t('passwordPolicy.special') },
                  { ok: passwordsMatch, label: t('profile.ruleMatch') },
                ].map((item) => (
                  <li
                    key={item.label}
                    className={`flex items-center gap-1.5 ${item.ok ? 'text-emerald-300' : 'text-slate-400'}`}
                  >
                    {item.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
                    )}
                    <span>{item.label}</span>
                  </li>
                ))}
              </ul>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={!isOnline || submitting || !strongEnough || !passwordsMatch || sameAsCurrent || !currentPassword}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  {submitting ? t('common.saving') : t('profile.updatePasswordButton')}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </AppLayout>
  );
}
