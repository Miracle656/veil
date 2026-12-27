/**
 * The DeFi tour in words: what each stop points at, what it is called and what
 * it says. For somebody who has never used DeFi: what you do there first, then
 * what it is, and what can go wrong where it matters. True on the network the
 * wallet is on. No advice, no rates.
 *
 * A stop points at the element that carries its name in `data-tour`, never at a
 * class or a text. Of the names in `at`, the first that is on the page and fits
 * is lit, and a stop with none of them there is left out (components/tour). Each
 * name must be in the code of its page: lib/__tests__/defiTour.test.ts looks.
 */
import type { TourPlace } from './defiTourState'
import type { VeilNetworkName } from './network'
import { PERPS_MARKETS, listed } from './perpsMarkets'

export type TourGround = 'gold' | 'sand' | 'teal' | 'lilac' | 'paper'

export interface TourStop {
  /** The `data-tour` names it can point at, the best first. */
  at: readonly string[]
  /** It stays put while the page scrolls, so nothing has to be scrolled to it. */
  still?: boolean
  /** A row with room of its own above and below: the opening is no taller than the row, so it leaves out the lines between rows. */
  snug?: boolean
  /** The card's colour: the one the thing is told in elsewhere. Never the colour of what is lit: Home's DeFi block is gold. */
  ground: TourGround
  title: string
  text: string
}

export interface TourChoice {
  label: string
  href: string
  /** It works only on testnet, and the wallet is on mainnet: it is opened as "Try it with test money" does (components/defi/TryTestnet.tsx). */
  switches?: boolean
}

/** The main tour's last card: where to begin. All of them look the same, so none reads as advice. */
export interface TourEnd extends TourStop {
  /** With a name each when some are for real money and some for test money. */
  groups: readonly { name?: string; choices: readonly TourChoice[] }[]
}

export interface TourFacts {
  network: VeilNetworkName
  /** Whether money can be put into Yield (lib/yield/open.ts). */
  yieldOpen: boolean
  /** Whether this build has the Agent limits screen (workingScreen in lib/defiFeatures.ts). */
  agentLimits: boolean
}

// Held to MAINNET_MIN_DEPOSIT and MAINNET_MAX_DEPOSIT (lib/cctp.ts), depositLimits (lib/yield/open.ts) and
// TEST_USDC_FOR_PERPS (lib/perps.ts) by a test, so that the tour does not load what sends money.
const BRING_IN = '1 to 100'
const LEND = '1 to 100'
const TEST_USDC = '10'
// To xlmForPutIn (lib/pools/checks.ts): a line for the pool's shares, and one for each token the account cannot hold yet.
const LOCKED = '1 to 2'

/** Said where a tour first names it. */
const SPENDING = 'your spending account, the part of your wallet that pays'

/** "XLM, Bitcoin and Ether". */
const TRADED = listed(PERPS_MARKETS.map(({ code, name }) => (code === 'XLM' ? code : name)))

/** At the button a page on mainnet has when it works only on testnet (components/defi/TryTestnet.tsx). */
const tryIt = (title: string, ground: TourGround): TourStop => ({
  at: ['try-testnet'],
  ground,
  title,
  text:
    '“Try it with test money” switches Veil to testnet, a practice copy of Stellar. You open or make a test wallet there with ' +
    'your passkey, and come back to this page. Your real money stays on mainnet.',
})

/** At "Testnet" in the header (components/TestnetMark.tsx), which is a button only where mainnet can be reached. */
const wayBack: TourStop = {
  at: ['testnet-mark'],
  still: true,
  ground: 'paper',
  title: 'The way back',
  text:
    'While Veil is on testnet, the word Testnet is up here, and all the money you see is test money. Tap it to go back to ' +
    'mainnet, where money is real. Your test wallet stays as it is for next time.',
}

function home({ network, yieldOpen, agentLimits }: TourFacts): TourStop[] {
  const real = network === 'mainnet'
  return [
    {
      at: ['mode-switch'],
      still: true,
      ground: 'gold',
      title: 'One wallet, two views',
      text:
        'DeFi is short for decentralized finance: you trade, lend and move money yourself, without a bank in between. It is ' +
        'the same wallet and the same money. Tap Basic to go back whenever you like.',
    },
    ...(real ? [] : [wayBack]),
    {
      at: ['defi-cross-chain'],
      snug: true,
      ground: 'sand',
      title: 'Bring dollars in',
      text: real
        ? 'Have USDC, a digital dollar, on another network? Bring it here from the networks its page shows as open, ' +
          `${BRING_IN} USDC at a time. It is not always open, and a sent transfer cannot be undone.`
        : 'Bring in USDC, a digital dollar, from another network. You send it from your own wallet there, such as MetaMask. Here ' +
          'on testnet it is test USDC, with no value.',
    },
    {
      at: ['defi-pools'],
      snug: true,
      ground: 'teal',
      title: 'Fill a pool',
      text:
        'Put in two kinds of money, such as USDC and XLM, Stellar’s own coin, for others to swap between. Each swap pays a ' +
        `small fee, and you earn a share. You can get back less than you put in.${real ? '' : ' Here it is all test money.'}`,
    },
    {
      at: ['defi-yield'],
      snug: true,
      ground: 'teal',
      title: 'Lend your dollars',
      text: !real
        ? 'Lend test dollars, and the people who borrow them pay you interest. The programs are other teams’. With real money, a ' +
          'fault in them can lose it. On testnet, nothing here has any value.'
        : yieldOpen
          ? `Lend USDC here, ${LEND} at a time, and the people who borrow it pay you interest. The programs are another team’s, ` +
            'and the money can be lost. You may have to wait to take it out.'
          : 'Closed for now with real money, but you can try it with test money. You lend USDC, and borrowers pay you interest. The ' +
            'programs are another team’s, and the money can be lost. What you have in can still come out.',
    },
    {
      at: ['defi-perps'],
      ground: 'paper',
      title: 'Up or down',
      text: real
        ? 'Testnet only: its page has a button to try it with test money. You say whether a price will go up or down. Leverage is ' +
          'trading with more than you put in: it multiplies gains and losses, and you can lose all you put in.'
        : 'Say whether a price will go up or down, and put test USDC behind it. Leverage is trading with more than you put in: it ' +
          'multiplies gains and losses, and you can lose all you put in. Here it has no value.',
    },
    ...(agentLimits
      ? [
          {
            at: ['defi-agent-limits'],
            snug: true,
            ground: 'lilac' as const,
            title: 'Limit an agent',
            text:
              (real ? 'Testnet only: its page makes a test wallet, so your own money is not touched. ' : '') +
              'An agent is a program that pays for you. Give it a daily limit and a list of shops, and the wallet refuses ' +
              `everything else.${real ? '' : ' You try it in a test wallet, with test money.'}`,
          },
        ]
      : []),
  ]
}

function crossChain({ network }: TourFacts): TourStop[] {
  const real = network === 'mainnet'
  return [
    {
      at: ['bridge-amount'],
      ground: 'sand',
      title: 'Type an amount',
      text:
        (real ? `Type how much USDC to bring in, ${BRING_IN} at a time.` : 'Type how much test USDC to bring in.') +
        ' You send it from your own wallet on the other network, such as MetaMask, not from an exchange account. Open Veil in ' +
        'the browser that has that wallet, with your passkey.',
    },
    {
      at: ['bridge-receive'],
      ground: 'sand',
      title: 'Where it lands',
      text:
        'Most often in your spending account, the part of your wallet that Send, Swap and the pools use. If this says your ' +
        'wallet address, it is yours there too, and this line says how to use it.',
    },
    {
      at: ['bridge-speed', 'bridge-fees'],
      ground: 'sand',
      title: 'What it costs',
      text:
        'Fast, where it is offered, costs a small fee, kept by Circle, which moves the USDC. Standard has no such fee, and takes ' +
        'longer. You also need a little of the other network’s own coin, such as ETH on Base, or you cannot send.',
    },
    {
      at: ['bridge-find', 'bridge-look'],
      ground: 'sand',
      title: 'Not here yet?',
      text:
        'A sent transfer cannot be undone. If you sent one from another phone or app and it has not arrived, look for it here. ' +
        'You need the wallet that sent it, or its transaction.',
    },
    // In the form's place while nothing can be brought in. The four above are then not there.
    {
      at: ['bridge-closed'],
      ground: 'sand',
      title: 'Closed for now',
      text:
        'When it opens, you type an amount here and send it from your own wallet on another network, such as MetaMask, not from ' +
        'an exchange account. You need a little of that network’s own coin for its fee.',
    },
    {
      at: ['bridge-elsewhere'],
      ground: 'sand',
      title: 'Not at this address',
      text:
        'Real USDC comes in only at Veil’s main address, named here. There, you type an amount and send it from your own wallet ' +
        'on another network, such as MetaMask. You need a little of that network’s own coin for its fee.',
    },
  ]
}

const pools = (): TourStop[] => [
  {
    at: ['pools-list', 'pools-row'],
    ground: 'teal',
    title: 'Pick a pool',
    text:
      'Tap a pool to choose it. Each one holds two tokens, two kinds of digital money. Veil shows only tokens it has checked are ' +
      'the real ones, not copies. That says nothing about their price.',
  },
  {
    at: ['pools-account', 'pools-row'],
    ground: 'teal',
    title: 'What you need',
    text:
      `Both tokens, in ${SPENDING}. Swap turns one into the other. You also need XLM, Stellar’s own coin, for fees. Each new ` +
      `pool locks ${LOCKED} XLM: still yours, but you cannot spend it.`,
  },
  {
    at: ['pools-know'],
    ground: 'teal',
    title: 'Earn or lose',
    text:
      'You earn a share of the fee on each swap. When nobody swaps, you earn nothing. If the two prices move apart, you can get ' +
      'back less than you put in, and that loss can be larger than the fees.',
  },
  {
    at: ['pools-action', 'pools-none'],
    ground: 'teal',
    title: 'Getting it back',
    text:
      'Once you choose a pool, Put in and Take out are here. Take out gives your share of both tokens back to your spending ' +
      'account. How much of each changes with the price. Take out everything, and the pool’s 1 XLM comes back too.',
  },
]

function lend({ network, yieldOpen }: TourFacts): TourStop[] {
  if (network !== 'mainnet') {
    return [
      {
        at: ['yield-place'],
        ground: 'teal',
        title: 'Where it goes',
        text:
          'These are the places you can lend to, each run by another team. The figure is what lending there pays now, an ' +
          'estimate that changes all the time. Tap How Veil knows to see what Veil checked.',
      },
      {
        at: ['yield-amount'],
        ground: 'teal',
        title: 'Put some in',
        text:
          `Choose a place, then type an amount. It leaves ${SPENDING}. These places take a test USDC of their own. If you have ` +
          'none, a button here swaps test XLM, Stellar’s own coin, for some.',
      },
      {
        at: ['yield-action'],
        ground: 'teal',
        title: 'Take it back',
        text:
          'Withdraw brings all of it back to your spending account. Move takes it from one place to another. If too much of a ' +
          'place is lent out just then, you have to wait until borrowers pay back.',
      },
      wayBack,
    ]
  }
  const goes: TourStop = {
    at: ['yield-place'],
    ground: 'teal',
    title: 'Where it goes',
    text:
      'USDC you lend goes into this pool. Borrowers pay interest, and lenders earn part of it, at a rate that changes all the ' +
      'time. Blend, another team, wrote its programs. Money in it can be lost.',
  }
  if (!yieldOpen) {
    return [
      goes,
      {
        at: ['yield-closed'],
        ground: 'teal',
        title: 'Closed for now',
        text: `Nothing can be put in, but what you have in can come out. It goes back to ${SPENDING}, once your passkey approves it.`,
      },
      tryIt('Try it out', 'paper'),
    ]
  }
  return [
    {
      at: ['yield-amount'],
      ground: 'teal',
      title: 'Put some in',
      text:
        `Type ${LEND} USDC. It leaves ${SPENDING}, and goes into a pool that lends it out for interest. The network fee is paid ` +
        'in XLM, Stellar’s own coin. Your passkey approves it.',
    },
    {
      at: ['yield-know'],
      ground: 'teal',
      title: 'It can be lost',
      text:
        'Your USDC is lent out through programs that Blend, another team, wrote. Veil does not hold it or insure it, and it can ' +
        'be lost. The rate you see is an estimate and changes all the time.',
    },
    {
      at: ['yield-action'],
      ground: 'teal',
      title: 'Take it back',
      text:
        'Tap Withdraw to take it out. It comes back to your spending account with the interest. If nearly all of the pool is ' +
        'lent out just then, you may have to wait until borrowers pay back.',
    },
  ]
}

function perps({ network }: TourFacts): TourStop[] {
  if (network === 'mainnet') {
    return [tryIt('Testnet only', 'paper')]
  }
  return [
    {
      at: ['perps-side'],
      ground: 'gold',
      title: 'Up or down',
      text:
        'Long gains when the price goes up. Short gains when it goes down. If it goes the other way, you lose. To trade ' +
        `something else, tap the name at the top of the page: there is ${TRADED}.`,
    },
    {
      at: ['perps-margin'],
      ground: 'gold',
      title: 'What you put in',
      text:
        `Margin is what you put in. It is test USDC from ${SPENDING}. It and the network fee are the most this trade can ` +
        `lose. If you have none, Get ${TEST_USDC} test USDC swaps test XLM for it.`,
    },
    {
      at: ['perps-leverage'],
      ground: 'gold',
      title: 'Leverage',
      text:
        'Leverage is trading with more than you put in. At 5x, a 1% move in the price changes your money by about 5%, up or down. ' +
        'If the price reaches the liquidation price below, the trade can end, and nothing comes back.',
    },
    {
      at: ['perps-positions'],
      ground: 'gold',
      title: 'Close to finish',
      text:
        'A trade you open shows up here. Tap Close to end it. What is left, after gain or loss and fees, goes back to your ' +
        'spending account. There is a fee to open, one to close, and one for each day you hold it.',
    },
    wayBack,
  ]
}

// Before the agent has its key and after are different parts of the page, so only the stops of one are ever there.
const agent = (): TourStop[] => [
  {
    at: ['agent-setup', 'agent-begin'],
    ground: 'lilac',
    title: 'Start here',
    text:
      'Use your Veil passkey, or make a test one, which is saved on your device until you delete it. Then create the test wallet. ' +
      'It holds only test money, and your own wallet is not touched.',
  },
  {
    at: ['agent-limit'],
    ground: 'lilac',
    title: 'Set a daily limit',
    text: 'This is the most the agent can spend in a day, in test XLM. If it tries to spend more, the wallet refuses the payment.',
  },
  {
    at: ['agent-shops'],
    ground: 'lilac',
    title: 'Pick its shops',
    text:
      'Tick the shops the agent may pay. It cannot pay anybody else, and it cannot change this list. You can add or remove a shop ' +
      'later, with your passkey.',
  },
  {
    at: ['agent-list'],
    ground: 'lilac',
    title: 'Change its shops',
    text:
      'These are the shops the agent may pay. It cannot pay anybody else, and it cannot change this list. You can add or remove ' +
      'one, and your passkey confirms it.',
  },
  {
    at: ['agent-give'],
    ground: 'lilac',
    title: 'Give the key',
    text:
      'Once you have the test wallet, this gives the agent a key of its own, never yours. Your passkey confirms it. From then on ' +
      'it pays inside your limits without asking. You can take the key away again here.',
  },
  {
    at: ['agent-take'],
    ground: 'lilac',
    title: 'Take it back',
    text:
      'The agent has its key, and pays inside your limits without asking you. This takes the key away. Your passkey confirms it, ' +
      'and after that the wallet refuses everything the agent tries.',
  },
]

const STOPS: Record<TourPlace, (facts: TourFacts) => TourStop[]> = {
  home,
  'cross-chain': crossChain,
  pools,
  yield: lend,
  perps,
  'agent-limits': agent,
}

/** Every stop there can be on `place`, in order. Those whose thing is not on the page are left out as it runs. */
export const tourStops = (place: TourPlace, facts: TourFacts): TourStop[] => STOPS[place](facts)

/** The card after the main tour's last stop. A page's tour has none. */
export function tourEnd(place: TourPlace, { network, yieldOpen, agentLimits }: TourFacts): TourEnd | null {
  if (place !== 'home') return null
  const pools = { label: 'See the pools', href: '/pools' }
  // It makes a test wallet of its own on whichever network the wallet is on, so nothing is switched for it.
  const agents = agentLimits ? [{ label: 'Try agent limits', href: '/agent-limits' }] : []
  const card = { at: ['defi-around'], ground: 'sand', title: 'Where to begin' } as const
  if (network === 'mainnet') {
    return {
      ...card,
      text: 'Each page has a short tour the first time. No money moves until you approve it. To see this one again, tap Show me around.',
      groups: [
        {
          name: 'With real money',
          choices: [
            { label: 'Bring in USDC', href: '/receive/other-chain' },
            pools,
            ...(yieldOpen ? [{ label: 'Lend USDC', href: '/yield' }] : []),
          ],
        },
        {
          name: 'With test money',
          choices: [
            { label: 'Trade with test dollars', href: '/perps', switches: true },
            ...(yieldOpen ? [] : [{ label: 'Lend test dollars', href: '/yield', switches: true }]),
            ...agents,
          ],
        },
      ],
    }
  }
  return {
    ...card,
    text:
      'Pick a page. The first time you open one, a short tour explains it. None of your money moves until you approve it. To see ' +
      'this tour again, tap Show me around.',
    // Cross-chain is left out: a test deposit is delivered only where the server has a test account for it.
    groups: [{ choices: [pools, { label: 'Lend test dollars', href: '/yield' }, { label: 'Trade with test dollars', href: '/perps' }, ...agents] }],
  }
}
