/**
 * The DeFi screens, in the order the menu and the DeFi page list them.
 *
 * Kept as plain data so the menu, the DeFi page, the home-screen panel and the
 * tests all read one list. `status` must say what is true today: a feature is
 * `building` until it works on testnet from this wallet, and the screens say
 * so in words rather than pretending. Once it works, `works` says what works
 * today and names the screen that does it, and its tile opens that screen. A
 * screen that also runs on mainnet says what is true there in `works.mainnet`.
 */

import { MAINNET_SOURCE_CHAINS } from './cctpChains'
import type { VeilNetworkName } from './network'
import { PERPS_MARKETS, leverageWords, listed, oracleCountWords, toleranceWords } from './perpsMarkets'
import { isV2TestOffered } from './v2/config'
import { MAINNET_OPEN_TO_ALL } from './yield/openToAll'

export type DefiStatus = 'building' | 'testnet'

export type DefiFeature = {
  slug: string
  name: string
  /** One line for the menu card and the home-screen panel. */
  summary: string
  /** Its page's opening words, in two lines, with `*` where `thing` stands among them (components/defi/Shout.tsx). */
  headline: readonly [string, string]
  /** What the words are about: Veil's silver card, a coin, or Yield's plant. */
  thing: 'card' | 'XLM' | 'USDC' | 'plant'
  /** What it does, in three points. For a screen still being built, what it will do. */
  points: readonly { title: string; text: string }[]
  /** What the screen will let you do, in a few plain sentences. */
  plan: string
  status: DefiStatus
  /** Only once it works (`testnet`): what works today, and the screen that does it. */
  works?: {
    now: string
    label: string
    href: string
    /** The screen runs on the v2 test wallet, so a build offers it only where it offers /v2-test. */
    v2Test?: boolean
    /**
     * The screen is built for mainnet too: what is true there, said on mainnet
     * in place of `plan`, `now`, the testnet facts and, where given, `points`.
     * `elsewhere` is what its page on testnet says of mainnet, and `label` how
     * the splash marks it there, in a word or two.
     */
    mainnet?: { plan: string; now: string; facts: readonly string[]; elsewhere: string; label: string; points?: DefiFeature['points'] }
  }
  /** Something in the wallet today that does part of the job, if anything. */
  meanwhile?: { label: string; href: string }
}

/**
 * "XLM", or "XLM, BTC and ETH" once those markets are there. What Perps says
 * of every market is made from the list, so it stays true as markets are added.
 */
const MARKETS = listed(PERPS_MARKETS.map(({ code }) => code))

/** The mainnet chains a real transfer has come from (`tried` in lib/cctpChains.ts), in a sentence. Empty until one has. */
const TRIED_FROM = listed(MAINNET_SOURCE_CHAINS.filter(({ tried }) => tried).map(({ name }) => name))
/** Whether real money has come in through Cross-chain on mainnet yet. */
export const CROSS_CHAIN_TRIED = TRIED_FROM ? `Real transfers delivered from ${TRIED_FROM}` : 'Not yet tried with real money'

/** What was tried with real money, on Yield's own page. */
const YIELD_TRIED = 'Veil tried it with real money on 22 December 2026: 1 USDC in, and out again.'
/** What Yield says of mainnet while it is open to everyone there, and while it is not. */
export const YIELD_ON_MAINNET = MAINNET_OPEN_TO_ALL ? 'Open on mainnet' : 'Closed on mainnet for now'
/** The DeFi screens open to everyone on mainnet. */
export const OPEN_ON_MAINNET = listed(['Cross-chain', 'Liquidity pools', ...(MAINNET_OPEN_TO_ALL ? ['Yield'] : [])])

/** What works on testnet and is not built for mainnet, in a sentence. */
export const testnetOnly = () => listed(DEFI_FEATURES.filter(({ works }) => works && !works.mainnet).map(({ name }) => name))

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
    slug: 'cross-chain',
    name: 'Cross-chain',
    summary: 'USDC from other chains, straight into this wallet.',
    headline: ['Bring in USDC *', 'from other chains'],
    thing: 'USDC',
    points: [
      { title: 'You send it', text: 'Pick the chain your USDC is on and approve the transfer in your EVM wallet.' },
      {
        title: 'Circle moves it',
        text: 'Circle takes it off that chain and issues it on Stellar. Fast costs a small fee, Standard is free.',
      },
      { title: 'Veil delivers it', text: 'It lands in this wallet, and Veil pays the Stellar fee.' },
    ],
    plan:
      'Bring USDC in from Ethereum, Base and other chains with Circle’s transfer protocol, ' +
      'without going through an exchange.',
    status: 'testnet',
    works: {
      now:
        'On testnet, Base Sepolia is tested from end to end. Eight more test chains are offered and still to be ' +
        'tested. On mainnet, it is open only while Veil’s server delivers there.',
      label: 'Bring in USDC',
      href: '/receive/other-chain',
      // Mainnet's limits are MAINNET_MIN_DEPOSIT and MAINNET_MAX_DEPOSIT in lib/cctp.ts.
      mainnet: {
        plan:
          'Bring real USDC in from another chain with Circle’s transfer protocol, without going through an exchange.',
        now: 'It is open only while Veil’s server delivers there, and only from the chains shown as open above.',
        facts: ['Real USDC, 1 to 100 at a time', 'Only for Veil wallets', CROSS_CHAIN_TRIED],
        elsewhere: 'On mainnet, open only while Veil delivers there',
        label: 'Real USDC',
      },
    },
  },
  {
    slug: 'pools',
    name: 'Liquidity pools',
    summary: 'Put in two tokens, and earn a share of each swap’s fee.',
    headline: ['Fill a pool,', 'share its fees *'],
    thing: 'XLM',
    points: [
      {
        title: 'Two tokens, side by side',
        text:
          'A pool holds two tokens, such as XLM and USDC, that other people swap between. You put in some of both, from ' +
          'your spending account.',
      },
      {
        title: 'A share of each fee',
        text: 'Each swap pays 0.30%, and you earn your share of it. It stays in the pool and comes out with your money.',
      },
      {
        title: 'You can get back less',
        text:
          'When one price moves against the other, the pool leaves you with more of the one that fell. You can get back ' +
          'less than you put in.',
      },
    ],
    plan:
      'Put test XLM and another test token into one of Stellar’s own pools, for others to swap between, and take them out ' +
      'whenever you like. Your passkey approves each time.',
    status: 'testnet',
    works: {
      now:
        'On testnet, the tokens are test tokens with no value. On mainnet it works with real ones. The pools are part of ' +
        'Stellar itself, and Veil shows the ones between tokens it has checked.',
      label: 'See the pools',
      href: '/pools',
      // Which pools are shown is decided in lib/pools/list.ts.
      mainnet: {
        plan:
          'Put two tokens, such as XLM and USDC, into one of Stellar’s own pools, for others to swap between, and take them ' +
          'out whenever you like. Your passkey approves each time.',
        now:
          'The pools are part of Stellar itself. Veil shows the ones between tokens it has checked. The first time in a pool ' +
          'locks a little XLM, which stays locked after you take the rest out.',
        facts: ['Open on mainnet', 'Real money, and you can get back less', 'Only tokens Veil has checked'],
        elsewhere: 'Open on mainnet',
        label: 'Live',
      },
    },
  },
  {
    slug: 'yield',
    name: 'Yield',
    summary: 'Lend USDC and earn the interest borrowers pay.',
    headline: ['Lend your dollars,', 'earn interest *'],
    thing: 'plant',
    points: [
      {
        title: 'Two places, by rate',
        text:
          'Blend’s v2.1 lending pool on testnet and DeFindex’s USDC vault, highest estimated rate first. Rates are ' +
          'estimates from Blend’s published formula, and leave out BLND rewards.',
      },
      {
        title: 'Labels with their reads',
        text:
          'How much each place has lent out, who can change it, and whether its code matches the published release. ' +
          'Each label opens the read it rests on, for you to run again.',
      },
      {
        title: 'A move is two transactions',
        text:
          'All of it out of one place, then into the other, after one approval with your passkey. If the second does ' +
          'not go through, the money waits in your spending account until you finish the move or leave it there.',
      },
    ],
    plan:
      'See what Blend’s v2.1 lending pool and DeFindex’s USDC vault pay on test USDC, and what each place ' +
      'is. Put money in, move it or take it out with your passkey. Veil states the facts and never tells you where ' +
      'to put your money.',
    status: 'testnet',
    works: {
      now:
        'On testnet, one group: Blend’s test USDC in Blend’s v2.1 lending pool and a DeFindex vault, with test USDC ' +
        'bought with test XLM. A move is two transactions, approved with your passkey once. Money in Blend’s older ' +
        `test pool can be taken out or moved. The screen states facts, never advice. ${YIELD_ON_MAINNET}.`,
      label: 'Open Yield',
      href: '/yield',
      // Mainnet's limits are depositLimits in lib/yield/open.ts.
      mainnet: {
        plan:
          'Lend USDC from your spending account through Blend’s Fixed v2.1 pool, and take it out when you like, as far as ' +
          'the pool has it free. Your passkey approves each time.',
        now: MAINNET_OPEN_TO_ALL
          ? `It lends real USDC through Blend’s Fixed v2.1 pool. ${YIELD_TRIED} No larger amount has been tried.`
          : `It is closed to the public for now, so nothing can be put in. ${YIELD_TRIED} You can still take out what you have lent, with your passkey.`,
        facts: [YIELD_ON_MAINNET, '1 to 100 USDC at a time while it is new', 'Blend’s contracts, not Veil’s'],
        elsewhere: YIELD_ON_MAINNET,
        label: MAINNET_OPEN_TO_ALL ? 'Live' : 'Closed for now',
        points: [
          {
            title: 'Borrowers pay you',
            text:
              'Your USDC goes into one Blend lending pool, and earns part of the interest its borrowers pay. The rate is an ' +
              'estimate, and it changes all the time.',
          },
          {
            title: 'It can be lost',
            text: 'The pool is another team’s contracts. Veil does not hold your USDC or insure it.',
          },
          {
            title: 'Taking it back',
            text:
              'It comes back to your spending account, interest included. When nearly all of the pool is lent out, or large ' +
              'lenders leave, you may have to wait.',
          },
        ],
      },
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
}

/** How a feature is marked on the network the wallet is on. What runs on testnet alone says so on mainnet. */
export const statusLabel = (feature: DefiFeature, network: VeilNetworkName): string =>
  network === 'testnet' || !feature.works ? DEFI_STATUS_LABEL[feature.status] : (feature.works.mainnet?.label ?? 'Testnet only')
