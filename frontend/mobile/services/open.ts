/**
 * What the app offers on each network. Everything here is asked by the services
 * before they do anything, so a screen that forgets to look cannot open it.
 *
 * Mainnet is real money. What is closed there says why, in the sentence a screen
 * shows. The app shows pools and Yield there and puts no money in. Taking money out
 * is never closed.
 */
import type { VeilNetworkName } from '../lib/network';

export type Feature =
  | 'perps'
  /** Seeing the pools. */
  | 'pools'
  /** Putting money into a pool. */
  | 'pools-put-in'
  | 'yield'
  /** Putting money into Yield, and moving it between places. */
  | 'yield-put-in'
  /** Making deposit addresses. */
  | 'deposits'
  /** Paying an address with a number in it (M…). */
  | 'pay-numbered'
  | 'agent'
  | 'other-chain';

const ON_MAINNET: Readonly<Record<Feature, { open: boolean; why: string }>> = {
  perps: { open: false, why: 'Perps run on testnet only for now. That is a copy of Stellar for trying things out.' },
  pools: { open: true, why: '' },
  'pools-put-in': { open: false, why: 'Putting money into a pool is not open in the app on mainnet yet. You can still take out what is yours.' },
  yield: { open: true, why: '' },
  'yield-put-in': { open: false, why: 'Putting money in is closed on mainnet for now. You can still take money out.' },
  deposits: { open: false, why: 'Deposit addresses work on the test network for now.' },
  'pay-numbered': { open: false, why: 'The app cannot pay an address that starts with M on mainnet yet. Nothing was paid.' },
  agent: { open: false, why: 'Agent limits run on testnet only for now.' },
  'other-chain': { open: false, why: 'Bringing dollars in from another chain works in the app on testnet only for now.' },
};

/** Why `feature` cannot be used on `network`, or null when it can. */
export const closed = (feature: Feature, network: VeilNetworkName): string | null =>
  network === 'mainnet' && !ON_MAINNET[feature].open ? ON_MAINNET[feature].why : null;

/** Throws the same sentence. */
export function mustBeOpen(feature: Feature, network: VeilNetworkName): void {
  const why = closed(feature, network);
  if (why) throw new Error(why);
}
