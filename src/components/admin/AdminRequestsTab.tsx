import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, RefreshCw, X } from 'lucide-react';
import { apiClient, getErrorMessage } from '../../api/client';
import { generateTemporaryPassword, isStrongPassword } from '../../domain/passwordPolicy';
import { useI18n } from '../../i18n/I18nContext';
import type { AccessRequestItem, AccessRequestStatus, TemporaryPasswordResult } from '../../types/admin';
import type { UserRole } from '../../types/domain';

interface AdminRequestsTabProps {
  onProvisioned: (result: TemporaryPasswordResult) => void;
  onChanged: () => void;
}

type StatusFilter = 'pending' | 'approved' | 'rejected' | 'all';

function formatDate(value: string | null | undefined, locale: string): string {
  if (!value) return '—';
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  } catch {
    return value;
  }
}

export function AdminRequestsTab({ onProvisioned, onChanged }: AdminRequestsTabProps) {
  const { t, locale } = useI18n();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('pending');
  const [requests, setRequests] = useState<AccessRequestItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [approveTarget, setApproveTarget] = useState<AccessRequestItem | null>(null);
  const [tempPassword, setTempPassword] = useState('');
  const [role, setRole] = useState<UserRole>('user');
  const [modalError, setModalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [rejectTarget, setRejectTarget] = useState<AccessRequestItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await apiClient.listAccessRequests(statusFilter);
      setRequests(list);
    } catch (err) {
      setError(getErrorMessage(err, t('admin.requests.loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, t]);

  useEffect(() => {
    void load();
  }, [load]);

  function openApproveModal(item: AccessRequestItem) {
    setApproveTarget(item);
    setTempPassword(generateTemporaryPassword());
    setRole('user');
    setModalError(null);
  }

  function openRejectModal(item: AccessRequestItem) {
    setRejectTarget(item);
    setRejectReason('');
    setModalError(null);
  }

  async function handleApprove(e: FormEvent) {
    e.preventDefault();
    if (!approveTarget) return;
    if (tempPassword.trim() && !isStrongPassword(tempPassword.trim())) {
      setModalError(t('passwordChange.policyError'));
      return;
    }

    setSubmitting(true);
    setModalError(null);
    try {
      const result = await apiClient.approveAccessRequest(approveTarget.id, {
        temporary_password: tempPassword.trim() || undefined,
        role,
      });
      setApproveTarget(null);
      onProvisioned(result);
      onChanged();
      await load();
    } catch (err) {
      setModalError(getErrorMessage(err, t('admin.requests.approveFailed')));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReject(e: FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    setSubmitting(true);
    setModalError(null);
    try {
      await apiClient.rejectAccessRequest(rejectTarget.id, rejectReason.trim());
      setRejectTarget(null);
      onChanged();
      await load();
    } catch (err) {
      setModalError(getErrorMessage(err, t('admin.requests.rejectFailed')));
    } finally {
      setSubmitting(false);
    }
  }

  function statusBadge(status: AccessRequestStatus) {
    if (status === 'approved') {
      return (
        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/30">
          {t('admin.requests.statusApproved')}
        </span>
      );
    }
    if (status === 'rejected') {
      return (
        <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300 ring-1 ring-inset ring-rose-500/30">
          {t('admin.requests.statusRejected')}
        </span>
      );
    }
    return (
      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 ring-1 ring-inset ring-amber-500/30">
        {t('admin.requests.statusPending')}
      </span>
    );
  }

  const filterOptions: Array<{ value: StatusFilter; label: string }> = [
    { value: 'pending', label: t('admin.requests.filterPending') },
    { value: 'approved', label: t('admin.requests.filterApproved') },
    { value: 'rejected', label: t('admin.requests.filterRejected') },
    { value: 'all', label: t('admin.requests.filterAll') },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-xl border border-slate-800 bg-slate-900/70 p-1">
          {filterOptions.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setStatusFilter(opt.value)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                statusFilter === opt.value
                  ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('admin.refresh')}
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/60">
        <table className="w-full min-w-[700px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wide text-slate-400">
              <th className="px-4 py-3 font-medium">{t('admin.requests.colApplicant')}</th>
              <th className="px-3 py-3 font-medium">{t('auth.baseCurrency')}</th>
              <th className="px-3 py-3 font-medium">{t('admin.requests.colNote')}</th>
              <th className="px-3 py-3 font-medium">{t('admin.table.status')}</th>
              <th className="px-3 py-3 font-medium">{t('admin.requests.colSubmitted')}</th>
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
            ) : requests.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-400">
                  {t('admin.requests.empty')}
                </td>
              </tr>
            ) : (
              requests.map((item) => (
                <tr key={item.id} className="hover:bg-slate-800/30">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-100">{item.full_name}</div>
                    <div className="text-[11px] text-slate-400">{item.email}</div>
                  </td>
                  <td className="px-3 py-3 font-mono text-slate-300">{item.base_currency}</td>
                  <td className="max-w-[240px] px-3 py-3 text-slate-300">
                    {item.note || '—'}
                    {item.rejection_reason && (
                      <div className="mt-1 text-[11px] text-rose-300/90">
                        {t('admin.requests.reasonPrefix')}: {item.rejection_reason}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-3">{statusBadge(item.status)}</td>
                  <td className="px-3 py-3 text-slate-300">
                    <div>{formatDate(item.created_at, locale)}</div>
                    {item.reviewed_by_email && (
                      <div className="text-[10px] text-slate-500">{item.reviewed_by_email}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {item.status === 'pending' ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openApproveModal(item)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/30 transition hover:bg-emerald-500/25"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {t('admin.requests.approve')}
                        </button>
                        <button
                          type="button"
                          onClick={() => openRejectModal(item)}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-medium text-rose-300 ring-1 ring-inset ring-rose-500/30 transition hover:bg-rose-500/25"
                        >
                          <X className="h-3.5 w-3.5" />
                          {t('admin.requests.reject')}
                        </button>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-500">
                        {formatDate(item.reviewed_at, locale)}
                      </span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {approveTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-base font-semibold text-slate-100">
              {t('admin.requests.approveTitle')}
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              {approveTarget.full_name} ({approveTarget.email})
            </p>

            {modalError && (
              <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {modalError}
              </div>
            )}

            <form onSubmit={handleApprove} className="mt-4 space-y-4">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label htmlFor="approve-temp-pw" className="text-xs font-medium text-slate-300">
                    {t('admin.tempPasswordLabel')}
                  </label>
                  <button
                    type="button"
                    onClick={() => setTempPassword(generateTemporaryPassword())}
                    className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
                  >
                    {t('admin.regenerate')}
                  </button>
                </div>
                <input
                  id="approve-temp-pw"
                  type="text"
                  required
                  value={tempPassword}
                  onChange={(e) => setTempPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
                <p className="mt-1 text-[11px] text-slate-400">
                  {t('admin.tempPasswordHint')}
                </p>
              </div>

              <div>
                <label htmlFor="approve-role" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('admin.table.role')}
                </label>
                <select
                  id="approve-role"
                  value={role}
                  onChange={(e) => setRole(e.target.value as UserRole)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                >
                  <option value="user">{t('admin.role.user')}</option>
                  <option value="admin">{t('admin.role.admin')}</option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setApproveTarget(null)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
                >
                  {submitting ? t('common.saving') : t('admin.requests.confirmApprove')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {rejectTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-base font-semibold text-slate-100">
              {t('admin.requests.rejectTitle')}
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              {rejectTarget.full_name} ({rejectTarget.email})
            </p>

            {modalError && (
              <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {modalError}
              </div>
            )}

            <form onSubmit={handleReject} className="mt-4 space-y-4">
              <div>
                <label htmlFor="reject-reason" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('admin.requests.rejectReasonLabel')}
                </label>
                <textarea
                  id="reject-reason"
                  rows={3}
                  maxLength={500}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-rose-500"
                  placeholder={t('admin.requests.rejectReasonPlaceholder')}
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-rose-500 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-60"
                >
                  {submitting ? t('common.saving') : t('admin.requests.confirmReject')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
