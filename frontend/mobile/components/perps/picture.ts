/**
 * Where everything stands in the picture of a market. Gold is the market, ink
 * begins at the price where the money is gone, and both are on one scale: 10x, 5x
 * and 3x stand at their true distance from the price. 2x and 1x are too far away to
 * be shown with it, and the picture says so.
 *
 * All in dp from the top of the picture, worked out before it is drawn.
 */

/** The row with the market and Long | Short lies over the top of the picture. */
export const MARKET_ROW = 60;
/** How far a 3x loss is from the price, as a share of it: the furthest that always fits. */
export const FURTHEST = 1 / 3 - 0.012;
/** How much of a rise is shown above the price. More goes out of the picture at the top. */
const MOST_ABOVE = 0.45;

export type Point = { time: number; average: number };

export type PictureOf = {
  width: number;
  height: number;
  small: boolean;
  /** The phone's text size. */
  text: number;
  long: boolean;
  /** The guard's price now. Null: it was not read, or there is none. */
  price: number | null;
  /** Oldest first. */
  points: readonly Point[];
  now: number;
  /** Where the money is gone. Null while that is not known. */
  liquidation: number | null;
};

export type Picture = {
  /** The line, ready for SVG. Empty when there is nothing to draw. */
  path: string;
  /** Where the line ends: now. */
  x1: number;
  y0: number;
  dot: boolean;
  highest: number;
  lowest: number;
  /** Where ink begins (long) or ends (short). */
  edge: number;
  /** The edge is further away than the picture reaches. */
  far: boolean;
  /** The top of the price, of "Last 2 days", and of "48.8% lower". */
  label: number;
  since: number;
  away: number;
  /** The leverage: the top of its capitals and their height with the room around them. */
  figure: { top: number; size: number };
};

export function picture({ width, height, small, text, long, price, points, now, liquidation }: PictureOf): Picture {
  const from = price ?? points[points.length - 1]?.average ?? null;
  const x1 = width - 34;
  const start = points[0]?.time ?? now;
  const X = (time: number) => (now > start ? ((time - start) / (now - start)) * x1 : x1);
  const share = from ? points.map(({ time, average }) => ({ x: X(time), up: (average - from) / from })) : [];

  // The words stand at the right and the leverage at the left: the line keeps clear of both.
  const right = width - 16 - (small ? 240 : 150) * text;
  const left = 190;
  let [up, upRight, upLeft, down, downRight, downLeft] = [0, 0, 0, 0, 0, 0];
  for (const { x, up: by } of share) {
    up = Math.max(up, by);
    down = Math.max(down, -by);
    if (x > right) [upRight, downRight] = [Math.max(upRight, by), Math.max(downRight, -by)];
    if (x < left) [upLeft, downLeft] = [Math.max(upLeft, by), Math.max(downLeft, -by)];
  }
  [up, upRight, upLeft] = [up, upRight, upLeft].map((by) => Math.min(by, MOST_ABOVE));

  const over = small ? 56 : 64;
  // Above the price there has to be room for its words; above the rest of the line only for the line.
  const [words, line] = [small ? 48 : 62, 10];
  let scale: number;
  let y0: number;
  if (long) {
    const free = height - MARKET_ROW - (small ? 16 : 24);
    const reach = Math.max(FURTHEST, down);
    scale = Math.max(1, Math.min((free - words) / (upRight + reach), (free - line) / (up + reach)));
    y0 = MARKET_ROW + Math.max(words + upRight * scale, line + up * scale);
  } else {
    const reach = Math.max(FURTHEST, up);
    scale = Math.max(1, (height - MARKET_ROW - 20 - 34) / (reach + down));
    y0 = MARKET_ROW + 20 + reach * scale;
  }
  const Y = (by: number) => Math.max(MARKET_ROW, y0 - by * scale);

  const steps = share.map(({ x, up: by }, i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${Y(by).toFixed(1)}`);
  if (steps.length > 0 && price !== null) steps.push(`L${x1.toFixed(1)} ${y0.toFixed(1)}`);
  const path = steps.length > 1 ? steps.join('') : '';

  const none = long ? height : MARKET_ROW;
  const stands = from !== null && liquidation !== null ? y0 - ((liquidation - from) / from) * scale : null;
  const far = stands !== null && (long ? stands > height - 8 : stands < MARKET_ROW + 14);
  const edge = stands === null || far ? none : stands;

  // "Last 2 days" stands under the line. Where the edge would run through it, it goes below the edge.
  const high = 20 * text;
  let since = Math.min(height - high - 2, y0 + downRight * scale + (long ? 14 : 6));
  if (edge > since - 6 && edge < since + high) since = edge + 10 + high <= height ? edge + 10 : edge - high - 4;

  const [begins, ends] = long ? [y0 + downLeft * scale + 6, height - 10] : [MARKET_ROW + 14, y0 - upLeft * scale - 14];
  const size = Math.max(40, Math.min(width < 380 ? 124 : 158, ends - begins));
  const top = long ? Math.min(begins, height - size) : Math.max(MARKET_ROW, ends - size);

  return {
    path,
    x1,
    y0,
    dot: price !== null,
    highest: Y(up),
    lowest: y0 + down * scale,
    edge,
    far,
    label: Math.max(MARKET_ROW - 4, y0 - upRight * scale - over),
    since,
    away: long ? height - 12 - 44 * text : MARKET_ROW + 12,
    figure: { top, size },
  };
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** "Last 2 days". */
export function spanWords(ms: number): string {
  if (ms < 36 * HOUR) return `Last ${Math.max(1, Math.floor(ms / HOUR))} hours`;
  const days = Math.round(ms / DAY);
  return days < 60 ? `Last ${days} days` : `Last ${Math.floor(days / 30)} months`;
}

/** How many prices a chart has at most, and how far back Reflector's records go. */
const MOST_POINTS = 200;
const REFLECTOR_KEEPS = 2 * DAY;

/** The stretches a market's chart can show, each once, shortest first. */
export function periodsOf(source: 'horizon' | 'reflector', periods: readonly number[]): { ms: number; words: string }[] {
  const seen = new Set<string>();
  return periods
    .map((ms) => ({ ms, words: spanWords(source === 'reflector' ? Math.min(REFLECTOR_KEEPS, ms * MOST_POINTS) : ms * MOST_POINTS) }))
    .filter(({ words }) => !seen.has(words) && seen.add(words));
}
