/** The sizes every screen shares, in dp. */
export const SIDE = 16;
export const BLOCK_SIDE = 20;
export const HEAD = 60;
export const TARGET = 48;
export const BUTTON = 56;
export const TAB_BAR = 68;
/** Below the button, above what Android keeps for itself. */
export const UNDER_BUTTON = 16;
/** What scrolls goes out of sight over this much, under the head. */
export const FADE = 24;

export const CORNER = { block: 32, silver: 28, code: 28, note: 22, pill: 99 } as const;

/** How long things take, in ms. */
export const TIME = { press: 160, pill: 220, sheet: 320, push: 320, back: 260, open: 440, fall: 380, person: 380, paid: 420, calm: 160 } as const;
