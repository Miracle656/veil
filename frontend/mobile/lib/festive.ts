/**
 * The festive season: a little snow on the opening screen in December.
 *
 * It is decoration and nothing else. It never delays the app, it is skipped
 * when the phone asks for reduced motion, and it switches itself off in
 * January without a new build.
 */

/** 1 December to 6 January, by the phone's own calendar. */
export function isFestiveSeason(now: Date = new Date()): boolean {
  const month = now.getMonth(); // 0 = January
  const day = now.getDate();
  return month === 11 || (month === 0 && day <= 6);
}

export interface Snowflake {
  /** Where it starts across the screen, 0 to 1. */
  x: number;
  /** Where it starts down the screen, 0 to 1. Flakes start already spread out, not in a line at the top. */
  y: number;
  /** Diameter in points. */
  size: number;
  /** How far it falls while the screen is up, as a fraction of the screen height. */
  fall: number;
  /** Sideways drift over the same time, in points. Negative is left. */
  drift: number;
  /** 0 to 1. Small flakes are fainter, so they read as further away. */
  opacity: number;
}

/** A small repeatable random source, so the same count always gives the same sky. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

export const SNOWFLAKE_COUNT = 22;

/**
 * The snowflakes to draw. Fixed for a given count and seed: nothing here is
 * random at run time, so the screen looks the same every launch and a test
 * can describe it.
 */
export function snowflakes(count: number = SNOWFLAKE_COUNT, seed = 20261201): Snowflake[] {
  const next = seeded(seed);
  const flakes: Snowflake[] = [];
  for (let i = 0; i < count; i++) {
    const depth = next(); // 0 = far, 1 = near
    flakes.push({
      x: next(),
      y: next() * 0.9,
      size: 2 + depth * 4,
      fall: 0.05 + depth * 0.09,
      drift: (next() - 0.5) * 18,
      opacity: 0.35 + depth * 0.5,
    });
  }
  return flakes;
}

/** Snow has to show against the background: white on dark, a cool blue on light. */
export function snowColour(scheme: 'light' | 'dark'): string {
  return scheme === 'dark' ? '#FFFFFF' : '#9CCBE6';
}

/**
 * "Send airtime home": no Veil fee on airtime for the whole of December.
 *
 * December only, by the phone's calendar, and it ends by itself on 1 January.
 * It covers the Veil fee and nothing else: the airtime still costs what it
 * costs.
 */
export function isAirtimeFeeFree(now: Date = new Date()): boolean {
  return now.getMonth() === 11;
}

/** The words for the campaign, in one place so both screens say the same thing. */
export const AIRTIME_CAMPAIGN = {
  eyebrow: 'THIS DECEMBER',
  title: 'Send airtime home',
  body: 'No Veil fee on airtime all December. Top up your own line, or anyone you want to reach.',
  reward:
    'The first 100 people to make three airtime top-ups this month get a Veil Name free for a year.',
  feeRow: 'Free this December',
} as const;
