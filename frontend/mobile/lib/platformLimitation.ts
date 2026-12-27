/**
 * Platform limitation copy and detection.
 *
 * Background:
 * A Veil wallet contract currently stores a single WebAuthn origin at init/deploy,
 * which __check_auth compares byte-for-byte. A wallet created or first spent in
 * the mobile app is permanently bound to this app, and one created or first spent on
 * the web is permanently bound to the website.
 *
 * Contract issue #1003 tracks multi-origin support. Draft PR #1532 implements
 * the contract side, but deployed wallets and factories still use one origin,
 * so this warning remains truthful until that work ships with a new factory
 * and updated clients.
 *
 * REMOVE when multi-origin wallets are live for new deployments.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { rpc as SorobanRpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { isWalletDeployed } from './contractSpend';

export const PLATFORM_NAME = 'this mobile app';
export const OTHER_PLATFORM_NAME = 'the Veil website';

/**
 * Shown on the wallet creation screen before a passkey is registered.
 */
export const WALLET_CREATION_LIMITATION_MESSAGE =
  'This wallet will work in this mobile app only. Passkeys created here cannot sign transactions on the website.';

/**
 * Shown on the sign-in screen while the single-origin limit still stands.
 * Passkey and address sign-in refuse a wallet whose contract is bound to the
 * website (lib/passkeyLogin.ts), so this must not promise that it opens here.
 */
export const SIGN_IN_LIMITATION_MESSAGE =
  'A wallet first spent on the website can only sign transactions on the website, so open it in your browser instead. A wallet first spent here is likewise tied to this mobile app.';

/**
 * Shown before money leaves the wallet when that is, or may be, the first time,
 * which is the moment the contract is deployed and the platform origin becomes permanent.
 */
export const FIRST_SPEND_LIMITATION_MESSAGE =
  'The first time money leaves your wallet, the wallet is linked to this mobile app for good. The website can then no longer move what is in it.';

/**
 * Shown when sign-in or signing fails because the wallet was created/deployed on the other platform.
 */
export const WRONG_PLATFORM_ERROR_MESSAGE =
  'This wallet was created on the website and cannot be signed here. To move these funds, open this wallet in your browser.';

/**
 * Returns true if an origin string corresponds to a native mobile app.
 */
export function isNativeOrigin(origin: string): boolean {
  return origin.startsWith('android:') || origin.startsWith('ios:');
}

/**
 * Returns true if an origin string corresponds to a web application.
 */
export function isWebOrigin(origin: string): boolean {
  return origin.startsWith('http://') || origin.startsWith('https://');
}

/**
 * On the mobile platform, a wallet origin is from the wrong platform if it is a web origin.
 */
export function isWrongPlatformOrigin(contractOrigin: string): boolean {
  return isWebOrigin(contractOrigin);
}

/**
 * Reads the WebAuthn origin stored in the wallet contract instance on chain, if deployed.
 * Returns null if the wallet is undeployed, unreachable, or holds no stored origin.
 */
export async function fetchContractOrigin(
  rpcUrl: string,
  contractAddress: string | null,
): Promise<string | null> {
  if (!contractAddress || !contractAddress.startsWith('C')) return null;
  try {
    const server = new SorobanRpc.Server(rpcUrl);
    const res = await server.getContractData(
      contractAddress,
      xdr.ScVal.scvLedgerKeyContractInstance(),
      SorobanRpc.Durability.Persistent,
    );
    if (!res || !res.val) return null;
    const valAny = res.val as any;
    const contractData = typeof valAny.contractData === 'function' ? valAny.contractData() : valAny;
    if (!contractData) return null;
    const contractVal = typeof contractData.val === 'function' ? contractData.val() : contractData;
    if (!contractVal) return null;
    const instance = typeof contractVal.instance === 'function' ? contractVal.instance() : null;
    if (!instance) return null;
    const storage = typeof instance.storage === 'function' ? instance.storage() : null;
    if (!storage) return null;

    for (const entry of storage) {
      const nativeKey = scValToNative(entry.key());
      const isOriginKey =
        (Array.isArray(nativeKey) && nativeKey.length === 1 && nativeKey[0] === 'Origin') ||
        nativeKey === 'Origin';

      if (isOriginKey) {
        const nativeVal = scValToNative(entry.val());
        if (typeof nativeVal === 'string') return nativeVal;
        if (nativeVal instanceof Uint8Array || (typeof Buffer !== 'undefined' && Buffer.isBuffer(nativeVal))) {
          return new TextDecoder().decode(nativeVal);
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

const FIRST_SPEND_STORAGE_PREFIX = 'veil_first_spend_completed_';

/**
 * Check whether a wallet has never spent before.
 *
 * Returns true if the contract is not deployed yet and has no local record of having spent.
 * Once deployed or marked completed, returns false so it does not nag on every subsequent spend.
 */
export async function isFirstSpend(address: string | null): Promise<boolean> {
  // A plain account (G...) has no contract to tie to anything.
  if (!address?.startsWith('C')) return false;
  try {
    const recorded = await AsyncStorage.getItem(`${FIRST_SPEND_STORAGE_PREFIX}${address}`);
    if (recorded === 'true') return false;
  } catch {
    // ignore
  }

  const deployed = await isWalletDeployed(address);
  if (deployed) {
    void markFirstSpendCompleted(address);
    return false;
  }

  return true;
}

/**
 * Records that the first spend has occurred so we never show the warning again on subsequent spends.
 */
export async function markFirstSpendCompleted(address: string | null): Promise<void> {
  if (!address) return;
  try {
    await AsyncStorage.setItem(`${FIRST_SPEND_STORAGE_PREFIX}${address}`, 'true');
  } catch {
    // ignore
  }
}
