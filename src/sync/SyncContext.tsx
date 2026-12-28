import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { apiClient } from '../api/client';
import { db } from '../db/database';
import { onLocalMutation } from '../db/mutations';
import type { SyncState } from '../types/sync';
import { SyncEngine } from './syncEngine';

interface SyncContextValue extends SyncState {
  syncNow: () => Promise<boolean>;
  refreshMeta: () => Promise<void>;
  setSyncActive: (active: boolean) => void;
  cancelPendingTimer: () => void;
}

const SyncContext = createContext<SyncContextValue | null>(null);

export function SyncProvider({ children }: { children: ReactNode }) {
  const engineRef = useRef<SyncEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new SyncEngine(db, (req) => apiClient.sync(req), {
      debounceMs: 10_000,
    });
  }
  const engine = engineRef.current;

  const [state, setState] = useState<SyncState>(() => engine.getState());

  useEffect(() => {
    const unsubscribeState = engine.subscribe(setState);
    const unsubscribeMutations = onLocalMutation(() => {
      engine.scheduleDebouncedSync();
    });

    const handleOnline = () => engine.handleOnlineStatusChange(true);
    const handleOffline = () => engine.handleOnlineStatusChange(false);
    const handleFocus = () => {
      if (navigator.onLine) {
        void engine.syncNow();
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void engine.syncNow();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    void engine.refreshMeta();

    return () => {
      unsubscribeState();
      unsubscribeMutations();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      engine.cancelPendingTimer();
    };
  }, [engine]);

  const syncNow = useCallback(() => engine.syncNow(), [engine]);
  const refreshMeta = useCallback(() => engine.refreshMeta(), [engine]);
  const setSyncActive = useCallback((active: boolean) => engine.setActive(active), [engine]);
  const cancelPendingTimer = useCallback(() => engine.cancelPendingTimer(), [engine]);

  const value = useMemo<SyncContextValue>(
    () => ({
      ...state,
      syncNow,
      refreshMeta,
      setSyncActive,
      cancelPendingTimer,
    }),
    [state, syncNow, refreshMeta, setSyncActive, cancelPendingTimer],
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error('useSync must be used within SyncProvider');
  }
  return ctx;
}
