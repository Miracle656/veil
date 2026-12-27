import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { encodeMuxedContract } from '@veil/muxed-contract'

import { VEIL_FEE_ACCOUNT } from '../platformFee'
import { recentlyPaid } from '../recentlyPaid'
import { encodeSpendingAddress } from '../spendingAddress'
import { mapOperations, type HorizonOperation } from '../walletHistory'
import { CALLS, USDC, byWayOfAnotherCoin, contractCall, swapAndFriend, swapByContract, swapWithQuarter, swapWithTenth, type Told } from './fixtures/exchange'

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
        // What Horizon says of a call that moved nothing at all.
        op({ type: 'invoke_host_function', asset_balance_changes: null }),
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

describe('a swap, as Horizon tells of it', () => {
  const people = { me: SPENDING, exchange: FEES, friend: BANK, other: POOL, issuer: 'G-ISSUER' }
  /** Horizon gives them newest first. */
  const rowsOf = ({ operations }: Told) => mapOperations([...operations].reverse(), MINE)

  // Breaks: the exchange's fee is on the list as money sent to a stranger, and the swap says less than what was given.
  it.each([
    ['0.1%', swapWithTenth(people), { amount: '152277.8529544', asset: 'XLM', destAmount: '16756.9687175', destAsset: 'USDC', exchangeFee: { amount: '152.2778529', asset: 'XLM' } }],
    ['0.25%', swapWithQuarter(people), { amount: '9.3735629', asset: 'USDC', destAmount: '80.6626230', destAsset: 'XLM', exchangeFee: { amount: '0.0234339', asset: 'USDC' } }],
  ])('is one row with all that was given and the exchange’s fee of %s in it', (_, told, swap) => {
    const { id, transaction_hash: hash } = told.operations[0]
    expect(rowsOf(told)).toEqual([{ id, hash, timestamp: Math.floor(Date.parse(told.at) / 1000), type: 'swapped', counterparty: 'Stellar DEX', ...swap }])
  })

  it('leaves a payment to a friend in the same transaction where it is', () => {
    expect(rowsOf(swapAndFriend(people))).toMatchObject([
      { type: 'sent', amount: '5.0000000', asset: 'USDC', counterparty: BANK },
      { type: 'swapped', amount: '9.3735629', exchangeFee: { amount: '0.0234339', asset: 'USDC' } },
    ])
  })

  it('takes the payment behind it for the fee, and not a small one to a friend before it', () => {
    const told = swapWithQuarter(people)
    const friend = { ...told.operations[1], id: 'friend', to: BANK, amount: '0.0100000' }
    expect(rowsOf({ ...told, operations: [friend, ...told.operations] })).toMatchObject([
      { type: 'swapped', exchangeFee: { amount: '0.0234339', asset: 'USDC' } },
      { type: 'sent', id: 'friend', amount: '0.0100000' },
    ])
  })

  it('has no such fee when it went through a contract', () => {
    const [row, ...more] = rowsOf(swapByContract(people))
    expect(row).toMatchObject({ type: 'swapped', amount: '18.0000000', asset: 'XLM', destAmount: '2.0986253', destAsset: 'USDC' })
    expect([row.exchangeFee, more]).toEqual([undefined, []])
  })
})

describe('a contract call that moves more than one sum', () => {
  const people = { me: SPENDING, exchange: FEES, friend: BANK, other: POOL, issuer: 'G-ISSUER' }
  const rowsOf = (moves: Parameters<typeof contractCall>[1]) => mapOperations(contractCall(SPENDING, moves).operations, MINE)
  const says = (rows: ReturnType<typeof rowsOf>) =>
    rows.map(({ type, amount, asset, destAmount, destAsset, counterparty }) => `${type} ${amount} ${asset}${destAmount ? ` for ${destAmount} ${destAsset}` : ''}, ${counterparty}`)

  // Breaks: a part of what a call took or gave is told as if it were all, and the rest is nowhere.
  it.each([
    ['one swap, with every part of what came', CALLS.inParts, ['swapped 274.5153571 USDC for 2363.2296984 XLM, C-SOME-POOL']],
    ['one swap, without what was given back', CALLS.givesBack, ['swapped 17.5000000 XLM for 2.0986253 USDC, C-SOME-POOL']],
    ['one payment, with all that it took, when a friend got another coin for it', CALLS.paysInAnotherCoin, ['sent 4822.8996698 XLM, G-SOMEONE-ELSE']],
    ['a row for each coin when it took two', CALLS.putsInTwo, ['sent 800.0000000 XLM, C-SOME-POOL', 'sent 100.0000000 USDC, C-SOME-POOL']],
    ['a row for each coin when it took two for one', CALLS.takesTwoForOne, ['sent 3.0000000 AQUA, C-SOME-POOL', 'received 2.0986253 USDC, C-SOME-POOL', 'sent 18.0000000 XLM, C-SOME-POOL']],
    ['a row for each coin when it gave two for one', CALLS.givesTwoForOne, ['received 3.0000000 AQUA, C-SOME-POOL', 'received 2.0986253 USDC, C-SOME-POOL', 'sent 18.0000000 XLM, C-SOME-POOL']],
    ['a row for each who was paid', CALLS.paysThree, ['sent 2.0000000 USDC, G-FEE-COLLECTOR', 'sent 3.0000000 USDC, C-SOME-POOL', 'sent 6.0000000 USDC, G-SOMEONE-ELSE']],
    ['a row for a friend who got a part of what came', CALLS.swapsAndPays, ['sent 2.0000000 USDC, G-SOMEONE-ELSE', 'received 2.0986253 USDC, C-SOME-POOL', 'sent 18.0000000 XLM, C-SOME-POOL']],
    ['a row for where it came from, and one for where it went', CALLS.movesOn, ['sent 0.2107798 USDC, G-FEE-COLLECTOR', 'received 0.2107798 USDC, C-SOME-POOL']],
    ['both ways of what went and came back', CALLS.givesAllBack, ['received 4.4812307 XLM, C-SOME-POOL', 'sent 4.4812307 XLM, C-SOME-POOL']],
  ])('is %s', (_, moves, told) => {
    const rows = rowsOf(moves(people))
    expect(says(rows)).toEqual(told)
    // The first that it did has the operation's own id, and the others are told apart by theirs. The newest is on top.
    const [{ id }] = contractCall(SPENDING, moves(people)).operations
    expect(rows.map((row) => row.id).reverse()).toEqual(rows.map((_, i) => (i ? `${id}.${i}` : id)))
  })

  it('has a row for each address of a shop that was paid', () => {
    const shop = Keypair.random().publicKey()
    const rows = rowsOf([7n, 104n].map((noted) => ({ from: SPENDING, to: shop, coin: USDC, units: 50_000_000n, noted })))
    expect(rows.map(({ amount, counterparty }) => `${amount} ${counterparty}`)).toEqual(['104', '7'].map((id) => `5.0000000 ${encodeSpendingAddress(shop, id)}`))
  })

  it('has one row for a coin that was made for the person in parts', () => {
    const made = ['0.6701753', '0.7443343', '0.7663684'].map((amount) => ({ asset_type: 'credit_alphanum4', asset_code: 'KALE', asset_issuer: 'G-ISSUER', type: 'mint', to: SPENDING, amount }))
    expect(says(mapOperations([op({ type: 'invoke_host_function', asset_balance_changes: made })], MINE))).toEqual(['received 2.1808780 KALE, unknown'])
  })

  // Breaks: "People you have paid" has the account that collects Veil's fee on it.
  it('names the one who was paid, and not Veil', () => {
    const paid = (to: string, units: bigint) => ({ from: SPENDING, to, coin: USDC, units })
    expect(recentlyPaid(rowsOf([paid(BANK, 100_000_000n), paid(VEIL_FEE_ACCOUNT, 500_000n)]))).toEqual([BANK])
  })
})

describe('money that somebody pays by way of another coin', () => {
  const kinds = ['path_payment_strict_send', 'path_payment_strict_receive']
  const other = { other: POOL, issuer: 'G-ISSUER' }

  // Breaks: money from somebody else is on the list as a swap that the person never made.
  it.each(kinds)('is received: what arrived, and from whom (%s)', (kind) => {
    const [row, ...more] = mapOperations(byWayOfAnotherCoin({ from: BANK, to: SPENDING, ...other }, 66_000_400, kind).operations, MINE)
    expect(row).toMatchObject({ type: 'received', amount: '24.6443494', asset: 'USDZ', counterparty: BANK })
    expect([row.destAmount, more]).toEqual([undefined, []])
  })

  it.each(kinds)('is sent: what left, and to whom (%s)', (kind) => {
    const [row, ...more] = mapOperations(byWayOfAnotherCoin({ from: SPENDING, to: BANK, ...other }, 66_000_400, kind).operations, MINE)
    expect(row).toMatchObject({ type: 'sent', amount: '22.8200000', asset: 'EURZ', counterparty: BANK })
    expect([row.destAmount, more]).toEqual([undefined, []])
  })

  it('names the address with a number (M) that was paid', () => {
    const shop = Keypair.random().publicKey()
    const M = encodeSpendingAddress(shop, '104')
    const [paid] = byWayOfAnotherCoin({ from: SPENDING, to: shop, ...other }).operations
    expect(mapOperations([{ ...paid, to_muxed: M }], MINE)[0].counterparty).toBe(M)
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
