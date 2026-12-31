import { getIntlLocale, t } from '../i18n';
import type { ExchangeRate } from '../types/domain';

export interface DecimalValidationOptions {
  allowNegative?: boolean;
  allowZero?: boolean;
}

export function clampPrecision(precision: number): number {
  if (!Number.isFinite(precision)) return 2;
  return Math.max(0, Math.min(8, Math.trunc(precision)));
}

/**
 * Validates a decimal string against sign, zero, and fractional digit constraints (0-8).
 * Returns an error message string if invalid, or null if valid.
 */
export function validateDecimalInput(
  raw: string,
  maxDecimals: number,
  options: DecimalValidationOptions = {},
): string | null {
  const { allowNegative = true, allowZero = true } = options;
  const rawTrimmed = raw.trim();
  if (!rawTrimmed) {
    return t('validation.invalidNumber');
  }

  if (rawTrimmed.includes(',')) {
    const validThousandsWithDot = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(rawTrimmed);
    if (!rawTrimmed.includes('.') || !validThousandsWithDot) {
      return t('validation.useDotForDecimals');
    }
  }

  const trimmed = rawTrimmed.replace(/,/g, '');

  const pattern = allowNegative ? /^-?\d+(?:\.\d+)?$/ : /^\d+(?:\.\d+)?$/;
  if (!pattern.test(trimmed)) {
    return allowNegative
      ? t('validation.digitsOptionalDecimal')
      : t('validation.nonNegativeNumber');
  }

  const maxDec = clampPrecision(maxDecimals);
  const parts = trimmed.split('.');
  const significantFrac = parts[1] ? parts[1].replace(/0+$/, '') : '';
  if (significantFrac.length > maxDec) {
    return maxDec === 0
      ? t('validation.wholeNumbersOnly')
      : t(maxDec === 1 ? 'validation.maxDecimalsOne' : 'validation.maxDecimalsMany', { max: maxDec });
  }

  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric)) {
    return t('validation.outOfRange');
  }
  if (!allowZero && numeric === 0) {
    return t('validation.mustBePositive');
  }
  if (!allowNegative && numeric < 0) {
    return t('validation.cannotBeNegative');
  }

  return null;
}

/**
 * Normalizes a validated decimal string to an exact fixed-scale string without
 * scientific notation, preserving precision up to 8 decimal places.
 */
export function normalizeDecimalString(raw: string, precision: number): string {
  const maxDec = clampPrecision(precision);
  const cleaned = raw.trim().replace(/,/g, '');
  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric)) {
    return (0).toFixed(maxDec);
  }
  const normalized = Object.is(numeric, -0) ? 0 : numeric;
  return normalized.toFixed(maxDec);
}

/**
 * Formats a decimal value for editing inside an <input>, stripping insignificant
 * trailing fractional zeros (e.g. "5.00000000" -> "5", "5.50000000" -> "5.5",
 * "0.00150000" -> "0.0015") without silently rounding significant digits.
 */
export function formatDecimalForInput(
  raw: string | number | null | undefined,
  maxPrecision?: number,
): string {
  if (raw === null || raw === undefined) return '';
  const cleaned = String(raw).trim().replace(/,/g, '');
  if (!cleaned) return '';

  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    const isNegative = cleaned.startsWith('-');
    const unsigned = isNegative ? cleaned.slice(1) : cleaned;
    const [intPartRaw, fracPartRaw = ''] = unsigned.split('.');
    const intPart = intPartRaw.replace(/^0+(?=\d)/, '') || '0';
    const fracPart = fracPartRaw.replace(/0+$/, '');
    if (intPart === '0' && fracPart === '') return '0';
    const body = fracPart ? `${intPart}.${fracPart}` : intPart;
    return isNegative ? `-${body}` : body;
  }

  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric)) return cleaned;
  if (numeric === 0 || Object.is(numeric, -0)) return '0';

  const maxDec = clampPrecision(maxPrecision ?? 8);
  return numeric.toFixed(maxDec).replace(/(\.\d*?[1-9])0+$/u, '$1').replace(/\.0+$/u, '');
}

/**
 * Formats a numeric string or number with grouping separators and exact precision
 * using the active UI locale.
 */
export function formatAmount(value: string | number, precision: number, unit?: string): string {
  const maxDec = clampPrecision(precision);
  const numeric = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''));
  const safe = Number.isFinite(numeric) ? (Object.is(numeric, -0) ? 0 : numeric) : 0;

  const formatted = new Intl.NumberFormat(getIntlLocale(), {
    minimumFractionDigits: maxDec,
    maximumFractionDigits: maxDec,
  }).format(safe);

  return unit ? `${formatted} ${unit.toUpperCase()}` : formatted;
}

export function formatRatePreview(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '—';
  const maxFrac = rate >= 100 ? 4 : rate >= 1 ? 6 : 8;
  return new Intl.NumberFormat(getIntlLocale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxFrac,
  }).format(rate);
}

export interface ExchangeRateResolution {
  rate: number | null;
  source: 'identity' | 'direct' | 'inverse' | 'missing';
  record?: ExchangeRate;
}

/**
 * Resolves the latest manual exchange rate from `fromUnit` to `toUnit`.
 * Picks the most recent record by effective_date (then updated_at) and
 * automatically computes the inverse rate (1 / rate) if only the opposite pair exists.
 */
export function resolveExchangeRate(
  fromUnit: string,
  toUnit: string,
  rates: ExchangeRate[],
): ExchangeRateResolution {
  const from = fromUnit.trim().toUpperCase();
  const to = toUnit.trim().toUpperCase();

  if (!from || !to) {
    return { rate: null, source: 'missing' };
  }
  if (from === to) {
    return { rate: 1, source: 'identity' };
  }

  interface Candidate {
    rate: number;
    source: 'direct' | 'inverse';
    record: ExchangeRate;
    effectiveMs: number;
    updatedMs: number;
  }

  const candidates: Candidate[] = [];

  for (const r of rates) {
    if (r.deleted_at !== null) continue;
    const rf = r.from_unit.trim().toUpperCase();
    const rt = r.to_unit.trim().toUpperCase();
    const value = Number(r.rate);
    if (!Number.isFinite(value) || value <= 0) continue;

    const effectiveMs = Date.parse(r.effective_date) || 0;
    const updatedMs = Date.parse(r.updated_at) || 0;

    if (rf === from && rt === to) {
      candidates.push({ rate: value, source: 'direct', record: r, effectiveMs, updatedMs });
    } else if (rf === to && rt === from) {
      candidates.push({ rate: 1 / value, source: 'inverse', record: r, effectiveMs, updatedMs });
    }
  }

  if (candidates.length === 0) {
    return { rate: null, source: 'missing' };
  }

  candidates.sort((a, b) => {
    if (b.effectiveMs !== a.effectiveMs) return b.effectiveMs - a.effectiveMs;
    if (b.updatedMs !== a.updatedMs) return b.updatedMs - a.updatedMs;
    if (a.source !== b.source) return a.source === 'direct' ? -1 : 1;
    return 0;
  });

  const best = candidates[0];
  return {
    rate: best.rate,
    source: best.source,
    record: best.record,
  };
}

export interface BaseConversionResult {
  converted: number | null;
  rateUsed: number | null;
  source: ExchangeRateResolution['source'];
  missingRate: boolean;
}

export function convertToBaseCurrency(
  amount: string | number,
  fromUnit: string,
  baseCurrency: string,
  rates: ExchangeRate[],
): BaseConversionResult {
  const num = typeof amount === 'number' ? amount : Number(String(amount).replace(/,/g, ''));
  const resolved = resolveExchangeRate(fromUnit, baseCurrency, rates);

  if (resolved.rate === null || !Number.isFinite(num)) {
    return {
      converted: null,
      rateUsed: resolved.rate,
      source: resolved.source,
      missingRate: resolved.rate === null,
    };
  }

  return {
    converted: num * resolved.rate,
    rateUsed: resolved.rate,
    source: resolved.source,
    missingRate: false,
  };
}
