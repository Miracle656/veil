/**
 * Secure on-device storage — the one helper the app routes sensitive wallet
 * data through.
 *
 * The browser wallet keeps its credentials in `localStorage` / `sessionStorage`;
 * on mobile that plain, unencrypted storage isn't acceptable for secrets. This
 * wraps `expo-secure-store` (iOS Keychain / Android Keystore) so wallet metadata
 * — credential id, contract address, public key — and the fee-payer secret live
 * in the platform secure enclave and survive relaunch, while never landing in
 * AsyncStorage or any plaintext store.
 *
 * Reads fail soft (a keychain error logs and returns `null`) so a transient
 * read never crashes a screen; writes surface their errors to the caller.
 */

import * as SecureStore from 'expo-secure-store';

/**
 * Canonical keys for the sensitive values kept in the keychain. Centralised here
 * so every reader and writer agrees on them (the values mirror the keys the web
 * wallet writes, so a backup from either client describes the same wallet). Keys
 * must match SecureStore's allowed set (`[A-Za-z0-9._-]`).
 */
export const SecureKey = {
  walletAddress: 'invisible_wallet_address',
  passkeyId: 'invisible_wallet_key_id',
  passkeyPublicKey: 'invisible_wallet_public_key',
  signerSecret: 'veil_signer_secret',
  /**
   * Passkeys added to the wallet beyond its primary one. Deliberately its own
   * key: the four above are the primary binding, and adding a device must never
   * write them (see lib/additionalSigners.ts).
   */
  additionalSigners: 'invisible_wallet_additional_signers',
  /**
   * Secrets of spending accounts this wallet has moved off, as a JSON array.
   * Kept because the old account still holds its reserve, and because a key
   * that has been overwritten cannot be asked for again. See
   * `retireFeePayerSecret` in lib/walletStore.ts.
   */
  retiredFeePayers: 'veil_retired_fee_payers',
  /**
   * The last money link this phone sent, with its key, from just before it is sent
   * until it was shared or never went through (services/moneyLink.ts). Without it a
   * lost answer would lose the key to money that has left.
   */
  sentLink: 'veil_money_link_sent',
} as const;

export type SecureKey = (typeof SecureKey)[keyof typeof SecureKey];

/**
 * Read a string from the keychain, or `null` when absent or on a read error.
 *
 * Android's keystore intermittently fails CONCURRENT reads (several screens
 * resolve wallet state at once on mount), and a transient failure that reads
 * as "no wallet" mis-routes the whole app (splash → welcome, login → fresh
 * recovery, assets → empty). Retry briefly before giving up.
 */
export async function getSecureItem(key: string): Promise<string | null> {
  try {
    return await readWithRetries(key);
  } catch (error) {
    console.warn(`[storage] failed to read "${key}" after retries`, error);
    return null;
  }
}

async function readWithRetries(key: string): Promise<string | null> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await SecureStore.getItemAsync(key);
    } catch (error) {
      lastError = error;
      await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
    }
  }
  throw lastError;
}

/**
 * Whether something is stored under `key`. Unlike {@link getSecureItem} it
 * rejects when the keychain cannot be read, for callers to whom "nothing there"
 * and "could not look" are different answers.
 */
export async function hasSecureItem(key: string): Promise<boolean> {
  return Boolean(await readWithRetries(key));
}

/** Said when a key must not be written over or made anew, because what is there could not be read. */
export const STORE_UNREAD_MESSAGE = 'Could not read this phone’s safe store. Nothing was changed. Try again in a moment.';

/** Said when it goes on: waiting has not helped, and there is only one way that does. */
export const STORE_STUCK_MESSAGE =
  'This phone’s safe store has not answered for a while. Nothing was changed. Restart the phone first. If it still says this, clear Veil’s data in the phone’s settings and sign in with your passkey again. That removes every key kept here: money that only a key on this phone can move is lost with it.';

const STUCK_AFTER = { times: 3, ms: 60_000 };
/** For each key that could not be read: how many times in a row, and since when. */
const unread = new Map<string, { times: number; since: number }>();

/** What is stored under `key`, or null when nothing is. Rejects, with a sentence, when the keychain cannot be read. */
export async function readSecureItem(key: string): Promise<string | null> {
  try {
    const value = await readWithRetries(key);
    unread.delete(key);
    return value;
  } catch (error) {
    console.warn(`[storage] failed to read "${key}" after retries`, error);
    const before = unread.get(key);
    const now = { times: (before?.times ?? 0) + 1, since: before?.since ?? Date.now() };
    unread.set(key, now);
    throw new Error(now.times >= STUCK_AFTER.times && Date.now() - now.since >= STUCK_AFTER.ms ? STORE_STUCK_MESSAGE : STORE_UNREAD_MESSAGE);
  }
}

/** Persist a string to the keychain. Errors propagate to the caller. */
export function setSecureItem(key: string, value: string): Promise<void> {
  return SecureStore.setItemAsync(key, value);
}

/** Remove a value from the keychain. */
export function deleteSecureItem(key: string): Promise<void> {
  return SecureStore.deleteItemAsync(key);
}

/**
 * Read and parse a JSON value from the keychain. Returns `null` when the key is
 * absent, unreadable, or holds malformed JSON — corrupt data never throws.
 */
export async function getSecureJSON<T>(key: string): Promise<T | null> {
  const raw = await getSecureItem(key);
  if (raw == null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    console.warn(`[storage] failed to parse JSON at "${key}"`, error);
    return null;
  }
}

/** Serialise and persist a JSON value to the keychain. */
export function setSecureJSON(key: string, value: unknown): Promise<void> {
  return setSecureItem(key, JSON.stringify(value));
}
