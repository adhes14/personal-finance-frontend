import type { ReactNode } from 'react';
import { LogOut, TrendingUp } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { SyncStatusBadge } from './SyncStatusBadge';

export function AppLayout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-10 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <TrendingUp className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-slate-100">Personal Finance</h1>
              <p className="hidden text-[11px] text-slate-400 sm:block">Offline-first PWA · Phase 1</p>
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
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
