import { formatDotDate, parseDotDate } from './date-adapter';

describe('dot date format', () => {
  it('writes dd.mm.yyyy', () => {
    expect(formatDotDate(new Date(2026, 10, 4))).toBe('04.11.2026');
  });
  it('reads dotted, slashed and short-year dates', () => {
    expect(parseDotDate('24.11.2026')?.getTime()).toBe(new Date(2026, 10, 24).getTime());
    expect(parseDotDate('5/1/26')?.getTime()).toBe(new Date(2026, 0, 5).getTime());
    expect(parseDotDate('31.02.2026')).toBeNull();
    expect(parseDotDate('Nov 5')).toBeUndefined();
  });
});
