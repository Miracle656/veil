// Module-level flag so the inactivity lock doesn't fire mid-transaction.
// Not stored in sessionStorage (which gets cleared on lock) — lives in memory.
let _active = false
let _begun = 0
export const beginTx  = () => { _active = true; _begun += 1 }
export const endTx    = () => { _active = false }
export const txActive = () => _active
/** How many were begun since the page was loaded: lib/unlockReturn.ts asks whether one was since. */
export const txBegun  = () => _begun
