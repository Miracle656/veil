/** Words and figures that the pay page's parts share. */
import type { DepositAsset } from '@/lib/depositAddresses'
import { formatTxAmount } from '@/lib/formatTxAmount'
import type { VeilNetworkName } from '@/lib/network'
import { formatUnits } from '@/lib/yield/units'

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

/** "1,250.5", with every digit there is. */
export const figure = (units: bigint): string => formatTxAmount(formatUnits(units))

/** "1,250.5 USDC", or "USDC" when any amount will do. */
export const sum = (amount: bigint | null, asset: DepositAsset): string => (amount === null ? asset : `${figure(amount)} ${asset}`)

/** The start and the end of an address or a hash, to know it by again. */
export const ends = (text: string, length = 6): string => `${text.slice(0, length)}…${text.slice(-length)}`

/** What the command sends when the link asks for no amount: a little. In smallest units. */
export const SOME: Record<DepositAsset, bigint> = { XLM: 100_000_000n, USDC: 50_000_000n, EURC: 50_000_000n }
