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

    expect(resolveExchangeRate('USD', 'usd', rates)).toEqual({
      rate: 1,
      source: 'identity',
      path: ['USD'],
    });

    const direct = resolveExchangeRate('USD', 'BOB', rates);
    expect(direct.source).toBe('direct');
    expect(direct.rate).toBeCloseTo(6.96, 6);
    expect(direct.path).toEqual(['USD', 'BOB']);

    const inverse = resolveExchangeRate('BOB', 'USD', rates);
    expect(inverse.source).toBe('inverse');
    expect(inverse.rate).toBeCloseTo(1 / 6.96, 8);
    expect(inverse.path).toEqual(['BOB', 'USD']);

    const missing = resolveExchangeRate('EUR', 'USD', rates);
    expect(missing.source).toBe('missing');
    expect(missing.rate).toBeNull();
  });

  it('resolves indirect 2-hop rates (e.g. ADA -> USD -> BOB) and converts to base currency', () => {
    const rates: ExchangeRate[] = [
      makeRate('BOB', 'USD', String(1 / 6.96), '2026-01-01T00:00:00Z'),
      makeRate('ADA', 'USD', '0.75', '2026-01-10T00:00:00Z'),
    ];

    const resolved = resolveExchangeRate('ADA', 'BOB', rates);
    expect(resolved.source).toBe('indirect');
    expect(resolved.path).toEqual(['ADA', 'USD', 'BOB']);
    expect(resolved.rate).toBeCloseTo(0.75 * 6.96, 6);
    expect(resolved.records).toHaveLength(2);

    const conv = convertToBaseCurrency('100', 'ADA', 'BOB', rates);
    expect(conv.missingRate).toBe(false);
    expect(conv.source).toBe('indirect');
    expect(conv.converted).toBeCloseTo(522, 4);
  });

  it('resolves 3-hop chains and respects maxHops limit', () => {
    const rates: ExchangeRate[] = [
      makeRate('XYZ', 'USDT', '2', '2026-01-01T00:00:00Z'),
      makeRate('USDT', 'USD', '1', '2026-01-01T00:00:00Z'),
      makeRate('USD', 'BOB', '6.96', '2026-01-01T00:00:00Z'),
      makeRate('ABC', 'XYZ', '3', '2026-01-01T00:00:00Z'),
      makeRate('DEF', 'ABC', '4', '2026-01-01T00:00:00Z'),
    ];

    const threeHop = resolveExchangeRate('XYZ', 'BOB', rates);
    expect(threeHop.source).toBe('indirect');
    expect(threeHop.path).toEqual(['XYZ', 'USDT', 'USD', 'BOB']);
    expect(threeHop.rate).toBeCloseTo(13.92, 6);

    const fourHop = resolveExchangeRate('ABC', 'BOB', rates);
    expect(fourHop.source).toBe('indirect');
    expect(fourHop.path).toEqual(['ABC', 'XYZ', 'USDT', 'USD', 'BOB']);
    expect(fourHop.rate).toBeCloseTo(41.76, 6);

    const fiveHop = resolveExchangeRate('DEF', 'BOB', rates);
    expect(fiveHop.source).toBe('missing');
    expect(fiveHop.rate).toBeNull();

    const customMax = resolveExchangeRate('XYZ', 'BOB', rates, { maxHops: 2 });
    expect(customMax.source).toBe('missing');
  });

  it('prefers direct/inverse rates over newer indirect paths and shortest paths over longer ones', () => {
    const rates: ExchangeRate[] = [
      makeRate('ADA', 'BOB', '5.50', '2025-01-01T00:00:00Z'),
      makeRate('ADA', 'USD', '0.75', '2026-06-01T00:00:00Z'),
      makeRate('USD', 'BOB', '6.96', '2026-06-01T00:00:00Z'),
      makeRate('SOL', 'USDC', '150', '2026-06-01T00:00:00Z'),
      makeRate('USDC', 'USD', '1', '2026-06-01T00:00:00Z'),
      makeRate('SOL', 'EUR', '140', '2026-06-01T00:00:00Z'),
      makeRate('EUR', 'BOB', '7.50', '2026-06-01T00:00:00Z'),
    ];

    const directWins = resolveExchangeRate('ADA', 'BOB', rates);
    expect(directWins.source).toBe('direct');
    expect(directWins.rate).toBeCloseTo(5.5, 6);

    const shortestWins = resolveExchangeRate('SOL', 'BOB', rates);
    expect(shortestWins.source).toBe('indirect');
    expect(shortestWins.path).toEqual(['SOL', 'EUR', 'BOB']);
    expect(shortestWins.rate).toBeCloseTo(140 * 7.5, 6);
  });

  it('tie-breaks equal-length paths by freshest oldest leg then fewest inversions', () => {
    const byFreshness: ExchangeRate[] = [
      makeRate('ADA', 'USD', '0.75', '2026-05-01T00:00:00Z'),
      makeRate('USD', 'BOB', '6.96', '2026-01-01T00:00:00Z'), // oldest leg: Jan
      makeRate('ADA', 'EUR', '0.70', '2026-03-01T00:00:00Z'),
      makeRate('EUR', 'BOB', '7.60', '2026-03-01T00:00:00Z'), // oldest leg: Mar (fresher!)
    ];

    const freshWinner = resolveExchangeRate('ADA', 'BOB', byFreshness);
    expect(freshWinner.source).toBe('indirect');
    expect(freshWinner.path).toEqual(['ADA', 'EUR', 'BOB']);
    expect(freshWinner.rate).toBeCloseTo(0.7 * 7.6, 6);

    const byInversions: ExchangeRate[] = [
      makeRate('ADA', 'USD', '0.75', '2026-03-01T00:00:00Z'),
      makeRate('BOB', 'USD', String(1 / 6.96), '2026-03-01T00:00:00Z'), // 1 inversion
      makeRate('ADA', 'EUR', '0.70', '2026-03-01T00:00:00Z'),
      makeRate('EUR', 'BOB', '7.60', '2026-03-01T00:00:00Z'), // 0 inversions
    ];

    const invWinner = resolveExchangeRate('ADA', 'BOB', byInversions);
    expect(invWinner.source).toBe('indirect');
    expect(invWinner.path).toEqual(['ADA', 'EUR', 'BOB']);
  });

  it('handles cycles, deleted records, and non-positive rates safely without infinite loops', () => {
    const rates: ExchangeRate[] = [
      makeRate('AAA', 'BBB', '2', '2026-01-01T00:00:00Z'),
      makeRate('BBB', 'CCC', '3', '2026-01-01T00:00:00Z'),
      makeRate('CCC', 'AAA', String(1 / 6), '2026-01-01T00:00:00Z'),
      makeRate('CCC', 'ZZZ', '10', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z'),
      makeRate('BBB', 'ZZZ', '0', '2026-01-01T00:00:00Z'),
      makeRate('ZZZ', 'BOB', '6.96', '2026-01-01T00:00:00Z'),
    ];

    const res = resolveExchangeRate('AAA', 'BOB', rates);
    expect(res.source).toBe('missing');
    expect(res.rate).toBeNull();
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
