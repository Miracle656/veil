/**
 * The opening screen: the Veil mark on #0F0F0F, and nothing else.
 *
 * The phone draws it first, natively, before any JavaScript runs. The app then draws
 * the same mark at the same size on the same colour, on top of everything, so
 * nothing changes at the hand-over. What it does after that is in
 * components/BrandSplash.tsx; how long it takes, in components/start/clocks.ts.
 */

import splash from './splash.json';

/**
 * Width the picture is drawn at. The mark fills 51.6% of it, which shows it
 * about 48 points wide. app.config.ts reads the same number from the same file.
 */
export const SPLASH_IMAGE_WIDTH: number = splash.imageWidth;

/** The same mark as lines, not as a picture: its box is 96 wide and the mark 52 of it. */
export const SPLASH_MARK_BOX = 88;

/** The same on a light phone and on a dark one. */
export const SPLASH_BACKGROUND: string = splash.background;

/** What a screen reader says for the mark. */
export const BRAND_NAME = 'Veil';
