/** Where deposit addresses work: with test money and with real money, for everybody, and what one line closes. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { StrKey } from '@stellar/stellar-sdk'
import { encodeMuxedContract } from '@veil/muxed-contract'

import { depositsAreOpen, readPayLink } from '../depositAddresses'
import { DEPOSIT_NETWORKS } from '../depositNetworks'
import { CONTRACT_ADDRESSES_ON_MAINNET, DEPOSITS_ON_MAINNET } from '../depositsOpen'
import { readDeposit, readHandOver } from '../depositToPay'
import { freeForCall } from '../fees'
import { encodeSpendingAddress } from '../spendingAddress'

const W = encodeMuxedContract(StrKey.encodeContract(Buffer.alloc(32, 7)), 104n)
const M = encodeSpendingAddress(StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 9)), 104n)

it('is open on both networks, on mainnet for addresses on the spending account alone', () => {
  expect(DEPOSITS_ON_MAINNET).toBe(true)
  expect(CONTRACT_ADDRESSES_ON_MAINNET).toBe(false)
  expect([depositsAreOpen('mainnet'), depositsAreOpen('testnet')]).toEqual([true, true])
  expect(depositsAreOpen('mainnet', false)).toBe(false)
  expect(depositsAreOpen('testnet', false)).toBe(true)
})

it('reads a mainnet link of an M address wherever it is opened, and none of a W address', () => {
  const query = 'n=mainnet&asset=XLM&amount=5'
  for (const [address, ok] of [[M, true], [W, false]] as const) {
    expect(readPayLink(address, query).ok).toBe(ok)
    expect(readDeposit(`https://app.useveilapp.xyz/pay/${address}?${query}`, 'mainnet')).toMatchObject({ ok })
    expect(readHandOver(new URLSearchParams(`to=${address}&${query}`), 'mainnet')).toMatchObject({ ok })
  }
  expect(readPayLink(W, query)).toMatchObject({ reason: expect.stringMatching(/Do not pay it\. Ask for a new link/) })
})

// Send had these on testnet before mainnet had numbers of its own.
it('keeps testnet’s own numbers as they were', () => {
  const { bid, margin, mostFee, room, mostAtOnce, realMoney, ownerLooksMs, payerLooksMs } = DEPOSIT_NETWORKS.testnet
  expect([bid({ sorobanInclusionFee: { p99: '9999999' } }), margin(10_000_000), mostFee, room, mostAtOnce, realMoney, ownerLooksMs, payerLooksMs]).toEqual([1_000_000, 0, null, freeForCall(), null, false, 6_000, 3_000])
})
