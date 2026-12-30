/**
 * Invoke a contract *as the Veil wallet*, authorised by its passkey.
 *
 * A Veil wallet is a `C…` contract account, so `require_auth()` on it runs
 * `__check_auth`, which verifies a WebAuthn assertion. Any contract call that
 * spends from the wallet — a SAC transfer, buying a name, anything — has to go
 * through the same seven steps, and several of them are only obvious once you
 * have got them wrong:
 *
 *  1. Probe the wallet's nonce, because the signature vector is four elements
 *     on pre-nonce WASM and five on nonce-aware WASM.
 *  2. Build the invocation against the fee-payer's `G…` account.
 *  3. Simulate in *recording* mode to discover the auth entries.
 *  4. Sign each auth entry's `HashIdPreimage` with the passkey.
 *  5. Rebuild with the signed entries and simulate **again**, in *enforce*
 *     mode. Recording mode never executes `__check_auth`, so its footprint
 *     omits the wallet's own instance storage and submitting it trips
 *     "trying to access contract instance outside of the footprint".
 *  6. Assemble from the *second* simulation, for the right footprint and fee.
 *  7. Submit and poll.
 *
 * This module is the single implementation of that sequence. It was extracted
 * from `sweepContractBalance.ts`, which now calls it: a second hand-written
 * copy of a passkey money path is a second place for the nonce handling or the
 * enforce-mode re-simulation to drift.
 */

import { networkClock } from './networkClock'
import { TX_VALID_SECONDS, applyTxDeadline } from './txValidity'
import {
  Account,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
  type FeeBumpTransaction,
  type Transaction,
} from '@stellar/stellar-sdk'
import type { WebAuthnSignature } from '@veil/sdk'

import { onlyWhatWasAsked } from './askedFor'
import { inclusionFee } from './fees'
import { assembleCall, signCall } from '@veil/testnet-fees'
import { failedOnLedger, notSent, refused } from './txFailed'
import {
  LOOK_LIMIT_MS, SEND_LIMIT_MS, SEQUENCE_USED_POLLS, UNCONFIRMED_MESSAGE, UnconfirmedTransactionError, sequenceUsed, withTimeLimit,
} from './txUnconfirmed'
import { walletContractErrorMessage } from './walletContractError'
import { whenFree } from './rpcAsk'

/**
 * How long a transaction built here stays valid, in seconds.
 *
 * It was 30. On a phone with a slow connection, reading the account,
 * simulating, a fingerprint prompt and sending can use most of that, and the
 * transaction then expires before a ledger takes it. A real name purchase
 * failed that way on 2026-11-30. Ninety seconds leaves room, and an expired
 * transaction still cannot be replayed later.
 */
export { TX_VALID_SECONDS }

/**
 * How many times to ask whether the transaction landed, a second apart.
 *
 * Longer than the transaction is valid, on purpose: once this runs out the
 * transaction can no longer be accepted, so "not seen" means "did not happen"
 * and not "might still happen".
 */
export const TX_WAIT_POLLS = TX_VALID_SECONDS + 15

/** Said when the wait runs out. It used to say only "timed out, check status manually". */
export const TX_NOT_SEEN_MESSAGE =
  'This did not go through in time, and it can no longer go through. Check your balance, then try again.'

/** Signs a 32-byte payload with the wallet's passkey, or null if cancelled. */
export type AuthEntrySigner = (payload: Uint8Array) => Promise<WebAuthnSignature | null>

/**
 * Detect whether the deployed wallet WASM is the nonce-aware version and
 * return the current nonce. Returns `null` if the contract doesn't support
 * nonces (older 4-element `__check_auth` WASM). Probes via `get_nonce()` since
 * its presence is a reliable signal — when it exists, `__check_auth` requires
 * 5 elements; when it doesn't, it requires 4.
 */
export async function getWalletNonce(
  rpc: SorobanRpc.Server,
  contractAddress: string,
  networkPassphrase: string,
): Promise<bigint | null> {
  try {
    const dummyKp = Keypair.random()
    const dummyAcct = new Account(dummyKp.publicKey(), '0')
    const probeTx = new TransactionBuilder(dummyAcct, {
      fee: inclusionFee(),
      networkPassphrase,
    })
      .addOperation(new Contract(contractAddress).call('get_nonce'))
      .setTimeout(TX_VALID_SECONDS)
      .build()
    const sim = await whenFree(() => rpc.simulateTransaction(probeTx))
    if (SorobanRpc.Api.isSimulationError(sim)) return null
    const result = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result
    if (!result?.retval) return null
    return scValToNative(result.retval) as bigint
  } catch {
    return null
  }
}

/**
 * Extract the failure's own codes, for the console and lib/txFailed.ts, from a failed Soroban transaction by
 * walking `resultMetaXdr`'s diagnostic events for `[Symbol("error"),
 * ScError(...)]` topic pairs. Falls back to the raw status name.
 */
export function describeFailure(result: any, label = 'soroban'): string {
  const status: string = result.status
  const debugInfo: Record<string, unknown> = { status }

  try {
    if (result.resultXdr?.toXDR) debugInfo.resultXdr = result.resultXdr.toXDR('base64')
  } catch { /* ignore */ }
  try {
    if (result.resultMetaXdr?.toXDR) debugInfo.resultMetaXdr = result.resultMetaXdr.toXDR('base64')
  } catch { /* ignore */ }

  const errs: string[] = []
  try {
    const meta = result.resultMetaXdr
    let sorobanMeta: any = null
    try {
      const sw = meta?.switch?.()?.name
      if (sw === 'transactionMetaV3') sorobanMeta = meta.v3?.()?.sorobanMeta?.()
      else if (sw === 'transactionMetaV4') sorobanMeta = meta.v4?.()?.sorobanMeta?.()
      else sorobanMeta = meta?.v3?.()?.sorobanMeta?.() ?? meta?.v4?.()?.sorobanMeta?.()
    } catch { /* fall through */ }

    const events = sorobanMeta?.diagnosticEvents?.() ?? []
    for (const diag of events) {
      try {
        const body = diag.event().body().v0?.()
        if (!body) continue
        const topics = body.topics() ?? []
        if (topics.length === 0) continue
        const first = topics[0]
        if (first.switch().name !== 'scvSymbol' || first.sym().toString() !== 'error') continue
        const errVal = topics[1]
        if (!errVal || errVal.switch().name !== 'scvError') continue
        const scErr = errVal.error()
        const t = scErr.switch().name
        let code: string | number = '?'
        if (t === 'sceContract') code = scErr.contractCode()
        else { try { code = scErr.code()?.name ?? '?' } catch { /* */ } }
        errs.push(`${t}=${code}`)
      } catch { /* skip event */ }
    }
  } catch { /* ignore */ }

  // eslint-disable-next-line no-console
  console.error(`[${label}] tx failed`, debugInfo, 'parsed errors:', errs)

  if (errs.length > 0) return `${status} | ${errs.join(' / ')}`
  if (typeof debugInfo.resultXdr === 'string') {
    return `${status} (resultXdr: ${(debugInfo.resultXdr as string).slice(0, 120)}…)`
  }
  return status
}

export interface InvokeAsWalletParams {
  /** Contract being called. */
  contractId: string
  /** Method name on that contract. */
  method: string
  /** Already-converted arguments, in order. */
  args: xdr.ScVal[]
  /** The `C…` wallet that authorises. Nothing is signed for any other address. */
  walletAddress: string
  /** Pays the network fee and is the transaction source. */
  feePayerKeypair: Keypair
  /** Produces the WebAuthn assertion over each auth entry. */
  signAuthEntry: AuthEntrySigner
  rpcUrl: string
  networkPassphrase: string
  /**
   * Extra CPU leeway for the recording simulation. Recording mode does not run
   * `__check_auth`, so it under-counts by roughly the cost of the host
   * function's ECDSA verification.
   */
  cpuInstructions?: number
  /** Prefix for diagnostic logs, so a failure says which flow produced it. */
  label?: string
  /**
   * Called with the authorisations the simulation says are needed, before any
   * of them is signed. Throw to stop. A caller that showed the person what
   * they are approving uses this to make sure it is still the same thing.
   */
  checkAuthEntries?: (entries: xdr.SorobanAuthorizationEntry[]) => void
  /** Given the hash once it is signed, just before it is sent, so a caller can keep it first. Throw to stop. */
  onSending?: (hash: string) => void
}

/**
 * Send a signed transaction and wait for it. Resolves with its hash.
 *
 * Throws a plain Error when it is known not to have gone through, and an
 * UnconfirmedTransactionError when the network never said that it did.
 */
export async function sendAndWait(
  rpc: Pick<SorobanRpc.Server, 'sendTransaction' | 'getTransaction'>,
  tx: Transaction | FeeBumpTransaction,
  label: string,
  onSending?: (hash: string) => void,
): Promise<string> {
  const hash = tx.hash().toString('hex')
  const maxTime = Number(('innerTransaction' in tx ? tx.innerTransaction : tx).timeBounds?.maxTime)
  const unconfirmed = (message: string, tooLate = false) =>
    new UnconfirmedTransactionError(message, hash, maxTime > 0 ? maxTime : null, tooLate)
  onSending?.(hash)

  let sendResult: SorobanRpc.Api.SendTransactionResponse
  try {
    sendResult = await withTimeLimit(rpc.sendTransaction(tx), SEND_LIMIT_MS)
  } catch {
    // The network may have taken it before the connection failed, or without saying so.
    throw unconfirmed(UNCONFIRMED_MESSAGE)
  }
  const mayBeIn = sendResult.status === 'ERROR' && sequenceUsed(sendResult)
  if (sendResult.status === 'ERROR' && !mayBeIn) throw refused(sendResult, tx)

  const seen = await lookForTransaction(rpc, sendResult.hash, label, mayBeIn ? SEQUENCE_USED_POLLS : TX_WAIT_POLLS)
  if (seen === 'went through') return sendResult.hash
  // Only the network can say that it is not there.
  if (seen === 'not there' && !mayBeIn) throw unconfirmed(TX_NOT_SEEN_MESSAGE, true)
  throw unconfirmed(UNCONFIRMED_MESSAGE)
}

/**
 * Look a sent transaction up once a second, for about `seconds`. Throws when
 * it is in a ledger and failed. `no answer` is when the last look had none.
 */
export async function lookForTransaction(
  rpc: Pick<SorobanRpc.Server, 'getTransaction'>,
  hash: string,
  label: string,
  seconds: number,
): Promise<'went through' | 'not there' | 'no answer'> {
  const until = Date.now() + seconds * 1_000
  let looked = false
  for (let i = 0; i < seconds && Date.now() < until; i++) {
    let result: SorobanRpc.Api.GetTransactionResponse | null
    try {
      result = await withTimeLimit(rpc.getTransaction(hash), LOOK_LIMIT_MS)
    } catch {
      // A look that failed is not an answer: ask again.
      result = null
    }
    looked = result !== null
    if (result !== null && result.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      if (result.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        throw failedOnLedger(result, describeFailure(result, label))
      }
      return 'went through'
    }
    await new Promise((r) => setTimeout(r, 1_000))
  }
  return looked ? 'not there' : 'no answer'
}

/**
 * Run `method(...args)` on `contractId`, authorised by the wallet's passkey.
 *
 * Resolves with the submitted transaction hash.
 *
 * Throws if simulation fails, if the user cancels the passkey prompt, or if the
 * transaction is rejected or never confirms.
 */
export async function invokeAsWallet(params: InvokeAsWalletParams): Promise<string> {
  const {
    contractId,
    method,
    args,
    walletAddress,
    feePayerKeypair,
    signAuthEntry,
    rpcUrl,
    networkPassphrase,
    cpuInstructions = 5_000_000,
    label = 'soroban',
  } = params

  const rpc = new SorobanRpc.Server(rpcUrl)
  const contract = new Contract(contractId)

  // 1. Four- or five-element signature vector?
  const currentNonce = await getWalletNonce(rpc, walletAddress, networkPassphrase)

  // 2. Build against the fee-payer's real account.
  const feePayerAcct = await rpc.getAccount(feePayerKeypair.publicKey())
  const tx = new TransactionBuilder(feePayerAcct, {
    fee: inclusionFee(),
    networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(TX_VALID_SECONDS)
    .build()

  // 3. Recording-mode simulation discovers the auth entries.
  const sim = await whenFree(() => rpc.simulateTransaction(tx, { cpuInstructions } as any))
  if (SorobanRpc.Api.isSimulationError(sim)) {
    const named = walletContractErrorMessage(sim.error)
    throw named ? new Error(named) : notSent(sim.error)
  }

  // 4. Sign each auth entry. Recording mode returns
  //    signatureExpirationLedger=0; the preimage we hash and the credential we
  //    attach must carry the *same* future ledger or the host computes a
  //    different signature_payload and verification fails.
  const latestLedger = await rpc.getLatestLedger()
  const validUntilLedger = latestLedger.sequence + 100

  const successSim = sim as SorobanRpc.Api.SimulateTransactionSuccessResponse
  const authEntries = successSim.result?.auth
  onlyWhatWasAsked(authEntries ?? [], tx, walletAddress)
  params.checkAuthEntries?.(authEntries ?? [])
  if (authEntries) {
    const networkIdBytes = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(networkPassphrase)),
    )

    for (const parsed of authEntries) {
      const cred = parsed.credentials()
      if (cred.switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) {
        continue
      }

      const addrCred = cred.address()
      const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
        new xdr.HashIdPreimageSorobanAuthorization({
          networkId: Buffer.from(networkIdBytes),
          nonce: addrCred.nonce(),
          invocation: parsed.rootInvocation(),
          signatureExpirationLedger: validUntilLedger,
        }),
      )
      const payloadHash = new Uint8Array(
        await crypto.subtle.digest('SHA-256', new Uint8Array(preimage.toXDR())),
      )

      const webAuthnSig = (await signAuthEntry(payloadHash)) as any
      if (!webAuthnSig) throw new Error('WebAuthn signing was cancelled')

      const sigElements = [
        nativeToScVal(webAuthnSig.publicKey, { type: 'bytes' }),
        nativeToScVal(webAuthnSig.authData, { type: 'bytes' }),
        nativeToScVal(webAuthnSig.clientDataJSON, { type: 'bytes' }),
        nativeToScVal(webAuthnSig.signature, { type: 'bytes' }),
      ]
      if (currentNonce !== null) {
        sigElements.push(nativeToScVal(currentNonce, { type: 'u64' }))
      }

      parsed.credentials(
        xdr.SorobanCredentials.sorobanCredentialsAddress(
          new xdr.SorobanAddressCredentials({
            address: addrCred.address(),
            nonce: addrCred.nonce(),
            signatureExpirationLedger: validUntilLedger,
            signature: xdr.ScVal.scvVec(sigElements),
          }),
        ),
      )
    }
  }

  // 5. Enforce-mode re-simulation. This is the step whose absence produces
  //    "trying to access contract instance outside of the footprint": only
  //    here does the simulator actually run __check_auth and discover the
  //    wallet's instance storage reads (signers / rp_id / origin / nonce).
  const ihfOp = tx.operations[0] as Operation.InvokeHostFunction
  const feePayerAcct2 = await rpc.getAccount(feePayerKeypair.publicKey())
  const builder = new TransactionBuilder(feePayerAcct2, {
    fee: inclusionFee(),
    networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: ihfOp.func,
        auth: authEntries ?? [],
        source: ihfOp.source,
      }),
    )
  await applyTxDeadline(builder, networkClock())
  const signedTx = builder.build()

  const sim2 = await whenFree(() => rpc.simulateTransaction(signedTx))
  if (SorobanRpc.Api.isSimulationError(sim2)) {
    // Name the contract failure when we can. A raw HostError is two thousand
    // characters of diagnostic log with `Error(Contract, #N)` buried in it,
    // and some codes mean "retrying will never work" — the opposite of what a
    // generic auth message implies.
    const named = walletContractErrorMessage(sim2.error)
    if (named) {
      // eslint-disable-next-line no-console
      console.warn(`[${label}] re-simulation failed:`, sim2.error)
      throw new Error(named)
    }
    throw notSent(sim2.error, `Re-simulation (enforce mode) failed: ${sim2.error}`)
  }

  // 6. Assemble from sim2 — the accurate footprint and resource fee.
  const signed = signCall(assembleCall(signedTx, sim2), feePayerKeypair)

  // 7. Submit and poll.
  return sendAndWait(rpc, signed, label, params.onSending)
}

/**
 * Invoke a contract as the **fee-payer**, a classic `G…` account.
 *
 * Far simpler than {@link invokeAsWallet}: a classic account authorises a
 * Soroban call with an ordinary signature, so there is no `__check_auth`, no
 * WebAuthn assertion, no nonce vector, and no enforce-mode re-simulation —
 * nothing in the footprint depends on a contract's instance storage.
 *
 * This is the move that gets money *into* the wallet contract. A classic
 * payment operation cannot address a `C…` account at all, so topping up a Veil
 * wallet from its own fee-payer has to go through the asset's SAC.
 */
export async function invokeAsFeePayer(params: {
  contractId: string
  method: string
  args: xdr.ScVal[]
  feePayerKeypair: Keypair
  rpcUrl: string
  networkPassphrase: string
  label?: string
}): Promise<string> {
  const { contractId, method, args, feePayerKeypair, rpcUrl, networkPassphrase } = params
  const label = params.label ?? 'soroban'

  const rpc = new SorobanRpc.Server(rpcUrl)
  const source = await rpc.getAccount(feePayerKeypair.publicKey())

  const builder = new TransactionBuilder(source, {
    fee: inclusionFee(),
    networkPassphrase,
  }).addOperation(new Contract(contractId).call(method, ...args))
  await applyTxDeadline(builder, networkClock())
  const tx = builder.build()

  const sim = await whenFree(() => rpc.simulateTransaction(tx))
  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw notSent(sim.error)
  }

  const signed = signCall(assembleCall(tx, sim), feePayerKeypair)

  return sendAndWait(rpc, signed, label)
}
