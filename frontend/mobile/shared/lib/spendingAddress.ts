// Copied from frontend/wallet/lib/spendingAddress.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * A number on an ordinary Stellar account, in an address of its own that starts
 * with M (CAP-27, SEP-23): the same idea as W (lib/depositAddresses.ts), with the
 * account G… inside instead of a wallet's contract. The money lands in the account
 * itself, where it can be used at once. The number tells one payer from another.
 *
 * Everything about its text is here, and nothing else: no network, no storage. The
 * SDK does the work. The number is always decimal text, since it can be larger
 * than a JavaScript number holds.
 */
import { Account, MuxedAccount, StrKey } from '@stellar/stellar-sdk'

/** What an M address says: whom it pays, and the number the payment carries. */
export interface SpendingAddress {
  /** The address itself, M…. */
  address: string
  /** The account that is paid, G…. */
  account: string
  /** The number, from "0" to "18446744073709551615". Veil never makes a 0, but others may. */
  id: string
}

const MAX_ID = 2n ** 64n - 1n
const LENGTH = 69

/** A number as it stands in an address: decimal text without zeros in front, up to 64 bits. */
export const isSpendingId = (id: string): boolean => /^(0|[1-9]\d{0,19})$/.test(id) && BigInt(id) <= MAX_ID

/** The M address of `account` (G…) with the number `id`. Throws for an account or a number that is not one. */
export function encodeSpendingAddress(account: string, id: string | bigint): string {
  const number = id.toString()
  if (!StrKey.isValidEd25519PublicKey(account)) throw new Error('Not a Stellar account address.')
  if (!isSpendingId(number)) throw new Error('Not a number from 0 to 2^64 - 1.')
  return new MuxedAccount(new Account(account, '0'), number).accountId()
}

/** What is in `address`, or null when it is not a whole and right M address. Never throws. */
export function decodeSpendingAddress(address: string): SpendingAddress | null {
  if (typeof address !== 'string' || address.length !== LENGTH || !StrKey.isValidMed25519PublicKey(address)) return null
  try {
    const muxed = MuxedAccount.fromAddress(address, '0')
    const read = { address, account: muxed.baseAccount().accountId(), id: muxed.id() }
    // Made again from the two things in it, it must be the same text: one account and number have one address.
    return encodeSpendingAddress(read.account, read.id) === address ? read : null
  } catch {
    return null
  }
}

/** Whether `text` is a whole and right M address. */
export const isSpendingAddress = (text: string): boolean => decodeSpendingAddress(text) !== null

/** Whether `text` is meant as an M address: as long as one, right or not. One that is still being typed is not. */
export const looksLikeSpendingAddress = (text: string): boolean => text.length >= LENGTH && /^M[A-Z2-7]*$/.test(text)
