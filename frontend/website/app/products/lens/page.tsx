import ProductPage, { type ProductPageData } from '@/components/home/ProductPage'
import { DOCS_URL } from '@/lib/site'

const LENS_REPO = 'https://github.com/Divinity-Labs/Lens'

// The request and answer from the Lens README, trimmed to three fields.
const EXAMPLE = String.raw`$ curl -X POST localhost:3002/graphql \
    -d '{"query":"{ getPrice(assetA:\"XLM\", assetB:\"USDC\")
          { price bestRoute lastUpdated } }"}'

{
  "data": {
    "getPrice": {
      "price": 0.1245,
      "bestRoute": "amm",
      "lastUpdated": "2026-05-07T18:46:02.114Z"
    }
  }
}`

const data: ProductPageData = {
  lines: ['Live prices for', 'every pair on Stellar'],
  long: true,
  glyph: { line: 1, kind: 'coin' },
  lead: 'Lens reads trades from the Stellar exchange and reserves from the liquidity pools, and turns them into one price, a price history and the best route for a swap. It is open source, with a REST and a GraphQL API.',
  actions: [
    { label: 'View Lens on GitHub', href: LENS_REPO },
    { label: 'Read the docs', href: DOCS_URL, line: true },
  ],
  facts: ['Open source, MIT licence', 'REST and GraphQL', 'Exchange and pool prices together'],
  panels: [
    {
      ground: 'teal',
      title: 'Ask for a pair, get a price',
      body: 'One request returns the price and whether the exchange or a pool is the better place to trade.',
      visual: { kind: 'term', text: EXAMPLE },
    },
    {
      ground: 'lilac',
      title: 'What you can ask it',
      body: 'Every route answers in JSON.',
      visual: {
        kind: 'list',
        items: [
          '/v1/price/:assetA/:assetB gives the price for a pair',
          '/v1/price/:assetA/:assetB/route gives the best swap route for an amount',
          '/v1/price/:assetA/:assetB/history gives price history in buckets',
          '/v1/price/:asset/fiat converts a price to a currency, naira included',
          '/v1/pools gives pool reserves and spot prices',
        ],
      },
    },
  ],
  points: {
    title: 'What Lens works out',
    items: [
      {
        title: 'One price from two markets',
        body: 'Stellar has an order-book exchange and liquidity pools. Lens reads both and merges them into a single feed.',
      },
      { title: 'Volume-weighted averages', body: 'A price weighted by how much actually traded, over windows from one minute to a day.' },
      { title: 'Candles', body: 'Open, high, low, close and volume for any pair it watches, ready for a chart.' },
      {
        title: 'The best route',
        body: 'Give it a pair and an amount. It says whether the exchange, a pool or a split of the two gets you more.',
      },
      { title: 'Prices in local currency', body: 'Convert an asset price into naira and other currencies in the same call.' },
      {
        title: 'Pay per call',
        body: 'Lens can charge a small fee per request over x402, so a caller needs no API key and no subscription.',
      },
    ],
  },
  close: {
    title: 'Run Lens yourself',
    body: 'The code is public. Clone it, point it at Stellar and query your own price feed.',
  },
}

export default function Page() {
  return <ProductPage data={data} />
}
