/**
 * What the cards of Home read last, for two minutes and in memory only: a card that is
 * opened again shows it, with the time it is from, while it reads anew. Forgotten as
 * soon as something is sent or the wallet is removed, and never told on another network.
 */
import { getNetworkName, type VeilNetworkName } from '../lib/network';

const KEEPS_MS = 120_000;
type Kept<T> = { value: T; at: number; network: VeilNetworkName };
const kept = new Map<unknown, Kept<unknown>>();

export const remember = (read: unknown, value: unknown): void => void kept.set(read, { value, at: Date.now(), network: getNetworkName() });

export function recall<T>(read: unknown): Kept<T> | null {
  const last = kept.get(read) as Kept<T> | undefined;
  return last && last.network === getNetworkName() && Date.now() - last.at < KEEPS_MS ? last : null;
}

export const forgetReads = (): void => kept.clear();
