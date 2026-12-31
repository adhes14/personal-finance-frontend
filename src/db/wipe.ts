import { db, type FinanceDatabase } from './database';

export const USER_SESSION_KEY = 'pf_user_session';
export const REFRESH_TOKEN_KEY = 'pf_refresh_token';
export const AI_CONFIGURED_KEY = 'pf_ai_configured';
export const AI_STATUS_KEY = 'pf_ai_status';

/**
 * Immediately wipes all IndexedDB stores and cached user session data.
 * Called on logout to protect user privacy on shared devices.
 */
export async function wipeLocalDatabase(database: FinanceDatabase = db): Promise<void> {
  await database.transaction('rw', database.tables, async () => {
    await Promise.all(database.tables.map((table) => table.clear()));
  });

  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(USER_SESSION_KEY);
    window.localStorage.removeItem(REFRESH_TOKEN_KEY);
    window.localStorage.removeItem(AI_CONFIGURED_KEY);
    window.localStorage.removeItem(AI_STATUS_KEY);
  }
}
