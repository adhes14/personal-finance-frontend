import { useCallback, useEffect, useState } from 'react';
import { BarChart3, Inbox, RefreshCw, Shield, Users } from 'lucide-react';
import { apiClient, getErrorMessage } from '../api/client';
import { AppLayout } from '../components/AppLayout';
import { AdminDashboardTab } from '../components/admin/AdminDashboardTab';
import { AdminRequestsTab } from '../components/admin/AdminRequestsTab';
import { AdminUsersTab } from '../components/admin/AdminUsersTab';
import { TemporaryPasswordModal } from '../components/admin/TemporaryPasswordModal';
import { useI18n } from '../i18n/I18nContext';
import type { AdminDashboardData, TemporaryPasswordResult } from '../types/admin';

type AdminTab = 'dashboard' | 'requests' | 'users';

export function AdminPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<AdminTab>('dashboard');
  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [provisioned, setProvisioned] = useState<{
    result: TemporaryPasswordResult;
    isReset: boolean;
  } | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoadingDashboard(true);
    setError(null);
    try {
      const data = await apiClient.getAdminDashboard();
      setDashboard(data);
    } catch (err) {
      setError(getErrorMessage(err, t('admin.dashboardLoadFailed')));
    } finally {
      setLoadingDashboard(false);
    }
  }, [t]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const pendingCount = dashboard?.kpis.pending_access_requests ?? 0;

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-xl font-semibold tracking-tight text-slate-100">
                {t('admin.title')}
              </h2>
              <p className="text-xs text-slate-400">{t('admin.subtitle')}</p>
            </div>
          </div>

          {tab === 'dashboard' && (
            <button
              type="button"
              onClick={() => void loadDashboard()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingDashboard ? 'animate-spin' : ''}`} />
              {t('admin.refresh')}
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5 border-b border-slate-800 pb-3">
          <button
            type="button"
            onClick={() => setTab('dashboard')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition ${
              tab === 'dashboard'
                ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>{t('admin.tabs.dashboard')}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('requests')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition ${
              tab === 'requests'
                ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
            }`}
          >
            <Inbox className="h-3.5 w-3.5" />
            <span>{t('admin.tabs.requests')}</span>
            {pendingCount > 0 && (
              <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                {pendingCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('users')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition ${
              tab === 'users'
                ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            <span>{t('admin.tabs.users')}</span>
          </button>
        </div>

        {tab === 'dashboard' && (
          <>
            {error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
                {error}
              </div>
            )}
            {loadingDashboard && !dashboard ? (
              <div className="flex items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/40 py-16 text-xs text-slate-400">
                {t('common.loading')}
              </div>
            ) : (
              dashboard && (
                <AdminDashboardTab
                  data={dashboard}
                  onGoToRequests={() => setTab('requests')}
                  onGoToUsers={() => setTab('users')}
                />
              )
            )}
          </>
        )}

        {tab === 'requests' && (
          <AdminRequestsTab
            onProvisioned={(result) => setProvisioned({ result, isReset: false })}
            onChanged={() => void loadDashboard()}
          />
        )}

        {tab === 'users' && (
          <AdminUsersTab
            onProvisioned={(result, isReset) => setProvisioned({ result, isReset })}
            onChanged={() => void loadDashboard()}
          />
        )}
      </div>

      {provisioned && (
        <TemporaryPasswordModal
          result={provisioned.result}
          isReset={provisioned.isReset}
          onClose={() => setProvisioned(null)}
        />
      )}
    </AppLayout>
  );
}
