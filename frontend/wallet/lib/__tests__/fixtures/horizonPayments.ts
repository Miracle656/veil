/**
 * Payments to an account as Horizon tells of them: the fields and their names as
 * read on testnet on 23 December 2026, one payment of each kind. And a Horizon that
 * gives them out page by page.
 */
import { depositAssets, type DepositAsset } from '../../depositAddresses'
import type { VeilNetworkName } from '../../network'

export interface Paid {
  to: string
  from: string
  /** Left out: a payment to the plain account. */
  id?: string
  asset?: DepositAsset
  /** Another issuer with the same code. */
  issuer?: string
  amount?: string
  ledger: number
  /** Its place in the ledger. */
  nth?: number
  kind?: 'payment' | 'path_payment_strict_receive' | 'path_payment_strict_send' | 'account_merge' | 'invoke_host_function'
  network?: VeilNetworkName
}

export type Operation = Record<string, unknown> & { id: string; paging_token: string }

export const operationId = (ledger: number, nth = 1) => ((BigInt(ledger) << 32n) + 4096n + BigInt(nth)).toString()
export const hashAt = (ledger: number) => ledger.toString(16).padStart(64, '0')

export function horizonPayment({ to, from, id, asset = 'XLM', issuer, amount = '5.0000000', ledger, nth, kind = 'payment', network = 'testnet' }: Paid): Operation {
  const [code, known] = depositAssets(network).find((one) => one.code === asset)!.event.split(':')
  const money = code === 'native' ? { asset_type: 'native' } : { asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: issuer ?? known }
  const place = operationId(ledger, nth)
  const same = {
    id: place, paging_token: place, transaction_successful: true, source_account: from, type: kind,
    created_at: new Date(1_797_000_000_000 + ledger * 5_000).toISOString(), transaction_hash: hashAt(ledger),
  }
  switch (kind) {
    case 'account_merge':
      return { ...same, account: from, into: to, ...(id && { into_muxed: 'M…', into_muxed_id: id }) }
    case 'invoke_host_function':
      return { ...same, function: 'HostFunctionTypeHostFunctionTypeInvokeContract', asset_balance_changes: [{ ...money, type: 'transfer', from, to, amount, ...(id && { destination_muxed_id: id }) }] }
    default:
      return { ...same, ...money, from, to, ...(id && { to_muxed: 'M…', to_muxed_id: id }), amount, ...(kind !== 'payment' && { path: [], source_amount: '1.0000000', source_asset_type: 'native' }) }
  }
}

export interface Horizon {
  payments: Operation[]
  latest: number
  /** The account's balances, or null when it is not on Stellar. */
  balances: object[] | null
  down: boolean
  /** How much was in an account that was closed into this one, by the operation's id. */
  merged: Record<string, string>
  asked: string[]
}

export const newHorizon = (balances: object[] | null = [{ asset_type: 'native', balance: '100.0000000', buying_liabilities: '0.0000000' }]): Horizon =>
  ({ payments: [], latest: 100, balances, down: false, merged: {}, asked: [] })

/** Its answer to `url`, as fetch gives one. */
export async function horizonAnswer(horizon: Horizon, url: string) {
  const { pathname, searchParams } = new URL(url)
  horizon.asked.push(`${pathname}?${searchParams}`)
  if (horizon.down) throw new TypeError('Failed to fetch')
  // The header is on an account alone, and not on what the account was paid: read on both networks on 24 December 2026.
  const latest = /^\/accounts\/\w+$/.test(pathname) ? String(horizon.latest) : null
  const reply = (status: number, body: unknown) => ({
    ok: status === 200, status, json: async () => body, headers: { get: (name: string) => (name === 'Latest-Ledger' ? latest : null) },
  })
  if (pathname === '/') return reply(200, { history_latest_ledger: horizon.latest })
  if (horizon.balances === null) return reply(404, { status: 404 })
  const effects = /^\/operations\/(\d+)\/effects$/.exec(pathname)
  if (effects) {
    const into = horizon.payments.find((one) => one.id === effects[1])?.into
    return reply(200, { _embedded: { records: [{ type: 'account_credited', account: into, asset_type: 'native', amount: horizon.merged[effects[1]] }] } })
  }
  if (pathname.endsWith('/payments')) {
    const after = BigInt(searchParams.get('cursor') ?? 0)
    const records = horizon.payments.filter(({ paging_token }) => BigInt(paging_token) > after).slice(0, Number(searchParams.get('limit')))
    return reply(200, { _embedded: { records } })
  }
  return reply(200, { balances: horizon.balances })
}
