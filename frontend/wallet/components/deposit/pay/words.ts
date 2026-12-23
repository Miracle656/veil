/** Words that only the pay page's parts share. What it says of the payment itself is in ../words. */
import type { DepositAsset } from '@/lib/depositAddresses'
import type { VeilNetworkName } from '@/lib/network'

/** The link says which network it is for. The visitor's own wallet, if there is one, may be on another. */
export const NETWORK_WORDS: Record<VeilNetworkName, { name: string; on: string; money: string; careful: string }> = {
  testnet: {
    name: 'Test network',
    on: 'Stellar’s test network',
    money: 'This is test money, and it has no value.',
    careful: 'This address is for the test network only. Never send real money to it.',
  },
  mainnet: {
    name: 'Mainnet',
    on: 'Stellar’s main network',
    money: 'This is real money.',
    careful: 'This address is for Stellar’s main network only. What is sent there is real money.',
  },
}

/** What the command sends when the link asks for no amount: a little. In smallest units. */
export const SOME: Record<DepositAsset, bigint> = { XLM: 100_000_000n, USDC: 50_000_000n, EURC: 50_000_000n }
