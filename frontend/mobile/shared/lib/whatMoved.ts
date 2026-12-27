// Copied from frontend/wallet/lib/whatMoved.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What a contract call moved for a person, out of its single transfers. A call can give a coin in
 * parts, give back what it did not need, and pay somebody with what it brought, so what counts is
 * what each coin came to. Horizon and the network's own events both know the transfers of a call,
 * and whoever tells of it, it is told the same.
 */
import { coinOf, sumOf, unitsOf, type PaymentOperation } from './exchangeFee'

/** A transfer, with the number in the address that was paid. */
export interface Transfer extends PaymentOperation {
  to_muxed_id?: unknown
}

type IsMine = (address?: string) => boolean

/** The transfers that `groupOf` puts together as one each: what is left of them once what went the other way is taken off. */
function addedUp<T extends Transfer>(transfers: readonly T[], isMine: IsMine, groupOf: (one: T) => string): T[] {
  const groups = new Map<string, T[]>()
  for (const one of transfers) groups.set(groupOf(one), [...(groups.get(groupOf(one)) ?? []), one])
  return [...groups.values()].flatMap((group) => {
    const sum = group.reduce((so, { to, amount }) => (isMine(to) ? so + unitsOf(amount) : so - unitsOf(amount)), 0n)
    const came = sum > 0n
    const last = group.filter(({ to }) => isMine(to) === came).pop()
    return sum && last ? [{ ...last, amount: sumOf(came ? sum : -sum) }] : []
  })
}

/**
 * The payments and swaps that the `transfers` of one call come to, in the order of the ledger.
 *
 * One coin that left for one that came is a swap. One coin that left, while somebody else got
 * another for it, is a payment to them by way of that coin. Everything else is a payment for each
 * coin and each address, so that no money comes or leaves without a word. What only went from one
 * address of the person's own to another did neither.
 */
export function whatMoved<T extends Transfer>(transfers: readonly T[], mine: ReadonlySet<string>): T[] {
  const isMine: IsMine = (address) => !!address && mine.has(address)
  const moved = transfers.filter(({ from, to }) => isMine(from) !== isMine(to))
  const each = addedUp(moved, isMine, (one) => `${coinOf(one)} ${isMine(one.to) ? one.from : one.to} ${one.to_muxed_id}`)
  const coins = addedUp(moved, isMine, coinOf)
  const [left, ...more] = coins.filter(({ from }) => isMine(from))
  const came = coins.filter(({ to }) => isMine(to))

  if (left && !more.length) {
    // Whoever got another coin than the one that left, and gave no other for it, was paid with it.
    const gaveFor = (one: T) => moved.some((other) => other.from === one.to && coinOf(other) !== coinOf(one))
    const paid = each.filter((one) => isMine(one.from) && coinOf(one) !== coinOf(left) && !gaveFor(one))
    const [arrived, ...others] = came.length ? (paid.length ? [] : came) : paid
    if (arrived && !others.length) {
      const { from, amount, asset_type, asset_code, asset_issuer } = left
      return [{ ...arrived, type: 'path_payment', from, through: arrived.from ?? 'unknown', source_amount: amount, source_asset_type: asset_type, source_asset_code: asset_code, source_asset_issuer: asset_issuer }]
    }
  }
  return each.length ? each : moved
}
