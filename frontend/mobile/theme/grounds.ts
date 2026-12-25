/**
 * The solid colours a screen, a block or a card can stand on, and what is drawn on
 * each. One solid colour a surface; every text, line and button takes its colour
 * from the surface it is on, so nothing can be drawn that cannot be read there.
 */

export const ink = '#0F0F0F';
export const paper = '#F6F7F8';
export const gold = '#FDDA24';
export const coral = '#FF8589';

export type Ground = 'ink' | 'paper' | 'sand' | 'gold' | 'teal' | 'lilac' | 'coral' | 'white' | 'silver';

export type Roles = {
  name: Ground;
  /** The surface itself. */
  bg: string;
  /** The same colour, clear: the far end of a fade. */
  clear: string;
  text: string;
  muted: string;
  /** A hairline, 1. */
  line: string;
  /** The edge of a control, 1.5. */
  outline: string;
  /** The main button, and the words on it. */
  button: string;
  onButton: string;
  /** The dot before "Test money". */
  dot: string;
  /** Money in. */
  up: string;
  /** A loss. */
  down: string;
  /** The track of a pill, its thumb, and the words on the thumb. */
  pill: string;
  thumb: string;
  onThumb: string;
  /** Something to type in or press on that lies on this surface. */
  field: string;
  /** Loading shapes. */
  shape: string;
  /** True when the clock and the battery have to be light here. */
  dark: boolean;
};

const inkAt = (part: number) => `rgba(15,15,15,${part})`;
const paperAt = (part: number) => `rgba(246,247,248,${part})`;

const onLight = (name: Ground, bg: string, clear: string, muted = 0.74, change: Partial<Roles> = {}): Roles => ({
  name,
  bg,
  clear,
  text: ink,
  muted: inkAt(muted),
  line: inkAt(0.2),
  outline: inkAt(0.58),
  button: ink,
  onButton: gold,
  dot: ink,
  up: '#006A74',
  down: '#B3261E',
  pill: inkAt(0.1),
  thumb: ink,
  onThumb: gold,
  field: inkAt(0.06),
  shape: inkAt(0.09),
  dark: false,
  ...change,
});

export const GROUNDS: Record<Ground, Roles> = {
  ink: {
    name: 'ink',
    bg: ink,
    clear: inkAt(0),
    text: paper,
    muted: paperAt(0.7),
    line: paperAt(0.18),
    outline: paperAt(0.42),
    button: gold,
    onButton: ink,
    dot: gold,
    up: '#2BC3CF',
    down: coral,
    pill: '#29292C',
    thumb: gold,
    onThumb: ink,
    field: paperAt(0.09),
    shape: paperAt(0.09),
    dark: true,
  },
  paper: onLight('paper', paper, paperAt(0), 0.68, { line: inkAt(0.14), outline: inkAt(0.56), pill: '#FFFFFF', thumb: ink }),
  sand: onLight('sand', '#E7E3D6', 'rgba(231,227,214,0)', 0.74, { field: '#FFFFFF' }),
  gold: onLight('gold', gold, 'rgba(253,218,36,0)'),
  teal: onLight('teal', '#00A7B5', 'rgba(0,167,181,0)', 0.82),
  lilac: onLight('lilac', '#B7ACE8', 'rgba(183,172,232,0)', 0.76),
  coral: onLight('coral', coral, 'rgba(255,133,137,0)', 0.82),
  white: onLight('white', '#FFFFFF', 'rgba(255,255,255,0)', 0.74),
  silver: onLight('silver', '#C6CACF', 'rgba(198,202,207,0)', 0.82),
};

/** What a screen stands on when nothing else is said: ink, or paper in light mode. */
export const PAGE: { dark: Roles; light: Roles } = {
  dark: { ...GROUNDS.ink, muted: paperAt(0.66), line: paperAt(0.16), pill: '#1B1B1D' },
  light: GROUNDS.paper,
};

/** Between two cards of one colour: ink, 32%, 1.5. */
export const CARD_EDGE = inkAt(0.32);
/** The dim behind a sheet. */
export const DIM = 'rgba(0,0,0,0.6)';
