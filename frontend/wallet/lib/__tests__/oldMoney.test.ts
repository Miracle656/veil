/** Money that arrives at a spending address used before: it is found, and brought over whole. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })
import { Account, Keypair, type Transaction } from '@stellar/stellar-sdk'

const mockPasskey = jest.fn(async () => undefined)
jest.mock('../passkeyAuth', () => ({ requirePasskey: () => mockPasskey() }))
const mockHorizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => mockHorizon) } }
})

import { getNetworkName } from '../network'
import { keepOldKey } from '../oldKeys'
import { bringOver, moneyAtOldAddresses } from '../oldMoney'
import { walletLocal } from '../walletStorage'

const old = Keypair.random()
const now = Keypair.random().publicKey()
const wallet = `C${'A'.repeat(55)}`
/** What each account holds, in XLM. One that is not here is not on Stellar. */
let onStellar: Record<string, string>
const sent = (): Transaction => mockHorizon.submitTransaction.mock.calls[0][0]

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletLocal.setItem('invisible_wallet_address', wallet)
  onStellar = {}
  mockHorizon.loadAccount.mockImplementation(async (address: string) => {
    if (!(address in onStellar)) throw { response: { status: 404 } }
    return Object.assign(new Account(address, '1'), { balances: [{ asset_type: 'native', balance: onStellar[address] }] })
  })
  mockHorizon.submitTransaction.mockResolvedValue({ hash: 'ab'.repeat(32) })
  expect(keepOldKey(old)).toBe(true)
})

it('is found once the address is on Stellar, for the wallet it belongs to', async () => {
  expect(await moneyAtOldAddresses(now)).toEqual([])
  onStellar[old.publicKey()] = '25.0000000'
  expect(await moneyAtOldAddresses(now)).toEqual([{ network: getNetworkName(), address: old.publicKey(), xlm: '25.0000000' }])
  expect(await moneyAtOldAddresses(old.publicKey())).toEqual([])
  walletLocal.setItem('invisible_wallet_address', `C${'B'.repeat(55)}`)
  expect(await moneyAtOldAddresses(now)).toEqual([])
})

it('is brought over whole to the account in use', async () => {
  onStellar = { [old.publicKey()]: '25.0000000', [now]: '3.0000000' }
  const [found] = await moneyAtOldAddresses(now)
  await bringOver(found, now)
  expect(mockPasskey).toHaveBeenCalledTimes(1)
  expect(sent().source).toBe(old.publicKey())
  expect(sent().operations).toMatchObject([{ type: 'accountMerge', destination: now }])
  expect(old.verify(sent().hash(), sent().signatures[0].signature())).toBe(true)
})

it('opens the account in use with it when that is not on Stellar yet', async () => {
  onStellar = { [old.publicKey()]: '25.0000000' }
  const [found] = await moneyAtOldAddresses(now)
  await bringOver(found, now)
  const [opens, merges] = sent().operations as unknown as [{ type: string; startingBalance: string; destination: string }, { type: string }]
  expect(opens).toMatchObject({ type: 'createAccount', destination: now })
  // All of it but the 1 XLM that the merge brings after it, and the network's fee.
  expect(Math.round(Number(opens.startingBalance) * 1e7) + 10_000_000 + Number(sent().fee)).toBe(250_000_000)
  expect(merges.type).toBe('accountMerge')

  onStellar = { [old.publicKey()]: '1.5000000' }
  await expect(bringOver(found, now)).rejects.toThrow(/too little to open your spending account .* Nothing was moved\./)
})
