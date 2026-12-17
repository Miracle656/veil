/**
 * The DeFi screens, in the order the menu and the DeFi page list them.
 *
 * Kept as plain data so the menu, the DeFi page, the home-screen panel and the
 * tests all read one list. `status` must say what is true today: a feature is
 * `building` until it works on testnet from this wallet, and the screens say
 * so in words rather than pretending. Once it works, `works` says what works
 * today and names the screen that does it, and its tile opens that screen.
 */

export type DefiStatus = 'building' | 'testnet' | 'live'

export type DefiFeature = {
  slug: string
  name: string
  /** One line for the menu card and the home-screen panel. */
  summary: string
  /** What the screen will let you do, in a few plain sentences. */
  plan: string
  status: DefiStatus
  /** Only once it works (`testnet` or `live`): what works today, and the screen that does it. */
  works?: { now: string; label: string; href: string }
  /** Something in the wallet today that does part of the job, if anything. */
  meanwhile?: { label: string; href: string }
}

export const DEFI_FEATURES: DefiFeature[] = [
  {
    slug: 'perps',
    name: 'Perps',
    summary: 'Go long or short on a price, with leverage.',
    plan:
      'Open a long or short position against USDC collateral and close it whenever you like. ' +
      'Prices come from on-chain oracles, and a trade is refused when they are out of date or disagree.',
    status: 'building',
  },
  {
    slug: 'stocks',
    name: 'Stocks',
    summary: 'Tokenized shares, next to your other assets.',
    plan:
      'Buy and hold stocks issued as tokens on Stellar, see their prices beside your other assets, ' +
      'and sell back to USDC at any time.',
    status: 'building',
    meanwhile: { label: 'Invest', href: '/invest' },
  },
  {
    slug: 'yield',
    name: 'Yield',
    summary: 'Idle balances, earning where the rate is best.',
    plan:
      'Compare what the Stellar lending and vault protocols pay on each asset, and move a balance ' +
      'to the best one in a single approval.',
    status: 'building',
    meanwhile: { label: 'Earn', href: '/earn' },
  },
  {
    slug: 'cross-chain',
    name: 'Cross-chain',
    summary: 'USDC from other chains, straight into this wallet.',
    plan:
      'Bring USDC in from Ethereum, Base and other chains with Circle’s transfer protocol, ' +
      'without going through an exchange.',
    status: 'testnet',
    works: {
      now:
        'On testnet, USDC comes in from Base Sepolia: your EVM wallet sends it, Circle moves it across, ' +
        'and Veil pays the Stellar fee. Other chains, and mainnet, are not built yet.',
      label: 'Bring USDC from Base Sepolia',
      href: '/receive/other-chain',
    },
  },
]

export function defiFeature(slug: string): DefiFeature | undefined {
  return DEFI_FEATURES.find((f) => f.slug === slug)
}

export const DEFI_STATUS_LABEL: Record<DefiStatus, string> = {
  building: 'Being built',
  testnet: 'Testnet',
  live: 'Live',
}
