import { Panels, Shout, SiteShell, type Panel } from '@/components/home/ProductPage'
import { WALLET_URL } from '@/lib/site'

// The Lens README's own example, trimmed.
const LENS = String.raw`$ curl -X POST localhost:3002/graphql \
    -d '{"query":"{ getPrice(assetA:\"XLM\", assetB:\"USDC\")
          { price bestRoute } }"}'

{
  "data": {
    "getPrice": { "price": 0.1245, "bestRoute": "amm" }
  }
}`

// The shape wraith's `/summary/:address` returns; the totals are made up.
const WRAITH = `GET /summary/:address

{
  "tokens": [
    {
      "displayTotalReceived": "465.00",
      "displayTotalSent": "462.00",
      "displayNetFlow": "3.00",
      "txCount": 99
    }
  ]
}`

const PANELS: Panel[] = [
  {
    ground: 'gold',
    title: 'Veil Wallet',
    body: 'A dollar wallet you open with your fingerprint. No seed phrase.',
    link: { label: 'See the wallet', href: '/products/wallet' },
    visual: { kind: 'phone', screen: 'home' },
  },
  {
    ground: 'sand',
    title: 'Veil Agent',
    body: 'An assistant inside the wallet that prepares payments and asks before it spends.',
    link: { label: 'See the assistant', href: '/products/agent' },
    visual: { kind: 'thread' },
  },
  {
    ground: 'teal',
    title: 'Lens',
    body: 'Live prices and swap routes for every pair on Stellar. Open source.',
    link: { label: 'See Lens', href: '/products/lens' },
    visual: { kind: 'term', text: LENS },
  },
  {
    ground: 'lilac',
    title: 'Wraith',
    body: 'The contract-token transfer history that Horizon leaves out. Open source.',
    link: { label: 'See Wraith', href: '/products/wraith' },
    visual: { kind: 'term', text: WRAITH },
  },
]

export default function ProductsPage() {
  return (
    <SiteShell>
      <section className="vh-hero vh-hero--short vh-dark">
        <div className="vh-wrap vh-hero__in vh-enter">
          <Shout lines={['The wallet, and the', 'tools that run it']} long />
          <p className="vh-lead">
            Veil is four pieces. The wallet and its assistant are for everyone. Lens and Wraith are the open-source services underneath, and any
            Stellar app can use them.
          </p>
          <div className="vh-btns">
            <a href={WALLET_URL} className="vh-btn">
              Create a wallet
            </a>
          </div>
        </div>
      </section>
      <Panels panels={PANELS} />
    </SiteShell>
  )
}
