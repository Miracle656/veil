// Copied from frontend/wallet/lib/x402.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from './onPhone'
/**
 * Paying for a web request with x402, from the wallet's spending account.
 *
 * x402 is "HTTP 402 Payment Required", made to work: a server answers a
 * request with 402 and a price; the client signs a payment for exactly that
 * price and asks again; the server settles it and returns what was asked for.
 * On Stellar the "exact" scheme (x402 v2) is used:
 *
 *   - The price is an amount of one token (a contract id), to one address.
 *   - The payer signs ONE thing: permission for the token's
 *     `transfer(from = payer, to, amount)`, valid for a few ledgers. Not a
 *     transaction. The seller's facilitator builds, pays the fee for, and
 *     submits the transaction around it.
 *
 * What that means for safety, and what this file enforces:
 *
 *   - The signature can only ever move `amount` of `asset` from the payer to
 *     `payTo`. It is built here from the price that was checked, never from
 *     anything else in the server's reply, and it has no sub-calls.
 *   - Before signing, the price is checked against a policy the person set:
 *     the network, the one token allowed (by contract id), and a ceiling per
 *     request. Anything else is refused and nothing is signed.
 *   - The signature expires within the timeout the server asked for.
 *
 * The payer is either of two kinds of account:
 *
 *   - The spending account, a classic G… account whose key this browser
 *     holds. Money reaches it from the v1 wallet under the assistant's
 *     allowance, which that wallet contract caps on chain
 *     (lib/assistantAllowance.ts).
 *   - A Veil v2 wallet, a contract (C…) account, which signs the permission
 *     its own way: for an agent, with the agent's key under its allowance,
 *     which the wallet limits on chain (lib/v2/agentLimits.ts). The reference
 *     facilitator cannot settle such a payment yet, so it goes to Veil's own
 *     (lib/x402Facilitator.ts).
 *
 * Wire format, from the x402 v2 HTTP transport and the Stellar exact scheme:
 * each header carries base64 of a JSON object.
 */
import {
  Account,
  Address,
  Contract,
  Keypair,
  StrKey,
  Transaction,
  TransactionBuilder,
  authorizeEntry,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'

import { assembleCall, feeFits, isTestnet } from '@veil/testnet-fees'
import { contractErrors } from './v2/submit'

export const X402_VERSION = 2
export const HEADER_PAYMENT_REQUIRED = 'PAYMENT-REQUIRED'
export const HEADER_PAYMENT_SIGNATURE = 'PAYMENT-SIGNATURE'
export const HEADER_PAYMENT_RESPONSE = 'PAYMENT-RESPONSE'

export type X402StellarNetwork = 'stellar:pubnet' | 'stellar:testnet'

/** Seconds per ledger assumed when turning the server's timeout into ledgers (the scheme's own fallback). */
export const ESTIMATED_LEDGER_SECONDS = 5
/** No header this file reads may be larger than this. A price is a few hundred bytes. */
export const MAX_HEADER_BYTES = 16_384
/** A timeout longer than this is refused: a signature should not stay valid for long. */
export const MAX_TIMEOUT_SECONDS = 300

/**
 * A neutral source for the transaction the payer hands over. The facilitator
 * replaces it with its own account, so it is never used on chain. It must not
 * be the payer: with the payer as source, a simulation hands back
 * "source account" credentials, which the scheme forbids.
 */
const PLACEHOLDER_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

export interface PaymentRequirements {
  scheme: string
  network: string
  /** Whole number of the token's smallest unit, as a string. */
  amount: string
  /** The token's contract id. */
  asset: string
  /** Who is paid. */
  payTo: string
  maxTimeoutSeconds: number
  extra?: Record<string, unknown>
}

export interface PaymentRequired {
  x402Version: number
  error?: string
  resource?: { url?: string; description?: string; mimeType?: string }
  accepts: PaymentRequirements[]
}

export interface PaymentPayload {
  x402Version: 2
  resource?: PaymentRequired['resource']
  /** The price that was accepted, sent back exactly as it was offered. */
  accepted: PaymentRequirements
  payload: { transaction: string }
}

export interface SettlementResponse {
  success: boolean
  transaction?: string
  network?: string
  payer?: string
  errorReason?: string
  errorMessage?: string
}

/** What the person allows. Nothing outside it is ever signed. */
export interface X402Policy {
  network: X402StellarNetwork
  /** The one token that may be spent, by contract id (USDC's or EURC's, from the verified registry). */
  asset: string
  /** The token's name, for people: "USDC". */
  assetName?: string
  /** The most one request may cost, in the token's smallest unit. */
  maxAmountUnits: bigint
}

/**
 * A refusal, with a sentence a person can read. Nothing was sent. `detail`,
 * when present, is the network's own reason, with any contract error codes.
 */
export class X402Refused extends Error {
  constructor(message: string, readonly code: string, readonly detail?: string) {
    super(message)
    this.name = 'X402Refused'
  }
}

/**
 * A contract account that pays: its address, and how it signs the one
 * permission (an authorization entry, valid until `expirationLedger`).
 */
export interface ContractPayer {
  address: string
  authorize: (entry: xdr.SorobanAuthorizationEntry, expirationLedger: number) => Promise<xdr.SorobanAuthorizationEntry>
}

/** Who pays: a classic account by its key, or a contract account by its signer. */
export type X402Payer = Keypair | ContractPayer

const isContractPayer = (payer: X402Payer): payer is ContractPayer =>
  typeof (payer as ContractPayer).authorize === 'function'

export const payerAddress = (payer: X402Payer): string => (isContractPayer(payer) ? payer.address : payer.publicKey())

// ── Reading headers ─────────────────────────────────────────────────────────

function fromBase64(value: string): string {
  if (typeof atob === 'function') {
    const bin = atob(value)
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  }
  return Buffer.from(value, 'base64').toString('utf8')
}

function toBase64(text: string): string {
  if (typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(text)
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    return btoa(bin)
  }
  return Buffer.from(text, 'utf8').toString('base64')
}

/** base64(JSON) → object, or a refusal. */
export function decodeX402Header(value: string | null | undefined, what: string): unknown {
  if (!value) throw new X402Refused(`The server sent no ${what}.`, 'missing_header')
  if (value.length > MAX_HEADER_BYTES) throw new X402Refused(`The ${what} is too large to be a price.`, 'header_too_large')
  try {
    return JSON.parse(fromBase64(value.trim()))
  } catch {
    throw new X402Refused(`The ${what} could not be read.`, 'bad_header')
  }
}

export function encodeX402Header(value: unknown): string {
  return toBase64(JSON.stringify(value))
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The server's price list, shape-checked. Entries that are not prices are dropped, not trusted. */
export function parsePaymentRequired(headerValue: string | null | undefined): PaymentRequired {
  const raw = decodeX402Header(headerValue, 'price')
  if (!isRecord(raw)) throw new X402Refused('The price could not be read.', 'bad_header')
  if (raw.x402Version !== X402_VERSION) {
    throw new X402Refused('This server uses a version of x402 that Veil does not pay.', 'unsupported_version')
  }
  if (!Array.isArray(raw.accepts)) throw new X402Refused('The server offered no way to pay.', 'no_offers')
  const accepts: PaymentRequirements[] = []
  for (const entry of raw.accepts) {
    if (!isRecord(entry)) continue
    const { scheme, network, amount, asset, payTo, maxTimeoutSeconds, extra } = entry
    if (
      typeof scheme !== 'string' ||
      typeof network !== 'string' ||
      typeof amount !== 'string' ||
      typeof asset !== 'string' ||
      typeof payTo !== 'string' ||
      typeof maxTimeoutSeconds !== 'number'
    ) {
      continue
    }
    accepts.push({ scheme, network, amount, asset, payTo, maxTimeoutSeconds, ...(isRecord(extra) ? { extra } : {}) })
  }
  const resource = isRecord(raw.resource)
    ? {
        ...(typeof raw.resource.url === 'string' ? { url: raw.resource.url } : {}),
        ...(typeof raw.resource.description === 'string' ? { description: raw.resource.description } : {}),
        ...(typeof raw.resource.mimeType === 'string' ? { mimeType: raw.resource.mimeType } : {}),
      }
    : undefined
  return {
    x402Version: X402_VERSION,
    ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
    ...(resource ? { resource } : {}),
    accepts,
  }
}

// ── Deciding whether to pay ─────────────────────────────────────────────────

/** A positive whole number written in digits, as a bigint; null for anything else. */
export function parseAmountUnits(amount: string): bigint | null {
  if (!/^[1-9]\d{0,38}$/.test(amount)) return null
  return BigInt(amount)
}

/** Why one offer cannot be paid under this policy, or null when it can. */
export function offerProblem(offer: PaymentRequirements, policy: X402Policy): { code: string; message: string } | null {
  if (offer.scheme !== 'exact') return { code: 'scheme', message: 'It asks for a kind of payment Veil does not make.' }
  if (offer.network !== policy.network) {
    return { code: 'network', message: 'It asks to be paid on a different network from the one this wallet is on.' }
  }
  if (!StrKey.isValidContract(offer.asset) || offer.asset !== policy.asset) {
    return { code: 'asset', message: `It asks to be paid in a token other than ${policy.assetName ?? 'the one you chose'}.` }
  }
  // A classic account only. A contract as the recipient is not what this scheme pays.
  if (!StrKey.isValidEd25519PublicKey(offer.payTo)) {
    return { code: 'pay_to', message: 'The address to pay is not a valid Stellar account.' }
  }
  const units = parseAmountUnits(offer.amount)
  if (units === null) return { code: 'amount', message: 'The price is not a valid amount.' }
  if (units > policy.maxAmountUnits) {
    return { code: 'over_limit', message: 'It costs more than your limit for one request.' }
  }
  if (!Number.isFinite(offer.maxTimeoutSeconds) || offer.maxTimeoutSeconds < 1 || offer.maxTimeoutSeconds > MAX_TIMEOUT_SECONDS) {
    return { code: 'timeout', message: 'It asks for a signature that stays valid for too long.' }
  }
  return null
}

/**
 * The offer to pay: the cheapest one the policy allows. Throws the most
 * useful refusal when none is allowed (over the limit, if that is the only
 * thing wrong with any of them).
 */
export function chooseOffer(required: PaymentRequired, policy: X402Policy): PaymentRequirements {
  if (required.accepts.length === 0) throw new X402Refused('The server offered no way to pay.', 'no_offers')
  let best: PaymentRequirements | null = null
  let firstProblem: { code: string; message: string } | null = null
  let overLimit: { code: string; message: string } | null = null
  for (const offer of required.accepts) {
    const problem = offerProblem(offer, policy)
    if (problem) {
      firstProblem ??= problem
      if (problem.code === 'over_limit') overLimit ??= problem
      continue
    }
    if (!best || BigInt(offer.amount) < BigInt(best.amount)) best = offer
  }
  if (best) return best
  const why = overLimit ?? firstProblem!
  throw new X402Refused(why.message, why.code)
}

// ── Building what is signed ─────────────────────────────────────────────────

/**
 * The last ledger the signature is valid in.
 *
 * The scheme's ceiling is `current + ceil(timeout / 5)`, and the facilitator
 * measures "current" from its own RPC, which can be a few ledgers behind the
 * one this was read from. Two ledgers are held back so a valid payment is not
 * refused for that, without ever dropping below three ledgers of validity
 * (or the ceiling itself, when the server's timeout is shorter than that).
 */
export function signatureExpirationLedger(latestLedger: number, maxTimeoutSeconds: number): number {
  const ceiling = Math.ceil(maxTimeoutSeconds / ESTIMATED_LEDGER_SECONDS)
  return latestLedger + Math.max(ceiling - 2, Math.min(ceiling, 3))
}

/** The one call the signature permits: the token's `transfer(payer, payTo, amount)`. */
function transferArgs(payer: string, offer: PaymentRequirements): xdr.ScVal[] {
  return [
    Address.fromString(payer).toScVal(),
    Address.fromString(offer.payTo).toScVal(),
    nativeToScVal(BigInt(offer.amount), { type: 'i128' }),
  ]
}

/**
 * The signed permission and the transaction that carries it. Pure: no network.
 * `nonce` must be fresh for every payment.
 */
export async function buildSignedTransfer(input: {
  offer: PaymentRequirements
  payer: X402Payer
  networkPassphrase: string
  latestLedger: number
  nonce: bigint
}): Promise<{ transaction: Transaction; expirationLedger: number }> {
  const { offer, payer, networkPassphrase, latestLedger, nonce } = input
  const from = payerAddress(payer)
  if (isContractPayer(payer) && !StrKey.isValidContract(from)) {
    throw new X402Refused('The paying wallet is not a contract account.', 'self_check')
  }
  const args = transferArgs(from, offer)
  const expirationLedger = signatureExpirationLedger(latestLedger, offer.maxTimeoutSeconds)

  const unsigned = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(from).toScAddress(),
        nonce: xdr.Int64.fromString(nonce.toString()),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(offer.asset).toScAddress(),
          functionName: 'transfer',
          args,
        }),
      ),
      // No sub-calls: this signature permits the transfer and nothing under it.
      subInvocations: [],
    }),
  })
  const signed = isContractPayer(payer)
    ? await payer.authorize(unsigned, expirationLedger)
    : await authorizeEntry(unsigned, payer, expirationLedger, networkPassphrase)
  // The signer chooses nothing: the expiry signed must be the one asked for.
  if (signed.credentials().address().signatureExpirationLedger() !== expirationLedger) {
    throw new X402Refused('The payment was signed for a different expiry. Nothing was sent.', 'self_check')
  }

  const source = new Account(PLACEHOLDER_SOURCE, '0')
  const built = new TransactionBuilder(source, { fee: '100', networkPassphrase })
    .addOperation(new Contract(offer.asset).call('transfer', ...args))
    .setTimeout(offer.maxTimeoutSeconds)
    .build()
  // The operation carries the signed permission. The envelope itself is not
  // signed: the facilitator rebuilds it under its own account.
  const env = built.toEnvelope()
  env.v1().tx().operations()[0].body().invokeHostFunctionOp().auth([signed])
  return { transaction: new Transaction(env.toXDR('base64'), networkPassphrase), expirationLedger }
}

/**
 * What a transaction would do, read back from its own bytes. Used to check,
 * after building and again in tests, that the thing about to be sent permits
 * exactly the accepted price and nothing else.
 */
export function describeSignedTransfer(transactionXdr: string, networkPassphrase: string) {
  const tx = new Transaction(transactionXdr, networkPassphrase)
  const ops = tx.toEnvelope().v1().tx().operations()
  if (ops.length !== 1) throw new X402Refused('The payment has more than one operation.', 'self_check')
  const body = ops[0].body()
  if (body.switch().name !== 'invokeHostFunction') throw new X402Refused('The payment is not a contract call.', 'self_check')
  const host = body.invokeHostFunctionOp()
  if (host.hostFunction().switch().name !== 'hostFunctionTypeInvokeContract') {
    throw new X402Refused('The payment is not a contract call.', 'self_check')
  }
  const call = host.hostFunction().invokeContract()
  const auth = host.auth()
  if (auth.length !== 1) throw new X402Refused('The payment carries more than one permission.', 'self_check')
  const creds = auth[0].credentials()
  if (creds.switch().name !== 'sorobanCredentialsAddress') {
    throw new X402Refused('The payment uses a kind of permission the scheme forbids.', 'self_check')
  }
  const root = auth[0].rootInvocation()
  const rootCall = root.function().contractFn()
  const args = call.args().map((a) => scValToNative(a))
  const rootArgs = rootCall.args().map((a) => scValToNative(a))
  return {
    contract: Address.fromScAddress(call.contractAddress()).toString(),
    functionName: call.functionName().toString(),
    from: String(args[0]),
    to: String(args[1]),
    amount: BigInt(args[2] as bigint),
    argCount: args.length,
    signer: Address.fromScAddress(creds.address().address()).toString(),
    expirationLedger: creds.address().signatureExpirationLedger(),
    subInvocations: root.subInvocations().length,
    permits: {
      contract: Address.fromScAddress(rootCall.contractAddress()).toString(),
      functionName: rootCall.functionName().toString(),
      from: String(rootArgs[0]),
      to: String(rootArgs[1]),
      amount: BigInt(rootArgs[2] as bigint),
    },
    envelopeSignatures: tx.signatures.length,
  }
}

/** Throws unless the transaction permits exactly this offer from this payer. */
export function assertMatchesOffer(transactionXdr: string, offer: PaymentRequirements, payer: string, networkPassphrase: string): void {
  const d = describeSignedTransfer(transactionXdr, networkPassphrase)
  const want = BigInt(offer.amount)
  const ok =
    d.argCount === 3 &&
    d.functionName === 'transfer' &&
    d.contract === offer.asset &&
    d.from === payer &&
    d.to === offer.payTo &&
    d.amount === want &&
    d.signer === payer &&
    d.subInvocations === 0 &&
    d.permits.functionName === 'transfer' &&
    d.permits.contract === offer.asset &&
    d.permits.from === payer &&
    d.permits.to === offer.payTo &&
    d.permits.amount === want &&
    d.envelopeSignatures === 0
  if (!ok) throw new X402Refused('The payment that was built does not match the price. Nothing was sent.', 'self_check')
}

/** The full object sent back to the server. */
export function paymentPayload(required: PaymentRequired, offer: PaymentRequirements, transaction: Transaction): PaymentPayload {
  return {
    x402Version: X402_VERSION,
    ...(required.resource ? { resource: required.resource } : {}),
    accepted: offer,
    payload: { transaction: transaction.toEnvelope().toXDR('base64') },
  }
}

// ── Doing it ────────────────────────────────────────────────────────────────

export function randomNonce(): bigint {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  let n = 0n
  for (const b of bytes) n = (n << 8n) | BigInt(b)
  // A signed 64-bit number: keep it positive.
  return n & 0x7fffffffffffffffn
}

export interface PreparedPayment {
  offer: PaymentRequirements
  header: string
  expirationLedger: number
}

/**
 * Check the price, build and sign the payment, and confirm on the network
 * that it would go through (the payer has the money and a valid signature)
 * before anything is sent to the server.
 */
export async function preparePayment(input: {
  required: PaymentRequired
  policy: X402Policy
  payer: X402Payer
  networkPassphrase: string
  server: SorobanRpc.Server
  latestLedger: number
  nonce?: bigint
}): Promise<PreparedPayment> {
  const offer = chooseOffer(input.required, input.policy)
  const { transaction, expirationLedger } = await buildSignedTransfer({
    offer,
    payer: input.payer,
    networkPassphrase: input.networkPassphrase,
    latestLedger: input.latestLedger,
    nonce: input.nonce ?? randomNonce(),
  })
  const xdrText = transaction.toEnvelope().toXDR('base64')
  const from = payerAddress(input.payer)
  assertMatchesOffer(xdrText, offer, from, input.networkPassphrase)

  // With the signed permission attached the network checks the signature and
  // the balance for real, and a contract account applies its own rules. A
  // payment that would fail is stopped here.
  const sim = await input.server.simulateTransaction(transaction)
  if (SorobanRpc.Api.isSimulationError(sim)) {
    const codes = contractErrors(sim.events ?? []).filter((code) => !sim.error.includes(code))
    const detail = `${sim.error}${codes.length ? ` (${codes.join(', ')})` : ''}`
    throw new X402Refused(
      isContractPayer(input.payer)
        ? 'The wallet refused this payment.'
        : `The payment would not go through. Check the spending account has enough ${input.policy.assetName ?? 'of that token'}.`,
      'would_fail',
      detail,
    )
  }
  // The facilitator pays its own fee, not this one, which only has to be writable.
  const assembled =
    isTestnet(input.networkPassphrase) && !feeFits(sim)
      ? assembleCall(transaction, sim)
      : SorobanRpc.assembleTransaction(transaction, sim).build()
  assertMatchesOffer(assembled.toEnvelope().toXDR('base64'), offer, from, input.networkPassphrase)

  return {
    offer,
    header: encodeX402Header(paymentPayload(input.required, offer, assembled)),
    expirationLedger,
  }
}

/** The server's receipt, or null when it sent none. Never throws: a missing receipt is not a failed payment. */
export function parseSettlement(headerValue: string | null | undefined): SettlementResponse | null {
  if (!headerValue) return null
  try {
    const raw = decodeX402Header(headerValue, 'receipt')
    if (!isRecord(raw) || typeof raw.success !== 'boolean') return null
    return {
      success: raw.success,
      ...(typeof raw.transaction === 'string' ? { transaction: raw.transaction } : {}),
      ...(typeof raw.network === 'string' ? { network: raw.network } : {}),
      ...(typeof raw.payer === 'string' ? { payer: raw.payer } : {}),
      ...(typeof raw.errorReason === 'string' ? { errorReason: raw.errorReason } : {}),
      ...(typeof raw.errorMessage === 'string' ? { errorMessage: raw.errorMessage } : {}),
    }
  } catch {
    return null
  }
}

/** Only https, or a local development host. A price is never fetched in the clear. */
export function payableUrl(input: string): URL {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new X402Refused('That is not a web address.', 'bad_url')
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new X402Refused('Veil only pays addresses that start with https.', 'bad_url')
  }
  if (url.username || url.password) throw new X402Refused('That address carries a password.', 'bad_url')
  return url
}

export interface X402FetchResult {
  /** Null when the payment was handed over and no answer came: it may have been taken. */
  response: Response | null
  /** Set when a payment was made for this request. */
  paid: { offer: PaymentRequirements; settlement: SettlementResponse | null } | null
}

/**
 * Fetch a URL, paying once if the server asks. The price is checked against
 * the policy first; `beforePaying` is called with the accepted price and may
 * refuse (it is where the money is moved under the allowance). One payment
 * at most: a second 402 is returned as it is, never paid again.
 */
export async function fetchWithPayment(input: {
  url: string
  init?: RequestInit
  policy: X402Policy
  payer: X402Payer
  networkPassphrase: string
  server: SorobanRpc.Server
  latestLedger: () => Promise<number>
  beforePaying?: (offer: PaymentRequirements) => Promise<void>
  fetchImpl?: typeof fetch
}): Promise<X402FetchResult> {
  const url = payableUrl(input.url)
  const doFetch = input.fetchImpl ?? fetch
  // No cookies and no following a redirect to somewhere else with a payment attached.
  const base: RequestInit = { ...input.init, credentials: 'omit', redirect: 'error' }

  const first = await doFetch(url.toString(), base)
  if (first.status !== 402) return { response: first, paid: null }

  const required = parsePaymentRequired(first.headers.get(HEADER_PAYMENT_REQUIRED))
  const offer = chooseOffer(required, input.policy)
  if (input.beforePaying) await input.beforePaying(offer)

  const prepared = await preparePayment({
    required,
    policy: input.policy,
    payer: input.payer,
    networkPassphrase: input.networkPassphrase,
    server: input.server,
    latestLedger: await input.latestLedger(),
  })

  const headers = new Headers(input.init?.headers)
  headers.set(HEADER_PAYMENT_SIGNATURE, prepared.header)
  const second = await doFetch(url.toString(), { ...base, headers }).catch(() => null)
  if (!second) return { response: null, paid: { offer: prepared.offer, settlement: null } }
  return {
    response: second,
    paid: { offer: prepared.offer, settlement: parseSettlement(second.headers.get(HEADER_PAYMENT_RESPONSE)) },
  }
}
