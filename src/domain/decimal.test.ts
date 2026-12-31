import { describe, expect, it } from 'vitest';
import type { ExchangeRate } from '../types/domain';
import {
  convertToBaseCurrency,
  formatAmount,
  formatDecimalForInput,
  normalizeDecimalString,
  resolveExchangeRate,
  validateDecimalInput,
} from './decimal';

function makeRate(
  from: string,
  to: string,
  rate: string,
  effectiveDate: string,
  updatedAt = effectiveDate,
  deletedAt: string | null = null,
): ExchangeRate {
  return {
    id: crypto.randomUUID(),
    user_id: 'u1',
    from_unit: from,
    to_unit: to,
    rate,
    effective_date: effectiveDate,
    created_at: effectiveDate,
    updated_at: updatedAt,
    deleted_at: deletedAt,
  };
}

describe('decimal utilities', () => {
  it('validates decimal places up to 8 and enforces sign/zero options', () => {
    expect(validateDecimalInput('123.45', 2)).toBeNull();
    expect(validateDecimalInput('5.00000000', 2)).toBeNull();
    expect(validateDecimalInput('5.50000000', 2)).toBeNull();
    expect(validateDecimalInput('10.00', 0)).toBeNull();
    expect(validateDecimalInput('123.456', 2)).toContain('Maximum 2');
    expect(validateDecimalInput('0.12345678', 8)).toBeNull();
    expect(validateDecimalInput('0.123456789', 8)).toContain('Maximum 8');
    expect(validateDecimalInput('10', 0)).toBeNull();
    expect(validateDecimalInput('10.5', 0)).toContain('whole numbers only');
    expect(validateDecimalInput('-5', 2, { allowNegative: false })).not.toBeNull();
    expect(validateDecimalInput('0', 2, { allowZero: false })).not.toBeNull();
    expect(validateDecimalInput('', 2)).not.toBeNull();
    // Decimal / ambiguous commas must be rejected instead of silently stripped
    expect(validateDecimalInput('100,50', 2)).toContain('period (.)');
    expect(validateDecimalInput('1,500', 2)).toContain('period (.)');
    expect(validateDecimalInput('1.234,50', 2)).toContain('period (.)');
    expect(validateDecimalInput('1,234.50', 2)).toBeNull();
  });

  it('formats decimal values cleanly for input editing', () => {
    expect(formatDecimalForInput('5.00000000', 2)).toBe('5');
    expect(formatDecimalForInput('5.50000000', 2)).toBe('5.5');
    expect(formatDecimalForInput('5.25000000', 2)).toBe('5.25');
    expect(formatDecimalForInput('100', 2)).toBe('100');
    expect(formatDecimalForInput('100.00', 2)).toBe('100');
    expect(formatDecimalForInput('0.00150000', 8)).toBe('0.0015');
    expect(formatDecimalForInput('0.12345678', 8)).toBe('0.12345678');
    expect(formatDecimalForInput('-0.00000000', 2)).toBe('0');
    expect(formatDecimalForInput('-12.3000', 2)).toBe('-12.3');
    expect(formatDecimalForInput('5.12500000', 2)).toBe('5.125');
    expect(formatDecimalForInput(1e-7, 8)).toBe('0.0000001');
    expect(formatDecimalForInput(null)).toBe('');
    expect(formatDecimalForInput(undefined)).toBe('');
    expect(formatDecimalForInput('')).toBe('');
  });

  it('normalizes and formats amounts accurately', () => {
    expect(normalizeDecimalString('12.5', 2)).toBe('12.50');
    expect(normalizeDecimalString('0.00012345', 8)).toBe('0.00012345');
    expect(normalizeDecimalString('-0', 2)).toBe('0.00');
    expect(formatAmount('1234.5', 2, 'usd')).toBe('1,234.50 USD');
    expect(formatAmount('0.12345678', 8, 'BTC')).toBe('0.12345678 BTC');
  });

  it('resolves identity, direct, inverse, and latest rates ignoring deleted rows', () => {
    const rates: ExchangeRate[] = [
      makeRate('USD', 'BOB', '6.86', '2025-01-01T00:00:00Z'),
      makeRate('USD', 'BOB', '6.96', '2026-01-01T00:00:00Z'),
      makeRate('USD', 'BOB', '9.99', '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z', '2026-06-02T00:00:00Z'),
      makeRate('BTC', 'USD', '95000', '2026-01-10T00:00:00Z'),
    ];

    expect(resolveExchangeRate('USD', 'usd', rates)).toEqual({ rate: 1, source: 'identity' });

    const direct = resolveExchangeRate('USD', 'BOB', rates);
    expect(direct.source).toBe('direct');
    expect(direct.rate).toBeCloseTo(6.96, 6);

    const inverse = resolveExchangeRate('BOB', 'USD', rates);
    expect(inverse.source).toBe('inverse');
    expect(inverse.rate).toBeCloseTo(1 / 6.96, 8);

    const missing = resolveExchangeRate('EUR', 'USD', rates);
    expect(missing.source).toBe('missing');
    expect(missing.rate).toBeNull();
  });

  it('converts amounts to base currency and flags missing rates', () => {
    const rates: ExchangeRate[] = [makeRate('BTC', 'USD', '100000', '2026-01-01T00:00:00Z')];

    const ok = convertToBaseCurrency('0.25', 'BTC', 'USD', rates);
    expect(ok.missingRate).toBe(false);
    expect(ok.converted).toBeCloseTo(25000, 2);

    const missing = convertToBaseCurrency('100', 'EUR', 'USD', rates);
    expect(missing.missingRate).toBe(true);
    expect(missing.converted).toBeNull();
  });
});
