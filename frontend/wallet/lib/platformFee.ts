import { getNetworkName } from './network'
import { WRAITH_DIRECT_URL, wraithBase, wraithReady } from './wraithBase'
import { USDC_MAINNET_ISSUER } from './assets'
/**
 * The Veil fee: what we charge, and where it goes.
 *
 * The mobile app has charged this since 2026-10-12; the web wallet did not, so
 * the same cash-out cost nothing here and 0.1 USDC there. This is the port, and
 * it is deliberately a copy of `frontend/mobile/lib/platformFee.ts` rather than
 * a shared module: the two read different environment variables and the shapes
 * they validate are the one thing that must not drift silently, so the
 * duplication is visible and the tests on both sides pin the same contract.
 *
 * ## Why it is collected on-chain and not by the backend
 *
 * Money never passes through wraith. On an onramp Linq delivers crypto straight
 * to the user's address; on a cash-out the user's wallet pays an address Linq
 * gave us. wraith is an API proxy that holds nothing, so there is nothing for it
 * to take a cut of. Linq confirmed on 2026-09-30 that they have no developer-fee
 * structure and suggested exactly this: charge the user and divert it to a
 * treasury wallet in the same transaction.
 *
 * Stellar does that natively. A classic transaction carries up to 100
 * operations and is signed once, so the fee rides alongside the payment it
 * belongs to and the two either both settle or neither does. No contract change,
 * which matters — no Veil contract is upgradeable, so anything needing new
 * on-chain logic would mean a new factory and new addresses for every user.
 *
 * ## Why the amount comes from the server
 *
 * A number compiled into a deployment can only be changed by rebuilding.
 * Waiving the fee, running a promotion or fixing a mistake is one environment
 * variable instead, within the limits below: what Veil says it charges is in the
 * code, so a higher fee needs a new release of the wallet.
 *
 * ## Why every failure means no fee
 *
 * This is a payment the user did not ask for. If the fee cannot be read, or
 * arrives malformed, the transaction goes out without it. The alternative —
 * blocking a cash-out because our own fee endpoint was asleep on a free Render
 * dyno — would be holding someone's money hostage to our billing.
 */

const BASE_URL = WRAITH_DIRECT_URL

/** Short, because the user is waiting on a transaction behind it. */
const TIMEOUT_MS = 4_000

export interface PlatformFee {
  /** Whole units, as a decimal string. */
  amount: string
  assetCode: string
  /** Null for native XLM, which has no issuer and needs no trustline. */
  assetIssuer: string | null
  destination: string
}

/** Veil's own account, the one place a fee goes. */
export const VEIL_FEE_ACCOUNT = 'GB3JS2AJZ3FKIGVOOPXDEYYR3XOHQA474WGCYAMNFSGX6OW5HGWCKUZW'

/** The most Veil charges: half a percent of what is sent, but at least `least` and never above `most`. In smallest units (7 decimals). */
const LIMITS = new Map<string, { issuer: string | null; least: bigint; most: bigint }>([
  ['XLM', { issuer: null, least: 1_500_000n, most: 350_000_000n }],
  ['USDC', { issuer: USDC_MAINNET_ISSUER, least: 200_000n, most: 50_000_000n }],
])

const unitsOf = (amount: string): bigint => {
  const [whole, part = ''] = amount.split('.')
  return BigInt(whole) * 10_000_000n + BigInt(part.padEnd(7, '0'))
}

/** The most that is charged for sending `amount`, in smallest units. */
function mostFor({ least, most }: { least: bigint; most: bigint }, amount: number | undefined): bigint {
  const sent = amount !== undefined && Number.isFinite(amount) && amount > 0 ? BigInt(Math.round(amount * 10_000_000)) : 0n
  const share = sent / 200n + 1n
  return share < least ? least : share > most ? most : share
}

/**
 * `raw` as a fee for sending that much (`sending`), or null when it is not one: another coin, more
 * than Veil charges, or for anybody but Veil. What was written down is read this way too.
 */
export function readFee(raw: unknown, sending?: number): PlatformFee | null {
  if (!raw || typeof raw !== 'object') return null
  const data = raw as Record<string, unknown>

  const amount = typeof data['amount'] === 'string' ? data['amount'].trim() : ''
  const assetCode = typeof data['assetCode'] === 'string' ? data['assetCode'].trim() : ''

  // Checked here as well as on the server. The client builds the transaction,
  // so it is the last place that can refuse to send a payment it cannot
  // describe — and it should not have to assume the server got it right.
  if (!/^\d+(\.\d{1,7})?$/.test(amount) || Number(amount) <= 0) return null
  const limits = LIMITS.get(assetCode)
  if (!limits) return null

  // XLM carries no issuer; USDC is Circle's own and no other.
  const { issuer } = limits
  if ((data['assetIssuer'] ?? null) !== issuer) return null
  if (data['destination'] !== VEIL_FEE_ACCOUNT) return null
  if (unitsOf(amount) > mostFor(limits, sending)) return null

  return { amount, assetCode, assetIssuer: issuer, destination: VEIL_FEE_ACCOUNT }
}

/**
 * The fee for one asset, or null for "do not charge".
 *
 * `assetCode` is the asset the user is about to send — the fee is always
 * denominated in it, so a sender who can afford the payment can afford the fee.
 * Pass 'XLM' for a native payment.
 *
 * Deliberately not cached: a fee held over from an earlier page load is one the
 * user was shown but never agreed to.
 */
/**
 * The fee for sending `amount` of `assetCode`, or null for "do not charge".
 *
 * `amount` is passed to the server so the fee can scale with it. A flat fee is
 * regressive and the numbers were stark: 0.1 USDC is 10% of a 1 USDC send and
 * 0.01% of a 1,000 one, so the people being onboarded with a thousand naira
 * paid the heaviest rate. The policy — flat, percent, floor, cap — lives
 * on the server, so changing it within the limits above needs no new client.
 *
 * Omitting `amount` asks for the floor, which is what this did before it could
 * say what was being sent.
 */
export async function fetchPlatformFee(assetCode: string, amount?: number): Promise<PlatformFee | null> {
  if (!BASE_URL) return null
  // Test money is free to send. The account the fee goes to is on mainnet only,
  // and a testnet payment that carried the fee was refused whole: op_no_destination.
  if (getNetworkName() !== 'mainnet') return null

  await wraithReady()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const query = amount !== undefined && Number.isFinite(amount) && amount > 0
      ? `?amount=${encodeURIComponent(String(amount))}`
      : ''
    const res = await fetch(`${wraithBase()}/fees${query}`, { signal: controller.signal })
    if (!res.ok) return null
    const data = (await res.json()) as Record<string, unknown>
    if (data['enabled'] !== true) return null

    const fees = data['fees']
    if (!fees || typeof fees !== 'object') return null

    const entry = (fees as Record<string, unknown>)[assetCode]
    if (!entry) return null

    const fee = readFee(entry, amount)
    // The asset we asked about must be the asset we were handed.
    return fee && fee.assetCode === assetCode ? fee : null
  } catch {
    // Unreachable, slow, or malformed: no fee. Never a blocked transaction.
    return null
  } finally {
    clearTimeout(timer)
  }
}
