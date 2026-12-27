/**
 * Deploy-on-first-use for the web wallet.
 *
 * A Veil wallet address is a pure function of the factory, the network and the
 * passkey's public key, so it is known before the contract is on chain.
 * Creation therefore no longer deploys. It used to, which on mainnet meant
 * a brand new user was told to fund a signer account they had never heard of
 * before they could have a wallet at all. Mobile never had that wall because it
 * already worked this way; the web now matches it.
 *
 * What genuinely needs the contract on chain is anything `__check_auth` has to
 * answer: spending the contract's own balance, signing for a dApp, and changing
 * signers. Those call `ensureWalletDeployed` first. Sending from the spending
 * (fee-payer) account does not touch the contract and needs none of this.
 *
 * "It is deployed" is not enough for them: the contract must also take approvals
 * from this website (./walletSetup.ts). When it does not, they stop before the
 * passkey. On mainnet they stop as well while that is not known, the Names and Veil-ians top-ups move no USDC to it, and Receive
 * and "Wallet created" give the spending address instead of its address.
 */

import { Address, Horizon, rpc as SorobanRpc, xdr } from '@stellar/stellar-sdk'
import { createKeypairSigner, type TransactionSigner } from '@veil/sdk'

import { getNetwork, walletConfig } from './network'
import { peekFeePayerKeypair } from './feePayer'
import { rpcOptions } from './rpcOptions'
import { WRONG_PLATFORM_ERROR_MESSAGE } from './platformLimitation'
import { VEIL_RP_ID, VEIL_WEB_ORIGIN, readWalletSetup, type WalletSetup } from './walletSetup'
import { walletLocal } from './walletStorage'

export type DeploymentState = 'deployed' | 'undeployed' | 'unknown'

/**
 * The wallet contract cannot be set up yet because the account that pays for
 * it holds no XLM. Carries the spending address so the UI can show where to
 * send it, which is the whole of what the user needs to know.
 */
export class WalletNotActivatedError extends Error {
  constructor(readonly spendingAddress: string | null) {
    super(
      spendingAddress
        ? `Your wallet isn't set up on-chain yet. The one-time setup is paid in XLM from your spending address — send a little XLM to ${spendingAddress}, then try again.`
        : "Your wallet isn't set up on-chain yet, and this browser has no spending key to pay for it. Unlock the wallet again, then retry.",
    )
    this.name = 'WalletNotActivatedError'
  }
}

/** The wallet is on Stellar, but this website cannot sign for it, so what needs it stops. */
export class WalletSettingsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WalletSettingsError'
  }
}

export const otherSettingsMessage = (address: string) =>
  `This wallet is not set up with Veil's settings for this website. Do not send money to ${address}. Receive with your spending address instead.`

export const ANOTHER_PASSKEY_MESSAGE =
  "This browser's passkey is not one of this wallet's passkeys. Open Veil on the device you use for this wallet, or recover it here."

export const WALLET_NOT_READ_MESSAGE =
  'Veil could not read your wallet on Stellar just now, so it stopped here. Try again in a moment.'

export const SETUP_NOT_SEEN_MESSAGE =
  "Your wallet's setup has not shown on Stellar yet, so Veil stopped here. Try again in a minute."

export const SETUP_ELSEWHERE_MESSAGE =
  `Veil sets up mainnet wallets only at ${VEIL_RP_ID}, and this page is somewhere else, so nothing was set up.`

/**
 * Whether the wallet contract exists on chain.
 *
 * `unknown` is its own answer on purpose. Collapsing an unreachable RPC into
 * `undeployed` would show a working, deployed wallet as "not set up yet" for as
 * long as the network blinked.
 */
/**
 * What a failed contract-instance read means: the wallet has never spent, or
 * something else went wrong.
 *
 * Separated from the RPC call because this is the part with the judgement in
 * it, and because the judgement was wrong: it recognised only "not found" and
 * "404", so a node answering in any other words produced `unknown`. That let
 * the caller carry on and read a signer list that could not exist, and a tester
 * opening Passkeys on an unspent wallet was shown the raw result:
 *
 *   HostError: Error(Storage, MissingValue) … "trying to get non-existing
 *   value for contract instance" … fn_call, CCDRZY5F…, get_signers
 *
 * A network failure must still be `unknown`. Calling that `undeployed` would
 * tell someone with a real, funded wallet that it does not exist.
 */
const CONTRACT_ABSENT = [
  'not found',
  '404',
  'missingvalue',
  'non-existing value for contract instance',
  'contract instance',
]

export function classifyContractDataError(err: unknown): DeploymentState {
  const message = (err instanceof Error ? err.message : String(err)).toLowerCase()
  return CONTRACT_ABSENT.some((phrase) => message.includes(phrase)) ? 'undeployed' : 'unknown'
}

export async function getDeploymentState(address: string | null): Promise<DeploymentState> {
  if (!address || !address.startsWith('C')) return 'unknown'
  try {
    const server = new SorobanRpc.Server(getNetwork().rpcUrl, rpcOptions(getNetwork().rpcUrl))
    // getLedgerEntries, not getContractData: the SDK's getContractData rejects with the same plain
    // `{ code: 404 }` object for a missing contract and for a failed request, so the two cannot be
    // told apart there. Here a missing contract is an empty answer, and only a failure throws.
    const { entries } = await server.getLedgerEntries(
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(address).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent(),
        }),
      ),
    )
    return entries.length > 0 ? 'deployed' : 'undeployed'
  } catch (err) {
    return classifyContractDataError(err)
  }
}

/** What `deploy` writes into a wallet: it takes them from the config, or else from the page (sdk/src/core.ts). */
const pageSettings = () => ({
  rpId: walletConfig.rpId ?? window.location.hostname,
  origin: walletConfig.origin ?? window.location.origin,
})

/** The wallet at `address`, checked against this browser's passkey. On testnet, against the page it is open on too. */
export async function getWalletSetup(address: string): Promise<WalletSetup> {
  try {
    const server = new SorobanRpc.Server(getNetwork().rpcUrl, rpcOptions(getNetwork().rpcUrl))
    const site = getNetwork().name === 'mainnet' ? undefined : { wasm: null, ...pageSettings() }
    return await readWalletSetup(address, server, walletLocal.getItem('invisible_wallet_public_key'), site)
  } catch {
    return 'unknown'
  }
}

/**
 * `getDeploymentState` for anything about to rely on the wallet. Here `deployed`
 * also means set up for this website with this browser's passkey, and any other
 * wallet that is there throws, with words for the screen.
 */
export async function getUsableDeployment(address: string | null): Promise<DeploymentState> {
  if (!address) return 'unknown'
  switch (await getWalletSetup(address)) {
    case 'this-website':
      return 'deployed'
    case 'not-set-up':
      return 'undeployed'
    case 'unknown':
      return 'unknown'
    case 'android-app':
      throw new WalletSettingsError(WRONG_PLATFORM_ERROR_MESSAGE)
    case 'another-passkey':
      throw new WalletSettingsError(ANOTHER_PASSKEY_MESSAGE)
    case 'other-settings':
      throw new WalletSettingsError(otherSettingsMessage(address))
  }
}

/** Whether `deploy` would write Veil's own settings. */
function deploysVeilSettings(): boolean {
  const { rpId, origin } = pageSettings()
  return rpId === VEIL_RP_ID && origin === VEIL_WEB_ORIGIN
}

/** How often, and how far apart in ms, a wallet that was just set up is looked for. */
const SETUP_READS = 5
const SETUP_READ_GAP = 1_500

/**
 * The factory's refusal to set a wallet up twice: AlreadyDeployed, in
 * contracts/factory/src/lib.rs. Only the error itself counts, not one named in
 * the event log after it.
 */
const ALREADY_THERE = /HostError: Error\(Contract, #3\)/

/**
 * It reached a ledger and failed there. A setup asks for just the resources it
 * needed when it was simulated, and needs a little more when another wallet is
 * set up in the same ledger. Simulated again, it asks for enough.
 */
const FAILED_ON_LEDGER = 'Transaction failed with status: FAILED'

export const SETUP_FAILED_MESSAGE = 'Your wallet could not be set up just now. Try again.'

const NETWORK_BUSY_MESSAGE = 'Stellar is very busy just now, so your wallet is not set up yet. Try again in a moment.'

/** Resolves once the wallet that was just set up can be read, with Veil's settings. */
async function waitUntilUsable(address: string): Promise<void> {
  for (let read = 0; read < SETUP_READS; read++) {
    if (read > 0) await new Promise((resolve) => setTimeout(resolve, SETUP_READ_GAP))
    if ((await getUsableDeployment(address)) === 'deployed') return
  }
  throw new Error(SETUP_NOT_SEEN_MESSAGE)
}

/**
 * Deploy the wallet contract if it is not already on chain.
 *
 * `deploy` comes from the wallet hook, which a plain module cannot reach. It is
 * safe to call when the state is merely `unknown`: a wallet that is there is not
 * set up twice, and the factory's refusal is taken as "it is there".
 *
 * On mainnet it resolves only once the wallet has been read there with Veil's
 * settings for this website, so money may be moved to it after this and not
 * before. A wallet that cannot be read stops it.
 */
export async function ensureWalletDeployed(
  deploy: (signer: TransactionSigner) => Promise<unknown>,
  address: string | null,
): Promise<void> {
  if (!address) throw new Error('No wallet address in this session. Unlock the wallet again.')
  const mainnet = getNetwork().name === 'mainnet'
  const state = await getUsableDeployment(address)
  if (state === 'deployed') return
  if (mainnet && state === 'unknown') throw new Error(WALLET_NOT_READ_MESSAGE)
  if (mainnet && !deploysVeilSettings()) throw new Error(SETUP_ELSEWHERE_MESSAGE)

  const feePayer = peekFeePayerKeypair()
  if (!feePayer) throw new WalletNotActivatedError(null)

  // Check for XLM before asking the network to run the deploy, so the failure
  // is a sentence about what to do rather than a simulation error.
  try {
    await new Horizon.Server(getNetwork().horizonUrl).loadAccount(feePayer.publicKey())
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status
    if (status === 404) throw new WalletNotActivatedError(feePayer.publicKey())
    throw err
  }

  const setUp = async (again: boolean): Promise<void> => {
    try {
      await deploy(createKeypairSigner(feePayer))
    } catch (err) {
      if (!(err instanceof Error) || err.message !== FAILED_ON_LEDGER) throw err
      const now = await getUsableDeployment(address)
      if (now === 'deployed') return
      if (!again || now === 'unknown') throw new Error(SETUP_FAILED_MESSAGE)
      await setUp(false)
    }
  }

  try {
    await setUp(true)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // Refused because the wallet is there, even if a read does not show it yet.
    if (!ALREADY_THERE.test(message)) {
      // It may have been set up meanwhile, such as from another tab.
      if (mainnet && (await getUsableDeployment(address)) === 'deployed') return
      // Its offer was too low for this moment. More XLM would not change that.
      if (/txInsufficientFee/.test(message)) throw new Error(NETWORK_BUSY_MESSAGE)
      if (/insufficient|underfunded|balance/i.test(message)) {
        throw new WalletNotActivatedError(feePayer.publicKey())
      }
      throw err
    }
  }

  if (mainnet) await waitUntilUsable(address)
}
