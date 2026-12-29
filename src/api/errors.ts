import { t } from '../i18n';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/**
 * Extracts a single clean, user-facing message from any thrown error,
 * stripping multi-line traces or low-level fetch noise.
 */
export function getErrorMessage(err: unknown, fallback?: string): string {
  const defaultFallback = fallback ?? t('error.generic');

  if (err instanceof ApiError) {
    const clean = sanitizeSingleLine(err.message);
    return clean || defaultFallback;
  }

  if (err instanceof TypeError) {
    return t('error.network');
  }

  if (err instanceof Error) {
    const clean = sanitizeSingleLine(err.message);
    return clean || defaultFallback;
  }

  if (typeof err === 'string') {
    const clean = sanitizeSingleLine(err);
    return clean || defaultFallback;
  }

  return defaultFallback;
}

function sanitizeSingleLine(raw: string): string {
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? '';
  if (!firstLine) {
    return '';
  }
  if (/^(failed to fetch|networkerror|load failed)/i.test(firstLine)) {
    return t('error.network');
  }
  return firstLine;
}
