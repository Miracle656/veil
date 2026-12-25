/**
 * Reading from the network, for the services: always the network the app is on, and
 * never one network's figures shown on the other.
 */
import { Keypair } from '@stellar/stellar-sdk';

import { holdNetwork, learnNetwork, networkIsKnown, type VeilNetwork, type VeilNetworkName } from '../lib/network';
import { getFeePayerAddress } from '../lib/activity';
import { getWalletAddress, readSignerSecret } from '../lib/walletStore';
import { NETWORK_UNKNOWN_MESSAGE, getNetwork, getNetworkName } from '../shared/lib/network';

/** Thrown when the app changed network while something was read. Whoever asked asks again; nobody is told. */
export class NetworkMoved extends Error {
  constructor() {
    super('The network changed while Veil was reading. It reads again.');
    this.name = 'NetworkMoved';
  }
}

/** The network the app is on, once the person's choice is known. Throws when it could not be read. */
export async function ready(): Promise<VeilNetwork> {
  await learnNetwork();
  if (!networkIsKnown()) throw new Error(NETWORK_UNKNOWN_MESSAGE);
  return getNetwork();
}

/** What `read` gives, when the app is still on the network it was read from. */
export async function reading<T>(read: (network: VeilNetwork) => Promise<T>): Promise<T> {
  const network = await ready();
  const value = await read(network);
  if (getNetworkName() !== network.name) throw new NetworkMoved();
  return value;
}

/**
 * The same for a reading that writes down what it found. The app waits with a change
 * of network until it has ended, and `signal` tells it to.
 */
export async function readingAndKeeping<T>(read: (network: VeilNetwork, signal: AbortSignal) => Promise<T>, stop?: AbortSignal): Promise<T> {
  const network = await ready();
  const hold = holdNetwork('reading');
  const either = new AbortController();
  const end = () => either.abort();
  for (const signal of [hold.signal, stop]) {
    if (signal?.aborted) end();
    signal?.addEventListener('abort', end);
  }
  try {
    if (getNetworkName() !== network.name) throw new NetworkMoved();
    return await read(network, either.signal);
  } finally {
    hold.signal.removeEventListener('abort', end);
    stop?.removeEventListener('abort', end);
    hold.release();
  }
}

/**
 * The spending account (G…) of the wallet on this phone for the network the app is on,
 * or null when there is none. Rejects, with a sentence, when the phone could not say.
 */
export async function spendingAccount(): Promise<string | null> {
  await ready();
  const account = await getFeePayerAddress();
  if (account) return account;
  const secret = await readSignerSecret();
  return secret ? Keypair.fromSecret(secret).publicKey() : null;
}

/** Where this wallet is paid. */
export type Mine =
  /** The spending account, G…: every wallet and exchange can pay it. */
  | { is: 'spending'; address: string }
  /** This phone has the wallet but no key of a spending account for it: only its own address, C…, is left. */
  | { is: 'wallet'; address: string }
  | { is: 'none' };

export async function whereImPaid(): Promise<Mine> {
  const spending = await spendingAccount();
  if (spending) return { is: 'spending', address: spending };
  const wallet = await getWalletAddress();
  return wallet ? { is: 'wallet', address: wallet } : { is: 'none' };
}

export type { VeilNetwork, VeilNetworkName };
