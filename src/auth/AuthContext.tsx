import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { apiClient, onSessionExpired } from '../api/client';
import { USER_SESSION_KEY, wipeLocalDatabase } from '../db/wipe';
import { t } from '../i18n';
import { useSync } from '../sync/SyncContext';
import type { UserProfile } from '../types/domain';

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  sessionExpired: boolean;
  sessionExpiredMessage: string | null;
  login: (email: string, password: string) => Promise<UserProfile>;
  register: (email: string, password: string, baseCurrency: string) => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<UserProfile>;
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
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);

  useEffect(() => {
    return onSessionExpired((message) => {
      cancelPendingTimer();
      setSyncActive(false);
      setSessionExpired(true);
      setSessionExpiredMessage(message);
    });
  }, [cancelPendingTimer, setSyncActive]);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      const cached = readCachedUser();

      // If offline and a valid local session exists, keep the user signed in offline.
      if (!navigator.onLine) {
        if (!cancelled) {
          setUser(cached);
          setSyncActive(Boolean(cached && !cached.must_change_password));
          await refreshMeta();
          setLoading(false);
        }
        return;
      }

      const result = await apiClient.refresh();
      if (cancelled) return;

      if (result.status === 'ok') {
        const nextUser = result.data.user;
        writeCachedUser(nextUser);
        setUser(nextUser);
        setSessionExpired(false);
        setSessionExpiredMessage(null);
        if (nextUser.must_change_password) {
          setSyncActive(false);
        } else {
          setSyncActive(true);
          void syncNow();
        }
        setLoading(false);
        return;
      }

      if (result.status === 'network' && cached) {
        // Backend temporarily unreachable while a cached session exists: allow offline continuation.
        setUser(cached);
        setSyncActive(!cached.must_change_password);
        await refreshMeta();
        setLoading(false);
        return;
      }

      if (result.status === 'unauthorized' && cached) {
        // Keep local IndexedDB data intact so pending offline edits are never lost,
        // but pause automatic sync until the user signs in again.
        setUser(cached);
        setSessionExpired(true);
        setSessionExpiredMessage(t('auth.sessionExpired'));
        setSyncActive(false);
        await refreshMeta();
        setLoading(false);
        return;
      }

      setUser(null);
      setSyncActive(false);
      setLoading(false);
    }

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, [refreshMeta, setSyncActive, syncNow]);

  const login = useCallback(
    async (email: string, password: string): Promise<UserProfile> => {
      const res = await apiClient.login(email, password);
      writeCachedUser(res.user);
      setUser(res.user);
      setSessionExpired(false);
      setSessionExpiredMessage(null);
      if (res.user.must_change_password) {
        cancelPendingTimer();
        setSyncActive(false);
      } else {
        setSyncActive(true);
        void syncNow();
      }
      return res.user;
    },
    [cancelPendingTimer, setSyncActive, syncNow],
  );

  const register = useCallback(
    async (email: string, password: string, baseCurrency: string) => {
      const res = await apiClient.register(email, password, baseCurrency);
      writeCachedUser(res.user);
      setUser(res.user);
      setSessionExpired(false);
      setSessionExpiredMessage(null);
      setSyncActive(!res.user.must_change_password);
      if (!res.user.must_change_password) {
        void syncNow();
      }
    },
    [setSyncActive, syncNow],
  );

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<UserProfile> => {
      const res = await apiClient.changePassword(currentPassword, newPassword);
      writeCachedUser(res.user);
      setUser(res.user);
      setSessionExpired(false);
      setSessionExpiredMessage(null);
      setSyncActive(true);
      void syncNow();
      return res.user;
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
    setSessionExpired(false);
    setSessionExpiredMessage(null);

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
    () => ({
      user,
      loading,
      sessionExpired,
      sessionExpiredMessage,
      login,
      register,
      changePassword,
      updateBaseCurrency,
      logout,
    }),
    [
      user,
      loading,
      sessionExpired,
      sessionExpiredMessage,
      login,
      register,
      changePassword,
      updateBaseCurrency,
      logout,
    ],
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
