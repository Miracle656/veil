// Copied from frontend/wallet/lib/txValidity.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * How long a transaction stays valid, and the one way to set it.
 *
 * A Stellar transaction carries a deadline. If no ledger has taken it by then
 * the network refuses it with `tx_too_late`, which the wallet shows as "This
 * transaction expired before it reached the network."
 *
 * Send and swap used to give themselves 30 seconds, and started the clock when
 * the builder was created. The platform-fee lookup, the build, the signature
 * and the submission all had to fit inside what was left. A slow connection, a
 * backend that takes its whole timeout to not answer, or a busy ledger was
 * enough to run it out, and a lot of people hit it at once (2026-12-09).
 *
 * Two rules come out of that:
 *
 *  1. The deadline is set LAST, immediately before `build()`, so nothing the
 *     wallet waits on beforehand eats into it.
 *  2. Ninety seconds, not thirty. An expired transaction can never be replayed
 *     and the sequence number stops it landing twice, so a longer window costs
 *     nothing.
 *
 * The deadline is also measured on the network's clock where that is known. A
 * phone whose own clock runs half a minute slow would otherwise sign a
 * transaction that is already too late when it arrives.
 */

/** Seconds a transaction is valid for once it is built. */
export const TX_VALID_SECONDS = 90

/** How long to wait for the network's time before falling back to the device's. */
const SERVER_TIME_WAIT_MS = 2_500

/** The part of a Horizon server this needs. */
interface TimeSource {
  fetchTimebounds(seconds: number): Promise<{ minTime: number | string; maxTime: number | string }>
}

/** The part of a TransactionBuilder this needs. */
interface Deadlined {
  setTimeout(seconds: number): unknown
  setTimebounds(min: number | Date, max: number | Date): unknown
}

/**
 * Set the deadline on a builder. Call it as the last thing before `build()`.
 *
 * Uses Horizon's clock when it answers quickly, the device's otherwise. It
 * never throws: failing to learn the network's time is not a reason to fail a
 * payment.
 */
export async function applyTxDeadline(builder: Deadlined, horizon?: TimeSource): Promise<void> {
  if (horizon) {
    try {
      const bounds = await Promise.race([
        horizon.fetchTimebounds(TX_VALID_SECONDS),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), SERVER_TIME_WAIT_MS)),
      ])
      const max = bounds ? Number(bounds.maxTime) : NaN
      // Not compared with the device's clock: the case this exists for is the
      // one where the two disagree, and the network's is the one that counts.
      if (Number.isFinite(max) && max > 0) {
        builder.setTimebounds(0, max)
        return
      }
    } catch {
      // fall through to the device's clock
    }
  }
  builder.setTimeout(TX_VALID_SECONDS)
}
