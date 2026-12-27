/**
 * The cover over the wallet: whether it is up, and why. components/StartGate.tsx
 * draws it, above everything.
 *
 * `away`: the app has been left, or something of the phone lies over it.
 * `locked`: the phone's lock has to be answered (app/lock.tsx).
 * While the app is away, Android itself holds a picture of the cover up
 * (lib/nativeCover.tsx).
 */
import { AppState } from 'react-native';

import { answerOrLost } from '../../../sdk/src/lostQuestion';
import { notePhoneAsks } from './nativeCover';

export type Cover = { is: 'off' } | { is: 'away' } | { is: 'locked'; unlocked: () => void };

const OFF: Cover = { is: 'off' };
let cover: Cover = OFF;
/** Questions of the phone itself that are open because the app asked: a passkey. */
let asking = 0;
const listeners = new Set<() => void>();

function set(next: Cover): void {
  if (next.is === cover.is && next.is !== 'locked') return;
  cover = next;
  for (const listener of listeners) listener();
}

export const getCover = (): Cover => cover;
export function subscribeToCover(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether there is money to cover: a wallet on this phone. */
let armed = false;
export const isCoverArmed = (): boolean => armed;
export function armCover(yes: boolean): void {
  if (armed === yes) return;
  armed = yes;
  for (const listener of listeners) listener();
}

/** The app was left. Not when it is only the phone's own question lying over it. */
export function coverAway(): void {
  if (cover.is === 'off' && asking === 0) set({ is: 'away' });
}
/** What lay over the app is gone. A lock stays: only its answer opens it. */
export function coverBack(): void {
  if (cover.is === 'away') set(OFF);
}
export function coverLocked(unlocked: () => void): void {
  set({ is: 'locked', unlocked });
}
export function coverOff(): void {
  set(OFF);
}

/**
 * Runs something that makes the phone put its own question over the app. The app is
 * then not left, and the screen that asked stays to be seen behind the question.
 */
export async function whilePhoneAsks<T>(run: () => Promise<T>): Promise<T> {
  asking++;
  notePhoneAsks(true);
  try {
    return await run();
  } finally {
    // The app comes back a moment after the answer does.
    setTimeout(() => {
      asking = Math.max(0, asking - 1);
      if (asking === 0) notePhoneAsks(false);
    }, 500);
  }
}

type Asks = { get: (...input: never[]) => Promise<unknown>; create: (...input: never[]) => Promise<unknown> };
const covered = new WeakMap<object, object>();
/**
 * The phone's passkeys, with every question of theirs counted as the phone asking. One that
 * Android threw away has the answer null, as when nothing was chosen.
 */
export function askingOverTheApp<M extends object>(passkeys: M): M {
  const known = covered.get(passkeys);
  if (known) return known as M;
  const { get, create } = passkeys as unknown as Asks;
  const counting = (ask: Asks['get']) => (...input: never[]) => whilePhoneAsks(() => answerOrLost(ask(...input), AppState));
  const counted = { ...passkeys, get: counting(get), create: counting(create) };
  covered.set(passkeys, counted);
  return counted as M;
}
