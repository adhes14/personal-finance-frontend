import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REFRESH_TOKEN_KEY } from '../db/wipe';
import { EMPTY_SYNC_PAYLOAD } from '../types/sync';
import {
  apiClient,
  clearAuthTokens,
  getAccessToken,
  getErrorMessage,
  onSessionExpired,
  setAccessToken,
} from './client';

const SAMPLE_USER = {
  id: '11111111-1111-1111-1111-111111111111',
  email: 'user@example.com',
  base_currency: 'BOB',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

describe('apiClient refresh and error handling', () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearAuthTokens();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearAuthTokens();
  });

  it('refreshes using stored refresh_token body fallback and retries sync request after 401', async () => {
    setAccessToken('expired-access');
    window.localStorage.setItem(REFRESH_TOKEN_KEY, 'old-refresh-token');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/sync')) {
        const headers = new Headers(init?.headers);
        if (headers.get('Authorization') === 'Bearer expired-access') {
          return new Response(JSON.stringify({ error: 'invalid or expired access token' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        expect(headers.get('Authorization')).toBe('Bearer fresh-access');
        return new Response(
          JSON.stringify({
            server_time: '2026-01-02T00:00:00.000Z',
            pull: EMPTY_SYNC_PAYLOAD(),
            stats: { pushed_accepted: 0, pushed_ignored: 0, pulled_total: 0 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/api/v1/auth/refresh')) {
        expect(JSON.parse(String(init?.body))).toEqual({ refresh_token: 'old-refresh-token' });
        return new Response(
          JSON.stringify({
            access_token: 'fresh-access',
            refresh_token: 'new-refresh-token',
            user: SAMPLE_USER,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await apiClient.sync({ last_synced_at: null, push: EMPTY_SYNC_PAYLOAD() });

    expect(res.server_time).toBe('2026-01-02T00:00:00.000Z');
    expect(getAccessToken()).toBe('fresh-access');
    expect(window.localStorage.getItem(REFRESH_TOKEN_KEY)).toBe('new-refresh-token');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('clears tokens and emits session expired when refresh returns 401', async () => {
    setAccessToken('expired-access');
    window.localStorage.setItem(REFRESH_TOKEN_KEY, 'revoked-refresh');
    const expiredSpy = vi.fn();
    const unsubscribe = onSessionExpired(expiredSpy);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/sync')) {
        return new Response(JSON.stringify({ error: 'invalid or expired access token' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'invalid or expired refresh token' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      apiClient.sync({ last_synced_at: null, push: EMPTY_SYNC_PAYLOAD() }),
    ).rejects.toThrow('Session expired. Please sign in again.');

    expect(getAccessToken()).toBeNull();
    expect(window.localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
    expect(expiredSpy).toHaveBeenCalledWith('Session expired. Please sign in again.');
    unsubscribe();
  });

  it('preserves stored refresh_token when refresh fails due to network error', async () => {
    window.localStorage.setItem(REFRESH_TOKEN_KEY, 'still-valid-refresh');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );

    const result = await apiClient.refresh();
    expect(result.status).toBe('network');
    expect(window.localStorage.getItem(REFRESH_TOKEN_KEY)).toBe('still-valid-refresh');
  });

  it('returns only a clean single-line message from getErrorMessage', () => {
    expect(getErrorMessage(new TypeError('Failed to fetch'))).toBe(
      'Unable to reach the server. Please check your connection.',
    );
    expect(getErrorMessage(new Error('Invalid email or password\nat line 42'))).toBe(
      'Invalid email or password',
    );
  });
});
