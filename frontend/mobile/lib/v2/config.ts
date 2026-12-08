/**
 * Where the v2 wallet contracts live, and whether this build may use them.
 *
 * v2 is the quantum-ready wallet: OpenZeppelin's smart account with a passkey
 * and an ML-DSA-65 key that must both sign, plus private accounts that have
 * keys of their own (docs/adr/0007-private-accounts.md). It is on testnet only.
 * Nothing here can reach mainnet: there is no mainnet entry, and the check
 * below refuses mainnet whatever the build flag says.
 */

import { getNetworkName, type VeilNetworkName } from '../network';

export type V2Deployment = {
  factory: string;
  webauthnVerifier: string;
  ed25519Verifier: string;
  mldsaVerifier: string;
};

/** Mirrors contracts-v2/deployments.json. */
export const V2_DEPLOYMENTS: Partial<Record<VeilNetworkName, V2Deployment>> = {
  testnet: {
    factory: 'CC3GFER4VCPVFK6E6BHJRO3WTKYFI4E2NBOUPABL47R65ST6SLPLOOIJ',
    webauthnVerifier: 'CCVDH26B5FAZJZ6AOLTJN3IQ73VJC4I3LXUCJIEH3MNHHEYAH4R7FXUO',
    ed25519Verifier: 'CCBOPMTDGUKCQLVJHOL4KVAH6PID4AYM7GZ4JLKKEEJUKTBBLJHEYNPD',
    mldsaVerifier: 'CAWZUF7MHV7BFP4ALC6XE2R3BODOXHAVSHNDNKVRQFOVS7JZERYU2RBF',
  },
};

function flagOn(): boolean {
  const value = process.env['EXPO_PUBLIC_V2_PREVIEW']?.trim().toLowerCase();
  return value === '1' || value === 'true';
}

export function getV2Deployment(network: VeilNetworkName = getNetworkName()): V2Deployment | null {
  if (network === 'mainnet') return null;
  return V2_DEPLOYMENTS[network] ?? null;
}

/**
 * Whether the v2 preview screen is offered. Development builds always show
 * it; other builds need `EXPO_PUBLIC_V2_PREVIEW=1`. `devBuild` is a parameter
 * so tests can ask both ways.
 */
export function isV2PreviewOffered(devBuild: boolean = __DEV__): boolean {
  return devBuild || flagOn();
}

/** Whether the preview can run on `network`: offered, and deployed there. */
export function isV2PreviewUsable(
  network: VeilNetworkName = getNetworkName(),
  devBuild: boolean = __DEV__,
): boolean {
  return isV2PreviewOffered(devBuild) && getV2Deployment(network) !== null;
}
