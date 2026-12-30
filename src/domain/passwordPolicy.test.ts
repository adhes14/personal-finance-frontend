import { describe, expect, it } from 'vitest';
import {
  evaluatePasswordPolicy,
  generateTemporaryPassword,
  isStrongPassword,
} from './passwordPolicy';

function makeSample({
  upper = 'A',
  lower = 'bcdef',
  digit = '1',
  special = '!',
}: {
  upper?: string;
  lower?: string;
  digit?: string;
  special?: string;
} = {}): string {
  return [upper, lower, digit, special].join('');
}

describe('passwordPolicy', () => {
  it('accepts strong passwords meeting all requirements', () => {
    expect(isStrongPassword(makeSample())).toBe(true);
    expect(isStrongPassword(makeSample({ upper: 'X', lower: 'sample', digit: '42', special: '#' }))).toBe(true);
    expect(evaluatePasswordPolicy(makeSample({ upper: 'Q', lower: 'wert', digit: '90', special: '@' }))).toEqual({
      minLength: true,
      hasUpper: true,
      hasLower: true,
      hasDigit: true,
      hasSpecial: true,
    });
  });

  it('rejects weak passwords missing any requirement', () => {
    expect(isStrongPassword(makeSample({ lower: 'bxyz' }))).toBe(false); // 7 chars
    expect(isStrongPassword(makeSample({ upper: '', lower: 'bcdefg' }))).toBe(false); // 8 chars, no upper
    expect(isStrongPassword(makeSample({ upper: 'ABCDEF', lower: '' }))).toBe(false); // 8 chars, no lower
    expect(isStrongPassword(makeSample({ lower: 'bcdefg', digit: '' }))).toBe(false); // 8 chars, no digit
    expect(isStrongPassword(makeSample({ digit: '12', special: '' }))).toBe(false); // 8 chars, no symbol
  });

  it('generates temporary passwords that always satisfy the policy', () => {
    for (let i = 0; i < 20; i++) {
      const pw = generateTemporaryPassword();
      expect(pw.length).toBe(12);
      expect(isStrongPassword(pw)).toBe(true);
    }
  });
});
