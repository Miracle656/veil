/**
 * The network, for the code copied from the website. The app's own lib/network.ts
 * decides it; this gives it under the website's names.
 *
 * The website reads its choice once and loads the page again to change it. The
 * app changes it while it runs, so two things are different here. Asked before the
 * person's choice was read from storage, this throws: it never falls back to
 * testnet or to mainnet. And whatever sends money, or writes down what it read,
 * holds the network while it runs (holdNetwork in lib/network.ts).
 */
import {
  buildFriendbotUrl as friendbotUrl,
  getNetworkName as appNetworkName,
  networkIsKnown,
  NETWORKS,
  type VeilNetwork,
  type VeilNetworkName,
} from '../../lib/network';
import { getNativeAssetContractId as nativeContract, getUsdcIssuer as usdcIssuer } from '@veil/sdk';

export { NETWORKS };
export type { VeilNetwork, VeilNetworkName };

export const NETWORK_UNKNOWN_MESSAGE =
  'Veil could not read which network you chose, so nothing was done. Close the app, open it again, and try once more.';

export function getNetworkName(): VeilNetworkName {
  if (!networkIsKnown()) throw new Error(NETWORK_UNKNOWN_MESSAGE);
  return appNetworkName();
}

export function getNetwork(): VeilNetwork {
  return NETWORKS[getNetworkName()];
}

/** Friendbot's address for `address`, or null on mainnet, which has none. */
export function buildFriendbotUrl(address: string): string | null {
  return friendbotUrl(address, getNetwork());
}

export function getNativeAssetContractId(): string {
  return nativeContract(getNetwork().networkPassphrase);
}

export function getUsdcIssuer(): string {
  return usdcIssuer(getNetworkName());
}
