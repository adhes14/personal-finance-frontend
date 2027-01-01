import type { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeftRight,
  CalendarRange,
  Coins,
  FolderTree,
  Landmark,
  LayoutDashboard,
  LogOut,
  Repeat,
  Scale,
  Shield,
  TrendingUp,
  UserCircle,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import type { TranslationKey } from '../i18n';
import { useI18n } from '../i18n/I18nContext';
import { AiVoiceModal } from './AiVoiceModal';
import { PwaInstallBanner } from './PwaInstallBanner';
import { QuickAddFab } from './QuickAddFab';
import { QuickAddTransactionModal } from './QuickAddTransactionModal';
import { SyncStatusBadge } from './SyncStatusBadge';

const NAV_ITEMS: Array<{
  to: string;
  labelKey: TranslationKey;
  icon: typeof LayoutDashboard;
  end: boolean;
}> = [
  { to: '/', labelKey: 'nav.dashboard', icon: LayoutDashboard, end: true },
  { to: '/currencies', labelKey: 'nav.currencies', icon: Coins, end: false },
  { to: '/accounts', labelKey: 'nav.accounts', icon: Wallet, end: false },
  { to: '/categories', labelKey: 'nav.categories', icon: FolderTree, end: false },
  { to: '/planning', labelKey: 'nav.planning', icon: CalendarRange, end: false },
  { to: '/recurring', labelKey: 'nav.recurring', icon: Repeat, end: false },
  { to: '/transactions', labelKey: 'nav.transactions', icon: ArrowLeftRight, end: false },
  { to: '/debts', labelKey: 'nav.debts', icon: Landmark, end: false },
  { to: '/reconcile', labelKey: 'nav.reconcile', icon: Scale, end: false },
];

export function AppLayout({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const { user, logout, sessionExpired, sessionExpiredMessage } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();

  const navItems =
    user?.role === 'admin'
      ? [...NAV_ITEMS, { to: '/admin', labelKey: 'nav.admin' as TranslationKey, icon: Shield, end: false }]
      : NAV_ITEMS;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header
        className="sticky top-0 z-20 border-b border-slate-800/80 bg-slate-950/95 backdrop-blur"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
      >
        <div
          className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3 sm:gap-4"
          style={{
            paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))',
            paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))',
          }}
        >
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <TrendingUp className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="truncate text-sm font-semibold tracking-tight text-slate-100">
                  <span className="sm:hidden">{t('app.shortTitle')}</span>
                  <span className="hidden sm:inline">{t('app.title')}</span>
                </h1>
                <span
                  data-testid="app-version-badge"
                  className="shrink-0 rounded-md border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300"
                >
                  v{__APP_VERSION__}
                </span>
              </div>
              <p className="hidden text-[11px] text-slate-400 sm:block">{t('app.subtitle')}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <SyncStatusBadge />
            {user && (
              <NavLink
                to="/profile"
                title={t('nav.profileTitle')}
                aria-label={t('nav.profile')}
                className={({ isActive }) =>
                  `inline-flex min-h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition sm:min-h-0 sm:min-w-0 ${
                    isActive
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500/40 hover:text-slate-100'
                  }`
                }
              >
                <UserCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden max-w-[10rem] truncate lg:inline">{user.email}</span>
              </NavLink>
            )}
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex min-h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 sm:min-h-0 sm:min-w-0"
              title={t('nav.logoutTitle')}
              aria-label={t('nav.logout')}
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{t('nav.logout')}</span>
            </button>
          </div>
        </div>

        <nav aria-label={t('nav.aria')} className="border-t border-slate-800/70 bg-slate-950/80">
          <div
            className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 py-1.5"
            style={{
              paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))',
              paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))',
            }}
          >
            {navItems.map(({ to, labelKey, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    isActive
                      ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                      : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
                  }`
                }
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t(labelKey)}</span>
              </NavLink>
            ))}
          </div>
        </nav>
      </header>

      <main
        className={`mx-auto px-4 py-6 ${wide ? 'max-w-[1860px]' : 'max-w-6xl'}`}
        style={{
          paddingBottom: 'calc(6rem + env(safe-area-inset-bottom, 0px))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))',
          paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))',
        }}
      >
        <PwaInstallBanner />
        {sessionExpired && (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>{sessionExpiredMessage ?? t('auth.sessionExpired')}</span>
            </div>
            <button
              type="button"
              onClick={() => navigate('/login')}
              className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1 font-medium text-amber-100 transition hover:bg-amber-500/30"
            >
              {t('auth.signIn')}
            </button>
          </div>
        )}
        {children}
      </main>

      <QuickAddFab />
      <QuickAddTransactionModal />
      <AiVoiceModal />
    </div>
  );
}
