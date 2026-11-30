/**
 * The seller's half of an x402 payment, for Veil's own demo endpoint.
 *
 * A seller does three things: state a price (the 402 answer), hand a payment
 * it receives to a *facilitator* to be checked and settled on chain, and only
 * then return what was paid for. It holds no key. The facilitator builds the
 * transaction around the payer's signed permission, pays the network fee and
 * submits it.
 *
 * Two rules here matter more than the rest:
 *
 *   - The price sent to the facilitator is OURS, built from our own
 *     configuration. The payer's message carries a copy of the price it
 *     accepted (`accepted`); that copy is never forwarded, so a payer cannot
 *     talk the facilitator into settling a cheaper or different payment.
 *   - Nothing is served until the facilitator says the payment settled.
 *
 * This is a demonstration on Stellar TESTNET. The public facilitator it uses
 * serves testnet only; selling on mainnet needs a facilitator account and key
 * that Veil does not have, and this file refuses to pretend otherwise.
 */
import { StrKey } from '@stellar/stellar-sdk'

import {
  X402_VERSION,
  X402Refused,
  decodeX402Header,
  describeSignedTransfer,
  encodeX402Header,
  type PaymentRequired,
  type PaymentRequirements,
  type SettlementResponse,
} from './x402'

/** Testnet USDC's contract id (issuer GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5). */
export const TESTNET_USDC_CONTRACT = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015'
/** The reference facilitator. Testnet only, no key. */
export const TESTNET_FACILITATOR = 'https://x402.org/facilitator'
/**
 * Where the demo is paid when nothing else is configured: a testnet account
 * made for this purpose, with a USDC trustline, whose key was never kept. It
 * is a sink for test money. Testnet is reset from time to time, which removes
 * it; set X402_DEMO_PAY_TO to a fresh account when that happens.
 */
export const DEFAULT_DEMO_PAY_TO = 'GBTB4CT7MFEEWZAEPFU7K7DA5W466HLE6BSRGPD6B4KMEBRIG5P4RZMV'
/** 0.001 USDC. */
export const DEFAULT_DEMO_PRICE_UNITS = '10000'
/** The largest price the demo may be configured to charge: 0.1 USDC. */
export const MAX_DEMO_PRICE_UNITS = 1_000_000n
/** No payment message is larger than this. */
export const MAX_PAYMENT_BYTES = 32_768

export interface DemoSellerConfig {
  payTo: string
  amount: string
  facilitator: string
}

/**
 * The demo's settings, or null when it is switched off. It is on unless
 * X402_DEMO is "off"; a bad payTo or price switches it off rather than
 * serving a wrong price.
 */
export function demoSellerConfig(env: Record<string, string | undefined>): DemoSellerConfig | null {
  if ((env.X402_DEMO ?? '').trim().toLowerCase() === 'off') return null
  const payTo = env.X402_DEMO_PAY_TO?.trim() || DEFAULT_DEMO_PAY_TO
  if (!StrKey.isValidEd25519PublicKey(payTo)) return null
  const amount = env.X402_DEMO_PRICE_UNITS?.trim() || DEFAULT_DEMO_PRICE_UNITS
  if (!/^[1-9]\d{0,12}$/.test(amount) || BigInt(amount) > MAX_DEMO_PRICE_UNITS) return null
  return { payTo, amount, facilitator: TESTNET_FACILITATOR }
}

/** The one price the demo charges. */
export function demoRequirement(config: DemoSellerConfig): PaymentRequirements {
  return {
    scheme: 'exact',
    network: 'stellar:testnet',
    amount: config.amount,
    asset: TESTNET_USDC_CONTRACT,
    payTo: config.payTo,
    maxTimeoutSeconds: 60,
    extra: { areFeesSponsored: true },
  }
}

export function demoPaymentRequired(config: DemoSellerConfig, url: string): PaymentRequired {
  return {
    x402Version: X402_VERSION,
    error: 'Payment required',
    resource: { url, description: 'A Veil demo answer, paid for with x402 on Stellar testnet.', mimeType: 'application/json' },
    accepts: [demoRequirement(config)],
  }
}

/**
 * The payment a payer sent, shape-checked and compared with OUR price before
 * a facilitator is asked anything. Returns the transaction and who is paying.
 */
export function readPayment(headerValue: string | null, requirement: PaymentRequirements): { transaction: string; payer: string } {
  if (headerValue && headerValue.length > MAX_PAYMENT_BYTES) throw new X402Refused('The payment is too large.', 'payment_too_large')
  const raw = decodeX402Header(headerValue, 'payment') as { x402Version?: unknown; payload?: { transaction?: unknown } }
  if (!raw || typeof raw !== 'object' || raw.x402Version !== X402_VERSION) {
    throw new X402Refused('The payment is not an x402 version 2 payment.', 'bad_payment')
  }
  const transaction = raw.payload?.transaction
  if (typeof transaction !== 'string' || transaction.length === 0) {
    throw new X402Refused('The payment carries no transaction.', 'bad_payment')
  }
  let described
  try {
    described = describeSignedTransfer(transaction, TESTNET_PASSPHRASE)
  } catch {
    throw new X402Refused('The payment could not be read.', 'bad_payment')
  }
  const matches =
    described.argCount === 3 &&
    described.functionName === 'transfer' &&
    described.contract === requirement.asset &&
    described.to === requirement.payTo &&
    described.amount === BigInt(requirement.amount) &&
    described.signer === described.from &&
    described.subInvocations === 0 &&
    described.permits.contract === requirement.asset &&
    described.permits.to === requirement.payTo &&
    described.permits.amount === BigInt(requirement.amount) &&
    described.permits.from === described.from
  if (!matches) throw new X402Refused('The payment is not for this price.', 'wrong_payment')
  return { transaction, payer: described.from }
}

export type SettleOutcome =
  | { ok: true; settlement: SettlementResponse }
  | { ok: false; status: 402 | 502; reason: string; settlement?: SettlementResponse }

/**
 * Ask the facilitator to check and then settle a payment against OUR price.
 * `ok` only when it reports the payment settled, with a transaction hash.
 */
export async function settleWithFacilitator(
  config: DemoSellerConfig,
  transaction: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SettleOutcome> {
  const requirement = demoRequirement(config)
  const body = JSON.stringify({
    x402Version: X402_VERSION,
    // `accepted` is ours, not the payer's copy.
    paymentPayload: { x402Version: X402_VERSION, accepted: requirement, payload: { transaction } },
    paymentRequirements: requirement,
  })
  const post = async (path: string): Promise<{ status: number; json: Record<string, unknown> | null }> => {
    const res = await fetchImpl(`${config.facilitator}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(25_000),
    })
    let json: Record<string, unknown> | null = null
    try {
      const parsed = await res.json()
      if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>
    } catch {
      /* not JSON */
    }
    return { status: res.status, json }
  }

  let verify
  try {
    verify = await post('/verify')
  } catch {
    return { ok: false, status: 502, reason: 'The payment service could not be reached. Nothing was charged.' }
  }
  if (!verify.json) return { ok: false, status: 502, reason: 'The payment service gave no answer. Nothing was charged.' }
  if (verify.json.isValid !== true) {
    const why = typeof verify.json.invalidReason === 'string' ? verify.json.invalidReason : 'not valid'
    return { ok: false, status: 402, reason: `The payment was not accepted (${why}). Nothing was charged.` }
  }

  let settle
  try {
    settle = await post('/settle')
  } catch {
    // The request may or may not have settled. Say so, and serve nothing.
    return { ok: false, status: 502, reason: 'The payment service stopped answering while settling. Check your activity before paying again.' }
  }
  const s = settle.json
  const settlement: SettlementResponse = {
    success: s?.success === true,
    ...(typeof s?.transaction === 'string' ? { transaction: s.transaction } : {}),
    ...(typeof s?.network === 'string' ? { network: s.network } : {}),
    ...(typeof s?.payer === 'string' ? { payer: s.payer } : {}),
    ...(typeof s?.errorReason === 'string' ? { errorReason: s.errorReason } : {}),
  }
  if (!settlement.success || !settlement.transaction) {
    return { ok: false, status: 402, reason: `The payment did not settle (${settlement.errorReason ?? 'no reason given'}).`, settlement }
  }
  return { ok: true, settlement }
}

export { encodeX402Header }
