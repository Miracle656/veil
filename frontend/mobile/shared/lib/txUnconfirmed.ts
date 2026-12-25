// Copied from frontend/wallet/lib/txUnconfirmed.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * A transaction that was sent, or may have been, without the network saying
 * whether it went through: the connection failed while it was being sent or
 * while Veil waited for it, or no answer came in time. It may still go
 * through until its time bounds run out, so nothing about it is known until
 * its hash is looked up.
 *
 * lib/sorobanTx.ts, lib/walletInvoke.ts and lib/submitClassic.ts throw it. A
 * screen that catches one says the transaction may have gone through, links
 * it, and never says that nothing was sent.
 * It lives on its own, with no imports, so tests that stand in for
 * lib/sorobanTx.ts can still throw the real thing.
 */
export class UnconfirmedTransactionError extends Error {
  /** The transaction's hash, to look it up by. */
  readonly hash: string
  /** The last moment it can go through, in Unix seconds (its time bounds' maxTime); null when it has none. */
  readonly validUntil: number | null
  /** True when the network did not have it after its last moment, so it can no longer go through. */
  readonly tooLate: boolean

  constructor(message: string, hash: string, validUntil: number | null, tooLate = false) {
    super(message)
    this.name = 'UnconfirmedTransactionError'
    this.hash = hash
    this.validUntil = validUntil
    this.tooLate = tooLate
  }
}

/** Said of one, beside its link. */
export const UNCONFIRMED_MESSAGE =
  'The network did not confirm it, so it may still have gone through. Look at the transaction before you try again.'

/**
 * Why a node refused a sent transaction, by its name in the network's own
 * terms, or null. For one inside a fee bump (testnet's dear calls) it is the
 * inner one's reason, which the outer only says it has.
 */
export function refusalCode(sent: { errorResult?: unknown }): string | null {
  type Result = { switch(): { name: string }; innerResultPair(): { result(): { result(): Result } } }
  try {
    const result = (sent.errorResult as { result(): Result }).result()
    const { name } = result.switch()
    return name === 'txFeeBumpInnerFailed' ? result.innerResultPair().result().result().switch().name : name
  } catch {
    return null
  }
}

/**
 * True when a node refused a transaction because its sequence number is used.
 * That is no proof that it failed: the mainnet proxy asks a second provider
 * when the first does not answer (lib/rpcFailover.ts), and the transaction
 * itself may be what used the number. So its hash is looked up first.
 */
export function sequenceUsed(sent: { errorResult?: unknown }): boolean {
  return refusalCode(sent) === 'txBadSeq'
}

/** How long to wait for a node to answer when a transaction is sent, and each time it is looked up. */
export const SEND_LIMIT_MS = 30_000
export const LOOK_LIMIT_MS = 10_000

/** The answer, or an error when there is none in time. What was asked is not taken back. */
export function withTimeLimit<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('No answer in time.')), ms)
  })
  return Promise.race([answer, limit]).finally(() => clearTimeout(timer))
}

/** How many times to look one of those up, a second apart. If it used the number, it is in a ledger already. */
export const SEQUENCE_USED_POLLS = 10
