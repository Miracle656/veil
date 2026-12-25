// Copied from frontend/wallet/lib/yield/places.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Which places the yield screen (`/yield`) uses, by network, and what each may
 * be used for. lib/yield/move.ts sends nothing to a place that is not on the
 * list of the network it sends on, so an id kept from the other network, or
 * from anywhere else, is refused however it got there.
 */
import { poolStatusInfo } from '../blendStatus'
import { getNetworkName, type VeilNetworkName } from '../network'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC, MAINNET_XLM_CONTRACT } from './mainnet'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC, DEFINDEX_USDC_VAULT_TESTNET, TESTNET_XLM_CONTRACT } from './testnet'

/** The one asset the screen lends on a network. */
export interface YieldAsset {
  contract: string
  code: string
  issuer: string
  decimals: number
  /** What the screens call it. */
  label: string
}

export interface ListedPlace {
  kind: 'pool' | 'vault'
  id: string
  name: string
  /** For a pool, the Blend factory that deployed it. */
  factory: string | null
  /** Money may be taken out of it or moved from it, never put into it. Shown only to those who have some there. */
  takeOutOnly: boolean
}

export interface PlaceList {
  asset: YieldAsset
  /** Native XLM's contract. */
  xlm: string
  places: readonly ListedPlace[]
}

const LISTS: Record<VeilNetworkName, () => PlaceList> = {
  testnet: () => ({
    asset: BLEND_TEST_USDC,
    xlm: TESTNET_XLM_CONTRACT,
    places: [
      ...BLEND_LENDING_POOLS_TESTNET.map(({ id, name, factory }) => ({ kind: 'pool' as const, id, name, factory, takeOutOnly: false })),
      { kind: 'vault', id: DEFINDEX_USDC_VAULT_TESTNET.id, name: DEFINDEX_USDC_VAULT_TESTNET.name, factory: null, takeOutOnly: false },
    ],
  }),
  mainnet: () => ({
    asset: MAINNET_USDC,
    xlm: MAINNET_XLM_CONTRACT,
    places: [
      { kind: 'pool', id: BLEND_FIXED_V21.id, name: BLEND_FIXED_V21.name, factory: BLEND_FIXED_V21.factory, takeOutOnly: false },
      { kind: 'pool', id: BLEND_FIXED_V2.id, name: BLEND_FIXED_V2.name, factory: BLEND_FIXED_V2.factory, takeOutOnly: true },
    ],
  }),
}

/** The places on a network, and the asset they hold. */
export const placesOn = (network: VeilNetworkName = getNetworkName()): PlaceList => LISTS[network]()

/** The listed place that is exactly this one, by kind, contract and asset; null when the network's list has none. */
export function listedPlace(
  place: { kind: 'pool' | 'vault'; id: string; asset: string },
  network: VeilNetworkName = getNetworkName(),
): ListedPlace | null {
  const { asset, places } = placesOn(network)
  if (place.asset !== asset.contract) return null
  return places.find(({ kind, id }) => kind === place.kind && id === place.id) ?? null
}

/**
 * Why nothing is put into a pool with this status, or null when it takes
 * deposits. On mainnet only an active pool does: Blend's contract would also
 * take a deposit on ice, but Veil adds nothing to a pool that has paused
 * borrowing, or whose status it could not read. On testnet the pool's own
 * rule decides.
 */
export function depositRefusal(status: number | null, network: VeilNetworkName = getNetworkName()): string | null {
  const info = poolStatusInfo(status)
  if (!info.canSupply) return info.notice ?? 'This pool is not taking deposits.'
  if (network !== 'mainnet' || info.state === 'active') return null
  return info.state === 'on-ice'
    ? 'This pool has paused new borrowing, so Veil puts nothing into it for now. You can still take money out.'
    : 'Veil could not read whether this pool takes deposits now, so nothing was put in. Try again in a moment.'
}
