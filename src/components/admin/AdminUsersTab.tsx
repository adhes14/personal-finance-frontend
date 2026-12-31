import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldOff,
  Sparkles,
  UserCheck,
  UserX,
} from 'lucide-react';
import { apiClient, getErrorMessage } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { FIAT_CURRENCIES, getCurrencyLabel } from '../../domain/currencies';
import { generateTemporaryPassword, isStrongPassword } from '../../domain/passwordPolicy';
import {
  NATIVE_LOCALE_NAMES,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from '../../i18n';
import { useI18n } from '../../i18n/I18nContext';
import type { TemporaryPasswordResult } from '../../types/admin';
import type { UserProfile, UserRole } from '../../types/domain';
import { useConfirm } from '../ConfirmDialogContext';

interface AdminUsersTabProps {
  onProvisioned: (result: TemporaryPasswordResult, isReset: boolean) => void;
  onChanged: () => void;
}

function formatDate(value: string | null | undefined, locale: string, fallback: string): string {
  if (!value) return fallback;
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  } catch {
    return value;
  }
}

export function AdminUsersTab({ onProvisioned, onChanged }: AdminUsersTabProps) {
  const { user: currentUser, refreshUser } = useAuth();
  const { t, locale } = useI18n();
  const confirm = useConfirm();

  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');

  // Create user modal
  const [showCreate, setShowCreate] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newFullName, setNewFullName] = useState('');
  const [newCurrency, setNewCurrency] = useState('USD');
  const [newLocale, setNewLocale] = useState<SupportedLocale>(locale);
  const [newRole, setNewRole] = useState<UserRole>('user');
  const [newTempPassword, setNewTempPassword] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<UserProfile | null>(null);
  const [resetTempPassword, setResetTempPassword] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await apiClient.listAdminUsers({
        q: searchQuery,
        status: statusFilter,
        role: roleFilter,
      });
      setUsers(list);
    } catch (err) {
      setError(getErrorMessage(err, t('admin.users.loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [roleFilter, searchQuery, statusFilter, t]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [load]);

  function openCreateModal() {
    setNewEmail('');
    setNewFullName('');
    setNewCurrency('USD');
    setNewLocale(locale);
    setNewRole('user');
    setNewTempPassword(generateTemporaryPassword());
    setModalError(null);
    setShowCreate(true);
  }

  function openResetModal(target: UserProfile) {
    setResetTarget(target);
    setResetTempPassword(generateTemporaryPassword());
    setModalError(null);
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    if (newTempPassword.trim() && !isStrongPassword(newTempPassword.trim())) {
      setModalError(t('passwordChange.policyError'));
      return;
    }

    setSubmitting(true);
    setModalError(null);
    try {
      const result = await apiClient.createAdminUser({
        email: newEmail.trim(),
        full_name: newFullName.trim(),
        base_currency: newCurrency,
        locale: newLocale,
        role: newRole,
        temporary_password: newTempPassword.trim() || undefined,
      });
      setShowCreate(false);
      onProvisioned(result, false);
      onChanged();
      await load();
    } catch (err) {
      setModalError(getErrorMessage(err, t('admin.users.createFailed')));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    if (resetTempPassword.trim() && !isStrongPassword(resetTempPassword.trim())) {
      setModalError(t('passwordChange.policyError'));
      return;
    }

    setSubmitting(true);
    setModalError(null);
    try {
      const result = await apiClient.resetAdminUserPassword(
        resetTarget.id,
        resetTempPassword.trim() || undefined,
      );
      setResetTarget(null);
      onProvisioned(result, true);
      onChanged();
      await load();
    } catch (err) {
      setModalError(getErrorMessage(err, t('admin.users.resetFailed')));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleActive(target: UserProfile) {
    const nextActive = !target.is_active;
    const ok = await confirm({
      title: nextActive ? t('admin.users.activateTitle') : t('admin.users.deactivateTitle'),
      message: nextActive
        ? t('admin.users.activateConfirm', { email: target.email })
        : t('admin.users.deactivateConfirm', { email: target.email }),
      confirmLabel: nextActive ? t('admin.users.activate') : t('admin.users.deactivate'),
      variant: nextActive ? 'warning' : 'danger',
    });
    if (!ok) return;

    try {
      await apiClient.updateAdminUser(target.id, { is_active: nextActive });
      onChanged();
      await load();
    } catch (err) {
      setError(getErrorMessage(err, t('admin.users.updateFailed')));
    }
  }

  async function handleToggleRole(target: UserProfile) {
    const nextRole: UserRole = target.role === 'admin' ? 'user' : 'admin';
    const ok = await confirm({
      title: nextRole === 'admin' ? t('admin.users.promoteTitle') : t('admin.users.demoteTitle'),
      message:
        nextRole === 'admin'
          ? t('admin.users.promoteConfirm', { email: target.email })
          : t('admin.users.demoteConfirm', { email: target.email }),
      confirmLabel: nextRole === 'admin' ? t('admin.users.promote') : t('admin.users.demote'),
      variant: nextRole === 'admin' ? 'warning' : 'danger',
    });
    if (!ok) return;

    try {
      await apiClient.updateAdminUser(target.id, { role: nextRole });
      onChanged();
      await load();
    } catch (err) {
      setError(getErrorMessage(err, t('admin.users.updateFailed')));
    }
  }

  async function handleToggleAi(target: UserProfile) {
    const nextAiEnabled = !target.ai_enabled;
    try {
      await apiClient.updateAdminUser(target.id, { ai_enabled: nextAiEnabled });
      if (currentUser?.id === target.id) {
        await refreshUser();
      }
      onChanged();
      await load();
    } catch (err) {
      setError(getErrorMessage(err, t('admin.users.updateFailed')));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('admin.users.searchPlaceholder')}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 py-1.5 pr-3 pl-9 text-xs text-slate-100 outline-none focus:border-emerald-500"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-emerald-500"
          >
            <option value="all">{t('admin.users.statusAll')}</option>
            <option value="active">{t('admin.status.active')}</option>
            <option value="inactive">{t('admin.status.inactive')}</option>
            <option value="pending_password">{t('admin.status.pendingPassword')}</option>
          </select>

          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-emerald-500"
          >
            <option value="all">{t('admin.users.roleAll')}</option>
            <option value="admin">{t('admin.role.admin')}</option>
            <option value="user">{t('admin.role.user')}</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('admin.refresh')}
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('admin.users.createButton')}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/60">
        <table className="w-full min-w-[780px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wide text-slate-400">
              <th className="px-4 py-3 font-medium">{t('admin.table.user')}</th>
              <th className="px-3 py-3 font-medium">{t('admin.table.role')}</th>
              <th className="px-3 py-3 font-medium">{t('admin.table.status')}</th>
              <th className="px-3 py-3 font-medium">{t('auth.baseCurrency')}</th>
              <th className="px-3 py-3 font-medium">{t('admin.table.lastSeen')}</th>
              <th className="px-4 py-3 text-right font-medium">{t('admin.table.actions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-400">
                  {t('common.loading')}
                </td>
              </tr>
            ) : users.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-400">
                  {t('admin.users.empty')}
                </td>
              </tr>
            ) : (
              users.map((u) => {
                const isSelf = currentUser?.id === u.id;
                return (
                  <tr key={u.id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 font-medium text-slate-100">
                        <span>{u.full_name || '—'}</span>
                        {isSelf && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                            {t('admin.users.you')}
                          </span>
                        )}
                        {u.ai_enabled && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium text-violet-300 ring-1 ring-inset ring-violet-500/30">
                            <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                            AI
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">{u.email}</div>
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          u.role === 'admin'
                            ? 'bg-indigo-500/15 text-indigo-300 ring-1 ring-inset ring-indigo-500/30'
                            : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {u.role === 'admin' && <Shield className="h-3 w-3" />}
                        {u.role === 'admin' ? t('admin.role.admin') : t('admin.role.user')}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      {!u.is_active ? (
                        <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300 ring-1 ring-inset ring-rose-500/30">
                          {t('admin.status.inactive')}
                        </span>
                      ) : u.must_change_password ? (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 ring-1 ring-inset ring-amber-500/30">
                          {t('admin.status.pendingPassword')}
                        </span>
                      ) : (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/30">
                          {t('admin.status.active')}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 font-mono text-slate-300">{u.base_currency}</td>
                    <td className="px-3 py-3 text-slate-300">
                      {formatDate(u.last_seen_at ?? u.last_login_at, locale, t('admin.never'))}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleToggleAi(u)}
                          title={
                            u.ai_enabled ? t('admin.users.disableAi') : t('admin.users.enableAi')
                          }
                          aria-label={
                            u.ai_enabled ? t('admin.users.disableAi') : t('admin.users.enableAi')
                          }
                          aria-pressed={Boolean(u.ai_enabled)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                            u.ai_enabled
                              ? 'border-violet-500/40 bg-violet-500/15 text-violet-200 hover:bg-violet-500/25'
                              : 'border-slate-700 bg-slate-800/80 text-slate-400 hover:border-violet-500/40 hover:bg-violet-500/10 hover:text-violet-200'
                          }`}
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => openResetModal(u)}
                          title={t('admin.users.resetPassword')}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-200"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() => void handleToggleRole(u)}
                          title={
                            u.role === 'admin'
                              ? t('admin.users.demote')
                              : t('admin.users.promote')
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-indigo-500/40 hover:bg-indigo-500/10 hover:text-indigo-200 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {u.role === 'admin' ? (
                            <ShieldOff className="h-3.5 w-3.5" />
                          ) : (
                            <Shield className="h-3.5 w-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() => void handleToggleActive(u)}
                          title={
                            u.is_active
                              ? t('admin.users.deactivate')
                              : t('admin.users.activate')
                          }
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                            u.is_active
                              ? 'border-slate-700 bg-slate-800/80 text-slate-200 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200'
                              : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                          }`}
                        >
                          {u.is_active ? (
                            <UserX className="h-3.5 w-3.5" />
                          ) : (
                            <UserCheck className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-base font-semibold text-slate-100">
              {t('admin.users.createTitle')}
            </h3>
            <p className="mt-1 text-xs text-slate-400">{t('admin.users.createSubtitle')}</p>

            {modalError && (
              <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {modalError}
              </div>
            )}

            <form onSubmit={handleCreateUser} className="mt-4 space-y-3.5">
              <div>
                <label htmlFor="create-full-name" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('access.fullName')}
                </label>
                <input
                  id="create-full-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={120}
                  value={newFullName}
                  onChange={(e) => setNewFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label htmlFor="create-email" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('auth.email')}
                </label>
                <input
                  id="create-email"
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="create-currency" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('auth.baseCurrency')}
                  </label>
                  <select
                    id="create-currency"
                    value={newCurrency}
                    onChange={(e) => setNewCurrency(e.target.value)}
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
                  <label htmlFor="create-role" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('admin.table.role')}
                  </label>
                  <select
                    id="create-role"
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as UserRole)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  >
                    <option value="user">{t('admin.role.user')}</option>
                    <option value="admin">{t('admin.role.admin')}</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="create-locale" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('access.languageLabel')}
                </label>
                <select
                  id="create-locale"
                  value={newLocale}
                  onChange={(e) => setNewLocale(e.target.value as SupportedLocale)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                >
                  {SUPPORTED_LOCALES.map((loc) => (
                    <option key={loc} value={loc}>
                      {NATIVE_LOCALE_NAMES[loc]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label htmlFor="create-temp-pw" className="text-xs font-medium text-slate-300">
                    {t('admin.tempPasswordLabel')}
                  </label>
                  <button
                    type="button"
                    onClick={() => setNewTempPassword(generateTemporaryPassword())}
                    className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
                  >
                    {t('admin.regenerate')}
                  </button>
                </div>
                <input
                  id="create-temp-pw"
                  type="text"
                  required
                  value={newTempPassword}
                  onChange={(e) => setNewTempPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
                <p className="mt-1 text-[11px] text-slate-400">{t('admin.tempPasswordHint')}</p>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
                >
                  {submitting ? t('common.saving') : t('admin.users.confirmCreate')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {resetTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-base font-semibold text-slate-100">
              {t('admin.users.resetPasswordTitle')}
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              {t('admin.users.resetPasswordSubtitle', { email: resetTarget.email })}
            </p>

            {modalError && (
              <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {modalError}
              </div>
            )}

            <form onSubmit={handleResetPassword} className="mt-4 space-y-4">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label htmlFor="reset-temp-pw" className="text-xs font-medium text-slate-300">
                    {t('admin.tempPasswordLabel')}
                  </label>
                  <button
                    type="button"
                    onClick={() => setResetTempPassword(generateTemporaryPassword())}
                    className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
                  >
                    {t('admin.regenerate')}
                  </button>
                </div>
                <input
                  id="reset-temp-pw"
                  type="text"
                  required
                  value={resetTempPassword}
                  onChange={(e) => setResetTempPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
                <p className="mt-1 text-[11px] text-slate-400">{t('admin.tempPasswordHint')}</p>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
                >
                  {submitting ? t('common.saving') : t('admin.users.confirmReset')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
