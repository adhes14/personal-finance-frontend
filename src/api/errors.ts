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
export function getErrorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (err instanceof ApiError) {
    const clean = sanitizeSingleLine(err.message);
    return clean || fallback;
  }

  if (err instanceof TypeError) {
    return 'Unable to reach the server. Please check your connection.';
  }

  if (err instanceof Error) {
    const clean = sanitizeSingleLine(err.message);
    return clean || fallback;
  }

  if (typeof err === 'string') {
    const clean = sanitizeSingleLine(err);
    return clean || fallback;
  }

  return fallback;
}

function sanitizeSingleLine(raw: string): string {
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? '';
  if (!firstLine) {
    return '';
  }
  if (/^(failed to fetch|networkerror|load failed)/i.test(firstLine)) {
    return 'Unable to reach the server. Please check your connection.';
  }
  return firstLine;
}
