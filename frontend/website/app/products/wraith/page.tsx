import ProductPage, { type ProductPageData } from '@/components/home/ProductPage'
import { DOCS_URL } from '@/lib/site'

const WRAITH_REPO = 'https://github.com/gloam-labs/wraith'

// The shape `/summary/:address` returns (wraith `src/api.ts`). The contract id
// is mainnet USDC; the totals are made up, and the address is left as the
// route's own placeholder so no real account is printed on a public page.
const EXAMPLE = `GET /summary/:address

{
  "address": ":address",
  "window": { "fromDate": null, "toDate": null },
  "tokens": [
    {
      "contractId": "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      "displayTotalReceived": "465.00",
      "displayTotalSent": "462.00",
      "displayNetFlow": "3.00",
      "txCount": 99
    }
  ]
}`

const data: ProductPageData = {
  lines: ['The transfer history', 'Horizon cannot see'],
  long: true,
  lead: 'Payments made through Stellar smart contracts do not show up in Horizon’s payment list. Wraith indexes those token events, so an app can show one address everything it sent and everything it received.',
  actions: [
    { label: 'View Wraith on GitHub', href: WRAITH_REPO },
    { label: 'Read the docs', href: DOCS_URL, line: true },
  ],
  facts: ['Open source, MIT licence', 'Mainnet and testnet', 'Incoming and outgoing in one request'],
  panels: [
    {
      ground: 'lilac',
      title: 'One address, one answer',
      body: 'Ask for a summary and get totals per token, with amounts already in readable units.',
      visual: { kind: 'term', text: EXAMPLE },
    },
    {
      ground: 'sand',
      title: 'What Horizon leaves out',
      body: 'Horizon was built before contract tokens. Wraith fills that gap.',
      visual: {
        kind: 'list',
        items: [
          'Contract token transfers are missing from Horizon’s payments list.',
          'A wallet reading only Horizon shows an incomplete history.',
          'Wraith records each transfer, mint, burn and clawback as it happens.',
          'It returns them by address, with the direction marked on every row.',
        ],
      },
    },
  ],
  points: {
    title: 'What you can ask Wraith',
    items: [
      {
        title: 'Transfers for an address',
        body: 'Incoming, outgoing or both in a single request. Each row says which way the money went.',
      },
      { title: 'A date range', body: 'Pass a from date and a to date to get one month, one quarter or one audit period.' },
      { title: 'Totals', body: 'Total sent, total received, net flow and the number of transfers, per token.' },
      { title: 'One kind of event', body: 'Filter to transfers, mints, burns or clawbacks without sorting through the rest yourself.' },
      { title: 'One token', body: 'Narrow any query to a single token contract.' },
      { title: 'Pages', body: 'Long histories come back a page at a time, so a busy address does not time out.' },
    ],
  },
  close: {
    title: 'Index your own transfers',
    body: 'Wraith is open source. Run your own copy, or read the code to see exactly what it records.',
  },
}

export default function Page() {
  return <ProductPage data={data} />
}
