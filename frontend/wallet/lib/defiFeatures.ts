/**
 * The DeFi screens, in the order the menu and the DeFi page list them.
 *
 * Kept as plain data so the menu, the DeFi page, the home-screen panel and the
 * tests all read one list. `status` must say what is true today: a feature is
 * `building` until it works on testnet from this wallet, and the screens say
 * so in words rather than pretending. Once it works, `works` says what works
 * today and names the screen that does it, and its tile opens that screen.
 */

import { PERPS_MARKETS, leverageWords, listed, oracleCountWords, toleranceWords } from './perpsMarkets'
import { isV2TestOffered } from './v2/config'

export type DefiStatus = 'building' | 'testnet' | 'live'

export type DefiFeature = {
  slug: string
  name: string
  /** One line for the menu card and the home-screen panel. */
  summary: string
  /** Its page's opening words, in two lines, with `*` where `thing` stands among them (components/defi/Shout.tsx). */
  headline: readonly [string, string]
  /** What the words are about: Veil's silver card, or a coin. */
  thing: 'card' | 'XLM' | 'USDC'
  /** What it does, in three points. For a screen still being built, what it will do. */
  points: readonly { title: string; text: string }[]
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

/**
 * "XLM", or "XLM, BTC and ETH" once those markets are there. What Perps says
 * of every market is made from the list, so it stays true as markets are added.
 */
const MARKETS = listed(PERPS_MARKETS.map(({ code }) => code))

export const DEFI_FEATURES: DefiFeature[] = [
  {
    slug: 'perps',
    name: 'Perps',
    summary: 'Go long or short on a price, with leverage.',
    headline: ['Go long or short', PERPS_MARKETS.length === 1 ? `on ${MARKETS} *` : `on ${MARKETS}`],
    thing: 'XLM',
    points: [
      {
        title: `Long or short, 1x to ${leverageWords(PERPS_MARKETS)}`,
        text:
          'A long gains when the price rises, a short when it falls. Leverage multiplies the gain and the loss, and ' +
          'sets how far the price can move against you.',
      },
      {
        title: `One price from ${oracleCountWords(PERPS_MARKETS)} oracles`,
        text:
          'Opening, closing and liquidation all use the price in the middle. When fewer than two are fresh, or no two ' +
          `agree within ${toleranceWords(PERPS_MARKETS)}, nothing trades.`,
      },
      {
        title: 'Your passkey approves each trade',
        text:
          'No seed phrase and no exchange account. Margin comes from your spending account, and closing pays it back ' +
          'there, with the gain or less the loss.',
      },
    ],
    plan:
      'Open a long or short position against USDC collateral and close it whenever you like. ' +
      'Prices come from on-chain oracles, and a trade is refused when they are out of date or disagree.',
    status: 'testnet',
    works: {
      now:
        `On testnet, you can trade ${MARKETS} in dollars with test USDC from your spending account. ` +
        'Each trade settles on Stellar. Mainnet is not built.',
      label: 'Trade perps',
      href: '/perps',
    },
  },
  {
    slug: 'stocks',
    name: 'Stocks',
    summary: 'Tokenized shares, next to your other assets.',
    headline: ['Stocks, next to', 'your dollars *'],
    thing: 'USDC',
    points: [
      { title: 'Buy and hold', text: 'Stocks issued as tokens on Stellar, bought with the USDC you already hold.' },
      { title: 'One list', text: 'Their prices beside your dollars and your XLM, on the same screen.' },
      { title: 'Sell when you like', text: 'Back to USDC at any time, approved with your passkey.' },
    ],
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
    headline: ['Earn on dollars *', 'you are not spending'],
    thing: 'USDC',
    points: [
      { title: 'Compare', text: 'What the Stellar lending and vault protocols pay on each asset, side by side.' },
      { title: 'Move once', text: 'Send a balance to the best of them in a single approval.' },
      { title: 'Take it back', text: 'Withdraw to your wallet the same way. Nothing moves without your passkey.' },
    ],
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
    headline: ['Bring in USDC *', 'from other chains'],
    thing: 'USDC',
    points: [
      { title: 'You send it', text: 'Pick the chain your USDC is on and approve the transfer in your EVM wallet.' },
      { title: 'Circle moves it', text: 'Circle takes it off that chain and issues the same amount on Stellar.' },
      { title: 'Veil delivers it', text: 'It lands in this wallet, and Veil pays the Stellar fee.' },
    ],
    plan:
      'Bring USDC in from Ethereum, Base and other chains with Circle’s transfer protocol, ' +
      'without going through an exchange.',
    status: 'testnet',
    works: {
      now:
        'On testnet, Base Sepolia is tested from end to end. Eight more test chains are offered and still to be ' +
        'tested. Mainnet is not built yet.',
      label: 'Bring in USDC',
      href: '/receive/other-chain',
    },
  },
  {
    slug: 'agent-limits',
    name: 'Agent limits',
    summary: 'Your agent pays only the shops you approve.',
    headline: ['An agent that pays', 'only who you say *'],
    thing: 'card',
    points: [
      { title: 'A key of its own', text: 'The agent signs with its own key, under a daily limit. It never holds yours.' },
      { title: 'A list of shops', text: 'It can pay the shops on your list. The wallet itself refuses everyone else.' },
      { title: 'Yours to take back', text: 'Only your passkey changes the list or takes the key away.' },
    ],
    plan:
      'Give an agent, such as Veil’s assistant, a key of its own with a daily limit and a list of the shops it may pay. ' +
      'Only your passkey changes the list or takes the key away, and the wallet refuses everything else.',
    status: 'testnet',
    works: {
      now:
        'On testnet, with a test wallet made for the visit, you set the limit and the shops and watch the agent buy ' +
        'from the shops’ paid APIs over x402, while the wallet refuses what it may not do. Or ask Veil’s assistant in ' +
        'words, and it decides what to buy with that key. Mainnet is not built.',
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
  building: 'Not built yet',
  testnet: 'Testnet',
  live: 'Live',
}
