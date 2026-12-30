/**
 * The testnet places the yield screen (`/yield`) compares, and the contracts
 * it calls to move Blend's test USDC between them. Testnet only: on mainnet
 * the screen says it runs on testnet for now.
 *
 * Every id here was read live on 18 December 2026; docs/YIELD_ROUTER.md
 * gives the reads that check each one.
 */
import { BLEND_TEST_USDC_ISSUER, BLEND_TEST_USDC_LABEL } from '../assets'

/**
 * Blend's test USDC: the Stellar Asset Contract of USDC issued by Blend's
 * test issuer, reserve 3 in both lending pools below. Not Circle's testnet
 * USDC, which the rest of the wallet uses: the screens name it "USDC (Blend test)".
 * The issuer and the name live in lib/assets.ts, which must stay import-free
 * and names the asset everywhere else in the wallet.
 */
export const BLEND_TEST_USDC = {
  contract: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
  code: 'USDC',
  issuer: BLEND_TEST_USDC_ISSUER,
  decimals: 7,
  label: BLEND_TEST_USDC_LABEL,
} as const

/** Native XLM's Stellar Asset Contract on testnet: what Soroswap swaps from. */
export const TESTNET_XLM_CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'

export type BlendLendingPool = {
  id: string
  name: string
  /** The Blend factory that deployed it; its `is_pool` answers true for `id`. */
  factory: string
  /** Veil puts no money into it; what is in it can be taken out or moved. */
  takeOutOnly?: boolean
}

/**
 * Blend's two public testnet lending pools. New money goes into Testnet v2.1,
 * on Blend's newer factory and backstop, as it goes into Fixed v2.1 on
 * mainnet. TestnetV2, on the older ones, is only to take money out of, as Fixed
 * V2 is there. Earn leaves both out; Yield and Home read them.
 */
export const BLEND_LENDING_POOLS_TESTNET: readonly BlendLendingPool[] = [
  {
    id: 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF',
    name: 'TestnetV2',
    factory: 'CDV6RX4CGPCOKGTBFS52V3LMWQGZN3LCQTXF5RVPOOCG4XVMHXQ4NTF6',
    takeOutOnly: true,
  },
  {
    id: 'CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q',
    name: 'Testnet v2.1',
    factory: 'CBZXXYZKUENGUY3BZMA57Z4IZSV2DFT32NDXIHCGCG76677HPWSJ73PS',
  },
]

/** The mock oracle TestnetV2 prices with: it gives XLM $0.42 and always the current time. */
export const BLEND_TESTNET_MOCK_ORACLE = 'CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI'

/**
 * DeFindex's official USDC vault on testnet, holding Blend's test USDC. Its
 * strategy CALLOM5I… lends to TestnetV2; on 18 December all 4,648.90 of its
 * USDC sat idle, so it earned nothing.
 */
export const DEFINDEX_USDC_VAULT_TESTNET = {
  id: 'CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN',
  name: 'DeFindex USDC vault',
} as const

/** Soroswap's router on testnet: XLM to Blend's test USDC. */
export const SOROSWAP_ROUTER_TESTNET = 'CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD'

/** Spectra's router exists on mainnet only; on testnet the id answers "Contract not found". */
export const SPECTRA_ROUTER_MAINNET = 'CB56R3NGNN7KNBGEH3CWK7SQIAR7SFAS3PKDQEJX7Y3U6TEFDJBVPY7F'
