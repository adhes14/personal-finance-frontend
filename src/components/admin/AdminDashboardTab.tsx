import { useMemo } from 'react';
import {
  Activity,
  Clock,
  KeyRound,
  Shield,
  Sparkles,
  UserCheck,
  UserX,
  Users,
} from 'lucide-react';
import { useI18n } from '../../i18n/I18nContext';
import type { AdminDashboardData } from '../../types/admin';

interface AdminDashboardTabProps {
  data: AdminDashboardData;
  onGoToRequests: () => void;
  onGoToUsers: () => void;
}

function formatDateTime(value: string | null | undefined, locale: string, neverLabel: string): string {
  if (!value) return neverLabel;
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function formatMonthLabel(monthKey: string, locale: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  try {
    return new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit' }).format(
      new Date(Date.UTC(y, m - 1, 15)),
    );
  } catch {
    return monthKey;
  }
}

export function AdminDashboardTab({
  data,
  onGoToRequests,
  onGoToUsers,
}: AdminDashboardTabProps) {
  const { t, locale } = useI18n();
  const { kpis, monthly_growth: growth, recent_activity: recentActivity } = data;

  const chartMax = useMemo(() => {
    let max = 1;
    for (const p of growth) {
      max = Math.max(max, p.new_users, p.approved_requests);
    }
    return max;
  }, [growth]);

  const kpiCards = [
    {
      label: t('admin.kpi.activeUsers'),
      value: kpis.active_users,
      sub: t('admin.kpi.activeUsersSub', { total: kpis.total_users }),
      icon: UserCheck,
      tone: 'text-emerald-400 bg-emerald-500/15',
      onClick: onGoToUsers,
    },
    {
      label: t('admin.kpi.active7d'),
      value: kpis.active_last_7_days,
      sub: t('admin.kpi.active30dSub', { count: kpis.active_last_30_days }),
      icon: Activity,
      tone: 'text-sky-400 bg-sky-500/15',
    },
    {
      label: t('admin.kpi.pendingRequests'),
      value: kpis.pending_access_requests,
      sub: t('admin.kpi.pendingRequestsSub'),
      icon: Clock,
      tone:
        kpis.pending_access_requests > 0
          ? 'text-amber-400 bg-amber-500/15'
          : 'text-slate-400 bg-slate-800',
      onClick: onGoToRequests,
    },
    {
      label: t('admin.kpi.pendingPassword'),
      value: kpis.pending_password_change,
      sub: t('admin.kpi.pendingPasswordSub'),
      icon: KeyRound,
      tone:
        kpis.pending_password_change > 0
          ? 'text-orange-400 bg-orange-500/15'
          : 'text-slate-400 bg-slate-800',
      onClick: onGoToUsers,
    },
    {
      label: t('admin.kpi.inactiveUsers'),
      value: kpis.inactive_users,
      sub: t('admin.kpi.adminsSub', { count: kpis.admin_users }),
      icon: UserX,
      tone: 'text-rose-400 bg-rose-500/15',
    },
    {
      label: t('admin.kpi.totalUsers'),
      value: kpis.total_users,
      sub: t('admin.kpi.adminsSub', { count: kpis.admin_users }),
      icon: Users,
      tone: 'text-indigo-400 bg-indigo-500/15',
    },
  ];

  const chartW = 680;
  const chartH = 220;
  const padL = 36;
  const padR = 16;
  const padT = 16;
  const padB = 34;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const groupW = growth.length > 0 ? plotW / growth.length : plotW;

  const tickValues = Array.from(new Set([0, Math.ceil(chartMax / 2), chartMax]));

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {kpiCards.map((card) => {
          const Icon = card.icon;
          const Tag = card.onClick ? 'button' : 'div';
          return (
            <Tag
              key={card.label}
              type={card.onClick ? 'button' : undefined}
              onClick={card.onClick}
              className={`flex items-start justify-between rounded-2xl border border-slate-800 bg-slate-900/60 p-4 text-left transition ${
                card.onClick ? 'cursor-pointer hover:border-emerald-500/40 hover:bg-slate-900' : ''
              }`}
            >
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-400">{card.label}</p>
                <p className="mt-1.5 text-2xl font-bold tracking-tight text-slate-100">
                  {card.value}
                </p>
                <p className="mt-1 text-[11px] text-slate-400">{card.sub}</p>
              </div>
              <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${card.tone}`}>
                <Icon className="h-4 w-4" aria-hidden="true" />
              </div>
            </Tag>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 px-4 py-3 text-xs">
        <div className="flex items-center gap-2 text-slate-200">
          <Sparkles
            className={`h-4 w-4 ${data.ai_configured ? 'text-violet-400' : 'text-slate-500'}`}
            aria-hidden="true"
          />
          <span className="font-medium">
            {data.ai_configured
              ? t('admin.dashboard.aiConfigured')
              : t('admin.dashboard.aiNotConfigured')}
          </span>
        </div>
        <span className="text-[11px] text-slate-400">
          {t('admin.dashboard.aiEnabledCount', { count: kpis.ai_enabled_users ?? 0 })}
        </span>
      </div>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">{t('admin.chart.title')}</h3>
            <p className="mt-0.5 text-xs text-slate-400">{t('admin.chart.subtitle')}</p>
          </div>
          <div className="flex items-center gap-4 text-[11px] text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" />
              {t('admin.chart.newUsers')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-sky-400" />
              {t('admin.chart.approvedRequests')}
            </span>
          </div>
        </div>

        <div className="w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            className="h-auto w-full min-w-[440px]"
            role="img"
            aria-label={t('admin.chart.title')}
          >
            {tickValues.map((val) => {
              const y = padT + plotH - (val / chartMax) * plotH;
              return (
                <g key={val}>
                  <line
                    x1={padL}
                    x2={chartW - padR}
                    y1={y}
                    y2={y}
                    stroke="#1e293b"
                    strokeDasharray={val === 0 ? undefined : '4 4'}
                  />
                  <text
                    x={padL - 8}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="10"
                    fill="#94a3b8"
                  >
                    {val}
                  </text>
                </g>
              );
            })}

            {growth.map((pt, idx) => {
              const gx = padL + idx * groupW;
              const barW = Math.min(26, groupW * 0.28);
              const gap = 6;
              const centerX = gx + groupW / 2;
              const newH = (pt.new_users / chartMax) * plotH;
              const appH = (pt.approved_requests / chartMax) * plotH;
              return (
                <g key={pt.month}>
                  <rect
                    x={centerX - barW - gap / 2}
                    y={padT + plotH - newH}
                    width={barW}
                    height={Math.max(newH, pt.new_users > 0 ? 3 : 0)}
                    rx="4"
                    fill="#34d399"
                  >
                    <title>{`${formatMonthLabel(pt.month, locale)} · ${t('admin.chart.newUsers')}: ${pt.new_users}`}</title>
                  </rect>
                  <rect
                    x={centerX + gap / 2}
                    y={padT + plotH - appH}
                    width={barW}
                    height={Math.max(appH, pt.approved_requests > 0 ? 3 : 0)}
                    rx="4"
                    fill="#38bdf8"
                  >
                    <title>{`${formatMonthLabel(pt.month, locale)} · ${t('admin.chart.approvedRequests')}: ${pt.approved_requests}`}</title>
                  </rect>
                  <text
                    x={centerX}
                    y={chartH - 12}
                    textAnchor="middle"
                    fontSize="11"
                    fill="#cbd5e1"
                  >
                    {formatMonthLabel(pt.month, locale)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-slate-100">{t('admin.activity.title')}</h3>
          <p className="mt-0.5 text-xs text-slate-400">{t('admin.activity.subtitle')}</p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wide text-slate-400">
                <th className="py-2.5 pr-4 font-medium">{t('admin.table.user')}</th>
                <th className="px-3 py-2.5 font-medium">{t('admin.table.role')}</th>
                <th className="px-3 py-2.5 font-medium">{t('admin.table.status')}</th>
                <th className="px-3 py-2.5 font-medium">{t('admin.table.lastLogin')}</th>
                <th className="py-2.5 pl-3 font-medium">{t('admin.table.lastSeen')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {recentActivity.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-400">
                    {t('admin.activity.empty')}
                  </td>
                </tr>
              ) : (
                recentActivity.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-800/30">
                    <td className="py-3 pr-4">
                      <div className="font-medium text-slate-100">{u.full_name || '—'}</div>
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
                    <td className="px-3 py-3 text-slate-300">
                      {formatDateTime(u.last_login_at, locale, t('admin.never'))}
                    </td>
                    <td className="py-3 pl-3 text-slate-300">
                      {formatDateTime(u.last_seen_at, locale, t('admin.never'))}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
