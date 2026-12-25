/**
 * Network selection for the mobile app.
 *
 * The web wallet picks its network from `NEXT_PUBLIC_NETWORK` at build time
 * (`frontend/wallet/lib/network.ts`). That does not work on mobile: a build is a
 * store submission, and a tester switching between testnet and mainnet cannot
 * wait on one. So the build-time environment supplies the *default*, and a
 * persisted override in AsyncStorage can point the app somewhere else at
 * runtime.
 *
 * Resolution order for the active network:
 *
 *   1. A persisted override the user chose in settings.
 *   2. `EXPO_PUBLIC_NETWORK` from the build.
 *   3. Testnet.
 *
 * Reads are synchronous — module consumers call {@link getNetwork} without
 * awaiting anything. Hydration from storage happens once, on first import, and
 * notifies subscribers when it lands so anything already rendered re-reads.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Networks } from '@stellar/stellar-sdk';
import type { WalletConfig } from '@veil/sdk';

import { getRelyingPartyId, getWebAuthnOrigin } from './relyingParty';

export type VeilNetworkName = 'testnet' | 'mainnet';

export type VeilNetwork = {
  name: VeilNetworkName;
  displayName: string;
  networkPassphrase: string;
  horizonUrl: string;
  rpcUrl: string;
  /** Wallet factory contract, or "" when it has not been configured for this network. */
  factoryContractId: string;
  friendbotUrl: string | null;
};

/** AsyncStorage key holding the user's runtime network choice. */
export const NETWORK_OVERRIDE_KEY = 'veil_network_override';

export const NETWORKS: Record<VeilNetworkName, VeilNetwork> = {
  testnet: {
    name: 'testnet',
    displayName: 'Stellar Testnet',
    networkPassphrase: Networks.TESTNET,
    horizonUrl:
      process.env['EXPO_PUBLIC_HORIZON_URL']?.trim() || 'https://horizon-testnet.stellar.org',
    rpcUrl:
      process.env['EXPO_PUBLIC_SOROBAN_RPC_URL']?.trim() ||
      process.env['EXPO_PUBLIC_RPC_URL']?.trim() ||
      'https://soroban-testnet.stellar.org',
    factoryContractId:
      process.env['EXPO_PUBLIC_FACTORY_CONTRACT_ID_TESTNET']?.trim() ||
      process.env['EXPO_PUBLIC_FACTORY_CONTRACT_ID']?.trim() ||
      // Deployed testnet passkey-wallet factory (see reference_veil_testnet).
      'CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA',
    friendbotUrl: 'https://friendbot.stellar.org',
  },
  mainnet: {
    name: 'mainnet',
    displayName: 'Stellar Mainnet',
    networkPassphrase: Networks.PUBLIC,
    horizonUrl: process.env['EXPO_PUBLIC_MAINNET_HORIZON_URL']?.trim() || 'https://horizon.stellar.org',
    // Veil's own RPC proxy by default. It holds no key the app could leak and
    // fails over across several providers (frontend/wallet/lib/rpcFailover.ts),
    // so a build that forgot this variable still reaches mainnet. Pointing it
    // straight at a single keyed endpoint instead — as a local .env did with the
    // QuickNode trial — bypasses that failover and breaks when the plan ends.
    rpcUrl:
      process.env['EXPO_PUBLIC_MAINNET_RPC_URL']?.trim() ||
      'https://app.useveilapp.xyz/api/rpc/mainnet',
    factoryContractId:
      process.env['EXPO_PUBLIC_FACTORY_CONTRACT_ID_MAINNET']?.trim() ||
      // Deployed 2026-08-21; wallet WASM hash b485f817… matches
      // contracts/expected-hashes.json (canonical reproducible build).
      'CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK',
    friendbotUrl: null,
  },
};

export const NETWORK_NAMES = Object.keys(NETWORKS) as VeilNetworkName[];

/** Narrow an arbitrary string to a known network name. */
export function isNetworkName(value: unknown): value is VeilNetworkName {
  return typeof value === 'string' && value in NETWORKS;
}

/** The network the build was configured for, before any runtime override. */
export function getBuildTimeNetworkName(): VeilNetworkName {
  const configured = process.env['EXPO_PUBLIC_NETWORK']?.trim();
  return isNetworkName(configured) ? configured : 'testnet';
}

// ── Active network ───────────────────────────────────────────────────────────────

let activeName: VeilNetworkName = getBuildTimeNetworkName();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/**
 * Subscribe to network changes. Consumers holding network-dependent state —
 * balances, transaction history, an RPC client — should refetch when this fires,
 * because the chain underneath them has changed.
 *
 * @returns An unsubscribe function.
 */
export function subscribeToNetwork(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The active network's name. Cheap enough to call in a render. */
export function getNetworkName(): VeilNetworkName {
  return activeName;
}

/** The active network's full configuration. */
export function getNetwork(): VeilNetwork {
  return NETWORKS[activeName];
}

// ── Hydration ────────────────────────────────────────────────────────────────────

let hydration: Promise<VeilNetworkName> | null = null;
/** Whether the person's own choice, or that there is none, was read or made. */
let known = false;

async function readOverride(): Promise<VeilNetworkName | null> {
  try {
    const stored = await AsyncStorage.getItem(NETWORK_OVERRIDE_KEY);
    known = true;
    return isNetworkName(stored) ? stored : null;
  } catch {
    // Storage being unavailable is not worth failing the app over — the
    // build-time network is a working default.
    return null;
  }
}

/**
 * Load the persisted override into the module. Idempotent: repeated calls share
 * one read, so importing this module from several places costs one storage hit.
 */
export function hydrateNetwork(): Promise<VeilNetworkName> {
  hydration ??= readOverride().then((stored) => {
    if (stored && stored !== activeName) {
      activeName = stored;
      notify();
    }
    return activeName;
  });
  return hydration;
}

/**
 * Whether {@link getNetworkName} is the person's choice, and not the build's
 * default for want of an answer from storage. Anything that sends money asks this.
 */
export function networkIsKnown(): boolean {
  return known;
}

/** Hydrate, and read the choice again when it could not be read before. */
export async function learnNetwork(): Promise<VeilNetworkName> {
  await hydrateNetwork();
  if (!known) {
    hydration = null;
    await hydrateNetwork();
  }
  return activeName;
}

// Kick hydration off at import so `getNetwork()` settles on the user's choice
// without every call site having to remember to await it first.
void hydrateNetwork();

// ── Holding it ───────────────────────────────────────────────────────────────────

/** Said when somebody would change network while a payment is on its way. */
export const NETWORK_HELD_MESSAGE =
  'A payment is on its way. Wait until it is done, then change network.';
/** Said when a payment would start while the network is being changed. */
export const NETWORK_CHANGING_MESSAGE = 'The network is being changed. Nothing was sent. Try again in a moment.';

/** Said when a reading does not end in time, so the network stays as it is. */
export const NETWORK_READING_MESSAGE = 'Veil is still waiting for an answer from this network. Try again in a moment.';
/** How long a reading has to end once it is told to. */
const READING_ENDS_MS = 10_000;

export type NetworkHold = {
  /** Aborted when somebody wants to change network: end what you are doing, then release. */
  signal: AbortSignal;
  release: () => void;
};

type Held = { kind: 'payment' | 'reading'; stop: AbortController; ended: Promise<void> };
const holds = new Set<Held>();
let changing = false;

/**
 * Keep the app on its network until released.
 *
 * What is built, signed and sent for one network must never meet the other, so
 * while a `payment` is held a change is refused. A `reading` that writes down
 * what it found is told to stop, and the change waits for it.
 */
export function holdNetwork(kind: Held['kind']): NetworkHold {
  if (changing) throw new Error(NETWORK_CHANGING_MESSAGE);
  let end = () => {};
  const held: Held = {
    kind,
    stop: new AbortController(),
    ended: new Promise((resolve) => {
      end = resolve;
    }),
  };
  holds.add(held);
  return {
    signal: held.stop.signal,
    release: () => {
      holds.delete(held);
      end();
    },
  };
}

/** Runs `change` once nothing holds the network. Refuses while a payment does. */
async function changeNetwork(change: () => Promise<void>): Promise<void> {
  if (changing) throw new Error(NETWORK_CHANGING_MESSAGE);
  if ([...holds].some(({ kind }) => kind === 'payment')) throw new Error(NETWORK_HELD_MESSAGE);
  changing = true;
  try {
    for (const { stop } of holds) stop.abort();
    let late: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<never>((_, reject) => {
      late = setTimeout(() => reject(new Error(NETWORK_READING_MESSAGE)), READING_ENDS_MS);
    });
    await Promise.race([Promise.all([...holds].map(({ ended }) => ended)), tooLate]).finally(() => clearTimeout(late));
    await change();
  } finally {
    changing = false;
  }
}

// ── Switching ────────────────────────────────────────────────────────────────────

/**
 * Switch the active network and persist the choice.
 *
 * The in-memory value is updated only after the write succeeds, so a failed
 * write cannot leave the app pointed at a network it will forget on next launch.
 *
 * @returns `true` if the network changed, `false` if it was already active.
 */
export async function setNetwork(name: VeilNetworkName): Promise<boolean> {
  if (!isNetworkName(name)) throw new Error(`Unknown network: ${name}`);
  if (name === activeName) return false;

  await changeNetwork(async () => {
    await AsyncStorage.setItem(NETWORK_OVERRIDE_KEY, name);
    // Ensure a later hydrate cannot resurrect the previous value.
    hydration = Promise.resolve(name);
    known = true;
    activeName = name;
  });
  notify();
  return true;
}

/** Drop the override and fall back to the network the build was configured for. */
export async function clearNetworkOverride(): Promise<void> {
  let changed = false;
  await changeNetwork(async () => {
    await AsyncStorage.removeItem(NETWORK_OVERRIDE_KEY);
    hydration = Promise.resolve(getBuildTimeNetworkName());
    known = true;
    changed = activeName !== getBuildTimeNetworkName();
    activeName = getBuildTimeNetworkName();
  });
  if (changed) notify();
}

// ── Derived helpers ──────────────────────────────────────────────────────────────

/**
 * Whether the active network has everything it needs to talk to a chain. Both
 * networks now ship defaults for the RPC and the factory; this still catches an
 * override that blanks one, which would otherwise fail later in a request with
 * a worse error message.
 */
export function isNetworkConfigured(network = getNetwork()): boolean {
  return network.rpcUrl.length > 0 && network.factoryContractId.length > 0;
}

/** Human-readable list of what a network is missing, for a settings warning. */
export function describeMissingConfig(network = getNetwork()): string[] {
  const missing: string[] = [];
  if (!network.rpcUrl) missing.push('Soroban RPC URL');
  if (!network.factoryContractId) missing.push('factory contract ID');
  return missing;
}

/** Friendbot funding URL for `address`, or null on networks without a faucet. */
export function buildFriendbotUrl(address: string, network = getNetwork()): string | null {
  if (network.name !== 'testnet' || !network.friendbotUrl) return null;
  const url = new URL(network.friendbotUrl);
  url.searchParams.set('addr', address);
  return url.toString();
}

/**
 * SDK wallet config derived from the active network. Consumed by
 * {@link ../components/WalletProvider} via `useInvisibleWallet`. Reads
 * `getNetwork()` so it always reflects the current runtime override.
 */
export const walletConfig: WalletConfig = {
  factoryAddress: getNetwork().factoryContractId,
  rpcUrl: getNetwork().rpcUrl,
  networkPassphrase: getNetwork().networkPassphrase,
  // Required on React Native: there is no window.location to infer the
  // relying party from, and 'localhost' would fail domain association (#445).
  // Deliberately mirrors the build-time env in lib/relyingParty.ts instead of
  // the SDK's 'localhost' fallback (sdk/src/core.ts resolveRpId).
  rpId: getRelyingPartyId(),
  // Also required on RN: the SDK would default deploy() to `https://${rpId}`,
  // but native assertions carry the android:apk-key-hash origin — a wallet
  // deployed with the web origin rejects every native __check_auth (#9).
  origin: getWebAuthnOrigin(),
};
