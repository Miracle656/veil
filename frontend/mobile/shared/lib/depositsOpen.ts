// Copied from frontend/wallet/lib/depositsOpen.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Whether deposit addresses (/receive/addresses, /pay and Send) work on mainnet.
 * They do, for everybody. This is the one line that closes them there: the owner
 * decides when it changes. Test money always works.
 *
 * With no imports, so a page the server renders can say it too.
 * lib/depositAddresses.ts (depositsAreOpen) is what everything asks.
 */
export const DEPOSITS_ON_MAINNET: boolean = true

/**
 * Whether addresses on a wallet's own contract (W…) work on mainnet too. They do
 * not: on mainnet every address is on the spending account (M…), which more wallets
 * can pay and whose money can be used at once. The code for them is kept, and
 * tested, behind this one line.
 */
export const CONTRACT_ADDRESSES_ON_MAINNET: boolean = false
