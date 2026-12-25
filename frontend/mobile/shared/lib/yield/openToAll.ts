// Copied from frontend/wallet/lib/yield/openToAll.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Whether Yield on mainnet is open to everyone. It is not: it is closed to the
 * public for now. The owner tested it with real money on 22 December 2026, 1
 * USDC in and out again. A browser that opened /yield?try=mainnet can put money
 * in.
 *
 * This one line opens and closes it, on Yield and on Earn. While it is false
 * nothing can be put in or moved on mainnet, in any page loaded after that is
 * published. It does not reach everybody at once: a page that is already open
 * keeps the line it was loaded with until it is loaded again, and a browser that
 * visited /yield?try=mainnet stays open whatever the line says. Taking money out
 * never asks it, so that is never closed.
 *
 * Alone in this file, with no imports, so a page the server renders can say it
 * too; lib/yield/open.ts is what asks it.
 */
export const MAINNET_OPEN_TO_ALL: boolean = false
