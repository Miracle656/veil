import ProductPage, { type ProductPageData } from '@/components/home/ProductPage'
import { WALLET_URL } from '@/lib/site'

const data: ProductPageData = {
  lines: ['A wallet you open', 'with a passkey'],
  glyph: { line: 0, kind: 'card' },
  lead: 'Veil Wallet is a smart account on Stellar. A passkey on your phone or laptop signs every payment, so there is no seed phrase to write down and no password to forget.',
  actions: [
    { label: 'Create a wallet', href: WALLET_URL },
    { label: 'Download for Android', href: '/app', line: true, download: true },
  ],
  facts: ['Live on Stellar mainnet', 'Runs in your browser, nothing to install', 'Open source, MIT licence'],
  panels: [
    {
      ground: 'gold',
      title: 'All your money on one card',
      body: 'Your whole balance in your own currency, with every coin you hold listed under it.',
      visual: { kind: 'phone', screen: 'home' },
    },
    {
      ground: 'sand',
      title: 'Send to a name, not a long address',
      body: 'Type who to pay and how much. You see the fee, then confirm with your passkey.',
      visual: { kind: 'phone', screen: 'sent' },
    },
  ],
  steps: {
    title: 'How a payment gets approved',
    body: 'No server of ours sits between you and your money. The check happens on Stellar.',
    items: [
      {
        title: 'Your device makes a key',
        body: 'When you create a wallet, your phone or laptop makes a pair of keys. The public half is saved in your wallet on Stellar. The private half never leaves the device.',
      },
      {
        title: 'You approve with your passkey',
        body: 'Every payment brings up the same prompt that unlocks your phone: face, fingerprint or PIN. That prompt is what signs the payment.',
      },
      {
        title: 'Your wallet checks the signature',
        body: 'The wallet is a contract on Stellar. It checks the signature against your key before anything moves, and refuses if they do not match.',
      },
    ],
  },
  points: {
    title: 'What is in the wallet',
    items: [
      { title: 'No seed phrase', body: 'There are no twelve words to copy onto paper and nothing for someone to find in a drawer.' },
      { title: 'Fees you see first', body: 'Stellar charges a small fee, in XLM, for every transaction. It comes out of your own spending account, and you see it before you approve.' },
      { title: 'Dollars and more', body: 'Hold USDC, USDT0 and XLM, and read the total in naira, cedi, shilling or rand.' },
      {
        title: 'Earn on what you are not spending',
        body: 'Lend your USDC through Blend, a lending pool on Stellar, and take it back when you like, as far as the pool has it free. The rate moves, and your USDC can be lost. New deposits are closed for now in the web wallet.',
      },
      {
        title: 'Airtime, bills and bank cash-out',
        body: 'Buy airtime and data, pay power and TV, and send naira to a bank account. Available in Nigeria today.',
      },
      {
        title: 'An assistant with a spending cap',
        body: 'Ask in plain words. It prepares the payment and waits for your approval, or works inside a limit you set.',
      },
    ],
  },
  close: {
    title: 'Open a wallet with a passkey',
    body: 'It runs in your browser. There is nothing to install and nothing to write down.',
  },
}

export default function Page() {
  return <ProductPage data={data} />
}
