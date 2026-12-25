// Copied from frontend/wallet/lib/sorobanTx.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { Keypair, TransactionBuilder, rpc as SorobanRpc, type Transaction } from '@stellar/stellar-sdk'
import { buildSponsoredFeeBumpTransaction } from './feeBump'
import { assembleCall, signCall } from '@veil/testnet-fees'
import { rpcOptions } from './rpcOptions'
import { failedOnLedger, notSent, refused } from './txFailed'
import {
  LOOK_LIMIT_MS, SEND_LIMIT_MS, SEQUENCE_USED_POLLS, UnconfirmedTransactionError, sequenceUsed, withTimeLimit,
} from './txUnconfirmed'
import { describeFailure } from './walletInvoke'

export { UnconfirmedTransactionError } from './txUnconfirmed'

/** Said when the network has not confirmed a sent transaction in the time Veil waits for it. */
export const TX_UNCONFIRMED_MESSAGE = 'Transaction timed out - check status manually'

/** A thrown value's message: an Error's, a JSON-RPC error object's, or the value as text. */
function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message
  const message = (err as { message?: unknown } | null | undefined)?.message
  return typeof message === 'string' ? message : String(err)
}

/**
 * Sign a Soroban transaction XDR with the fee-payer key and submit via RPC.
 * Returns the transaction hash when the network confirms success.
 *
 * Throws a plain Error, or a TransactionFailedError with the network's own
 * answer in it, when it is known not to have gone through: the simulation
 * failed, the network rejected it, or it failed on chain. Throws an UnconfirmedTransactionError when it may have: the send or the wait for
 * it lost the network, or no answer came in time.
 *
 * `check` is given the transaction as it will be signed, after the simulation
 * has filled in its fee and authorisations. It throws to stop it there.
 *
 * `onSending` is given its hash and its last moment once it is signed, just
 * before it is sent, so a caller can keep them first. It throws to stop it too.
 */
export async function signAndSubmitSorobanXdr(params: {
  xdr: string
  signerSecret: string
  rpcUrl: string
  networkPassphrase: string
  sponsorSecret?: string
  check?: (tx: Transaction) => void
  onSending?: (sent: { hash: string; validUntil: number | null }) => void
}): Promise<string> {
  const rpc = new SorobanRpc.Server(params.rpcUrl, rpcOptions(params.rpcUrl))
  const signer = Keypair.fromSecret(params.signerSecret)

  const built = TransactionBuilder.fromXDR(params.xdr, params.networkPassphrase)

  // Ensure Soroban footprint/resources are assembled before submit.
  const sim = await rpc.simulateTransaction(built)
  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw notSent(sim.error)
  }

  const assembled = assembleCall(built, sim)
  params.check?.(assembled)
  if (params.sponsorSecret) assembled.sign(signer)
  const submission = params.sponsorSecret
    ? buildSponsoredFeeBumpTransaction({
        innerTransaction: assembled,
        networkPassphrase: params.networkPassphrase,
        sponsor: { secret: params.sponsorSecret },
      })
    : signCall(assembled, signer)
  const maxTime = Number(assembled.timeBounds?.maxTime)
  const validUntil = Number.isFinite(maxTime) && maxTime > 0 ? maxTime : null

  if (params.onSending) params.onSending({ hash: submission.hash().toString('hex'), validUntil })

  let sendResult: SorobanRpc.Api.SendTransactionResponse
  try {
    sendResult = await withTimeLimit(rpc.sendTransaction(submission), SEND_LIMIT_MS)
  } catch (err) {
    // The network may have taken it before the connection failed. Its hash is
    // known before it is sent, so it can still be looked up.
    throw new UnconfirmedTransactionError(
      `The network did not answer when the transaction was sent: ${messageOf(err)}`,
      submission.hash().toString('hex'),
      validUntil,
    )
  }
  const mayBeIn = sendResult.status === 'ERROR' && sequenceUsed(sendResult)
  if (sendResult.status === 'ERROR' && !mayBeIn) throw refused(sendResult, submission)

  const seconds = mayBeIn ? SEQUENCE_USED_POLLS : 30
  const until = Date.now() + seconds * 1_000
  for (let i = 0; i < seconds && Date.now() < until; i++) {
    let result: SorobanRpc.Api.GetTransactionResponse | null
    try {
      result = await withTimeLimit(rpc.getTransaction(sendResult.hash), LOOK_LIMIT_MS)
    } catch {
      // A look that failed is not an answer: ask again.
      result = null
    }
    if (result !== null && result.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      if (result.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        throw failedOnLedger(result, describeFailure(result, 'swap'))
      }
      return sendResult.hash
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }

  throw new UnconfirmedTransactionError(TX_UNCONFIRMED_MESSAGE, sendResult.hash, validUntil)
}
