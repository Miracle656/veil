/**
 * A piece of a DeFi screen on its block of colour (app/defi): the chains USDC
 * can come from, what a pool does with two tokens, what a wallet does with an
 * agent's payments, and the places
 * Yield compares, or on mainnet the one it lends to. The chains and the places are the real lists, on mainnet the
 * chains Veil's server has open and then the others, greyed; the places carry
 * no rate, which only the screen reads live. The payments are a drawn example,
 * so they carry the test shops' names and price and no balance.
 */
import { OnNetwork } from '@/components/defi/OnNetwork'
import { ChainList, OpenChains } from '@/components/defi/OpenChains'
import { SOURCE_CHAINS } from '@/lib/cctpChains'
import { SHOP_PRICE_XLM } from '@/lib/x402Shop'
import { BLEND_FIXED_V21 } from '@/lib/yield/mainnet'
import { MAINNET_OPEN_TO_ALL } from '@/lib/yield/openToAll'
import { BLEND_LENDING_POOLS_TESTNET, DEFINDEX_USDC_VAULT_TESTNET } from '@/lib/yield/testnet'

const ASKED = [
  { shop: 'Cafe', listed: true },
  { shop: 'Bookshop', listed: true },
  { shop: 'Market', listed: false },
] as const

function Payments() {
  return (
    <ul className="veil-piece on-ink veil-asked" aria-label="An example of what the wallet does">
      {ASKED.map(({ shop, listed }) => (
        <li key={shop} data-refused={!listed || undefined}>
          <span>
            <strong>{shop}</strong>
            <span>{listed ? 'On your list' : 'Not on your list'}</span>
          </span>
          <span>{listed ? `Paid ${SHOP_PRICE_XLM} XLM` : 'Refused'}</span>
        </li>
      ))}
    </ul>
  )
}

/** Both ends of a pool, and what happens between them, in words: how much depends on the pool and the day. */
const POOL_STEPS = [
  { what: 'You put in', detail: 'Some of each', end: 'XLM and USDC' },
  { what: 'Somebody swaps', detail: 'Their fee stays in the pool', end: '0.30%' },
  { what: 'You take out', detail: 'Your share of both, fees included', end: 'XLM and USDC' },
] as const

function PoolSteps() {
  return (
    <ul className="veil-piece on-ink veil-asked" aria-label="An example of what a pool does">
      {POOL_STEPS.map(({ what, detail, end }) => (
        <li key={what}>
          <span>
            <strong>{what}</strong>
            <span>{detail}</span>
          </span>
          <span>{end}</span>
        </li>
      ))}
    </ul>
  )
}

/** The places the yield screen puts money into on testnet, as lib/yield/testnet.ts lists them, and Spectra, on mainnet only. */
const PLACES = [
  ...BLEND_LENDING_POOLS_TESTNET.filter((pool) => !pool.takeOutOnly).map((pool) => ({ name: pool.name, kind: 'Blend lending pool', on: 'Testnet' })),
  { name: DEFINDEX_USDC_VAULT_TESTNET.name, kind: 'DeFindex vault', on: 'Testnet' },
  { name: 'Spectra', kind: 'Not on testnet', on: 'Mainnet only' },
]

/** The one place it puts money on mainnet, lib/yield/mainnet.ts. Shown on mainnet only, so it need not name it. */
const MAINNET_PLACES = [{ name: BLEND_FIXED_V21.name, kind: 'Blend lending pool', on: MAINNET_OPEN_TO_ALL ? 'Open' : 'Closed for now' }]

function Places({ places, label }: { places: readonly { name: string; kind: string; on: string }[]; label: string }) {
  return (
    <ul className="veil-piece on-ink veil-placelist" aria-label={label}>
      {places.map(({ name, kind, on }) => (
        <li key={name} data-greyed={on === 'Mainnet only' || undefined}>
          <span>
            <strong>{name}</strong>
            <span>{kind}</span>
          </span>
          <span>{on}</span>
        </li>
      ))}
    </ul>
  )
}

export function FeaturePiece({ slug, whole = false }: { slug: string; whole?: boolean }) {
  if (slug === 'cross-chain') {
    return <OnNetwork testnet={<ChainList chains={SOURCE_CHAINS} whole={whole} />} mainnet={<OpenChains whole={whole} />} />
  }
  if (slug === 'agent-limits') return <Payments />
  if (slug === 'pools') return <PoolSteps />
  if (slug === 'yield') {
    return (
      <OnNetwork
        testnet={<Places places={PLACES} label="The places it compares" />}
        mainnet={<Places places={MAINNET_PLACES} label="Where it goes" />}
      />
    )
  }
  return null
}
