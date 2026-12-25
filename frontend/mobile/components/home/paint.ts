import { makeMutable } from 'react-native-reanimated';

import { BLOCK_SIDE, SIDE, TAB_BAR } from '../../theme/measures';
import { antonWidth } from '../../theme/type';
import { easeInOut, mix, part, wave } from '../kit/motion';
import type { Measures } from '../kit/useMeasures';

/*
 * Basic to DeFi: one clock, in milliseconds, drives everything. The figure and the
 * silver card shrink, yellow rises, "DEFI" goes to its corner, the cards come up. The
 * finger on the pill writes the same clock, so it can stop half way and turn round.
 * What each part does at each moment is here, as numbers.
 */

/** The whole way there, and back. */
export const T_DEFI = 1040;
export const T_BASIC = 360;
/** As far as a finger can take the clock: the thumb is then at the other end. */
export const REACH = { defi: 460, basic: 340 } as const;
/** Past this part of the way a finger that lets go has decided. */
export const DECIDES = 0.45;

/** How far the thumb is, 0 Basic, 1 DeFi, at `t` on the way to `defi` (1) or back (0). */
export function amount(t: number, defi: number): number {
  'worklet';
  const k = wave(part(t, 0, defi ? REACH.defi : REACH.basic));
  return defi ? k : 1 - k;
}

/** The time at which the thumb has gone `k` of its way: the finger gives the place, the clock follows. */
export function timeAt(k: number, defi: number): number {
  'worklet';
  let a = 0;
  let b = 1;
  for (let i = 0; i < 18; i++) {
    const m = (a + b) / 2;
    if (wave(m) < k) a = m;
    else b = m;
  }
  return ((a + b) / 2) * (defi ? REACH.defi : REACH.basic);
}

/** Milliseconds since the cards began to come up. On the way back they stand, and go down with the yellow. */
export function rising(t: number, defi: number): number {
  'worklet';
  if (defi) return Math.max(0, t - 480);
  return amount(t, 0) > 0.002 ? 1000 : 0;
}

/** Which colour the bar at the bottom has: the parts of gold and of ink over the colour of the page. */
export function barColours(t: number, defi: number): { gold: number; ink: number } {
  'worklet';
  if (amount(t, defi) <= 0.12) return { gold: 0, ink: 0 };
  return defi ? { gold: 1, ink: part(t, 700, 820) } : { gold: 0, ink: 1 };
}

/** What Home tells the bar at the bottom, which is drawn outside of it. `k`: a card is out, 0 to 1. */
export const homeBar = { k: makeMutable(0), gold: makeMutable(0), ink: makeMutable(0) };

/** The letters of "Test money" at 15, with its dot; and of "Test". They do not grow with the text size. */
const TAG = 98;
const TAG_SHORT = 47;
/** The figure: 120 high, its unit at a third, a sixth of an em apart. */
export const BIG = 120;
export const UNIT_PART = 0.34;
/** What Anton needs above and below its letters, or Android cuts them. */
export const BIG_LINE = 138;

export function figureWidth(text: string, unit: string): number {
  return antonWidth(text) * BIG + (unit ? antonWidth(` ${unit}`) * BIG * UNIT_PART : 0);
}

export type Places = ReturnType<typeof placesOf>;

/** Where everything stands on this phone. It is worked out, never measured, so it is right in the first frame. */
export function placesOf({ width, height, top, bottom, small, narrow }: Measures, figure: { text: string; unit: string }, tagged: boolean) {
  const wide = width - 2 * SIDE;
  const card = top + 66;
  const high = small ? (narrow ? 244 : 280) : 336;
  const low = small ? 140 : 148;
  const gap = small ? 12 : 14;
  const flood = card + low + gap;
  const deck = flood + (small ? 56 : 84);

  const letters = Math.max(1, figureWidth(figure.text, figure.unit));
  const basic = Math.min(1, (wide - 38) / letters);
  // In DeFi the figure stands beside "Test money" and the eye. It is what gives way: the
  // words are shortened only where less than 100 would be left for it.
  let room = wide - 18 - 66 - (tagged ? TAG + 18 : 0);
  const short = tagged && room < 100;
  if (short) room = wide - 18 - 66 - TAG_SHORT - 14;
  const defi = Math.min(basic, small ? 0.42 : 0.47, room / letters);

  const word = small ? 42 : 60;
  const wordWide = antonWidth('DEFI') * word;
  const wordScale = (width * 0.86) / wordWide;
  const line = (BIG_LINE - BIG) / 2;
  const seen = height - bottom - TAB_BAR - flood;
  const wordHigh = word * 1.14;
  const wordTop = (deck - flood - wordHigh) / 2;
  return {
    width,
    wide,
    card,
    high,
    low,
    gap,
    flood,
    floodHigh: height - flood,
    deck,
    floor: TAB_BAR + bottom,
    /** The figure: how large, and how far down in the card. */
    figure: { basic, defi, basicY: 54 + (high - 54 - 80 - BIG * basic) / 2 - line * basic, defiY: 38 - 60 * defi - line * defi },
    short,
    word: {
      size: word,
      high: wordHigh,
      top: wordTop,
      wide: wordWide,
      /** In the middle of the yellow, 86% of the width. */
      scale: wordScale,
      x: (width - width * 0.86) / 2 - BLOCK_SIDE,
      y: (seen - wordHigh * wordScale) / 2 - wordTop,
    },
  };
}

/** The silver card's height, and where the yellow stands, at `t`. */
export function paintAt(p: Pick<Places, 'high' | 'low' | 'gap' | 'card' | 'floodHigh'>, t: number, defi: number) {
  'worklet';
  const a = amount(t, defi);
  const card = mix(p.high, p.low, a);
  const rise = Math.pow(a, 0.62);
  const down = (1 - rise) * p.floodHigh;
  const lower = card + mix(16, p.gap, a);
  return { a, card, lower: p.card + lower, down, there: rise > 0.002, corner: defi ? easeInOut(part(t, 400, 640)) : 1, told: defi ? part(t, 740, 960) : 1 };
}
