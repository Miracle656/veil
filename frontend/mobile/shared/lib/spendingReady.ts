// Copied from frontend/wallet/lib/spendingReady.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What a spending account (G…) can take now. A payment to an account that is not
 * open on Stellar, or in an asset it was not told to hold, is refused by the
 * network, so an address on one is made and paid only when this says that it works.
 */
import { DEPOSIT_ASSETS, depositAssets, type DepositAsset } from './depositAddresses'
import { askHorizon } from './horizonAsk'
import type { VeilNetworkName } from './network'
import type { HorizonBalanceLike } from './trustlines'
import { balanceUnits } from './yield/spending'

export interface CanTake {
  /** The account is on Stellar. */
  open: boolean
  /** How much more of each asset it can take, in smallest units. An asset it cannot hold is not in it. */
  room: Partial<Record<DepositAsset, bigint>>
}

const MOST = 2n ** 63n - 1n

/** What Horizon's answer for an account says it can take. An asset is known by its issuer, never by its code alone. */
export function canTakeOf(account: { balances?: unknown } | null, network: VeilNetworkName): CanTake {
  if (!account || !Array.isArray(account.balances)) return { open: false, room: {} }
  const lines = account.balances as (HorizonBalanceLike & { is_authorized?: boolean })[]
  const room: CanTake['room'] = {}
  for (const { code, event } of depositAssets(network)) {
    const line = lines.find((one) => (event === 'native' ? one.asset_type === 'native' : `${one.asset_code}:${one.asset_issuer}` === event))
    // An issuer can close its asset to an account.
    if (!line || line.is_authorized === false) continue
    const left = (event === 'native' ? MOST : balanceUnits(line.limit)) - balanceUnits(line.balance) - balanceUnits(line.buying_liabilities)
    if (left > 0n) room[code] = left
  }
  return { open: true, room }
}

/** Reads it. Throws when Horizon does not answer. */
export async function readCanTake(network: VeilNetworkName, account: string, signal?: AbortSignal): Promise<CanTake> {
  return canTakeOf((await askHorizon(network, `/accounts/${account}`, signal)).body, network)
}

/** Whether it can take `amount` of `asset`. No asset: XLM will do, which every open account takes. */
export const takes = ({ open, room }: CanTake, asset: DepositAsset | null, amount: bigint | null = null): boolean =>
  open && (room[asset ?? 'XLM'] ?? 0n) >= (amount ?? 1n)

/** The assets it can take, and those it was not told to hold. */
export const takesNow = ({ room }: CanTake, network: VeilNetworkName): { can: DepositAsset[]; not: DepositAsset[] } => {
  const all = DEPOSIT_ASSETS.filter((code) => depositAssets(network).some((one) => one.code === code))
  return { can: all.filter((code) => room[code]), not: all.filter((code) => !room[code]) }
}
