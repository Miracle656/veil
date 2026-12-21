/**
 * Turns the snapshot (lib/homeSnapshot.ts) into what Home shows: one list of
 * assets across the wallet contract and the spending account, and the
 * portfolio they add up to.
 */

import { getAssetIssuer, KNOWN_SAC_CONTRACT_IDS } from './assets'
import { mergeAssetBalances } from './contractAssets'
import type { Home } from './homeSnapshot'
import { collectLpPriceTargets, resolveLpPositions } from './lpPositions'
import { getNativeAssetContractId, getNetworkName } from './network'
import { buildPortfolio, type PortfolioSummary } from './portfolio'
import type { WalletAsset } from './walletTypes'
import { BLEND_TEST_USDC } from './yield/testnet'

export type AssetId = { code: string; issuer: string | null }

/** The key prices are kept under: "XLM", or "CODE:ISSUER". */
export const assetKey = ({ code, issuer }: AssetId): string => (issuer ? `${code}:${issuer}` : code)

/**
 * The asset behind a token contract, when it is XLM or one Veil knows. On
 * testnet that includes Blend's test USDC, which the yield screen lends.
 */
export function assetOfContract(contractId: string): AssetId | null {
  if (contractId === getNativeAssetContractId()) return { code: 'XLM', issuer: null }
  const network = getNetworkName()
  if (network === 'testnet' && contractId === BLEND_TEST_USDC.contract) return { code: BLEND_TEST_USDC.code, issuer: BLEND_TEST_USDC.issuer }
  const known = Object.entries(KNOWN_SAC_CONTRACT_IDS[network]).find(([, id]) => id === contractId)
  const issuer = known && getAssetIssuer(known[0], network)
  return known && issuer ? { code: known[0], issuer } : null
}

/** False until either account has been read once. */
export const isRead = (home: Home): boolean => home.contractXlm !== null || home.spendingXlm !== null

/** What the wallet holds, the contract and the spending account together. Empty until something has been read. */
export function assetsOf(home: Home): WalletAsset[] {
  if (!isRead(home)) return []
  return [
    { code: 'XLM', issuer: null, balance: ((home.contractXlm ?? 0) + (home.spendingXlm ?? 0)).toFixed(7) },
    ...mergeAssetBalances(home.spendingAssets ?? [], home.contractAssets ?? []),
  ]
}

/** Everything on Home that needs a price: XLM always, what is held, what is lent, and what is inside pool shares. */
export function assetsToPrice(home: Home): AssetId[] {
  const lent = (home.lending ?? []).map(({ asset }) => assetOfContract(asset)).filter((asset) => asset !== null)
  const pooled = collectLpPriceTargets(resolveLpPositions(home.poolShares, home.pools, {}, getNetworkName()))
  const held = assetsOf(home).map(({ code, issuer }) => ({ code, issuer }))
  const all = [{ code: 'XLM', issuer: null }, ...held, ...lent, ...pooled]
  return [...new Map(all.map((asset) => [assetKey(asset), asset])).values()]
}

/**
 * The portfolio, priced at the time of its oldest quote: quotes can come from
 * an earlier visit, and the card says from when.
 */
export function portfolioOf(home: Home): PortfolioSummary {
  const prices = Object.fromEntries(Object.entries(home.quotes).map(([key, quote]) => [key, quote.price]))
  const times = Object.values(home.quotes).filter((quote) => quote.price !== null).map((quote) => quote.at)
  const lending = home.lending ?? []
  const contractKeys: Record<string, string> = {}
  for (const { asset } of lending) {
    const known = assetOfContract(asset)
    if (known) contractKeys[asset] = assetKey(known)
  }
  return buildPortfolio(assetsOf(home), lending, prices, times.length > 0 ? Math.min(...times) : 0, {
    contractKeys,
    lpPositions: resolveLpPositions(home.poolShares, home.pools, prices, getNetworkName()),
  })
}
