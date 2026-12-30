/**
 * Which paths are DeFi screens, as plain data: read before first paint
 * (lib/walletMode.ts) and by the network switch, which every page has.
 * lib/__tests__/walletMode.test.ts holds it to lib/defiFeatures.ts.
 */

/**
 * The screens that only DeFi's menu has. Bringing USDC in is under Receive in
 * Basic too, so it is not one of them.
 */
export const DEFI_ONLY_SCREENS = ['/defi', '/perps', '/pools', '/yield', '/agent-limits'] as const
/** The screens on the v2 test wallet: on testnet whatever network the wallet is on. */
export const TESTNET_SCREENS = ['/agent-limits', '/v2-test'] as const

const under = (screens: readonly string[]) => new RegExp(`^(${screens.join('|')})(/|$)`)

export const DEFI_ONLY = under(DEFI_ONLY_SCREENS)
export const isDefiOnly = (pathname: string): boolean => DEFI_ONLY.test(pathname)

const TESTNET_ONLY = under(TESTNET_SCREENS)
export const isTestnetScreen = (pathname: string): boolean => TESTNET_ONLY.test(pathname)
