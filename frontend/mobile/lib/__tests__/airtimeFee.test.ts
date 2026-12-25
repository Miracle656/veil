import { AIRTIME_FEE_FREE_LINE, AIRTIME_FEE_FREE_VALUE, isAirtimeFeeFree } from '../airtimeFee';

const on = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min, 0);

describe('isAirtimeFeeFree', () => {
  it('is on for every day of December 2026, to the last minute', () => {
    expect(isAirtimeFeeFree(on(2026, 12, 1))).toBe(true);
    expect(isAirtimeFeeFree(on(2026, 12, 24))).toBe(true);
    expect(isAirtimeFeeFree(on(2026, 12, 31, 23, 59))).toBe(true);
  });

  it('is off the day before and the day after, so it ends by itself', () => {
    expect(isAirtimeFeeFree(on(2026, 11, 30))).toBe(false);
    expect(isAirtimeFeeFree(on(2027, 1, 1, 0, 0))).toBe(false);
  });

  it('does not come back the next December: it was promised for this one', () => {
    expect(isAirtimeFeeFree(on(2027, 12, 10))).toBe(false);
  });

  it('says what is free and until when, and nothing about a season', () => {
    for (const words of [AIRTIME_FEE_FREE_LINE, AIRTIME_FEE_FREE_VALUE]) {
      expect(words).toMatch(/until 31 December/);
      expect(words).not.toMatch(/christmas|festive|holiday|this december|first 100|win|prize/i);
    }
    expect(AIRTIME_FEE_FREE_LINE).toMatch(/No Veil fee on airtime/);
  });
});
