import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { apiClient } from '../api/client';
import { USER_SESSION_KEY, wipeLocalDatabase } from '../db/wipe';
import { useSync } from '../sync/SyncContext';
import type { UserProfile } from '../types/domain';

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, baseCurrency: string) => Promise<void>;
  updateBaseCurrency: (baseCurrency: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readCachedUser(): UserProfile | null {
  try {
    const raw = window.localStorage.getItem(USER_SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as UserProfile;
  } catch {
    return null;
  }
}

function writeCachedUser(user: UserProfile): void {
  window.localStorage.setItem(USER_SESSION_KEY, JSON.stringify(user));
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { setSyncActive, cancelPendingTimer, syncNow, refreshMeta } = useSync();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      const cached = readCachedUser();

      // If offline and a valid local session exists, keep the user signed in offline.
      if (!navigator.onLine) {
        if (!cancelled) {
          setUser(cached);
          setSyncActive(Boolean(cached));
          await refreshMeta();
          setLoading(false);
        }
        return;
      }

      const refreshed = await apiClient.refresh();
      if (cancelled) return;

      if (refreshed) {
        writeCachedUser(refreshed.user);
        setUser(refreshed.user);
        setSyncActive(true);
        setLoading(false);
        void syncNow();
        return;
      }

      // If backend is temporarily unreachable while a cached session exists, allow offline continuation.
      if (cached) {
        setUser(cached);
        setSyncActive(true);
        await refreshMeta();
      } else {
        setUser(null);
        setSyncActive(false);
      }
      setLoading(false);
    }

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, [refreshMeta, setSyncActive, syncNow]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await apiClient.login(email, password);
      writeCachedUser(res.user);
      setUser(res.user);
      setSyncActive(true);
      void syncNow();
    },
    [setSyncActive, syncNow],
  );

  const register = useCallback(
    async (email: string, password: string, baseCurrency: string) => {
      const res = await apiClient.register(email, password, baseCurrency);
      writeCachedUser(res.user);
      setUser(res.user);
      setSyncActive(true);
      void syncNow();
    },
    [setSyncActive, syncNow],
  );

  const updateBaseCurrency = useCallback(async (baseCurrency: string) => {
    const updated = await apiClient.updateBaseCurrency(baseCurrency);
    writeCachedUser(updated);
    setUser(updated);
  }, []);

  const logout = useCallback(async () => {
    cancelPendingTimer();
    setSyncActive(false);

    if (navigator.onLine) {
      try {
        await apiClient.logout();
      } catch {
        // Proceed with local wipe even if network logout fails.
      }
    }

    // Immediate IndexedDB wipe on logout (PRD Section 5).
    await wipeLocalDatabase();
    setUser(null);
    await refreshMeta();
  }, [cancelPendingTimer, refreshMeta, setSyncActive]);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, login, register, updateBaseCurrency, logout }),
    [user, loading, login, register, updateBaseCurrency, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
