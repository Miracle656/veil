/**
 * The DeFi screens, in the order the menu and the DeFi page list them.
 *
 * Kept as plain data so the menu, the DeFi page, the home-screen panel and the
 * tests all read one list. `status` must say what is true today: a feature is
 * `building` until it works on testnet from this wallet, and the screens say
 * so in words rather than pretending. Once it works, `works` says what works
 * today and names the screen that does it, and its tile opens that screen.
 */

import { isV2TestOffered } from './v2/config'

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
  works?: {
    now: string
    label: string
    href: string
    /** The screen runs on the v2 test wallet, so a build offers it only where it offers /v2-test. */
    v2Test?: boolean
  }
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
    status: 'testnet',
    works: {
      now:
        'On testnet: go long or short on XLM, Bitcoin or ether in dollars, from 1x to 10x, with test USDC from your ' +
        'spending account. Each trade settles on Stellar, priced by Veil’s price guard, the middle of three oracles, ' +
        'and is refused when they disagree. Mainnet is not built.',
      label: 'Trade perps',
      href: '/perps',
    },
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
        'On testnet, you pick the chain your USDC is on: your EVM wallet sends it, Circle moves it across, ' +
        'and Veil pays the Stellar fee. Base Sepolia is tested from end to end; eight more test chains are offered ' +
        'and still to be tested. Mainnet is not built yet.',
      label: 'Bring in USDC',
      href: '/receive/other-chain',
    },
  },
  {
    slug: 'agent-limits',
    name: 'Agent limits',
    summary: 'Your agent pays only the shops you approve.',
    plan:
      'Give an agent, such as Veil’s assistant, a key of its own with a daily limit and a list of the shops it may pay. ' +
      'Only your passkey changes the list or takes the key away, and the wallet refuses everything else.',
    status: 'testnet',
    works: {
      now:
        'On testnet, with a test wallet made for the visit: you set the limit and the shops, change the list, and watch ' +
        'the agent buy from the shops’ paid APIs over x402, settled by Veil’s own facilitator, while the wallet refuses ' +
        'what the agent may not do. Ask Veil’s assistant in words and it decides what to buy, paying with that key. ' +
        'Mainnet is not built.',
      label: 'Set an agent’s limits',
      href: '/agent-limits',
      v2Test: true,
    },
  },
]

/** The screen a feature's tile opens, or null when it has none in this build. */
export function workingScreen(feature: DefiFeature, v2TestOffered: boolean = isV2TestOffered()): string | null {
  if (!feature.works) return null
  if (feature.works.v2Test && !v2TestOffered) return null
  return feature.works.href
}

/** The feature whose working screen this path is, if it is one: /perps is Perps. */
export function featureOfScreen(pathname: string): DefiFeature | undefined {
  return DEFI_FEATURES.find(({ works }) => works && (pathname === works.href || pathname.startsWith(`${works.href}/`)))
}

export function defiFeature(slug: string): DefiFeature | undefined {
  return DEFI_FEATURES.find((f) => f.slug === slug)
}

export const DEFI_STATUS_LABEL: Record<DefiStatus, string> = {
  building: 'Being built',
  testnet: 'Testnet',
  live: 'Live',
}
