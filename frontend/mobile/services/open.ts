/**
 * What the app offers on each network. Everything here is asked by the services
 * before they do anything, so a screen that forgets to look cannot open it.
 *
 * Mainnet is real money. What is open there is what the website has open there, with
 * its checks and its limits. What is closed says why, in the sentence a screen shows.
 * Taking money out is never closed.
 */
import type { VeilNetworkName } from '../lib/network';
import { DEPOSITS_ON_MAINNET } from '../shared/lib/depositsOpen';

export type Feature =
  | 'perps'
  /** Seeing the pools. */
  | 'pools'
  /** Putting money into a pool. */
  | 'pools-put-in'
  | 'yield'
  /** Putting money into Yield, and moving it between places. */
  | 'yield-put-in'
  /** Making deposit addresses, and paying the pay link of one. The website's own line decides it for both. */
  | 'deposits'
  | 'agent'
  | 'other-chain';

const ON_MAINNET: Readonly<Record<Feature, { open: boolean; why: string }>> = {
  perps: { open: false, why: 'Perps work with test money only.' },
  pools: { open: true, why: '' },
  'pools-put-in': { open: true, why: '' },
  yield: { open: true, why: '' },
  'yield-put-in': { open: false, why: 'Real money cannot be lent here yet, only taken out.' },
  deposits: { open: DEPOSITS_ON_MAINNET, why: 'Deposit addresses work on the test network for now.' },
  agent: { open: false, why: 'Agent limits work with test money only.' },
  'other-chain': { open: true, why: '' },
};

/** Why `feature` cannot be used on `network`, or null when it can. */
export const closed = (feature: Feature, network: VeilNetworkName): string | null =>
  network === 'mainnet' && !ON_MAINNET[feature].open ? ON_MAINNET[feature].why : null;

/** Throws the same sentence. */
export function mustBeOpen(feature: Feature, network: VeilNetworkName): void {
  const why = closed(feature, network);
  if (why) throw new Error(why);
}
