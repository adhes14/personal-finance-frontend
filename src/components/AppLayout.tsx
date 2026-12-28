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
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { QuickAddFab } from './QuickAddFab';
import { QuickAddTransactionModal } from './QuickAddTransactionModal';
import { SyncStatusBadge } from './SyncStatusBadge';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/planning', label: 'Planning', icon: CalendarRange, end: false },
  { to: '/debts', label: 'Debts', icon: Landmark, end: false },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight, end: false },
  { to: '/recurring', label: 'Recurring', icon: Repeat, end: false },
  { to: '/reconcile', label: 'Reconcile', icon: Scale, end: false },
  { to: '/accounts', label: 'Accounts', icon: Wallet, end: false },
  { to: '/categories', label: 'Categories', icon: FolderTree, end: false },
  { to: '/currencies', label: 'Currencies', icon: Coins, end: false },
];

export function AppLayout({ children }: { children: ReactNode }) {
  const { user, logout, sessionExpired, sessionExpiredMessage } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-slate-950/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <TrendingUp className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-slate-100">Personal Finance</h1>
              <p className="hidden text-[11px] text-slate-400 sm:block">Offline-first PWA · Phase 4</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <SyncStatusBadge />
            {user && (
              <div className="hidden items-center gap-2 border-l border-slate-800 pl-3 text-xs text-slate-400 md:flex">
                <span>{user.email}</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
              title="Log out and wipe local IndexedDB data"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </div>

        <nav aria-label="Primary navigation" className="border-t border-slate-800/70 bg-slate-950/80">
          <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 py-1.5">
            {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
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
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </NavLink>
            ))}
          </div>
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 pb-24">
        {sessionExpired && (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>{sessionExpiredMessage ?? 'Session expired. Please sign in again.'}</span>
            </div>
            <button
              type="button"
              onClick={() => navigate('/login')}
              className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1 font-medium text-amber-100 transition hover:bg-amber-500/30"
            >
              Sign in
            </button>
          </div>
        )}
        {children}
      </main>

      <QuickAddFab />
      <QuickAddTransactionModal />
    </div>
  );
}
