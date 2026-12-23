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
 * The demo charges 0.001 US dollars, in either of two tokens: USDC at face
 * value, or EURC at the euro rate from Veil's price guard (lib/priceGuard.ts),
 * which answers only when independent oracles agree. When the guard has no
 * agreed rate, the demo takes USDC only.
 *
 * This is a demonstration on Stellar TESTNET. The public facilitator it uses
 * serves testnet only; selling on mainnet needs a facilitator account and key
 * that Veil does not have, and this file refuses to pretend otherwise.
 */
import { StrKey } from '@stellar/stellar-sdk'

import { GUARD_DECIMALS, readGuardPrice, type GuardPrice } from './priceGuard'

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
/** Testnet EURC's contract id (Circle's, issuer GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO). */
export const TESTNET_EURC_CONTRACT = 'CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ'
export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015'
/** Where the price guard is read. Testnet only, like everything here. */
export const TESTNET_RPC = 'https://soroban-testnet.stellar.org'
/** The reference facilitator. Testnet only, no key. */
export const TESTNET_FACILITATOR = 'https://x402.org/facilitator'
/**
 * Where the demo is paid when nothing else is configured: a testnet account
 * made for this purpose, with USDC and EURC trustlines, whose key was never
 * kept. It is a sink for test money. Testnet is reset from time to time, which
 * removes it; set X402_DEMO_PAY_TO to a fresh account with both trustlines
 * when that happens.
 */
export const DEFAULT_DEMO_PAY_TO = 'GB2PUUEB5HUJDAA4MTX4AW54S7MFRJOKIZBYERKZHQTUHXX5JSDH32Y2'
/** 0.001 USDC. */
export const DEFAULT_DEMO_PRICE_UNITS = '10000'
/** The largest price the demo may be configured to charge: 0.1 USDC. */
export const MAX_DEMO_PRICE_UNITS = 1_000_000n
/** No payment message is larger than this. */
export const MAX_PAYMENT_BYTES = 32_768
/**
 * How far a payment in EURC may be from the euro price when it arrives, in
 * basis points. The rate can move between the price and the payment; this is
 * the price guard's own tolerance for EURC, 0.5%.
 */
export const EURO_TOLERANCE_BPS = 50n
/** How long one reading of the guard prices the euro offer. */
export const RATE_TTL_MS = 60_000
/** The longest the guard is waited for before the demo takes USDC only. */
export const RATE_TIMEOUT_MS = 5_000

export interface DemoSellerConfig {
  payTo: string
  /** The price in US dollars, in units of 0.0000001: also the USDC price. */
  amount: string
  facilitator: string
  /** Whether EURC is taken too, at the price guard's rate. */
  euro: boolean
}

/** One way to pay the demo: a price, and how far from it a payment may be. */
export interface DemoOffer {
  requirement: PaymentRequirements
  /** 0 for a fixed price. */
  toleranceUnits: bigint
}

/**
 * The demo's settings, or null when it is switched off. It is on unless
 * X402_DEMO is "off"; a bad payTo or price switches it off rather than
 * serving a wrong price. X402_DEMO_EURC=off takes USDC only.
 */
export function demoSellerConfig(env: Record<string, string | undefined>): DemoSellerConfig | null {
  if ((env.X402_DEMO ?? '').trim().toLowerCase() === 'off') return null
  const payTo = env.X402_DEMO_PAY_TO?.trim() || DEFAULT_DEMO_PAY_TO
  if (!StrKey.isValidEd25519PublicKey(payTo)) return null
  const amount = env.X402_DEMO_PRICE_UNITS?.trim() || DEFAULT_DEMO_PRICE_UNITS
  if (!/^[1-9]\d{0,12}$/.test(amount) || BigInt(amount) > MAX_DEMO_PRICE_UNITS) return null
  const euro = (env.X402_DEMO_EURC ?? '').trim().toLowerCase() !== 'off'
  return { payTo, amount, facilitator: TESTNET_FACILITATOR, euro }
}

/** The price in USDC, which is fixed. */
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

/**
 * US dollars to euros at the guard's EUR/USD (GUARD_DECIMALS decimals),
 * rounded up to the next unit. USDC and EURC both have seven decimals.
 */
export function euroUnits(usdUnits: bigint, eurUsd: bigint): bigint {
  if (eurUsd <= 0n) throw new RangeError('A rate must be positive.')
  return (usdUnits * 10n ** BigInt(GUARD_DECIMALS) + eurUsd - 1n) / eurUsd
}

/** Seven-decimal units for people: 10000n → "0.001". */
export function formatUnits(units: bigint): string {
  const whole = units / 10_000_000n
  const frac = (units % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : `${whole}`
}

/**
 * What the demo takes right now: USDC always, and EURC when the price guard
 * has an agreed EUR/USD (null when it has none).
 */
export function demoOffers(config: DemoSellerConfig, eurUsd: bigint | null): DemoOffer[] {
  const offers: DemoOffer[] = [{ requirement: demoRequirement(config), toleranceUnits: 0n }]
  if (config.euro && eurUsd !== null && eurUsd > 0n) {
    const units = euroUnits(BigInt(config.amount), eurUsd)
    const tolerance = (units * EURO_TOLERANCE_BPS) / 10_000n
    offers.push({
      requirement: { ...demoRequirement(config), asset: TESTNET_EURC_CONTRACT, amount: units.toString() },
      toleranceUnits: tolerance > 0n ? tolerance : 1n,
    })
  }
  return offers
}

export function demoPaymentRequired(config: DemoSellerConfig, url: string, offers: DemoOffer[]): PaymentRequired {
  const dollars = formatUnits(BigInt(config.amount))
  const description =
    offers.length > 1
      ? `A Veil demo answer, paid for with x402 on Stellar testnet. It costs ${dollars} US dollars: in USDC, or in EURC at the euro rate from Veil's price guard.`
      : 'A Veil demo answer, paid for with x402 on Stellar testnet.'
  return {
    x402Version: X402_VERSION,
    error: 'Payment required',
    resource: { url, description, mimeType: 'application/json' },
    accepts: offers.map((o) => o.requirement),
  }
}

/**
 * The guard's EUR/USD, read at most once per `ttlMs`. Null whenever the
 * guard has no agreed rate or cannot be reached in time: the demo then takes
 * USDC only, and never prices EURC from an old reading.
 */
export function euroRateReader(read: () => Promise<GuardPrice | null>, ttlMs = RATE_TTL_MS, timeoutMs = RATE_TIMEOUT_MS) {
  let last: { rate: bigint; at: number } | null = null
  return async (now = Date.now()): Promise<bigint | null> => {
    if (last && now - last.at < ttlMs) return last.rate
    last = null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const price = await Promise.race([
        read(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs)
        }),
      ])
      if (price) last = { rate: price.price, at: now }
    } catch {
      /* no rate: USDC only */
    } finally {
      clearTimeout(timer)
    }
    return last?.rate ?? null
  }
}

/** The testnet guard's EUR/USD. */
export function readTestnetEuroRate(): Promise<GuardPrice | null> {
  return readGuardPrice(TESTNET_EURC_CONTRACT, { rpcUrl: TESTNET_RPC, networkPassphrase: TESTNET_PASSPHRASE })
}

/**
 * The payment a payer sent, shape-checked and compared with OUR prices before
 * a facilitator is asked anything. Returns the transaction, who is paying,
 * and the requirement to settle it against: ours, for the amount signed,
 * which is our price exactly or, in EURC, within the tolerance of it.
 */
export function readPayment(
  headerValue: string | null,
  offers: DemoOffer[],
): { transaction: string; payer: string; requirement: PaymentRequirements } {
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
  const offer = offers.find((o) => o.requirement.asset === described.contract)
  if (!offer) throw new X402Refused('The payment is in a token this address does not take right now.', 'wrong_token')
  const { requirement, toleranceUnits } = offer
  const price = BigInt(requirement.amount)
  const paid = described.amount
  const matches =
    described.argCount === 3 &&
    described.functionName === 'transfer' &&
    described.to === requirement.payTo &&
    paid > 0n &&
    paid >= price - toleranceUnits &&
    paid <= price + toleranceUnits &&
    described.signer === described.from &&
    described.subInvocations === 0 &&
    described.permits.contract === requirement.asset &&
    described.permits.to === requirement.payTo &&
    described.permits.amount === paid &&
    described.permits.from === described.from
  if (!matches) throw new X402Refused('The payment is not for this price.', 'wrong_payment')
  return { transaction, payer: described.from, requirement: { ...requirement, amount: paid.toString() } }
}

/** The public facilitator's own ceiling on fees, which nobody else can raise. */
const FEE_TOO_HIGH = 'invalid_exact_stellar_payload_fee_exceeds_maximum'
const FEE_TOO_HIGH_REASON =
  'The payment service pays at most 0.005 XLM in network fees, and the test network asks for more at the moment. Nothing was charged.'

export type SettleOutcome =
  | { ok: true; settlement: SettlementResponse }
  | { ok: false; status: 402 | 502; reason: string; settlement?: SettlementResponse }

/**
 * Ask the facilitator to check and then settle a payment against OUR price,
 * the requirement readPayment returned. `ok` only when it reports the
 * payment settled, with a transaction hash.
 */
export async function settleWithFacilitator(
  config: DemoSellerConfig,
  requirement: PaymentRequirements,
  transaction: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SettleOutcome> {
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
    if (why === FEE_TOO_HIGH) return { ok: false, status: 402, reason: FEE_TOO_HIGH_REASON }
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
