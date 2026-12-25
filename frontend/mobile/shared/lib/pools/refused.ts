// Copied from frontend/wallet/lib/pools/refused.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What the network said when it turned a pools transaction down, in plain
 * sentences. Horizon's own codes for the pool operations are op_bad_price,
 * op_under_minimum and the like.
 */
import { horizonErrorMessage } from '../horizonError'

/** Said by the operations that put money in or take it out, or that let the account hold a pool's shares. */
const POOL_CODES: Record<string, string> = {
  op_bad_price: 'The pool’s price moved before this went through, so nothing was put in. Look at the new amounts and try again.',
  op_under_minimum: 'The pool’s price moved before this went through, so nothing was taken out. Look at the new amounts and try again.',
  op_underfunded: 'Your spending account does not have enough for this. Nothing moved.',
  op_no_trust: 'Your spending account cannot hold one of these tokens yet. Nothing moved.',
  op_not_authorized: 'The company behind one of these tokens does not let your spending account use it. Nothing moved.',
  op_line_full: 'Your spending account cannot hold any more of one of these. Nothing moved.',
  op_pool_full: 'This pool cannot take any more. Nothing moved.',
  op_low_reserve: 'Your spending account does not have enough XLM free for what the network locks. Nothing moved.',
}

interface Failure {
  status?: unknown
  extras?: { result_codes?: { transaction?: string; operations?: string[] } }
}

/** The SDK gives Horizon's document at `response.data`, or as `response` itself. */
function answered(err: unknown): { status: number; document: Failure } | null {
  const response = (err as { response?: (Failure & { data?: Failure }) | null } | null | undefined)?.response
  if (!response || typeof response !== 'object') return null
  const status = Number(response.status)
  return Number.isFinite(status) ? { status, document: response.data ?? response } : null
}

/**
 * Why the network did not take a transaction, or null when it may have: no
 * answer came, or one that does not say (a gateway that gave up waiting).
 */
export function refusal(err: unknown): string | null {
  const answer = answered(err)
  if (!answer) return null
  const codes = answer.document.extras?.result_codes
  if (codes) {
    for (const code of codes.operations ?? []) if (POOL_CODES[code]) return POOL_CODES[code]
    return horizonErrorMessage(answer.document) ?? 'The network turned this down. Nothing moved.'
  }
  // Turned away at the door. 408 is a wait that ran out, which says nothing.
  return answer.status >= 400 && answer.status < 500 && answer.status !== 408
    ? 'The network did not take this, so nothing was sent. Try again in a moment.'
    : null
}
