import { AlertCircle, CheckCircle2, CloudOff, Clock, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { useSync } from '../sync/SyncContext';

export function SyncStatusBadge() {
  const { status, pendingCount, isOnline, lastError, syncNow } = useSync();
  const { t } = useI18n();

  const renderBadgeContent = () => {
    switch (status) {
      case 'syncing':
        return {
          classes: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
          icon: <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />,
          label: t('sync.syncing'),
          shortLabel: t('sync.syncingShort'),
        };
      case 'offline':
        return {
          classes: 'bg-slate-700/60 text-slate-300 border-slate-600/60',
          icon: <CloudOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
          label:
            pendingCount > 0
              ? t('sync.offlinePending', { count: pendingCount })
              : t('sync.offline'),
          shortLabel: pendingCount > 0 ? `${pendingCount}` : t('sync.offlineShort'),
        };
      case 'pending':
        return {
          classes: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
          icon: <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
          label: t(pendingCount === 1 ? 'sync.pendingOne' : 'sync.pendingMany', {
            count: pendingCount,
          }),
          shortLabel: `${pendingCount}`,
        };
      case 'error':
        return {
          classes: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
          icon: <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
          label:
            pendingCount > 0
              ? t('sync.errorPending', { count: pendingCount })
              : t('sync.error'),
          shortLabel: pendingCount > 0 ? `!${pendingCount}` : t('sync.errorShort'),
        };
      default:
        return {
          classes: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
          icon: <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
          label: t('sync.synced'),
          shortLabel: t('sync.syncedShort'),
        };
    }
  };

  const badge = renderBadgeContent();

  return (
    <div className="flex items-center gap-1.5 sm:gap-2">
      <span
        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium whitespace-nowrap sm:gap-1.5 sm:px-2.5 sm:text-xs ${badge.classes}`}
        title={lastError ?? badge.label}
        aria-label={badge.label}
      >
        {badge.icon}
        <span className="sm:hidden">{badge.shortLabel}</span>
        <span className="hidden sm:inline">{badge.label}</span>
      </span>
      <button
        type="button"
        onClick={() => void syncNow()}
        disabled={status === 'syncing' || !isOnline}
        aria-label={t('sync.syncNowAria')}
        className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 sm:min-w-0 sm:px-2.5"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${status === 'syncing' ? 'animate-spin' : ''}`} aria-hidden="true" />
        <span className="hidden sm:inline">{t('sync.syncNow')}</span>
      </button>
    </div>
  );
}
