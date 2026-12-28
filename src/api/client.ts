import { REFRESH_TOKEN_KEY } from '../db/wipe';
import type { AuthResponse, UserProfile } from '../types/domain';
import type { SyncRequest, SyncResponse } from '../types/sync';
import { ApiError } from './errors';

export { ApiError, getErrorMessage } from './errors';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');
const REFRESH_LOCK_NAME = 'pf-auth-refresh';

export type RefreshResult =
  | { status: 'ok'; data: AuthResponse }
  | { status: 'unauthorized'; message: string }
  | { status: 'network'; message: string };

type SessionExpiredListener = (message: string) => void;

let accessToken: string | null = null;
let refreshInFlight: Promise<RefreshResult> | null = null;
const sessionExpiredListeners = new Set<SessionExpiredListener>();

function readStoredRefreshToken(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const raw = window.localStorage.getItem(REFRESH_TOKEN_KEY);
    return raw && raw.trim() !== '' ? raw : null;
  } catch {
    return null;
  }
}

function writeStoredRefreshToken(token: string | null | undefined): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    if (token && token.trim() !== '') {
      window.localStorage.setItem(REFRESH_TOKEN_KEY, token);
    } else if (token === null) {
      window.localStorage.removeItem(REFRESH_TOKEN_KEY);
    }
  } catch {
    // Ignore storage quota/privacy mode errors; HttpOnly cookie remains primary.
  }
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

export function clearAuthTokens(): void {
  accessToken = null;
  writeStoredRefreshToken(null);
}

export function onSessionExpired(listener: SessionExpiredListener): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

function notifySessionExpired(message: string): void {
  for (const listener of sessionExpiredListeners) {
    listener(message);
  }
}

function applySession(data: AuthResponse): void {
  setAccessToken(data.access_token);
  if (data.refresh_token) {
    writeStoredRefreshToken(data.refresh_token);
  }
}

async function parseErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string; message?: string };
    return data.error || data.message || `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

async function rawFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (accessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }

  return fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });
}

async function executeRefreshRequest(): Promise<RefreshResult> {
  const storedRefresh = readStoredRefreshToken();
  const headers = new Headers();
  const init: RequestInit = {
    method: 'POST',
    credentials: 'include',
  };

  if (storedRefresh) {
    headers.set('Content-Type', 'application/json');
    init.headers = headers;
    init.body = JSON.stringify({ refresh_token: storedRefresh });
  }

  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/auth/refresh`, init);
    if (res.status === 401 || res.status === 403) {
      const message = await parseErrorMessage(res);
      clearAuthTokens();
      return { status: 'unauthorized', message };
    }
    if (!res.ok) {
      const message = await parseErrorMessage(res);
      return { status: 'network', message };
    }
    const data = (await res.json()) as AuthResponse;
    applySession(data);
    return { status: 'ok', data };
  } catch {
    return {
      status: 'network',
      message: 'Unable to reach the server. Please check your connection.',
    };
  }
}

async function attemptRefresh(): Promise<RefreshResult> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  const runWithCrossTabLock = async (): Promise<RefreshResult> => {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks?.request) {
      return locks.request(REFRESH_LOCK_NAME, () => executeRefreshRequest());
    }
    return executeRefreshRequest();
  };

  refreshInFlight = runWithCrossTabLock().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

async function authenticatedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let res = await rawFetch(path, init);
  if (res.status === 401) {
    const refreshed = await attemptRefresh();
    if (refreshed.status === 'unauthorized') {
      const msg = 'Session expired. Please sign in again.';
      notifySessionExpired(msg);
      throw new ApiError(msg, 401);
    }
    if (refreshed.status === 'network') {
      throw new ApiError(refreshed.message, 503);
    }
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${refreshed.data.access_token}`);
    res = await rawFetch(path, { ...init, headers });
  }
  return res;
}

export const apiClient = {
  async register(email: string, password: string, baseCurrency: string): Promise<AuthResponse> {
    const res = await fetch(`${API_BASE_URL}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password, base_currency: baseCurrency }),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as AuthResponse;
    applySession(data);
    return data;
  },

  async login(email: string, password: string): Promise<AuthResponse> {
    const res = await fetch(`${API_BASE_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as AuthResponse;
    applySession(data);
    return data;
  },

  async refresh(): Promise<RefreshResult> {
    return attemptRefresh();
  },

  async logout(): Promise<void> {
    const storedRefresh = readStoredRefreshToken();
    try {
      const init: RequestInit = {
        method: 'POST',
        credentials: 'include',
      };
      if (storedRefresh) {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify({ refresh_token: storedRefresh });
      }
      await fetch(`${API_BASE_URL}/api/v1/auth/logout`, init);
    } finally {
      clearAuthTokens();
    }
  },

  async me(): Promise<UserProfile> {
    const res = await authenticatedFetch('/api/v1/auth/me', { method: 'GET' });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as { user: UserProfile };
    return data.user;
  },

  async updateBaseCurrency(baseCurrency: string): Promise<UserProfile> {
    const res = await authenticatedFetch('/api/v1/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({ base_currency: baseCurrency }),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as { user: UserProfile };
    return data.user;
  },

  async requestPasswordReset(email: string): Promise<string> {
    const res = await fetch(`${API_BASE_URL}/api/v1/auth/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as { message: string };
    return data.message;
  },

  async confirmPasswordReset(token: string, newPassword: string): Promise<string> {
    const res = await fetch(`${API_BASE_URL}/api/v1/auth/password-reset/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, new_password: newPassword }),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as { message: string };
    return data.message;
  },

  async sync(payload: SyncRequest): Promise<SyncResponse> {
    const res = await authenticatedFetch('/api/v1/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    return (await res.json()) as SyncResponse;
  },
};
