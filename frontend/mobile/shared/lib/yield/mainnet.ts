// Copied from frontend/wallet/lib/yield/mainnet.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * The mainnet places the yield screen (`/yield`) uses, as lib/yield/testnet.ts
 * has the testnet ones: Blend's Fixed v2.1 pool, to put Circle's USDC into, and
 * its older Fixed V2 pool, only to take USDC out of or move it from. Earn and
 * Home read the same two. Nothing else is used on mainnet.
 *
 * Every id here was read live on 22 December 2026; docs/YIELD_ROUTER.md gives
 * the reads that check each one. No imports but lib/assets.ts, so lib/blend.ts
 * can take the pools from here.
 */
import { USDC_MAINNET_ISSUER } from '../assets'

/** Circle's USDC on mainnet, by its Stellar Asset Contract: reserve 1 in both pools below. */
export const MAINNET_USDC = {
  contract: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
  code: 'USDC',
  issuer: USDC_MAINNET_ISSUER,
  decimals: 7,
  label: 'USDC',
} as const

/** Native XLM's Stellar Asset Contract on mainnet. */
export const MAINNET_XLM_CONTRACT = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'

/** Blend's Fixed v2.1 pool: active on 22 December 2026. Its own storage names it "Fixed v2.1". */
export const BLEND_FIXED_V21 = {
  id: 'CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO',
  name: 'Fixed v2.1',
  /** Blend's v2.1 factory, as docs.blend.capital lists it; its `is_pool` answers true for the pool. */
  factory: 'CACUXRNBUFV7BFPKUDLVJFQI6H7EHHNSJPOFJSCWJCYUUYMORM6C63AL',
  /** Blend's v2.1 backstop, on the same page. */
  backstop: 'CCS4AZ5ORM6VLLPJTJUFRNXWBMHOO3L5WHHRPL2ZMILE35ZDMQFHOQMJ',
} as const

/**
 * Blend's Fixed V2 pool, which Earn used before: on ice on 22 December 2026.
 * "FixedV2" in Blend's own list; its storage names it "Fixed".
 */
export const BLEND_FIXED_V2 = {
  id: 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD',
  name: 'Fixed V2',
  factory: 'CDSYOAVXFY7SM5S64IZPPPYB4GVGGLMQVFREPSQQEZVIWXX5R23G4QSU',
  backstop: 'CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7',
} as const

/**
 * The contract that held about 93% of the USDC in Fixed v2.1 on 22 December
 * 2026: 125,823,657,784,019 of its 135,090,107,317,249 bTokens, by the pool's
 * `get_positions` and `get_reserve`. Its share is read again with the pool.
 */
export const LARGE_LENDER_V21 = 'CCSPXH3TNN72F5V6N44XT3BMGH6ZO7REUEJOFLFH6AGES2HGCGESW7YF'

/** Blend's mainnet pools the wallet reads, for Earn, Yield and Home: the one for new money first. */
export const BLEND_POOLS_MAINNET: readonly string[] = [BLEND_FIXED_V21.id, BLEND_FIXED_V2.id]

/** The pools new money may go into on mainnet, from any screen. */
export const DEPOSIT_POOLS_MAINNET: readonly string[] = [BLEND_FIXED_V21.id]
