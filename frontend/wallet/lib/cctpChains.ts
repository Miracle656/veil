/**
 * The chains a deposit can come from (docs/CCTP_DEPOSIT.md). Apart from
 * lib/cctp.ts so that a screen can show them without loading the Stellar SDK.
 */

export type SourceChain = {
  name: string
  /** CCTP's number for the chain. */
  domain: number
  chainId: number
  usdc: string
  tokenMessenger: string
  /** What its transactions are paid for in. */
  gas: { name: string; symbol: string }
  rpcUrl: string
  explorer: string
  /** Whether Circle offers Fast from here. It does not where Standard takes seconds anyway. */
  fast: boolean
  /** How long a Standard transfer from here takes to arrive. */
  standard: string
  /** Standard can take longer than the page keeps asking, so the person has to come back for it. */
  comeBack?: true
  /** Veil has delivered a real transfer from here. */
  tried?: true
}

/** Circle's TokenMessengerV2 has the same address on every EVM testnet. */
const MESSENGER_V2 = '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA'
const ETHER = { name: 'Ether', symbol: 'ETH' }
const WITHIN_A_MINUTE = 'Usually under a minute'
/** A rollup's transfer is final once Ethereum is sure of it, which Circle puts at 15 to 19 minutes. */
const AFTER_ETHEREUM = 'About 20 minutes'

export const BASE_SEPOLIA: SourceChain = {
  name: 'Base Sepolia',
  domain: 6,
  chainId: 84532,
  usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  tokenMessenger: MESSENGER_V2,
  gas: ETHER,
  rpcUrl: 'https://sepolia.base.org',
  explorer: 'https://sepolia.basescan.org',
  fast: true,
  standard: AFTER_ETHEREUM,
  tried: true,
}

/**
 * The test chains a deposit can come from. USDC addresses and times are
 * Circle's (developers.circle.com). Each route was read on both chains before
 * it was listed: the chain's messenger names Stellar's, and Stellar's minter
 * mints the same USDC for that chain's (docs/CCTP_DEPOSIT.md).
 */
export const SOURCE_CHAINS: readonly SourceChain[] = [
  BASE_SEPOLIA,
  {
    name: 'Ethereum Sepolia',
    domain: 0,
    chainId: 11155111,
    usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
    tokenMessenger: MESSENGER_V2,
    gas: ETHER,
    rpcUrl: 'https://ethereum-sepolia-rpc.publicnode.com',
    explorer: 'https://sepolia.etherscan.io',
    fast: true,
    standard: AFTER_ETHEREUM,
  },
  {
    name: 'Arbitrum Sepolia',
    domain: 3,
    chainId: 421614,
    usdc: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d',
    tokenMessenger: MESSENGER_V2,
    gas: ETHER,
    rpcUrl: 'https://sepolia-rollup.arbitrum.io/rpc',
    explorer: 'https://sepolia.arbiscan.io',
    fast: true,
    standard: AFTER_ETHEREUM,
  },
  {
    name: 'OP Sepolia',
    domain: 2,
    chainId: 11155420,
    usdc: '0x5fd84259d66Cd46123540766Be93DFE6D43130D7',
    tokenMessenger: MESSENGER_V2,
    gas: ETHER,
    rpcUrl: 'https://sepolia.optimism.io',
    explorer: 'https://sepolia-optimism.etherscan.io',
    fast: true,
    standard: AFTER_ETHEREUM,
  },
  {
    name: 'Polygon Amoy',
    domain: 7,
    chainId: 80002,
    usdc: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582',
    tokenMessenger: MESSENGER_V2,
    gas: { name: 'POL', symbol: 'POL' },
    rpcUrl: 'https://polygon-amoy-bor-rpc.publicnode.com',
    explorer: 'https://amoy.polygonscan.com',
    fast: false,
    standard: WITHIN_A_MINUTE,
  },
  {
    name: 'Avalanche Fuji',
    domain: 1,
    chainId: 43113,
    usdc: '0x5425890298aed601595a70AB815c96711a31Bc65',
    tokenMessenger: MESSENGER_V2,
    gas: { name: 'Avalanche', symbol: 'AVAX' },
    rpcUrl: 'https://api.avax-test.network/ext/bc/C/rpc',
    explorer: 'https://testnet.snowtrace.io',
    fast: false,
    standard: WITHIN_A_MINUTE,
  },
  {
    name: 'Unichain Sepolia',
    domain: 10,
    chainId: 1301,
    usdc: '0x31d0220469e10c4E71834a79b1f276d740d3768F',
    tokenMessenger: MESSENGER_V2,
    gas: ETHER,
    rpcUrl: 'https://sepolia.unichain.org',
    explorer: 'https://unichain-sepolia.blockscout.com',
    fast: true,
    standard: AFTER_ETHEREUM,
  },
  {
    name: 'Linea Sepolia',
    domain: 11,
    chainId: 59141,
    usdc: '0xFEce4462D57bD51A6A552365A011b95f0E16d9B7',
    tokenMessenger: MESSENGER_V2,
    gas: ETHER,
    rpcUrl: 'https://rpc.sepolia.linea.build',
    explorer: 'https://sepolia.lineascan.build',
    fast: true,
    standard: '6 to 32 hours',
    comeBack: true,
  },
  {
    name: 'World Chain Sepolia',
    domain: 14,
    chainId: 4801,
    usdc: '0x66145f38cBAC35Ca6F1Dfb4914dF98F1614aeA88',
    tokenMessenger: MESSENGER_V2,
    gas: ETHER,
    rpcUrl: 'https://worldchain-sepolia.g.alchemy.com/public',
    explorer: 'https://sepolia.worldscan.org',
    fast: true,
    // It sends its blocks to Ethereum about once an hour, and then waits like the others.
    standard: '20 to 80 minutes',
    comeBack: true,
  },
]
