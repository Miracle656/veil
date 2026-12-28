/**
 * Turning what a paid address sent back into something a person can read.
 *
 * The page used to print the raw answer, so a successful payment ended in a
 * line of JSON. When the answer is JSON with fields we recognise, they are
 * shown as a sentence and a few labelled rows; the exact text is always still
 * available underneath. Anything else is shown as it came.
 *
 * Nothing here trusts the answer: it is text from someone else's server, and
 * it is only ever displayed, as text.
 */
import { unitsToUsdc } from './assistantAllowance'

export interface AnswerRow {
  label: string
  value: string
  mono?: boolean
}

export interface ShownAnswer {
  /** A sentence from the server, when it sent one: its answer, or why it gave none. */
  message: string | null
  rows: AnswerRow[]
  /** The exact text, for the "show exactly" fold. */
  raw: string | null
}

const text = (v: unknown, max = 300): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null

export function describeAnswer(raw: string): ShownAnswer {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { message: null, rows: [], raw }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { message: null, rows: [], raw }

  const body = parsed as Record<string, unknown>
  const paid = body.paid && typeof body.paid === 'object' ? (body.paid as Record<string, unknown>) : {}
  const rows: AnswerRow[] = []

  const units = text(paid.amountUnits, 20)
  const asset = text(paid.asset, 40)
  if (units && /^\d{1,19}$/.test(units)) {
    rows.push({ label: 'Paid', value: `${unitsToUsdc(BigInt(units))} ${asset ?? 'USDC'}` })
  }
  const rate = text(paid.rate, 80)
  if (rate) rows.push({ label: 'Rate', value: rate })
  const payTo = text(paid.payTo, 80)
  if (payTo) rows.push({ label: 'Paid to', value: payTo, mono: true })
  const tx = text(paid.transaction, 80)
  if (tx) rows.push({ label: 'Transaction', value: tx, mono: true })
  const servedAt = text(body.servedAt, 40)
  const served = servedAt ? new Date(servedAt) : null
  if (served && !Number.isNaN(served.getTime())) {
    rows.push({ label: 'Served', value: served.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) })
  }

  return { message: text(body.message) ?? text(body.error), rows, raw }
}
