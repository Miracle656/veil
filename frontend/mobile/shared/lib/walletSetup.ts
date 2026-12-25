// Copied from frontend/wallet/lib/walletSetup.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Which wallet is at an address: a v1 Veil wallet that Veil can sign
 * for from here, one made in the Android app, one this browser's passkey is
 * not on, one with other settings, or none yet.
 *
 * A wallet's address is known before its contract is on Stellar, and whether
 * a contract is there does not say how it was set up. This reads what the
 * contract keeps. Receive and "Wallet created" show the contract
 * address only when the answer allows it (hooks/useContractAddress.ts), and on
 * mainnet the Names and Veil-ians top-ups move USDC to it only then.
 *
 * It takes the reader it is given and loads nothing of the browser's, so a
 * route can use it too.
 */

import { Address, StrKey, xdr, type rpc } from '@stellar/stellar-sdk'

/** The v1 Veil wallet's wasm, which the mainnet factory deploys (lib/network.ts, contracts/deployments.json). */
export const V1_WALLET_WASM_HASH = 'b485f817469402ba4ccc24ea30077308f69589cbe0897db49087b15f58659ea5'

/**
 * The settings a Veil wallet keeps for its passkey, and signs with: the site
 * the passkey belongs to, and where it is used, the web wallet or the Android
 * app (frontend/mobile/lib/relyingParty.ts).
 */
export const VEIL_RP_ID = 'app.useveilapp.xyz'
export const VEIL_WEB_ORIGIN = 'https://app.useveilapp.xyz'
export const VEIL_ANDROID_ORIGIN = 'android:apk-key-hash:D9qli1VVzfL7b5X0pddQcUG1tB6298g7VBbxvJkJV0Q'

/** Reads the ledger of the network asked about: an rpc.Server will do. */
export type LedgerReader = Pick<rpc.Server, 'getLedgerEntries'>

export type WalletSetup =
  /** Nothing is at the address yet. */
  | 'not-set-up'
  /** Set up with Veil's settings for this website. */
  | 'this-website'
  /** Set up with Veil's settings for the Android app, which is where it signs. */
  | 'android-app'
  /** Set up with Veil's settings for this website, but this browser's passkey is not one of its signers. */
  | 'another-passkey'
  /** Something else is there: other code, another site, or another origin. */
  | 'other-settings'
  /** Stellar could not be read. It says nothing about the wallet. */
  | 'unknown'

/** It is there, and takes no approval from this website. */
export type NotFromHere = Extract<WalletSetup, 'android-app' | 'another-passkey' | 'other-settings'>
export const isNotFromHere = (setup: WalletSetup | 'reading' | null): setup is NotFromHere =>
  setup === 'android-app' || setup === 'another-passkey' || setup === 'other-settings'

/** The wasm a contract runs, or null when it runs none or cannot be read. */
function wasmHashOf(instance: xdr.ScContractInstance): string | null {
  try {
    const executable = instance.executable()
    if (executable.switch().value !== xdr.ContractExecutableType.contractExecutableWasm().value) return null
    return executable.wasmHash().toString('hex')
  } catch {
    return null
  }
}

/**
 * What a v1 wallet keeps in its instance (contracts/invisible_wallet/src/storage.rs):
 * the site and origin it signs for, and its passkeys as hex. Null when any of
 * it is missing or is not what a wallet keeps.
 */
function walletSettings(instance: xdr.ScContractInstance): { rpId: string; origin: string; signers: string[] } | null {
  try {
    const kept = new Map<string, xdr.ScVal>()
    for (const entry of instance.storage() ?? []) {
      const name = entry.key().switch().name === 'scvVec' ? entry.key().vec() : null
      if (name?.length === 1) kept.set(name[0].sym().toString(), entry.val())
    }
    const text = (name: string) => Buffer.from(kept.get(name)!.bytes()).toString('utf8')
    const signers = (kept.get('Signers')!.map() ?? []).map((signer) => Buffer.from(signer.val().bytes()).toString('hex'))
    return signers.length > 0 ? { rpId: text('RpId'), origin: text('Origin'), signers } : null
  } catch {
    return null
  }
}

/** What a wallet must keep for a website to sign for it. */
export interface Site {
  /** The code it must run. Null: any, as on testnet, whose factory deploys other code than mainnet's. */
  wasm: string | null
  rpId: string
  origin: string
}

const VEIL_ON_MAINNET: Site = { wasm: V1_WALLET_WASM_HASH, rpId: VEIL_RP_ID, origin: VEIL_WEB_ORIGIN }

/**
 * Read the wallet at `address`. `passkey` is this browser's public
 * key in hex; when it is known, it must be among the wallet's signers for the
 * answer to be `this-website`.
 *
 * `site` is the website that would sign: Veil's own on mainnet, unless said.
 *
 * Never throws: a failed read, or an answer about something else, is `unknown`.
 */
export async function readWalletSetup(
  address: string,
  ledger: LedgerReader,
  passkey?: string | null,
  site: Site = VEIL_ON_MAINNET,
): Promise<WalletSetup> {
  if (!StrKey.isValidContract(address)) return 'unknown'
  try {
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(address).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
      }),
    )
    const { entries } = await ledger.getLedgerEntries(key)
    if (entries.length === 0) return 'not-set-up'

    const data = entries.find((entry) => entry.key.toXDR('base64') === key.toXDR('base64'))?.val.contractData()
    if (!data || Address.fromScAddress(data.contract()).toString() !== address) return 'unknown'

    const instance = data.val().instance()
    if (site.wasm !== null && wasmHashOf(instance) !== site.wasm) return 'other-settings'
    const settings = walletSettings(instance)
    if (settings?.rpId === VEIL_RP_ID && settings.origin === VEIL_ANDROID_ORIGIN) return 'android-app'
    if (settings?.rpId !== site.rpId || settings.origin !== site.origin) return 'other-settings'
    if (passkey && !settings.signers.includes(passkey.replace(/^0x/, '').toLowerCase())) return 'another-passkey'
    return 'this-website'
  } catch {
    return 'unknown'
  }
}
