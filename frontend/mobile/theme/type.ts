/**
 * The type of the app: Anton for figures and titles, Lora for headings, Inter for
 * everything that is read, Inconsolata for addresses.
 *
 * Inter and Lora follow the phone's text size up to 1.3. Anton is large already, and
 * "Test money" and the bar at the bottom keep their size: `most` says so.
 */
import type { TextStyle } from 'react-native';

export const FACE = {
  anton: 'Anton_400Regular',
  lora: 'Lora_500Medium',
  inter: 'Inter_400Regular',
  interMedium: 'Inter_500Medium',
  interBold: 'Inter_600SemiBold',
  mono: 'Inconsolata_600SemiBold',
} as const;

/** As far as the words of the app grow with the phone's text size. */
export const MOST = 1.3;

const words = (fontFamily: string, fontSize: number, lineHeight: number, most = MOST, more: TextStyle = {}) => ({
  style: { fontFamily, fontSize, lineHeight, includeFontPadding: false, ...more } as TextStyle,
  most,
});
const anton = (size: number, line: number) => words(FACE.anton, size, line, 1, { textTransform: 'uppercase' });

export type TypeName = keyof typeof TYPE;

/** The first is the size at 412 x 915; a second under `small` or `narrow` replaces it there. */
export const TYPE = {
  /** The title of a screen. Narrow: 34. */
  title: anton(38, 46),
  /** The title of a place of the bar at the bottom. */
  place: anton(44, 50),
  /** The name on a strip of the deck. */
  strip: anton(46, 54),
  /** A name in "Who paid?". */
  person: anton(42, 50),
  /** A statement: "Give each person their own address". */
  shout: anton(64, 66),
  // 29 in the drawing. Lora is 1.28 of its size from top to tail, and Android cuts what a
  // line does not hold: 34, of which the margins take back 5.
  heading: words(FACE.lora, 26, 34, MOST, { letterSpacing: -0.65, marginVertical: -2.5 }),
  name: words(FACE.interBold, 17, 22),
  button: words(FACE.interBold, 17, 21),
  smallButton: words(FACE.interBold, 16, 20),
  body: words(FACE.inter, 17, 25),
  label: words(FACE.interBold, 16, 21),
  detail: words(FACE.inter, 15, 22),
  small: words(FACE.inter, 14, 19),
  pill: words(FACE.interBold, 15, 19),
  tag: words(FACE.interBold, 15, 19, 1),
  bar: words(FACE.interMedium, 13, 16, 1),
  address: words(FACE.mono, 17, 25, MOST, { letterSpacing: 0.17 }),
} as const;

/** What replaces a size on a small phone (under 780 high) or a narrow one (under 380 wide). */
export const SMALLER: { small: Partial<Record<TypeName, [number, number]>>; narrow: Partial<Record<TypeName, [number, number]>> } = {
  small: { strip: [32, 35], person: [32, 40], shout: [50, 53] },
  narrow: { title: [34, 46], address: [16, 22] },
};

/**
 * How wide each letter of Anton is, in thousandths of its size: read from the font.
 * With it a figure's size can be worked out before it is drawn, so it never jumps
 * and never waits for a measurement.
 */
const WIDTHS: Record<number, string> = {
  214: "'", 216: '|', 227: 'I', 229: '!.', 232: '’', 234: '  ·', 236: ',', 242: ':', 243: 'i', 245: ';', 248: 'l', 263: 'j', 280: 'f', 291: '()',
  305: 't', 311: '-=−–', 318: '[]', 321: '<>', 331: '1', 340: '{}', 347: 'r×', 352: '•', 355: '+', 365: '_', 386: 'z', 396: 'T', 397: 'L', 399: 'F',
  405: '/\\', 410: 'Z', 412: 'E', 429: '"', 446: 'Y', 452: '*', 459: 'x', 461: 'Svy', 462: '$', 466: 'J', 469: 'V', 472: 'KP', 474: 'CU£', 475: 's',
  477: 'R', 479: 'B', 483: 'a', 484: 'X', 485: 'AG', 486: 'O', 488: 'e', 491: 'ck', 492: '?', 493: 'D~≈', 494: '023456789Q', 497: 'o', 498: 'Ndq',
  499: 'Hnu', 501: 'bp', 504: 'g', 505: 'h', 511: '₦', 520: '&', 525: '€', 546: '#', 696: 'w', 708: '…', 712: 'W', 746: 'M', 758: 'm', 864: '@', 1057: '%',
};
const WIDTH = new Map<string, number>();
for (const [thousandths, letters] of Object.entries(WIDTHS)) for (const letter of letters) WIDTH.set(letter, Number(thousandths));

/** The width of `text` in Anton at size 1. A letter that is not in the table counts as a wide one. */
export function antonWidth(text: string): number {
  let sum = 0;
  for (const letter of text) sum += WIDTH.get(letter) ?? 760;
  return sum / 1000;
}
