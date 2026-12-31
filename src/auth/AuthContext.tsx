import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { apiClient, onSessionExpired } from '../api/client';
import { AI_CONFIGURED_KEY, AI_STATUS_KEY, USER_SESSION_KEY, wipeLocalDatabase } from '../db/wipe';
import { t } from '../i18n';
import { useSync } from '../sync/SyncContext';
import type { AIStatus, UserProfile } from '../types/domain';

interface AuthContextValue {
  user: UserProfile | null;
  aiConfigured: boolean;
  aiStatus: AIStatus | null;
  aiStatusError: string | null;
  loading: boolean;
  sessionExpired: boolean;
  sessionExpiredMessage: string | null;
  login: (email: string, password: string) => Promise<UserProfile>;
  register: (email: string, password: string, baseCurrency: string) => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<UserProfile>;
  updateBaseCurrency: (baseCurrency: string) => Promise<void>;
  updateAIRemainingToday: (remaining: number) => void;
  refreshUser: () => Promise<void>;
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

function readCachedAIConfigured(): boolean {
  try {
    return window.localStorage.getItem(AI_CONFIGURED_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeCachedAIConfigured(configured: boolean): void {
  try {
    window.localStorage.setItem(AI_CONFIGURED_KEY, configured ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

function readCachedAIStatus(): AIStatus | null {
  try {
    const raw = window.localStorage.getItem(AI_STATUS_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AIStatus;
  } catch {
    return null;
  }
}

function writeCachedAIStatus(status: AIStatus | null): void {
  try {
    if (!status) {
      window.localStorage.removeItem(AI_STATUS_KEY);
    } else {
      window.localStorage.setItem(AI_STATUS_KEY, JSON.stringify(status));
    }
  } catch {
    // ignore storage errors
  }
}

function normalizeAIStatus(configured: boolean, incoming?: AIStatus): AIStatus {
  if (incoming) return incoming;
  return {
    configured,
    reason: configured ? '' : 'server_not_configured',
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { setSyncActive, cancelPendingTimer, syncNow, refreshMeta } = useSync();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [aiConfigured, setAiConfigured] = useState<boolean>(false);
  const [aiStatus, setAiStatus] = useState<AIStatus | null>(null);
  const [aiStatusError, setAiStatusError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);

  const applyAIState = useCallback((configured: boolean, incoming?: AIStatus) => {
    const nextStatus = normalizeAIStatus(configured, incoming);
    const nextConfigured = Boolean(configured || nextStatus.configured);
    writeCachedAIConfigured(nextConfigured);
    writeCachedAIStatus(nextStatus);
    setAiConfigured(nextConfigured);
    setAiStatus(nextStatus);
    setAiStatusError(null);
  }, []);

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
      const cachedAI = readCachedAIConfigured();
      const cachedStatus = readCachedAIStatus();

      // If offline and a valid local session exists, keep the user signed in offline.
      if (!navigator.onLine) {
        if (!cancelled) {
          setUser(cached);
          setAiConfigured(cachedAI);
          setAiStatus(cachedStatus ?? normalizeAIStatus(cachedAI));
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
        applyAIState(Boolean(result.data.ai_configured), result.data.ai_status);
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
        setAiConfigured(cachedAI);
        setAiStatus(cachedStatus ?? normalizeAIStatus(cachedAI));
        setAiStatusError(result.message);
        setSyncActive(!cached.must_change_password);
        await refreshMeta();
        setLoading(false);
        return;
      }

      if (result.status === 'unauthorized' && cached) {
        // Keep local IndexedDB data intact so pending offline edits are never lost,
        // but pause automatic sync until the user signs in again.
        setUser(cached);
        setAiConfigured(cachedAI);
        setAiStatus(cachedStatus ?? normalizeAIStatus(cachedAI));
        setSessionExpired(true);
        setSessionExpiredMessage(t('auth.sessionExpired'));
        setSyncActive(false);
        await refreshMeta();
        setLoading(false);
        return;
      }

      setUser(null);
      setAiConfigured(false);
      setAiStatus(null);
      setAiStatusError(null);
      setSyncActive(false);
      setLoading(false);
    }

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, [applyAIState, refreshMeta, setSyncActive, syncNow]);

  const login = useCallback(
    async (email: string, password: string): Promise<UserProfile> => {
      const res = await apiClient.login(email, password);
      writeCachedUser(res.user);
      setUser(res.user);
      applyAIState(Boolean(res.ai_configured), res.ai_status);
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
    [applyAIState, cancelPendingTimer, setSyncActive, syncNow],
  );

  const register = useCallback(
    async (email: string, password: string, baseCurrency: string) => {
      const res = await apiClient.register(email, password, baseCurrency);
      writeCachedUser(res.user);
      setUser(res.user);
      applyAIState(Boolean(res.ai_configured), res.ai_status);
      setSessionExpired(false);
      setSessionExpiredMessage(null);
      setSyncActive(!res.user.must_change_password);
      if (!res.user.must_change_password) {
        void syncNow();
      }
    },
    [applyAIState, setSyncActive, syncNow],
  );

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<UserProfile> => {
      const res = await apiClient.changePassword(currentPassword, newPassword);
      writeCachedUser(res.user);
      setUser(res.user);
      applyAIState(Boolean(res.ai_configured), res.ai_status);
      setSessionExpired(false);
      setSessionExpiredMessage(null);
      setSyncActive(true);
      void syncNow();
      return res.user;
    },
    [applyAIState, setSyncActive, syncNow],
  );

  const updateBaseCurrency = useCallback(async (baseCurrency: string) => {
    const updated = await apiClient.updateBaseCurrency(baseCurrency);
    writeCachedUser(updated);
    setUser(updated);
  }, []);

  const updateAIRemainingToday = useCallback((remaining: number) => {
    setAiStatus((prev) => {
      const next: AIStatus = {
        ...(prev ?? { configured: true }),
        configured: prev?.configured ?? true,
        remaining_today: remaining,
        reason: remaining <= 0 ? 'daily_limit_reached' : '',
      };
      writeCachedAIStatus(next);
      return next;
    });
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const { user: refreshed, ai_configured, ai_status } = await apiClient.meWithMeta();
      writeCachedUser(refreshed);
      setUser(refreshed);
      applyAIState(Boolean(ai_configured), ai_status);
    } catch (err) {
      setAiStatusError(err instanceof Error ? err.message : t('quickAdd.ai.statusCheckFailed'));
      throw err;
    }
  }, [applyAIState]);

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
    setAiConfigured(false);
    setAiStatus(null);
    setAiStatusError(null);
    await refreshMeta();
  }, [cancelPendingTimer, refreshMeta, setSyncActive]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      aiConfigured,
      aiStatus,
      aiStatusError,
      loading,
      sessionExpired,
      sessionExpiredMessage,
      login,
      register,
      changePassword,
      updateBaseCurrency,
      updateAIRemainingToday,
      refreshUser,
      logout,
    }),
    [
      user,
      aiConfigured,
      aiStatus,
      aiStatusError,
      loading,
      sessionExpired,
      sessionExpiredMessage,
      login,
      register,
      changePassword,
      updateBaseCurrency,
      updateAIRemainingToday,
      refreshUser,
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
