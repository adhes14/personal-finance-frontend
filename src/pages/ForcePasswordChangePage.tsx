import { useMemo, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Check, Circle, LogOut, ShieldCheck } from 'lucide-react';
import { getErrorMessage } from '../api/errors';
import { useAuth } from '../auth/AuthContext';
import { LanguageSelector } from '../components/LanguageSelector';
import { evaluatePasswordPolicy, isStrongPassword } from '../domain/passwordPolicy';
import { useI18n } from '../i18n/I18nContext';

export function ForcePasswordChangePage() {
  const { user, loading, changePassword, logout } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const checks = useMemo(() => evaluatePasswordPolicy(newPassword), [newPassword]);
  const policyOk = isStrongPassword(newPassword);
  const matchesConfirm = confirmPassword.length > 0 && newPassword === confirmPassword;
  const differsFromCurrent = newPassword.length > 0 && newPassword !== currentPassword;

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-emerald-400 border-t-transparent" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!user.must_change_password) {
    return <Navigate to="/" replace />;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!policyOk) {
      setError(t('passwordChange.policyError'));
      return;
    }
    if (newPassword === currentPassword) {
      setError(t('passwordChange.sameAsCurrent'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('passwordChange.mismatch'));
      return;
    }

    setSubmitting(true);
    try {
      await changePassword(currentPassword, newPassword);
      navigate('/', { replace: true });
    } catch (err) {
      setError(getErrorMessage(err, t('passwordChange.failed')));
    } finally {
      setSubmitting(false);
    }
  }

  const ruleRows: Array<{ ok: boolean; label: string }> = [
    { ok: checks.minLength, label: t('passwordChange.ruleMinLength') },
    { ok: checks.hasUpper, label: t('passwordChange.ruleUpper') },
    { ok: checks.hasLower, label: t('passwordChange.ruleLower') },
    { ok: checks.hasDigit, label: t('passwordChange.ruleDigit') },
    { ok: checks.hasSpecial, label: t('passwordChange.ruleSpecial') },
  ];

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12">
      <div className="absolute top-4 right-4 flex items-center gap-2">
        <LanguageSelector />
        <button
          type="button"
          onClick={() => void logout()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          {t('nav.logout')}
        </button>
      </div>

      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/70 p-8 shadow-xl">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-slate-100">{t('passwordChange.title')}</h1>
            <p className="text-xs text-slate-400">{t('passwordChange.subtitle', { email: user.email })}</p>
          </div>
        </div>

        <div className="mb-5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-200">
          {t('passwordChange.banner')}
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="currentPassword" className="mb-1 block text-xs font-medium text-slate-300">
              {t('passwordChange.currentPassword')}
            </label>
            <input
              id="currentPassword"
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
              placeholder="••••••••"
            />
          </div>

          <div>
            <label htmlFor="newPassword" className="mb-1 block text-xs font-medium text-slate-300">
              {t('passwordChange.newPassword')}
            </label>
            <input
              id="newPassword"
              type="password"
              required
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
              placeholder="••••••••"
            />
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-slate-400">
              {t('passwordChange.requirementsTitle')}
            </p>
            <ul className="space-y-1.5 text-xs">
              {ruleRows.map((rule) => (
                <li
                  key={rule.label}
                  className={`flex items-center gap-2 ${rule.ok ? 'text-emerald-300' : 'text-slate-400'}`}
                >
                  {rule.ok ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <Circle className="h-3.5 w-3.5 shrink-0 text-slate-600" />
                  )}
                  <span>{rule.label}</span>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <label htmlFor="confirmPassword" className="mb-1 block text-xs font-medium text-slate-300">
              {t('passwordChange.confirmPassword')}
            </label>
            <input
              id="confirmPassword"
              type="password"
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
              placeholder="••••••••"
            />
            {confirmPassword.length > 0 && !matchesConfirm && (
              <p className="mt-1 text-xs text-rose-300">{t('passwordChange.mismatch')}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting || !policyOk || !matchesConfirm || !differsFromCurrent || !currentPassword}
            className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? t('auth.updating') : t('passwordChange.submit')}
          </button>
        </form>
      </div>
    </div>
  );
}
