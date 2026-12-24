/**
 * Whether deposit addresses (/receive/addresses and /pay) work on mainnet. They
 * do not: they are for the test network for now, and the owner decides when that
 * changes. Paying one from Send needs more than this line: lib/muxedPayment.ts
 * signs for the test network alone.
 *
 * Alone in this file, with no imports, so a page the server renders can say it
 * too; lib/depositAddresses.ts is what asks it.
 */
export const DEPOSITS_ON_MAINNET: boolean = false
