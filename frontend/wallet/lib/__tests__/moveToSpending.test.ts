/**
 * @jest-environment jsdom
 *
 * A wallet that came back with its 12 words has a new spending account, which
 * pays the fee of moving money out of the wallet's own address. While nobody
 * has sent it anything it is not on Stellar, and the screen has to say so.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Account, Horizon, Keypair, Networks, NotFoundError, rpc, type Transaction } from '@stellar/stellar-sdk'

import { PHRASE_KEY_ID } from '../feePayer'
import { EMPTY_WALLET_MESSAGE } from '../horizonError'
import { MOVE_NOT_ANSWERED, loadSpendingAccount, moveAssetToSpending } from '../moveToSpending'
import { ensureWalletDeployed } from '../walletDeployment'
import { sweepContractBalance } from '../sweepContractBalance'
import { walletLocal } from '../walletStorage'

jest.mock('../walletDeployment', () => ({ ensureWalletDeployed: jest.fn(), getUsableDeployment: async () => 'deployed' }))
jest.mock('../sweepContractBalance', () => ({ sweepContractBalance: jest.fn() }))
jest.mock('../network', () => ({
  ...jest.requireActual('../network'),
  getNetwork: () => ({ name: 'testnet', horizonUrl: 'https://horizon.example', rpcUrl: 'https://rpc.example', networkPassphrase: Networks.TESTNET }),
}))

const spending = Keypair.random()
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  walletLocal.setItem('veil_signer_secret', spending.secret())
  jest.spyOn(Horizon.Server.prototype, 'loadAccount').mockRejectedValue(new NotFoundError('Not Found', { status: 404 } as never))
})
afterEach(() => void jest.restoreAllMocks())

// Breaks: money is in the wallet's address, and the screen says the wallet has none, or "Account not found".
it('says which account needs a little XLM first, when the words opened a new one', async () => {
  walletLocal.setItem('invisible_wallet_key_id', PHRASE_KEY_ID)
  await expect(loadSpendingAccount()).rejects.toThrow(`Send 2 XLM to ${spending.publicKey()} first`)
})

it('says what it always said to a wallet with a passkey', async () => {
  walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
  await expect(loadSpendingAccount()).rejects.toThrow(EMPTY_WALLET_MESSAGE)
})

// Breaks: a trustline is sent and paid for, and then the screen says that nothing was sent.
it('sends nothing at all when the words are needed again', async () => {
  walletLocal.setItem('invisible_wallet_key_id', PHRASE_KEY_ID)
  const sent = jest.spyOn(Horizon.Server.prototype, 'submitTransaction')
  await expect(moveAssetToSpending({ code: 'USDC', issuer: spending.publicKey(), balance: '2' } as never, 'C')).rejects.toThrow(/needs your 12 words again/)
  expect(Horizon.Server.prototype.loadAccount).not.toHaveBeenCalled()
  expect(sent).not.toHaveBeenCalled()
})

/**
 * A network with one account on it, which takes a transaction only with the next
 * number, as Stellar does. `horizonBehind` is how many ledgers its Horizon is late.
 */
function network(horizonBehind = 0) {
  const on = { sequence: 100n, trusted: false, sent: [] as string[], order: [] as string[] }
  const take = (tx: Transaction, what: string) => {
    if (BigInt(tx.sequence) !== on.sequence + 1n) return false
    on.sequence += 1n
    on.trusted = true
    on.sent.push(tx.hash().toString('hex'))
    on.order.push(what)
    return true
  }
  const horizonAccount = () => Object.assign(new Account(spending.publicKey(), String(on.sequence - BigInt(horizonBehind))), {
    balances: [{ asset_type: 'native', balance: '100.0000000', selling_liabilities: '0' }], subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  })
  jest.spyOn(Horizon.Server.prototype, 'loadAccount').mockImplementation(async () => horizonAccount() as never)
  jest.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async (tx) => {
    if (take(tx as Transaction, 'trustline')) return { hash: 'ab' } as never
    throw Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } } })
  })
  jest.spyOn(rpc.Server.prototype, 'getAccount').mockImplementation(async () => new Account(spending.publicKey(), String(on.sequence)))
  jest.spyOn(rpc.Server.prototype, 'sendTransaction').mockImplementation(async (tx) => {
    const hash = tx.hash().toString('hex')
    if (take(tx as Transaction, 'trustline')) return { status: 'PENDING', hash } as never
    return { status: 'ERROR', hash, errorResult: { result: () => ({ switch: () => ({ name: 'txBadSeq' }) }) } } as never
  })
  jest.spyOn(rpc.Server.prototype, 'getTransaction').mockImplementation(async (hash) => ({ status: on.sent.includes(hash) ? 'SUCCESS' : 'NOT_FOUND' }) as never)
  /** Horizon has the move on the third time it is asked. */
  let asked = 0
  jest.spyOn(Horizon.Server.prototype, 'transactions').mockImplementation(() => ({
    transaction: (hash: string) => ({ call: async () => {
      if (++asked < 3) throw new NotFoundError('Not Found', { status: 404 } as never)
      on.order.push(`Horizon has ${hash}`)
    } }),
  }) as never)
  jest.mocked(sweepContractBalance).mockImplementation(async () => {
    if (!on.trusted) throw new Error('no trustline')
    on.order.push('move')
    return 'moved'
  })
  /** Sets the wallet up, from the spending account. */
  jest.mocked(ensureWalletDeployed).mockImplementation(async () => { on.sequence += 1n; on.order.push('set up') })
  return on
}

describe('a new wallet, that is set up first', () => {
  const usdc = { code: 'USDC', issuer: spending.publicKey(), balance: '2' } as never
  beforeEach(() => walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA'))

  // Breaks: "Request failed with status code 400" at the first press, and it works at the second.
  // Or Home reads its balance before Horizon has the move, and the money is in neither account.
  it.each([[0], [1]])('moves the money at the first press, with Horizon %s ledgers behind', async (behind) => {
    const on = network(behind)
    await expect(moveAssetToSpending(usdc, 'C', async () => {})).resolves.toBe('moved')
    expect(on.order).toEqual(['set up', 'trustline', 'move', 'Horizon has moved'])
  })

  // Breaks: the screen shows the words of the program that asked, which tell nobody what to do.
  it('says in words what is so when Stellar does not answer', async () => {
    network()
    jest.mocked(sweepContractBalance).mockRejectedValue(new Error('Request failed with status code 503'))
    await expect(moveAssetToSpending(usdc, 'C', async () => {})).rejects.toThrow(MOVE_NOT_ANSWERED)
    expect(MOVE_NOT_ANSWERED).not.toMatch(/status code/)
  })
})
