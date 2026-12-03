import ProductPage, { type ProductPageData } from '@/components/home/ProductPage'
import { WALLET_URL } from '@/lib/site'

const data: ProductPageData = {
  lines: ['An assistant that asks', 'before it spends'],
  long: true,
  lead: 'Ask in plain words. The Veil assistant checks prices, reads your history and prepares swaps, transfers and top-ups. Nothing moves until you approve it with your passkey, or inside a spending cap you set yourself.',
  actions: [
    { label: 'Create a wallet', href: WALLET_URL },
    { label: 'Download for Android', href: '/app', line: true, download: true },
  ],
  facts: ['Built into the wallet', 'It never holds your keys', 'Your wallet enforces the cap'],
  panels: [
    {
      ground: 'sand',
      title: 'Say what you want done',
      body: 'It works out the steps, shows you the amount and who gets it, and waits.',
      visual: { kind: 'thread' },
    },
    {
      ground: 'gold',
      title: 'It cannot sign for you',
      body: 'The assistant prepares a payment. Only your passkey can approve one.',
      visual: {
        kind: 'list',
        items: [
          'Every payment shows the amount and the recipient before you approve.',
          'A spending cap is enforced by your wallet on Stellar, not by the assistant.',
          'When it refuses a request, it tells you why.',
        ],
      },
    },
  ],
  points: {
    title: 'Things you can ask it',
    items: [
      { title: '“What’s my balance?”', body: 'It reads what your wallet holds and adds it up in your currency.' },
      { title: '“Show my recent transfers”', body: 'It lists what came in and what went out, newest first.' },
      { title: '“What is XLM worth right now?”', body: 'It checks the current price and tells you the rate.' },
      {
        title: '“Swap 100 XLM to USDC”',
        body: 'It finds a route, shows you the rate and what you will receive, and waits for your approval.',
      },
      {
        title: '“Send 20 USDC to ada*useveilapp.xyz”',
        body: 'It fills in the payment and hands it to you to approve with your fingerprint.',
      },
      {
        title: '“Top up mum’s line every week”',
        body: 'It sets up a repeating top-up that draws from an allowance you choose, and never more.',
      },
    ],
  },
  steps: {
    title: 'How it stays inside the lines',
    items: [
      { title: 'It prepares', body: 'The assistant can read balances and prices and build a payment. It has no key, so it cannot send one.' },
      { title: 'You approve', body: 'You see the amount and who gets it. Your face or fingerprint is what signs.' },
      {
        title: 'Your wallet holds the cap',
        body: 'If you give it an allowance, the limit lives in your wallet contract. A request over the cap fails on Stellar.',
      },
    ],
  },
  close: {
    title: 'Ask it something',
    body: 'The assistant is in the Agent tab of the wallet, on the web and on Android.',
  },
}

export default function Page() {
  return <ProductPage data={data} />
}
