/**
 * Veil's x402 facilitator, on Stellar testnet. It checks and settles "exact"
 * payments made from Veil v2 wallets (contract accounts), and pays their
 * network fee from Veil's fee payer (lib/v2/feePayer.ts). Server only.
 *
 * Why Veil runs its own (docs/adr/0009-recipient-allowlist.md): the reference
 * facilitator cannot settle a payment from a smart account that pays under an
 * allowance.
 *
 *   - It refuses any contract event that is not a transfer, and the spending
 *     limit policy emits one (x402 issues #3352 and #3764). This facilitator
 *     uses the rule x402 PR #3399 proposes instead: only the payment token's
 *     own events are read. Other contracts' events are ignored, and the token
 *     may not also mint, burn or claw back.
 *   - Its fee ceiling is 50,000 stroops (x402 issue #3515), and such a payment
 *     costs more. This one pays as much as the fee relay does for one call.
 *
 * Everything else follows the reference facilitator (@x402/stellar 2.34.0),
 * reason codes included: one `transfer` of exactly the price, to exactly the
 * address in the price, permitted by the payer alone with no sub-calls, and a
 * permission that expires within the price's timeout. The fee payer signs
 * nothing but the fee, and the payment is simulated in enforce mode, so the
 * wallet's own rules (its spending limit and its list of recipients) decide.
 *
 * It settles payments from Veil v2 wallets only, in testnet XLM, USDC or EURC:
 * the same calls the fee relay pays for (lib/v2/relayPolicy.ts). One seller is
 * the exception: Veil's own demo (app/api/x402/demo), which ordinary accounts
 * pay too, and only at its own price to its own address.
 */
import { Address, StrKey, scValToNative, xdr, type Keypair, type rpc } from '@stellar/stellar-sdk'

import {
  MAX_FEE_STROOPS,
  authOf,
  isVeilWallet,
  oneAtATime,
  prepareAsFeePayer,
  relayerKey,
  scope,
  sendAsFeePayer,
  short,
  testnetServer,
  xlm,
} from './v2/feePayer'
import { createWindowLimiter, planRelay } from './v2/relayPolicy'
import { contractErrors } from './v2/submit'
import { ESTIMATED_LEDGER_SECONDS, MAX_TIMEOUT_SECONDS, X402_VERSION, parseAmountUnits, type PaymentRequirements } from './x402'
import type { SettleOutcome } from './x402Seller'

export const FACILITATOR_NETWORK = 'stellar:testnet'
/** Ledgers a permission may outlive the price's timeout by: the reference facilitator's tolerance. */
export const EXPIRY_TOLERANCE_LEDGERS = 2
/** No payment is larger than this, as base64. */
export const MAX_PAYMENT_CHARS = 32_768

/** The reference facilitator's reason codes, and two of Veil's own. */
export const REASONS = {
  malformed: 'invalid_exact_stellar_payload_malformed',
  unsupportedScheme: 'unsupported_scheme',
  invalidNetwork: 'invalid_network',
  wrongAsset: 'invalid_exact_stellar_payload_wrong_asset',
  wrongOperation: 'invalid_exact_stellar_payload_wrong_operation',
  wrongFunction: 'invalid_exact_stellar_payload_wrong_function_name',
  wrongRecipient: 'invalid_exact_stellar_payload_wrong_recipient',
  wrongAmount: 'invalid_exact_stellar_payload_wrong_amount',
  unsafeSource: 'invalid_exact_stellar_payload_unsafe_tx_or_op_source',
  noAuth: 'invalid_exact_stellar_payload_no_auth_entries',
  pending: 'invalid_exact_stellar_payload_unexpected_pending_signatures',
  credentialType: 'invalid_exact_stellar_payload_unsupported_credential_type',
  missingSignature: 'invalid_exact_stellar_payload_missing_payer_signature',
  subInvocations: 'invalid_exact_stellar_payload_has_subinvocations',
  facilitatorIsPayer: 'invalid_exact_stellar_payload_facilitator_is_payer',
  facilitatorInAuth: 'invalid_exact_stellar_payload_facilitator_in_auth',
  expirationTooFar: 'invalid_exact_stellar_signature_expiration_too_far',
  simulationFailed: 'invalid_exact_stellar_payload_simulation_failed',
  eventNotTransfer: 'invalid_exact_stellar_payload_event_not_transfer',
  noTransferEvents: 'invalid_exact_stellar_payload_no_transfer_events',
  multipleTransfers: 'invalid_exact_stellar_payload_multiple_transfers',
  eventWrongFrom: 'invalid_exact_stellar_payload_event_wrong_from',
  eventWrongTo: 'invalid_exact_stellar_payload_event_wrong_to',
  eventWrongAmount: 'invalid_exact_stellar_payload_event_wrong_amount',
  feeTooHigh: 'invalid_exact_stellar_payload_fee_exceeds_maximum',
  // Veil's own.
  expired: 'invalid_exact_stellar_signature_expired',
  payerNotSupported: 'invalid_exact_stellar_payload_payer_not_supported',
} as const

export interface VerifyResponse {
  isValid: boolean
  invalidReason?: string
  invalidMessage?: string
  payer?: string
}

export interface SettleResponse {
  success: boolean
  errorReason?: string
  errorMessage?: string
  payer?: string
  /** The transaction's hash, or '' when nothing was sent. */
  transaction: string
  network: string
}

export type Problem = { reason: string; message: string; payer?: string }

/** A payment that passed every check that needs no network. */
export interface CheckedPayment {
  requirement: PaymentRequirements
  payer: string
  amount: bigint
  func: xdr.HostFunction
  auth: xdr.SorobanAuthorizationEntry[]
  expirationLedger: number
}

type Read = { ok: true; payment: CheckedPayment } | ({ ok: false } & Problem)

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const fail = (reason: string, message: string, payer?: string): { ok: false } & Problem => ({
  ok: false,
  reason,
  message,
  ...(payer ? { payer } : {}),
})

const PAYER_NOT_SUPPORTED = "Veil's facilitator settles payments from Veil v2 wallets only."

function addressOf(value: xdr.ScVal | undefined): string | null {
  if (!value) return null
  try {
    return Address.fromScVal(value).toString()
  } catch {
    return null
  }
}

/**
 * Read a /verify or /settle request and check everything that needs no
 * network: the price is one this facilitator settles, and the transaction is
 * exactly that price, permitted by the payer alone. `latestLedger` is the
 * network's latest, for the permission's expiry.
 */
export function readPaymentRequest(
  body: unknown,
  ctx: { latestLedger: number; facilitator: string; tokens: readonly string[]; anyAccount?: boolean },
): Read {
  if (!isRecord(body) || !isRecord(body.paymentPayload) || !isRecord(body.paymentRequirements)) {
    return fail(REASONS.malformed, 'Send { x402Version, paymentPayload, paymentRequirements }.')
  }
  if (body.x402Version !== X402_VERSION || body.paymentPayload.x402Version !== X402_VERSION) {
    return fail(REASONS.malformed, 'Only x402 version 2 is settled here.')
  }

  const req = body.paymentRequirements
  if (req.scheme !== 'exact') return fail(REASONS.unsupportedScheme, 'Only the "exact" scheme is settled here.')
  if (req.network !== FACILITATOR_NETWORK) return fail(REASONS.invalidNetwork, 'Only Stellar testnet is settled here.')
  if (typeof req.asset !== 'string' || !ctx.tokens.includes(req.asset)) {
    return fail(REASONS.wrongAsset, 'Only testnet XLM, USDC and EURC are settled here.')
  }
  const payTo = req.payTo
  if (typeof payTo !== 'string' || !(StrKey.isValidEd25519PublicKey(payTo) || StrKey.isValidContract(payTo))) {
    return fail(REASONS.malformed, 'The address to pay is not a Stellar address.')
  }
  const amount = typeof req.amount === 'string' ? parseAmountUnits(req.amount) : null
  if (amount === null) return fail(REASONS.malformed, 'The price is not a valid amount.')
  const timeout = req.maxTimeoutSeconds
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_SECONDS) {
    return fail(REASONS.malformed, 'The price asks for a permission that stays valid for too long.')
  }
  const requirement: PaymentRequirements = {
    scheme: 'exact',
    network: FACILITATOR_NETWORK,
    amount: req.amount as string,
    asset: req.asset,
    payTo,
    maxTimeoutSeconds: timeout,
    ...(isRecord(req.extra) ? { extra: req.extra } : {}),
  }

  const payload = body.paymentPayload.payload
  const text = isRecord(payload) ? payload.transaction : undefined
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_PAYMENT_CHARS) {
    return fail(REASONS.malformed, 'The payment carries no transaction.')
  }
  let envelope: xdr.TransactionEnvelope
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(text, 'base64')
  } catch {
    return fail(REASONS.malformed, 'The payment could not be read.')
  }
  if (envelope.switch().value !== xdr.EnvelopeType.envelopeTypeTx().value) {
    return fail(REASONS.malformed, 'The payment must be a plain transaction.')
  }
  const ops = envelope.v1().tx().operations()
  if (ops.length !== 1) return fail(REASONS.wrongOperation, 'The payment must be one operation.')
  if (ops[0].sourceAccount()) return fail(REASONS.unsafeSource, 'The payment may not name its own source account.')
  const opBody = ops[0].body()
  if (opBody.switch().value !== xdr.OperationType.invokeHostFunction().value) {
    return fail(REASONS.wrongOperation, 'The payment must be a contract call.')
  }
  const host = opBody.invokeHostFunctionOp()
  const func = host.hostFunction()
  if (func.switch().value !== xdr.HostFunctionType.hostFunctionTypeInvokeContract().value) {
    return fail(REASONS.wrongOperation, 'The payment must be a contract call.')
  }
  const call = func.invokeContract()
  if (Address.fromScAddress(call.contractAddress()).toString() !== requirement.asset) {
    return fail(REASONS.wrongAsset, 'The payment is in a different token from the price.')
  }
  if (call.functionName().toString() !== 'transfer') return fail(REASONS.wrongFunction, 'The payment must be a transfer.')
  const args = call.args()
  if (args.length !== 3 || args[2].switch().value !== xdr.ScValType.scvI128().value) {
    return fail(REASONS.wrongOperation, 'The transfer is not (from, to, amount).')
  }
  const from = addressOf(args[0])
  const to = addressOf(args[1])
  if (!from || !to) return fail(REASONS.wrongOperation, 'The transfer is not (from, to, amount).')
  if (to !== payTo) return fail(REASONS.wrongRecipient, 'The payment goes to a different address from the price.', from)
  if ((scValToNative(args[2]) as bigint) !== amount) {
    return fail(REASONS.wrongAmount, 'The payment is for a different amount from the price.', from)
  }
  if (from === ctx.facilitator) return fail(REASONS.facilitatorIsPayer, 'The facilitator cannot be the payer.', from)
  if (!ctx.anyAccount && !StrKey.isValidContract(from)) return fail(REASONS.payerNotSupported, PAYER_NOT_SUPPORTED, from)

  const auth = host.auth()
  if (auth.length === 0) return fail(REASONS.noAuth, "The payment carries no payer's permission.", from)
  if (auth.length > 1) return fail(REASONS.pending, "The payment carries more than the payer's one permission.", from)
  const credentials = auth[0].credentials()
  if (credentials.switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) {
    return fail(REASONS.credentialType, "The permission must be the payer's own.", from)
  }
  const signer = Address.fromScAddress(credentials.address().address()).toString()
  if (signer === ctx.facilitator) return fail(REASONS.facilitatorInAuth, 'The facilitator may not sign for the payment.', from)
  if (signer !== from) return fail(REASONS.missingSignature, 'The permission is not the payer’s.', from)
  const root = auth[0].rootInvocation()
  if (root.subInvocations().length > 0) return fail(REASONS.subInvocations, 'The permission may not cover nested calls.', from)
  const permitted = root.function()
  if (
    permitted.switch().value !== xdr.SorobanAuthorizedFunctionType.sorobanAuthorizedFunctionTypeContractFn().value ||
    permitted.contractFn().toXDR('base64') !== call.toXDR('base64')
  ) {
    return fail(REASONS.wrongOperation, 'The permission is for a different call from the payment.', from)
  }
  if (credentials.address().signature().switch().value === xdr.ScValType.scvVoid().value) {
    return fail(REASONS.missingSignature, 'The permission is not signed.', from)
  }
  const expirationLedger = credentials.address().signatureExpirationLedger()
  const ceiling = ctx.latestLedger + Math.ceil(timeout / ESTIMATED_LEDGER_SECONDS) + EXPIRY_TOLERANCE_LEDGERS
  if (expirationLedger > ceiling) return fail(REASONS.expirationTooFar, 'The permission stays valid for longer than the price allows.', from)
  // The earliest ledger it could be applied in is the next one.
  if (expirationLedger <= ctx.latestLedger) return fail(REASONS.expired, 'The permission has expired.', from)

  return {
    ok: true,
    payment: { requirement, payer: from, amount, func, auth: Array.from(auth), expirationLedger },
  }
}

function amountOf(data: xdr.ScVal): bigint | null {
  try {
    const value = scValToNative(data) as unknown
    if (typeof value === 'bigint') return value
    // A transfer to a muxed account carries { amount, to_muxed_id } (CAP-67).
    if (isRecord(value) && typeof value.amount === 'bigint') return value.amount
  } catch {
    /* not an amount */
  }
  return null
}

/**
 * The payment token's events in a simulation, per x402 PR #3399: exactly one
 * transfer, of the price, from the payer to the address paid, and no mint,
 * burn or clawback of the token. Other contracts' events, such as the spending
 * limit's, are not read. Null when they pass.
 */
export function checkTransferEvents(
  events: readonly xdr.DiagnosticEvent[],
  expect: { asset: string; from: string; to: string; amount: bigint },
): Problem | null {
  const transfers: { from: string | null; to: string | null; amount: bigint | null }[] = []
  for (const diagnostic of events) {
    if (!diagnostic.inSuccessfulContractCall()) continue
    const event = diagnostic.event()
    if (event.type().value !== xdr.ContractEventType.contract().value) continue
    const id = event.contractId()
    if (!id || StrKey.encodeContract(Buffer.from(id as unknown as Uint8Array)) !== expect.asset) continue
    const body = event.body().v0()
    const topics = body.topics()
    const symbol = topics[0]?.switch().value === xdr.ScValType.scvSymbol().value ? topics[0].sym().toString() : undefined
    if (symbol !== 'transfer') {
      if (symbol === 'mint' || symbol === 'burn' || symbol === 'clawback') {
        return { reason: REASONS.eventNotTransfer, message: `The payment would also ${symbol} the token.` }
      }
      continue
    }
    if (topics.length < 3) return { reason: REASONS.eventNotTransfer, message: 'The token reported a transfer it did not describe.' }
    transfers.push({ from: addressOf(topics[1]), to: addressOf(topics[2]), amount: amountOf(body.data()) })
  }
  if (transfers.length === 0) return { reason: REASONS.noTransferEvents, message: 'The payment moves no tokens.' }
  if (transfers.length > 1) return { reason: REASONS.multipleTransfers, message: 'The payment moves tokens more than once.' }
  const [moved] = transfers
  if (moved.from !== expect.from) return { reason: REASONS.eventWrongFrom, message: 'The tokens would come from someone else.' }
  if (moved.to !== expect.to) return { reason: REASONS.eventWrongTo, message: 'The tokens would go to someone else.' }
  if (moved.amount !== expect.amount) return { reason: REASONS.eventWrongAmount, message: 'A different amount would move.' }
  return null
}

/** The simulation's error, with the contract error codes its events carry (the wallet's reasons). */
function refusalText(sim: rpc.Api.SimulateTransactionErrorResponse): string {
  const codes = contractErrors(sim.events ?? []).filter((code) => !sim.error.includes(code))
  return `The wallet or the network refused the payment: ${short(sim.error)}${codes.length ? ` (${codes.join(', ')})` : ''}`
}

export interface FacilitatorContext {
  key: Keypair
  server: rpc.Server
  /** Who asks, as the limits count callers. */
  caller: string
  /** Set by a seller of Veil's own, which names its price itself: ordinary accounts may pay it, not only v2 wallets. */
  anyAccount?: boolean
}

type Vetted = { ok: true; payment: CheckedPayment } | ({ ok: false } & Problem)

/** Everything but the simulation: the request, the fee payer's own rule, and that the payer is a Veil v2 wallet. */
async function vet(body: unknown, ctx: FacilitatorContext): Promise<Vetted> {
  const latest = await ctx.server.getLatestLedger()
  const read = readPaymentRequest(body, { latestLedger: latest.sequence, facilitator: ctx.key.publicKey(), tokens: scope.tokens, anyAccount: ctx.anyAccount })
  if (!read.ok) return read
  const { payment } = read
  // An ordinary account's one permission, for exactly this transfer, is all there is to check: readPaymentRequest did.
  if (ctx.anyAccount && StrKey.isValidEd25519PublicKey(payment.payer)) return read
  const plan = planRelay(payment.func, payment.auth, scope)
  if (!plan.ok || plan.kind !== 'send') return fail(REASONS.wrongOperation, plan.ok ? 'The payment is not a transfer.' : plan.reason, payment.payer)
  if (!(await isVeilWallet(ctx.server, payment.payer))) return fail(REASONS.payerNotSupported, PAYER_NOT_SUPPORTED, payment.payer)
  return read
}

type Simulated =
  | { ok: true; prepared: Awaited<ReturnType<typeof prepareAsFeePayer>> & { ok: true } }
  | ({ ok: false } & Problem)

/** The payment from the fee payer, simulated in enforce mode, then its events and its fee. */
async function simulate(payment: CheckedPayment, ctx: FacilitatorContext): Promise<Simulated> {
  const prepared = await prepareAsFeePayer(ctx.server, ctx.key, { func: payment.func, auth: payment.auth })
  if (!prepared.ok && prepared.outside !== undefined) {
    return fail(REASONS.payerNotSupported, `The payer's wallet runs a contract that is not Veil's: ${prepared.outside}.`, payment.payer)
  }
  if (!prepared.ok) return fail(REASONS.simulationFailed, refusalText(prepared.sim), payment.payer)
  const events = checkTransferEvents(prepared.sim.events ?? [], {
    asset: payment.requirement.asset,
    from: payment.payer,
    to: payment.requirement.payTo,
    amount: payment.amount,
  })
  if (events) return { ok: false, ...events, payer: payment.payer }
  // What is sent must still be only the payer's own permission.
  const signed = authOf(prepared.prepared)
  if (signed.length !== 1 || signed[0].toXDR('base64') !== payment.auth[0].toXDR('base64')) {
    return fail(REASONS.wrongOperation, 'The payment changed while it was prepared.', payment.payer)
  }
  if (prepared.fee > MAX_FEE_STROOPS) {
    return fail(
      REASONS.feeTooHigh,
      `Settling it would cost up to ${xlm(prepared.fee)} XLM in fees, more than the ${xlm(MAX_FEE_STROOPS)} XLM Veil pays.`,
      payment.payer,
    )
  }
  return { ok: true, prepared }
}

export async function verifyPayment(body: unknown, ctx: FacilitatorContext): Promise<VerifyResponse> {
  const vetted = await vet(body, ctx)
  if (!vetted.ok) return { isValid: false, invalidReason: vetted.reason, invalidMessage: vetted.message, ...(vetted.payer ? { payer: vetted.payer } : {}) }
  const simulated = await simulate(vetted.payment, ctx)
  if (!simulated.ok) return { isValid: false, invalidReason: simulated.reason, invalidMessage: simulated.message, payer: vetted.payment.payer }
  return { isValid: true, payer: vetted.payment.payer }
}

/** Check the payment again, then send it with Veil paying the fee. `feeStroops` is the fee charged. */
export async function settlePayment(body: unknown, ctx: FacilitatorContext): Promise<{ response: SettleResponse; feeStroops?: number }> {
  const failed = (problem: Problem, transaction = ''): { response: SettleResponse } => ({
    response: {
      success: false,
      errorReason: problem.reason,
      errorMessage: problem.message,
      ...(problem.payer ? { payer: problem.payer } : {}),
      transaction,
      network: FACILITATOR_NETWORK,
    },
  })
  const vetted = await vet(body, ctx)
  if (!vetted.ok) return failed(vetted)
  const { payment } = vetted
  return oneAtATime(async () => {
    const simulated = await simulate(payment, ctx)
    if (!simulated.ok) return failed(simulated)
    const { prepared } = simulated
    const sent = await sendAsFeePayer(ctx.server, ctx.key, prepared.prepared, prepared.fee, ctx.caller)
    if (!sent.ok) {
      return failed({ reason: sent.status === 429 ? 'facilitator_budget_spent' : 'transaction_failed', message: sent.error, payer: payment.payer }, sent.hash)
    }
    return {
      response: { success: true, payer: payment.payer, transaction: sent.hash, network: FACILITATOR_NETWORK },
      feeStroops: sent.feeStroops,
    }
  })
}

/**
 * Settles a payment to Veil's own demo seller, whoever made it: `requirement`
 * is the seller's price, as readPayment returned it (lib/x402Seller.ts).
 */
export async function settleForDemo(requirement: PaymentRequirements, transaction: string, key: Keypair, caller: string): Promise<SettleOutcome> {
  let response: SettleResponse
  try {
    const body = {
      x402Version: X402_VERSION,
      paymentPayload: { x402Version: X402_VERSION, accepted: requirement, payload: { transaction } },
      paymentRequirements: requirement,
    }
    response = (await settlePayment(body, { key, server: testnetServer(), caller, anyAccount: true })).response
  } catch (error: unknown) {
    console.error('[x402 demo]', error instanceof Error ? error.message : error)
    // Nothing was sent: once it is, sendAsFeePayer answers whatever happens.
    return { ok: false, status: 502, reason: 'The network could not be reached. Nothing was charged.' }
  }
  if (response.success) return { ok: true, settlement: response }
  return { ok: false, status: 402, reason: response.errorMessage ?? 'The payment did not settle.', settlement: response }
}

/** GET /supported: the one kind settled here, and the account that pays the fees. */
export function supportedKinds(key: Keypair) {
  return {
    kinds: [{ x402Version: X402_VERSION, scheme: 'exact', network: FACILITATOR_NETWORK, extra: { areFeesSponsored: true } }],
    extensions: [],
    signers: { 'stellar:*': [key.publicKey()] },
  }
}

// ── Over HTTP: /api/x402/facilitator/{supported,verify,settle} ──────────────

const CALLS_PER_HOUR = 60
const HOUR_MS = 3_600_000
const callsByCaller = createWindowLimiter(CALLS_PER_HOUR, HOUR_MS)

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const notOffered = () => json({ error: "Veil's facilitator is not running on this server." }, 503)

export function facilitatorSupported(): Response {
  const key = relayerKey()
  return key ? json(supportedKinds(key)) : notOffered()
}

/** POST /verify or /settle, in the x402 v2 facilitator format. */
export async function facilitatorPost(req: Request, action: 'verify' | 'settle'): Promise<Response> {
  const key = relayerKey()
  if (!key) return notOffered()
  const caller = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  if (!callsByCaller.take(caller)) return json({ error: 'Too many payments from here. Try again within the hour.' }, 429)
  if (Number(req.headers.get('content-length') ?? 0) > 2 * MAX_PAYMENT_CHARS) return json({ error: 'The request is too large.' }, 413)
  const text = await req.text().catch(() => '')
  let body: unknown = null
  try {
    body = text.length <= 2 * MAX_PAYMENT_CHARS ? JSON.parse(text) : null
  } catch {
    body = null
  }
  const ctx = { key, server: testnetServer(), caller }
  try {
    if (action === 'verify') return json(await verifyPayment(body, ctx))
    return json((await settlePayment(body, ctx)).response)
  } catch (error: unknown) {
    console.error('[x402 facilitator]', error instanceof Error ? error.message : error)
    return json({ error: 'The network could not be reached. Try again.' }, 502)
  }
}
