import { REFRESH_TOKEN_KEY } from '../db/wipe';
import type {
  AccessRequestItem,
  AdminDashboardData,
  CreateAdminUserInput,
  TemporaryPasswordResult,
  UpdateAdminUserInput,
} from '../types/admin';
import type { ParseAudioMetadata, ParseAudioResponse } from '../types/ai';
import type { AIStatus, AuthResponse, UserProfile } from '../types/domain';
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
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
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
    const data = await this.meWithMeta();
    return data.user;
  },

  async meWithMeta(): Promise<{ user: UserProfile; ai_configured?: boolean; ai_status?: AIStatus }> {
    const res = await authenticatedFetch('/api/v1/auth/me', { method: 'GET' });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    return (await res.json()) as { user: UserProfile; ai_configured?: boolean; ai_status?: AIStatus };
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

  async requestAccess(
    email: string,
    fullName: string,
    baseCurrency: string,
    note: string,
    locale?: string,
  ): Promise<{ message: string; request: AccessRequestItem }> {
    const res = await fetch(`${API_BASE_URL}/api/v1/auth/access-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        full_name: fullName,
        base_currency: baseCurrency,
        locale,
        note,
      }),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    return (await res.json()) as { message: string; request: AccessRequestItem };
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<AuthResponse> {
    const res = await authenticatedFetch('/api/v1/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: newPassword,
      }),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as AuthResponse;
    applySession(data);
    return data;
  },

  async getAdminDashboard(): Promise<AdminDashboardData> {
    const res = await authenticatedFetch('/api/v1/admin/dashboard', { method: 'GET' });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    return (await res.json()) as AdminDashboardData;
  },

  async listAccessRequests(status = 'all'): Promise<AccessRequestItem[]> {
    const params = new URLSearchParams();
    if (status && status !== 'all') params.set('status', status);
    const qs = params.toString();
    const res = await authenticatedFetch(`/api/v1/admin/access-requests${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as { requests: AccessRequestItem[] };
    return data.requests ?? [];
  },

  async approveAccessRequest(
    id: string,
    payload: { temporary_password?: string; role?: 'user' | 'admin' },
  ): Promise<TemporaryPasswordResult> {
    const res = await authenticatedFetch(`/api/v1/admin/access-requests/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    return (await res.json()) as TemporaryPasswordResult;
  },

  async rejectAccessRequest(id: string, reason: string): Promise<AccessRequestItem> {
    const res = await authenticatedFetch(`/api/v1/admin/access-requests/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as { request: AccessRequestItem };
    return data.request;
  },

  async listAdminUsers(filters: { q?: string; status?: string; role?: string } = {}): Promise<UserProfile[]> {
    const params = new URLSearchParams();
    if (filters.q?.trim()) params.set('q', filters.q.trim());
    if (filters.status && filters.status !== 'all') params.set('status', filters.status);
    if (filters.role && filters.role !== 'all') params.set('role', filters.role);
    const qs = params.toString();
    const res = await authenticatedFetch(`/api/v1/admin/users${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as { users: UserProfile[] };
    return data.users ?? [];
  },

  async createAdminUser(input: CreateAdminUserInput): Promise<TemporaryPasswordResult> {
    const res = await authenticatedFetch('/api/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    return (await res.json()) as TemporaryPasswordResult;
  },

  async updateAdminUser(id: string, input: UpdateAdminUserInput): Promise<UserProfile> {
    const res = await authenticatedFetch(`/api/v1/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    const data = (await res.json()) as { user: UserProfile };
    return data.user;
  },

  async resetAdminUserPassword(
    id: string,
    temporaryPassword?: string,
  ): Promise<TemporaryPasswordResult> {
    const res = await authenticatedFetch(`/api/v1/admin/users/${encodeURIComponent(id)}/reset-password`, {
      method: 'POST',
      body: JSON.stringify(temporaryPassword ? { temporary_password: temporaryPassword } : {}),
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    return (await res.json()) as TemporaryPasswordResult;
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

  async parseAudioTransactionsWithAi(
    audio: Blob,
    metadata: ParseAudioMetadata,
  ): Promise<ParseAudioResponse> {
    const extension = audio.type.includes('mp4')
      ? 'm4a'
      : audio.type.includes('ogg')
        ? 'ogg'
        : 'webm';
    const formData = new FormData();
    formData.append('audio', audio, `recording.${extension}`);
    formData.append('metadata', JSON.stringify(metadata));

    const res = await authenticatedFetch('/api/v1/ai/parse-audio', {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status);
    }
    return (await res.json()) as ParseAudioResponse;
  },
};
