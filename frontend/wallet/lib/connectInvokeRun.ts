/**
 * Veil Connect: preparing and making a contract call another app asked for.
 *
 * Two steps, and the second repeats the first on purpose:
 *
 *  1. `previewInvoke` simulates the call and reads what it would have the
 *     person approve (lib/connectInvoke.ts). Nothing is signed.
 *  2. `runInvoke` makes the call through the wallet's one signing path
 *     (lib/walletInvoke.ts). That path simulates again, and the result is read
 *     again and compared with what was shown. A contract whose behaviour
 *     changed in between is refused before the passkey is asked for anything.
 *
 * The transaction is built here from a contract id, a function name and typed
 * arguments. An app never supplies a transaction for Veil to sign.
 */
import {
  Asset,
  Contract,
  TransactionBuilder,
  rpc as SorobanRpc,
} from '@stellar/stellar-sdk'
import type { TransactionSigner } from '@veil/sdk'

import type { ConnectApp, ConnectRequest } from './connect'
import {
  invokeArgsToScVals,
  readAuthEntries,
  type Allowance,
  type Approval,
  type AuthContext,
  type Movement,
} from './connectInvoke'
import { inclusionFee } from './fees'
import { getNetwork, getNetworkName, getUsdcIssuer } from './network'
import { requirePasskey } from './passkeyAuth'
import { buildSignAuthEntry, getFeePayerKeypair } from './passkeySigner'
import { ensureWalletDeployed, getUsableDeployment } from './walletDeployment'
import { invokeAsWallet } from './walletInvoke'
import { TX_VALID_SECONDS } from '@/lib/txValidity'
import { whenFree } from './rpcAsk'

export type InvokeRequest = Extract<ConnectRequest, { type: 'invoke' }>

export type InvokePreview = {
  approvals: Approval[]
  movements: Movement[]
  allowances: Allowance[]
  digest: string
  /** The network's charge for the call, in XLM, as the simulation estimates it. */
  feeXlm: string
  /** The spending account (G…) that carries the transaction. */
  spending: string
  /** The wallet contract is not on chain yet, so approving sets it up first. */
  needsSetup: boolean
}

/** A sentence the person can act on. Nothing was signed when this is thrown. */
export class InvokeRefused extends Error {}

/**
 * The latest ledger, or null when it could not be read.
 *
 * It is only needed to judge how long an allowance lasts. A call with no
 * allowance does not need it, so a failed read must not stop that call: with
 * null, an allowance is refused and everything else goes on as before.
 */
async function latestLedgerOrNull(server: SorobanRpc.Server): Promise<number | null> {
  try {
    const { sequence } = await server.getLatestLedger()
    return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : null
  } catch {
    return null
  }
}

/** The token contracts that Veil can name on the active network, each found by its issuer. */
export function knownTokens(): Record<string, string> {
  const { networkPassphrase } = getNetwork()
  const known: Record<string, string> = {
    [Asset.native().contractId(networkPassphrase)]: 'XLM',
  }
  try {
    known[new Asset('USDC', getUsdcIssuer()).contractId(networkPassphrase)] = 'USDC'
  } catch {
    // USDC is not set up on this network: its contract is then shown by id.
  }
  return known
}

function authContext(
  wallet: string,
  spending: string,
  app: ConnectApp,
  latestLedger: number | null,
): AuthContext {
  return {
    wallet,
    spending,
    knownTokens: knownTokens(),
    spenders: app.spenders?.[getNetworkName()] ?? [],
    latestLedger,
  }
}

/** Simulate the call and read what it asks the person to approve. Signs nothing. */
export async function previewInvoke(request: InvokeRequest, wallet: string, app: ConnectApp): Promise<InvokePreview> {
  const network = getNetwork()
  const feePayer = getFeePayerKeypair()
  const rpc = new SorobanRpc.Server(network.rpcUrl)

  let account
  try {
    account = await rpc.getAccount(feePayer.publicKey())
  } catch {
    throw new InvokeRefused(
      'Your spending account has no XLM yet, so it cannot pay the network fee. Add a little XLM in Veil, then try again.',
    )
  }

  const tx = new TransactionBuilder(account, {
    fee: inclusionFee(),
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(new Contract(request.contract).call(request.method, ...invokeArgsToScVals(request.args)))
    .setTimeout(TX_VALID_SECONDS)
    .build()

  const sim = await whenFree(() => rpc.simulateTransaction(tx))
  if (SorobanRpc.Api.isSimulationError(sim)) {
    // The contract refused, or the function or its arguments are wrong. Why is
    // for the app's own developer, in the console.
    console.error('[connect] the contract refused:', sim.error)
    throw new InvokeRefused('The contract would not accept this call, so nothing was sent.')
  }
  const ok = sim as SorobanRpc.Api.SimulateTransactionSuccessResponse

  const latestLedger = await latestLedgerOrNull(rpc)
  const reading = readAuthEntries(ok.result?.auth ?? [], authContext(wallet, feePayer.publicKey(), app, latestLedger))
  if (!reading.ok) throw new InvokeRefused(reading.reason)

  // A call the wallet must approve needs the wallet to exist on chain. A wallet is deployed on first
  // use, and this may be that first use: say so now, and deploy when the person approves.
  const needsSetup =
    reading.approvals.some((a) => a.signer === 'wallet') && (await getUsableDeployment(wallet)) === 'undeployed'

  const stroops = BigInt(ok.minResourceFee ?? '0') + BigInt(inclusionFee())
  const feeXlm = (Number(stroops) / 1e7).toFixed(7).replace(/0+$/, '').replace(/\.$/, '')

  return {
    approvals: reading.approvals,
    movements: reading.movements,
    allowances: reading.allowances,
    digest: reading.digest,
    feeXlm,
    spending: feePayer.publicKey(),
    needsSetup,
  }
}

/**
 * Make the call the person approved. `digest` is the one from the preview they
 * were shown; a call that no longer reads the same is refused unsigned.
 */
export async function runInvoke(
  request: InvokeRequest,
  wallet: string,
  preview: Pick<InvokePreview, 'digest' | 'approvals' | 'needsSetup'>,
  app: ConnectApp,
  deploy: (signer: TransactionSigner) => Promise<unknown>,
  /** Given the hash just before it is sent. Throws to stop it. */
  onSending: (hash: string) => void,
): Promise<{ hash: string; result: string | null; spending: string }> {
  const network = getNetwork()
  const feePayer = getFeePayerKeypair()
  // Read again at the ledger it is now: an allowance that was inside its time limit when it was
  // shown is checked against the limit again when it is signed.
  const latestLedger = await latestLedgerOrNull(new SorobanRpc.Server(network.rpcUrl))
  const ctx = authContext(wallet, feePayer.publicKey(), app, latestLedger)

  // The wallet's own approval is a passkey prompt per tree. A call that only
  // the spending account approves would otherwise go out on a stored key
  // alone, so the passkey is asked for here instead.
  if (!preview.approvals.some((a) => a.signer === 'wallet')) await requirePasskey()

  if (preview.needsSetup) await ensureWalletDeployed(deploy, wallet)

  const hash = await invokeAsWallet({
    contractId: request.contract,
    method: request.method,
    args: invokeArgsToScVals(request.args),
    walletAddress: wallet,
    feePayerKeypair: feePayer,
    signAuthEntry: buildSignAuthEntry(),
    rpcUrl: network.rpcUrl,
    networkPassphrase: network.networkPassphrase,
    label: 'connect-invoke',
    onSending,
    checkAuthEntries: (entries) => {
      const again = readAuthEntries(entries, ctx)
      if (!again.ok) throw new InvokeRefused(again.reason)
      if (again.digest !== preview.digest) {
        throw new InvokeRefused(
          'What this call would do changed while you were reading it, so nothing was sent. Close this window and start again.',
        )
      }
    },
  })

  // What the contract returned, for the app. Never the reason a call that
  // already succeeded is reported as failed.
  let result: string | null = null
  try {
    const done = await new SorobanRpc.Server(network.rpcUrl).getTransaction(hash)
    if (done.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS && done.returnValue) {
      result = done.returnValue.toXDR('base64')
    }
  } catch {
    result = null
  }

  return { hash, result, spending: feePayer.publicKey() }
}
