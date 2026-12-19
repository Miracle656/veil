/**
 * A piece of a DeFi screen on its block of colour (app/defi): the chains USDC
 * can come from, what a wallet does with an agent's payments, and the places
 * Yield compares. The chains and the places are the real lists; the places
 * carry no rate, which only the screen reads live. The payments are a drawn
 * example, so they carry the test shops' names and price and no balance.
 */
import { ChainMark } from '@/components/defi/ChainMark'
import { SOURCE_CHAINS } from '@/lib/cctpChains'
import { SHOP_PRICE_XLM } from '@/lib/x402Shop'
import { BLEND_LENDING_POOLS_TESTNET, DEFINDEX_USDC_VAULT_TESTNET } from '@/lib/yield/testnet'

/** `whole` shows every chain; otherwise the list runs off the foot of its block. */
function Chains({ whole }: { whole: boolean }) {
  return (
    <ul className={`veil-piece on-ink veil-chainlist${whole ? ' is-whole' : ''}`} aria-label="Chains it can come from">
      {SOURCE_CHAINS.map((chain) => (
        <li key={chain.domain}>
          <ChainMark domain={chain.domain} size={28} />
          <span>{chain.name}</span>
          <span>{chain.fast ? 'Fast' : 'No fee'}</span>
        </li>
      ))}
    </ul>
  )
}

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

/** The places the yield screen compares, as lib/yield/testnet.ts lists them, and Spectra, on mainnet only. */
const PLACES = [
  ...BLEND_LENDING_POOLS_TESTNET.map((pool) => ({ name: pool.name, kind: 'Blend lending pool', on: 'Testnet' })),
  { name: DEFINDEX_USDC_VAULT_TESTNET.name, kind: 'DeFindex vault', on: 'Testnet' },
  { name: 'Spectra', kind: 'Not on testnet', on: 'Mainnet only' },
]

function Places() {
  return (
    <ul className="veil-piece on-ink veil-placelist" aria-label="The places it compares">
      {PLACES.map(({ name, kind, on }) => (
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
  if (slug === 'cross-chain') return <Chains whole={whole} />
  if (slug === 'agent-limits') return <Payments />
  if (slug === 'yield') return <Places />
  return null
}
