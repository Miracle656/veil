/** Two Veil passkeys on one device can be told apart in the platform's own chooser. */
import { defaultPasskeyLabel } from '../passkeyLabel';

const USER_A = new Uint8Array([0xa3, 0xf1, 0x00, 0x11, 0x22]);
const USER_B = new Uint8Array([0x7c, 0x04, 0x00, 0x11, 0x22]);
const NOON = new Date(Date.UTC(2026, 9, 30, 12, 0, 0));

it('names the day it was made, in words a person can read', () => {
  expect(defaultPasskeyLabel(USER_A, NOON)).toBe('Veil 30 Oct 2026 (a3f1)');
});

it('separates two made on the same day, and two made on different days', () => {
  expect(defaultPasskeyLabel(USER_A, NOON)).not.toBe(defaultPasskeyLabel(USER_B, NOON));
  expect(defaultPasskeyLabel(USER_A, new Date(Date.UTC(2026, 9, 18, 9, 0, 0)))).toContain('18 Oct');
});

it('reads the date in UTC, so it does not depend on where the phone is', () => {
  expect(defaultPasskeyLabel(USER_A, new Date(Date.UTC(2026, 9, 30, 23, 30, 0)))).toContain('30 Oct 2026');
});
