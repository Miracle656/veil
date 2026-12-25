import { FURTHEST, MARKET_ROW, periodsOf, picture, spanWords, type PictureOf } from '../picture';

const HOUR = 3_600_000;
const NOW = 1_766_600_000_000;
/** Two days that end a little lower than the price is now. */
const points = Array.from({ length: 192 }, (_, i) => ({ time: NOW - (192 - i) * 15 * 60_000, average: 0.1161 - 0.0055 * Math.abs(Math.sin(i / 30)) }));
const at = (over: Partial<PictureOf> = {}) =>
  picture({ width: 412, height: 404, small: false, text: 1, long: true, price: 0.12061, points, now: NOW, liquidation: 0.09794, ...over });

describe('the picture of a market', () => {
  it('puts the edge where the money is gone, true to scale', () => {
    // 10x, 5x and 3x are 8.8%, 18.8% and 32.1% away: their distances on the screen are in the same proportion.
    const ten = at({ liquidation: 0.12061 * (1 - 0.088) });
    const five = at({ liquidation: 0.12061 * (1 - 0.188) });
    const three = at({ liquidation: 0.12061 * (1 - FURTHEST) });
    const far = (p: typeof ten) => p.edge - p.y0;
    expect(ten.far || five.far || three.far).toBe(false);
    expect(far(five) / far(ten)).toBeCloseTo(0.188 / 0.088, 5);
    expect(far(three) / far(ten)).toBeCloseTo(FURTHEST / 0.088, 5);
    expect(three.edge).toBeLessThan(404);
  });

  it('draws the line on the same scale as the edge', () => {
    const p = at();
    const low = Math.min(...points.map(({ average }) => average));
    expect(p.lowest - p.y0).toBeCloseTo(((0.12061 - low) / (0.12061 - 0.09794)) * (p.edge - p.y0), 5);
  });

  it('keeps the words about the time clear of the edge, whatever the leverage', () => {
    for (const [height, small, text] of [[404, false, 1], [372, false, 1], [268, true, 1.3]] as const) {
      for (let away = 0.06; away < FURTHEST; away += 0.004) {
        const p = at({ height, small, text, liquidation: 0.12061 * (1 - away) });
        const clear = p.edge <= p.since - 4 || p.edge >= p.since + 18 * text;
        expect([away.toFixed(3), clear]).toEqual([away.toFixed(3), true]);
        expect(p.since + 18 * text).toBeLessThanOrEqual(height);
      }
    }
  });

  it('says so when the edge is too far away to be shown', () => {
    expect(at({ liquidation: 0.06175 })).toMatchObject({ far: true, edge: 404 });
    expect(at({ long: false, liquidation: 0.179 })).toMatchObject({ far: true, edge: MARKET_ROW });
  });

  it('puts the edge of a short above the price', () => {
    const p = at({ long: false, liquidation: 0.14328 });
    expect(p.edge).toBeLessThan(p.y0);
    expect(p.edge).toBeGreaterThan(MARKET_ROW);
    expect(p.far).toBe(false);
  });

  it('ends at the price of now, and keeps price and line under the row with the market', () => {
    // The market fell: most of the line is higher than the price is now.
    const fell = points.map((p, i) => ({ ...p, average: 0.15 - i * 0.00012 }));
    for (const long of [true, false]) {
      for (const [width, height, small] of [[412, 404, false], [412, 268, false], [360, 236, true]] as const) {
        const p = at({ points: fell, long, width, height, small, liquidation: long ? 0.0979 : 0.1433 });
        expect(p.highest).toBeGreaterThanOrEqual(MARKET_ROW);
        expect(p.label).toBeGreaterThanOrEqual(MARKET_ROW - 4);
        expect(p.y0).toBeLessThan(height);
        expect(p.path.endsWith(`L${p.x1.toFixed(1)} ${p.y0.toFixed(1)}`)).toBe(true);
      }
    }
  });

  it('knows nothing it was not told: without a price there is no edge, no dot and no line', () => {
    expect(at({ price: null, points: [], liquidation: null })).toMatchObject({ path: '', edge: 404, dot: false, far: false });
    // What it cost before is still known.
    expect(at({ price: null, liquidation: null }).path).not.toBe('');
    expect(at({ price: null, liquidation: null }).dot).toBe(false);
  });

  it('keeps the figure inside, whatever the height', () => {
    for (const long of [true, false]) {
      for (const height of [236, 268, 340, 404, 500]) {
        const { figure } = at({ height, long, liquidation: long ? 0.098 : 0.143 });
        expect(figure.size).toBeGreaterThanOrEqual(40);
        expect(figure.top).toBeGreaterThanOrEqual(long ? 0 : MARKET_ROW);
        expect(figure.top + figure.size).toBeLessThanOrEqual(height);
      }
    }
  });
});

describe('how far back', () => {
  it('says a stretch of time in words', () => {
    expect(spanWords(200 * 5 * 60_000)).toBe('Last 16 hours');
    expect(spanWords(48 * HOUR)).toBe('Last 2 days');
    expect(spanWords(200 * HOUR)).toBe('Last 8 days');
    expect(spanWords(200 * 24 * HOUR)).toBe('Last 6 months');
  });
  it('offers each stretch once', () => {
    expect(periodsOf('horizon', [300_000, 900_000, 3_600_000, 86_400_000]).map(({ words }) => words)).toEqual(['Last 16 hours', 'Last 2 days', 'Last 8 days', 'Last 6 months']);
    // Reflector keeps two days: its hours are the same two days as its quarters.
    expect(periodsOf('reflector', [300_000, 900_000, 3_600_000]).map(({ words }) => words)).toEqual(['Last 16 hours', 'Last 2 days']);
  });
});
