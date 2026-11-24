import { formatPhone, isValidPhone } from './phone';

describe('phone', () => {
  it('formats Uzbek numbers however they were typed', () => {
    expect(formatPhone('901234567')).toBe('+998 90 123 45 67');
    expect(formatPhone('+998 (90) 123-45-67')).toBe('+998 90 123 45 67');
    expect(formatPhone('')).toBe('');
  });
  it('rejects a number that is too short or too long', () => {
    expect(isValidPhone('90123')).toBe(false);
    expect(isValidPhone('+99890123456789')).toBe(false);
    expect(isValidPhone('+998901234567')).toBe(true);
    expect(isValidPhone('+7 916 123 45 67')).toBe(true);
    expect(isValidPhone('')).toBe(true);
  });
});
