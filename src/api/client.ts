import type { AuthResponse, UserProfile } from '../types/domain';
import type { SyncRequest, SyncResponse } from '../types/sync';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');

let accessToken: string | null = null;
let refreshInFlight: Promise<AuthResponse | null> | null = null;

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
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

async function attemptRefresh(): Promise<AuthResponse | null> {
  if (refreshInFlight) {
    return refreshInFlight;
  }
  refreshInFlight = (async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        setAccessToken(null);
        return null;
      }
      const data = (await res.json()) as AuthResponse;
      setAccessToken(data.access_token);
      return data;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function authenticatedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let res = await rawFetch(path, init);
  if (res.status === 401) {
    const refreshed = await attemptRefresh();
    if (!refreshed) {
      throw new ApiError('Session expired. Please sign in again.', 401);
    }
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${refreshed.access_token}`);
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
    setAccessToken(data.access_token);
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
    setAccessToken(data.access_token);
    return data;
  },

  async refresh(): Promise<AuthResponse | null> {
    return attemptRefresh();
  },

  async logout(): Promise<void> {
    try {
      await fetch(`${API_BASE_URL}/api/v1/auth/logout`, {
        method: 'POST',
        credentials: 'include',
      });
    } finally {
      setAccessToken(null);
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
