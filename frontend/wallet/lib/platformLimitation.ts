/**
 * Platform limitation copy and detection.
 *
 * Background:
 * A Veil wallet contract currently stores a single WebAuthn origin at init/deploy,
 * which __check_auth compares byte-for-byte. A wallet created or first spent on
 * the web is permanently bound to this website, and one created or first spent on
 * mobile is permanently bound to the mobile app.
 *
 * Contract issue #1003 tracks multi-origin support. Draft PR #1532 implements
 * the contract side, but deployed wallets and factories still use one origin,
 * so this warning remains truthful until that work ships with a new factory
 * and updated clients.
 *
 * REMOVE when multi-origin wallets are live for new deployments.
 */

import { rpc as SorobanRpc, scValToNative, xdr } from '@stellar/stellar-sdk'
import { getDeploymentState, type DeploymentState } from './walletDeployment'

export const PLATFORM_NAME = 'this website'
export const OTHER_PLATFORM_NAME = 'the Veil mobile app'

/**
 * Shown on the wallet creation screen before a passkey is registered.
 */
export const WALLET_CREATION_LIMITATION_MESSAGE =
  'This wallet will work on this website only. Passkeys created here cannot sign transactions in the mobile app.'

/**
 * Shown on sign-in screens while the single-origin limit still stands.
 * Signing in/viewing is not blocked; only contract signing is platform-bound.
 */
export const SIGN_IN_LIMITATION_MESSAGE =
  'Before you spend: a wallet first spent in the mobile app can be viewed here, but it can only sign transactions in the mobile app. A wallet first spent here is likewise tied to this website.'

/**
 * Shown on the review/confirm screen before the wallet's first spend,
 * which is the moment the contract is deployed and the platform origin becomes permanent.
 */
export const FIRST_SPEND_LIMITATION_MESSAGE =
  'This first spend permanently links your wallet to this website. You will not be able to sign transactions for this wallet from the mobile app.'

/**
 * Shown where the person agrees to Veil setting their wallet up on Stellar
 * before a deposit (app/receive/other-chain), which links it in the same way.
 */
export const WALLET_SETUP_LIMITATION_MESSAGE =
  'This permanently links your wallet to this website. You will not be able to sign transactions for this wallet from the mobile app.'

/**
 * Bringing USDC in from another chain (app/receive/other-chain) to a wallet
 * made in the Android app: what is said before anything else, the question it
 * asks, what a yes needs, the way out for a no, and what is said on arrival.
 * It goes to that wallet only when its spending account cannot take it: what
 * would let the account take the next one is offered before the question.
 *
 * The question is about the address, which the page shows under it as the app
 * shows it, because the app may hold another wallet by now. "Contract address",
 * "Receive" and "Enable USDC" are the app's own words (frontend/mobile/app/receive.tsx).
 */
export const APP_WALLET_DEPOSIT = {
  notice:
    'This wallet was set up by the Veil app on Android. The USDC will arrive in it, and you spend it from the app, not from this website.',
  turnOn:
    'To use it on this website, turn USDC on in Assets first. 0.5 XLM is set aside for it. Your next deposit then lands in your spending account.',
  fundFirst:
    'To use it on this website, send your spending account about 2 XLM and turn USDC on in Assets first. Your next deposit then lands in that account.',
  noButAssets:
    'Only the Android app that holds this wallet can spend USDC sent to that address. Turn USDC on in Assets instead, then press Send again.',
  question: 'Open Receive in the Veil app on your Android phone, on Mainnet. Is this its Contract address?',
  yes: 'Receiving it needs no XLM. Using it does: have about 2 XLM in the app. If USDC is not listed there, open Receive and tap Enable USDC.',
  no: 'Only the Android app that holds this wallet can spend the USDC. The iPhone app cannot. Make a wallet on this website instead, and bring your USDC to that one.',
  /** After the address of the web wallet, said by the page. */
  how: 'This browser already has a wallet, so use another browser, or another browser profile, that has your EVM wallet. Open {address} there, press Create wallet, and check that it is on Mainnet.',
  arrived: 'Open the Veil app on your Android phone to use it.',
  notListed: 'If the app does not list USDC yet, open Receive there and tap Enable USDC. It takes a little XLM.',
} as const

/**
 * Shown when sign-in or signing fails because the wallet was created/deployed on the other platform.
 */
export const WRONG_PLATFORM_ERROR_MESSAGE =
  'This wallet was set up by the Veil mobile app, so it cannot be signed here. To move these funds, open the app on your phone.'

/**
 * Returns true if an origin string corresponds to a native mobile app.
 */
export function isNativeOrigin(origin: string): boolean {
  return origin.startsWith('android:') || origin.startsWith('ios:')
}

/**
 * Returns true if an origin string corresponds to a web application.
 */
export function isWebOrigin(origin: string): boolean {
  return origin.startsWith('http://') || origin.startsWith('https://')
}

/**
 * On the web platform, a wallet origin is from the wrong platform if it is a native mobile origin.
 */
export function isWrongPlatformOrigin(contractOrigin: string): boolean {
  return isNativeOrigin(contractOrigin) || !isWebOrigin(contractOrigin)
}

/**
 * Reads the WebAuthn origin stored in the wallet contract instance on chain, if deployed.
 * Returns null if the wallet is undeployed, unreachable, or holds no stored origin.
 */
export async function fetchContractOrigin(
  rpcUrl: string,
  contractAddress: string | null,
): Promise<string | null> {
  if (!contractAddress || !contractAddress.startsWith('C')) return null
  try {
    const server = new SorobanRpc.Server(rpcUrl)
    const res = await server.getContractData(
      contractAddress,
      xdr.ScVal.scvLedgerKeyContractInstance(),
      SorobanRpc.Durability.Persistent,
    )
    if (!res || !res.val) return null
    const valAny = res.val as any
    const contractData = typeof valAny.contractData === 'function' ? valAny.contractData() : valAny
    if (!contractData) return null
    const contractVal = typeof contractData.val === 'function' ? contractData.val() : contractData
    if (!contractVal) return null
    const instance = typeof contractVal.instance === 'function' ? contractVal.instance() : null
    if (!instance) return null
    const storage = typeof instance.storage === 'function' ? instance.storage() : null
    if (!storage) return null

    for (const entry of storage) {
      const nativeKey = scValToNative(entry.key())
      const isOriginKey =
        (Array.isArray(nativeKey) && nativeKey.length === 1 && nativeKey[0] === 'Origin') ||
        nativeKey === 'Origin'

      if (isOriginKey) {
        const nativeVal = scValToNative(entry.val())
        if (typeof nativeVal === 'string') return nativeVal
        if (nativeVal instanceof Uint8Array || (typeof Buffer !== 'undefined' && Buffer.isBuffer(nativeVal))) {
          return new TextDecoder().decode(nativeVal)
        }
      }
    }
    return null
  } catch {
    return null
  }
}

const FIRST_SPEND_STORAGE_PREFIX = 'veil_first_spend_completed_'

/**
 * Check whether a wallet has never spent before.
 *
 * Returns true if the contract is not deployed yet and has no local record of having spent.
 * Once deployed or marked completed, returns false so it does not nag on every subsequent spend.
 */
export async function isFirstSpend(
  address: string | null,
  knownState?: DeploymentState,
): Promise<boolean> {
  if (!address) return false
  if (typeof window !== 'undefined') {
    const recorded = localStorage.getItem(`${FIRST_SPEND_STORAGE_PREFIX}${address}`)
    if (recorded === 'true') return false
  }

  const state = knownState ?? (await getDeploymentState(address))
  if (state === 'deployed') {
    markFirstSpendCompleted(address)
    return false
  }

  // Undeployed means it has never executed a contract transaction.
  return state === 'undeployed'
}

/**
 * Records that the first spend has occurred so we never show the warning again on subsequent spends.
 */
export function markFirstSpendCompleted(address: string | null): void {
  if (!address || typeof window === 'undefined') return
  try {
    localStorage.setItem(`${FIRST_SPEND_STORAGE_PREFIX}${address}`, 'true')
  } catch {
    // Storage quota or private mode - safe to ignore
  }
}
