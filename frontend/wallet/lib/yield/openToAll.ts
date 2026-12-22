/**
 * Whether Yield on mainnet is open to everyone. False until the owner has
 * tested it with real money. Alone in this file, with no imports, so a page the
 * server renders can say it too; lib/yield/open.ts is what asks it.
 */
export const MAINNET_OPEN_TO_ALL: boolean = false
