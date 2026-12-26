import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { encodeMuxedContract } from '@veil/muxed-contract'

import { encodeSpendingAddress } from '../spendingAddress'
import { mapOperations, type HorizonOperation } from '../walletHistory'

// Placeholders, not addresses: the mapper only compares strings, and no real
// account or wallet belongs in a test file.
const SPENDING = 'G-SPENDING-ACCOUNT'
const WALLET = 'C-WALLET-CONTRACT'
const POOL = 'C-SOME-POOL'
const BANK = 'G-SOMEONE-ELSE'
const FEES = 'G-FEE-COLLECTOR'
const MINE = [SPENDING, WALLET]

let n = 0
function op(fields: Partial<HorizonOperation>): HorizonOperation {
  n += 1
  return {
    id: String(n),
    type: 'payment',
    created_at: '2026-11-17T10:00:00Z',
    transaction_hash: `hash-${n}`,
    ...fields,
  }
}

const usdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC' }

describe('an account that was closed into this one', () => {
  const LINK = 'G-LINK'
  it('is what was left in it', () => {
    expect(mapOperations([op({ type: 'account_merge', account: LINK, into: SPENDING, amount: '21.4999700' })], MINE))
      .toMatchObject([{ type: 'received', amount: '21.4999700', asset: 'XLM', counterparty: LINK }])
  })

  it('is one row with the XLM that opened the account in the same transaction', () => {
    const transaction_hash = 'taken'
    const rows = mapOperations([
      op({ type: 'account_merge', account: LINK, into: SPENDING, amount: '1.9999400', transaction_hash }),
      op({ type: 'payment', from: LINK, to: SPENDING, amount: '5.0000000', ...usdc, transaction_hash }),
      op({ type: 'create_account', funder: LINK, account: SPENDING, starting_balance: '1.5000000', transaction_hash }),
      op({ type: 'payment', from: LINK, to: SPENDING, amount: '7.0000000', asset_type: 'native' }),
    ], MINE)
    expect(rows.map(({ amount, asset }) => `${amount} ${asset}`)).toEqual(['3.4999400 XLM', '5.0000000 USDC', '7.0000000 XLM'])
  })

  it('has no row until it is known how much it was, and none for an account that went elsewhere', () => {
    expect(mapOperations([op({ type: 'account_merge', account: LINK, into: SPENDING }), op({ type: 'account_merge', account: LINK, into: BANK, amount: '1' })], MINE)).toEqual([])
  })
})

describe('the web history shows what the wallet contract did', () => {
  it('shows a cash-out paid from the wallet contract as sent', () => {
    const rows = mapOperations(
      [
        op({
          type: 'invoke_host_function',
          asset_balance_changes: [{ ...usdc, type: 'transfer', from: WALLET, to: BANK, amount: '3.4600000' }],
        }),
      ],
      MINE,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: 'sent', amount: '3.4600000', asset: 'USDC', counterparty: BANK })
  })

  // Breaks: the payer cannot tell which invoice was paid: every one of them went to the same wallet.
  it('names the deposit address that was paid, and not the wallet behind it', () => {
    const shop = StrKey.encodeContract(Buffer.alloc(32, 3))
    const paid = (to: string, id: string) =>
      mapOperations([op({ type: 'invoke_host_function', asset_balance_changes: [{ asset_type: 'native', type: 'transfer', from: SPENDING, to, amount: '5.0000000', destination_muxed_id: id }] })], MINE)[0]
    expect(paid(shop, '18446744073709551615')).toMatchObject({ type: 'sent', amount: '5.0000000', counterparty: encodeMuxedContract(shop, 2n ** 64n - 1n) })
    // What Horizon says that cannot be in one is left out, and never throws.
    for (const id of ['18446744073709551616', '0', 'abc', '']) expect(paid(shop, id).counterparty).toBe(shop)
    expect(paid(BANK, '7').counterparty).toBe(BANK)
    // To the person's own address, it is no more spending than any move to their own wallet.
    expect(mapOperations([op({ type: 'invoke_host_function', asset_balance_changes: [{ asset_type: 'native', from: SPENDING, to: WALLET, amount: '5', destination_muxed_id: '7' }] })], MINE)).toEqual([])
  })

  // Breaks: "People you have paid" pays an exchange again without the number that says for whom it is.
  it('names the address with a number (M) that was paid, by a payment or by a contract, and not the account behind it', () => {
    const shop = Keypair.random().publicKey()
    const M = encodeSpendingAddress(shop, '104')
    const paid = (fields: Partial<HorizonOperation>) => mapOperations([op(fields)], MINE)[0]
    expect(paid({ from: SPENDING, to: shop, to_muxed: M, amount: '5', asset_type: 'native' })).toMatchObject({ type: 'sent', counterparty: M })
    expect(paid({ from: SPENDING, to: shop, to_muxed: M.slice(1), amount: '5', asset_type: 'native' }).counterparty).toBe(shop)
    expect(paid({ from: SPENDING, to: shop, amount: '5', asset_type: 'native' }).counterparty).toBe(shop)
    expect(paid({ type: 'invoke_host_function', asset_balance_changes: [{ asset_type: 'native', type: 'transfer', from: WALLET, to: shop, amount: '5', destination_muxed_id: '104' }] }).counterparty).toBe(M)
    // To this wallet, it is whoever paid that is named.
    expect(paid({ from: shop, to: SPENDING, to_muxed: M, amount: '5', asset_type: 'native' })).toMatchObject({ type: 'received', counterparty: shop })
  })

  it('shows money arriving from another contract as received', () => {
    const rows = mapOperations(
      [
        op({
          type: 'invoke_host_function',
          asset_balance_changes: [{ ...usdc, type: 'transfer', from: POOL, to: WALLET, amount: '4.7300000' }],
        }),
      ],
      MINE,
    )
    expect(rows[0]).toMatchObject({ type: 'received', amount: '4.7300000', asset: 'USDC', counterparty: POOL })
  })

  it('shows a call that spends one asset and receives another as one swap', () => {
    const rows = mapOperations(
      [
        op({
          type: 'invoke_host_function',
          asset_balance_changes: [
            { asset_type: 'native', type: 'transfer', from: WALLET, to: POOL, amount: '10.0000000' },
            { ...usdc, type: 'transfer', from: POOL, to: WALLET, amount: '1.2000000' },
          ],
        }),
      ],
      MINE,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      type: 'swapped',
      amount: '10.0000000',
      asset: 'XLM',
      destAmount: '1.2000000',
      destAsset: 'USDC',
    })
  })

  it('leaves out a contract call that moved nothing of ours', () => {
    const rows = mapOperations(
      [
        op({ type: 'invoke_host_function', asset_balance_changes: [] }),
        op({
          type: 'invoke_host_function',
          asset_balance_changes: [{ ...usdc, type: 'transfer', from: POOL, to: BANK, amount: '1.0000000' }],
        }),
      ],
      MINE,
    )
    expect(rows).toEqual([])
  })

  it('leaves out money moving between the wallet and its own spending account', () => {
    const rows = mapOperations(
      [
        op({
          type: 'invoke_host_function',
          asset_balance_changes: [{ asset_type: 'native', type: 'transfer', from: WALLET, to: SPENDING, amount: '2.0000000' }],
        }),
      ],
      MINE,
    )
    expect(rows).toEqual([])
  })
})

describe('classic operations still map as before', () => {
  it('maps a payment out and a payment in', () => {
    const rows = mapOperations(
      [
        op({ ...usdc, from: SPENDING, to: FEES, amount: '0.0200000', transaction: { memo: 'fee' } }),
        op({ ...usdc, from: BANK, to: SPENDING, amount: '19.0537997' }),
      ],
      MINE,
    )
    expect(rows[0]).toMatchObject({ type: 'sent', amount: '0.0200000', asset: 'USDC', counterparty: FEES, memo: 'fee' })
    expect(rows[1]).toMatchObject({ type: 'received', amount: '19.0537997', counterparty: BANK })
  })

  it('maps the payment that created the account', () => {
    const rows = mapOperations(
      [op({ type: 'create_account', funder: BANK, account: SPENDING, starting_balance: '5.0000000' })],
      MINE,
    )
    expect(rows[0]).toMatchObject({ type: 'received', amount: '5.0000000', asset: 'XLM', counterparty: BANK })
  })

  it('maps both kinds of path payment as a swap', () => {
    for (const type of ['path_payment_strict_send', 'path_payment_strict_receive']) {
      const rows = mapOperations(
        [
          op({
            type,
            from: SPENDING,
            to: SPENDING,
            source_amount: '10.0000000',
            source_asset_type: 'native',
            amount: '1.2000000',
            ...usdc,
          }),
        ],
        MINE,
      )
      expect(rows[0]).toMatchObject({ type: 'swapped', asset: 'XLM', destAsset: 'USDC', destAmount: '1.2000000' })
    }
  })

  it('makes no row for operations that move no money', () => {
    const rows = mapOperations([op({ type: 'manage_data' }), op({ type: 'change_trust' })], MINE)
    expect(rows).toEqual([])
  })

  it('keeps the transaction hash and the time on every row', () => {
    const rows = mapOperations([op({ ...usdc, from: SPENDING, to: FEES, amount: '1.0000000' })], MINE)
    expect(rows[0].hash).toMatch(/^hash-/)
    expect(rows[0].timestamp).toBe(Math.floor(Date.parse('2026-11-17T10:00:00Z') / 1000))
  })
})

describe('joining Horizon rows with indexer rows', () => {
  const { mergeHistory } = jest.requireActual('../walletHistory') as typeof import('../walletHistory')
  const row = (id: string, hash: string, timestamp: number, amount = '1.0000000') => ({
    id, hash, timestamp, amount, type: 'sent' as const, asset: 'USDC', counterparty: BANK,
  })

  it('keeps a payment and its fee although they share one transaction', () => {
    // Horizon lists newest first, so the fee (the later operation) comes first.
    const fee = row('op-2', 'tx-1', 100, '0.0200000')
    const payment = row('op-1', 'tx-1', 100, '4.1900000')
    const rows = mergeHistory([fee, payment], [])
    expect(rows.map((r) => r.amount)).toEqual(['0.0200000', '4.1900000'])
  })

  it('drops an indexer row for a transaction Horizon already reported', () => {
    const rows = mergeHistory([row('op-1', 'tx-1', 100)], [row('w-9', 'tx-1', 100)])
    expect(rows.map((r) => r.id)).toEqual(['op-1'])
  })

  it('keeps an indexer row for a transaction Horizon did not report', () => {
    const rows = mergeHistory([row('op-1', 'tx-1', 100)], [row('w-9', 'tx-2', 200)])
    expect(rows.map((r) => r.id)).toEqual(['w-9', 'op-1'])
  })

  it('drops the same row given twice, and sorts newest first', () => {
    const rows = mergeHistory(
      [row('op-1', 'tx-1', 100), row('op-1', 'tx-1', 100), row('op-3', 'tx-3', 300)],
      [row('w-1', 'tx-2', 200), row('w-1', 'tx-2', 200)],
    )
    expect(rows.map((r) => r.id)).toEqual(['op-3', 'w-1', 'op-1'])
  })
})
