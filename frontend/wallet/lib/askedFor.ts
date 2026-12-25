/**
 * The last look at what a simulation says the wallet has to approve, before its
 * passkey is asked for: only the call that was asked for, on the wallet's own behalf.
 */
import { xdr, type Transaction } from '@stellar/stellar-sdk'
import { AuthEntryRejected, assertEntryAuthorized, hostFunctionCalls } from '@veil/sdk'

const NOT_ASKED = 'The network answered with something other than what was asked for, so it was not signed and nothing was sent. Try again in a moment.'

/** Throws in words when an entry of `entries` that `wallet` would sign is for anything but the call that `tx` makes. */
export function onlyWhatWasAsked(entries: xdr.SorobanAuthorizationEntry[], tx: Transaction, wallet: string): void {
  const allowed = hostFunctionCalls(tx)
  for (const entry of entries) {
    // The account that sends the transaction approves by signing it, and gets no question of its own.
    if (entry.credentials().switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) continue
    try {
      assertEntryAuthorized(entry, { walletAddress: wallet, allowed })
    } catch (error) {
      if (!(error instanceof AuthEntryRejected)) throw error
      console.error('[wallet]', error.message)
      throw new Error(NOT_ASKED)
    }
  }
}
