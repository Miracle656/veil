import { SNOWFLAKE_COUNT, isFestiveSeason, snowColour, snowflakes } from '../festive';

const on = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0);

describe('isFestiveSeason', () => {
  it.each([
    ['1 December', on(2026, 12, 1)],
    ['Christmas Day', on(2026, 12, 25)],
    ['New Year’s Eve', on(2026, 12, 31)],
    ['New Year’s Day', on(2027, 1, 1)],
    ['6 January', on(2027, 1, 6)],
  ])('is on for %s', (_label, date) => {
    expect(isFestiveSeason(date)).toBe(true);
  });

  it.each([
    ['30 November', on(2026, 11, 30)],
    ['7 January', on(2027, 1, 7)],
    ['the middle of the year', on(2027, 6, 15)],
    ['the end of January', on(2027, 1, 31)],
  ])('is off for %s', (_label, date) => {
    expect(isFestiveSeason(date)).toBe(false);
  });

  it('comes back the next December without a new build', () => {
    expect(isFestiveSeason(on(2027, 12, 10))).toBe(true);
  });
});

describe('snowflakes', () => {
  const flakes = snowflakes();

  it('draws the same sky every time', () => {
    expect(snowflakes()).toEqual(flakes);
    expect(flakes).toHaveLength(SNOWFLAKE_COUNT);
  });

  it('keeps every flake on the screen, small, and never fully solid', () => {
    for (const f of flakes) {
      expect(f.x).toBeGreaterThanOrEqual(0);
      expect(f.x).toBeLessThan(1);
      expect(f.y).toBeGreaterThanOrEqual(0);
      expect(f.y).toBeLessThan(0.9);
      expect(f.size).toBeGreaterThanOrEqual(2);
      expect(f.size).toBeLessThanOrEqual(6);
      expect(f.opacity).toBeGreaterThan(0.3);
      expect(f.opacity).toBeLessThan(0.9);
    }
  });

  it('falls gently: no flake crosses more than a sixth of the screen', () => {
    for (const f of flakes) {
      expect(f.fall).toBeGreaterThan(0);
      expect(f.fall).toBeLessThan(1 / 6);
      expect(Math.abs(f.drift)).toBeLessThanOrEqual(9);
    }
  });

  it('is spread across the screen, not bunched in one place', () => {
    const left = flakes.filter((f) => f.x < 0.5).length;
    expect(left).toBeGreaterThan(SNOWFLAKE_COUNT * 0.25);
    expect(left).toBeLessThan(SNOWFLAKE_COUNT * 0.75);
    const top = flakes.filter((f) => f.y < 0.45).length;
    expect(top).toBeGreaterThan(SNOWFLAKE_COUNT * 0.25);
    expect(top).toBeLessThan(SNOWFLAKE_COUNT * 0.75);
  });

  it('gives a different sky for a different seed, and as many flakes as asked', () => {
    expect(snowflakes(SNOWFLAKE_COUNT, 7)).not.toEqual(flakes);
    expect(snowflakes(5)).toHaveLength(5);
    expect(snowflakes(0)).toEqual([]);
  });
});

describe('snowColour', () => {
  it('is never the same as the background it falls on', () => {
    expect(snowColour('dark').toUpperCase()).not.toBe('#0F0F0F');
    expect(snowColour('light').toUpperCase()).not.toBe('#FFFFFF');
  });
});

describe('isAirtimeFeeFree', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { isAirtimeFeeFree, AIRTIME_CAMPAIGN } = require('../festive') as typeof import('../festive');

  it('is on for every day of December', () => {
    expect(isAirtimeFeeFree(on(2026, 12, 1))).toBe(true);
    expect(isAirtimeFeeFree(on(2026, 12, 31))).toBe(true);
  });

  it('is off the day before and the day after, so it ends by itself', () => {
    expect(isAirtimeFeeFree(on(2026, 11, 30))).toBe(false);
    expect(isAirtimeFeeFree(on(2027, 1, 1))).toBe(false);
    // The snow carries on to 6 January; the fee waiver does not.
    expect(isFestiveSeason(on(2027, 1, 3))).toBe(true);
    expect(isAirtimeFeeFree(on(2027, 1, 3))).toBe(false);
  });

  it('promises only what the campaign gives', () => {
    const words = Object.values(AIRTIME_CAMPAIGN).join(' ');
    expect(words).toMatch(/No Veil fee on airtime/);
    expect(words).toMatch(/first 100/);
    expect(words).not.toMatch(/cashback|win|prize|draw|raffle/i);
  });
});
