/**
 * How much XLM came with an account that was closed into this one, as the account
 * of a money link is (lib/moneyLink.ts). Horizon's operation names the two accounts
 * alone: the amount is in its effects.
 */
import { askHorizon } from './horizonAsk'
import type { VeilNetworkName } from './network'

interface Operation { id: string; type: string; into?: string; amount?: string }

/** By the operation's id, for as long as the page is open: it never changes. */
const known = new Map<string, string>()

/** The same operations, with `amount` in each that closed an account into `account`. One that was not answered stays as it is. */
export function withClosed<T extends Operation>(network: VeilNetworkName, account: string, operations: readonly T[]): Promise<T[]> {
  return Promise.all(operations.map(async (operation) => {
    if (operation.type !== 'account_merge' || operation.into !== account) return operation
    const key = `${network} ${operation.id}`
    try {
      if (!known.has(key)) {
        const { body } = await askHorizon(network, `/operations/${operation.id}/effects?limit=20`)
        const effects = (body?._embedded as { records?: { type: string; account?: string; amount?: string }[] } | undefined)?.records
        const amount = effects?.find((one) => one.type === 'account_credited' && one.account === account)?.amount
        if (amount) known.set(key, amount)
      }
    } catch {
      // Asked again the next time the history is read.
    }
    const amount = known.get(key)
    return amount === undefined ? operation : { ...operation, amount }
  }))
}
