import 'react-native-gesture-handler/jestSetup';

import type { Measures } from '../../kit';
import { amount, barColours, figureWidth, paintAt, placesOf, REACH, rising, T_BASIC, T_DEFI, timeAt } from '../paint';

const phone: Measures = { width: 412, height: 915, top: 48, bottom: 24, threeButtons: false, small: false, narrow: false, text: 1, large: false, between: 843, roomy: true };
const small: Measures = { width: 360, height: 740, top: 36, bottom: 48, threeButtons: true, small: true, narrow: true, text: 1.3, large: true, between: 641, roomy: false };
const figure = { text: '9,985', unit: 'XLM' };

describe('the places', () => {
  it('are those of the drawing: 336 to 148, the yellow 14 below, five strips of 93', () => {
    const p = placesOf(phone, figure, true);
    expect([p.card, p.high, p.low, p.flood, p.deck, p.floor]).toEqual([114, 336, 148, 276, 360, 92]);
    expect((phone.height - p.deck - p.floor) / 5).toBeCloseTo(92.6);
    const q = placesOf(small, figure, true);
    expect([q.high, q.low, q.flood, q.deck]).toEqual([244, 140, 254, 310]);
  });

  it.each([phone, small])('fit any figure into the card, in both modes, beside "Test money" and the eye', (measures) => {
    for (const text of ['0', '9,985', '1,234,567', '123,456,789.01', '••••']) {
      const p = placesOf(measures, { text, unit: 'XLM' }, true);
      const wide = figureWidth(text, 'XLM');
      expect(18 + wide * p.figure.basic).toBeLessThanOrEqual(p.wide - 18);
      // The words at the right begin 66 from the edge and are 98 wide, or 47 when they are short.
      expect(18 + wide * p.figure.defi).toBeLessThanOrEqual(p.wide - 66 - (p.short ? 47 : 98));
      expect(p.figure.defi).toBeGreaterThan(0.09);
    }
  });

  it('keep the whole of "Test money", and shorten it only on a phone with no room', () => {
    expect([placesOf(phone, figure, true).short, placesOf(small, { text: '1,234,567.89', unit: 'XLM' }, true).short]).toEqual([false, false]);
    expect(placesOf({ ...small, width: 320 }, figure, true).short).toBe(true);
  });
});

describe('the clock', () => {
  it('goes from Basic to DeFi and back, and a finger can stand at any place of it', () => {
    expect([amount(0, 1), amount(REACH.defi, 1), amount(T_DEFI, 1)]).toEqual([0, 1, 1]);
    expect([amount(0, 0), amount(REACH.basic, 0), amount(T_BASIC, 0)]).toEqual([1, 0, 0]);
    for (const k of [0.1, 0.45, 0.8]) {
      expect(amount(timeAt(k, 1), 1)).toBeCloseTo(k, 3);
      expect(1 - amount(timeAt(k, 0), 0)).toBeCloseTo(k, 3);
    }
  });

  it('brings the yellow from below the screen to under the silver card', () => {
    const p = placesOf(phone, figure, true);
    const start = paintAt(p, 0, 1);
    expect(start.there).toBe(false);
    expect(start.lower + start.down).toBeGreaterThan(phone.height);
    const end = paintAt(p, T_DEFI, 1);
    expect([end.card, end.lower + end.down, end.corner, end.told]).toEqual([148, 276, 1, 1]);
    // It never climbs over the silver.
    for (let t = 0; t <= T_DEFI; t += 20) {
      const now = paintAt(p, t, 1);
      expect(now.lower + now.down).toBeGreaterThanOrEqual(p.card + now.card + 14);
    }
  });

  it('brings the cards up after the yellow, and leaves none behind in Basic', () => {
    expect([rising(480, 1), rising(T_DEFI, 1)]).toEqual([0, 560]);
    expect(rising(100, 0)).toBe(1000);
    expect(rising(T_BASIC, 0)).toBe(0);
  });

  it('paints the bar gold with the yellow, and ink when the last card stands on it', () => {
    expect(barColours(0, 1)).toEqual({ gold: 0, ink: 0 });
    expect(barColours(300, 1)).toEqual({ gold: 1, ink: 0 });
    expect(barColours(T_DEFI, 1)).toEqual({ gold: 1, ink: 1 });
    expect(barColours(T_BASIC, 0)).toEqual({ gold: 0, ink: 0 });
  });
});
