/**
 * Submits validated bulk-payout rows one at a time, reporting outcome per row.
 * A failure on one row must never be silently skipped and must never stop the
 * rows after it from being attempted — the caller supplies `submitRow`, which
 * performs the actual sign-and-send for a single row (app/bulk-payout/page.tsx
 * wires this to the same fee-payer signing path as single-send).
 */
import type { WebPayoutRow, RowOutcome } from './bulkPayoutWeb'
import { horizonErrorMessage } from './horizonError'
import { UnconfirmedTransactionError } from './txUnconfirmed'

export async function submitPayoutRows(
  rows: WebPayoutRow[],
  submitRow: (row: WebPayoutRow, rowNumber: number) => Promise<string>,
  onProgress?: (outcome: RowOutcome) => void,
  /** Asked before each row. The rows after it says so are not sent. */
  stopped?: () => boolean,
): Promise<RowOutcome[]> {
  const outcomes: RowOutcome[] = []
  for (let i = 0; i < rows.length; i++) {
    if (stopped?.()) break
    const rowNumber = i + 1
    try {
      const txHash = await submitRow(rows[i], rowNumber)
      const outcome: RowOutcome = { row: rowNumber, status: 'success', txHash }
      outcomes.push(outcome)
      onProgress?.(outcome)
    } catch (err: unknown) {
      const outcome: RowOutcome = err instanceof UnconfirmedTransactionError
        ? { row: rowNumber, status: 'unconfirmed', txHash: err.hash }
        : {
            row: rowNumber,
            status: 'failed',
            error: horizonErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          }
      outcomes.push(outcome)
      onProgress?.(outcome)
    }
  }
  return outcomes
}
