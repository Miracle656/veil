/**
 * What Veil's own fee payers on testnet share: the v2 wallets' one
 * (lib/v2/feePayer.ts) and the one that delivers USDC from other chains
 * (app/api/cctp/deliver). Server only, testnet only.
 */
import type { rpc } from '@stellar/stellar-sdk'

const XLM = 10_000_000
/**
 * The most Veil pays for one call on testnet: 2,000 XLM. The money has no
 * value, so this follows no idea of what a call should cost. It only stops one
 * call from emptying the fee payer, and leaves room for rent to climb: on
 * 22 December 2026 the dearest call, an agent's first payment, cost up to 98
 * XLM, and ten times that still fits.
 */
export const MAX_TESTNET_FEE_STROOPS = 2_000 * XLM
/** Below this Friendbot is asked for more. It covers two calls at the most Veil pays for one. */
const LOW_STROOPS = 5_000 * XLM
const FRIENDBOT = 'https://friendbot.stellar.org'
const FRIENDBOT_TIMEOUT_MS = 20_000
/** How long Friendbot is left alone after it did not help. */
const QUIET_MS = 60_000

let quietUntil = 0

/**
 * The network did not take a transaction because another of Veil's servers sent
 * one from the same account just now: it keeps one of an account waiting at a
 * time, and each needs the next number. Nothing was sent, and it can be sent
 * again a few seconds later with the number that is next then.
 */
export const notItsTurn = (sent: rpc.Api.SendTransactionResponse): boolean =>
  sent.status === 'TRY_AGAIN_LATER' || (sent.status === 'ERROR' && sent.errorResult?.result().switch().name === 'txBadSeq')

/**
 * Fills `account` up from Friendbot when it runs low. Friendbot sends 10,000
 * XLM to an account that has less than that, whether it is new or not, and
 * answers 400 to one that has more. Waits for the money. Never throws: with
 * enough left the call still goes through, and without it the network says so.
 */
export async function refillWhenLow(server: rpc.Server, account: string): Promise<void> {
  if (Date.now() < quietUntil) return
  try {
    const balance = Number((await server.getAccountEntry(account)).balance().toString())
    if (balance >= LOW_STROOPS) return
    const answer = await fetch(`${FRIENDBOT}/?addr=${account}`, { cache: 'no-store', signal: AbortSignal.timeout(FRIENDBOT_TIMEOUT_MS) })
    if (answer.ok) return
    console.warn('[testnet fee payer] Friendbot answered', answer.status)
  } catch (error: unknown) {
    console.warn('[testnet fee payer] could not be filled up:', error instanceof Error ? error.message : error)
  }
  quietUntil = Date.now() + QUIET_MS
}
