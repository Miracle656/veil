import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Keypair, rpc } from '@stellar/stellar-sdk'

import { ACCOUNT_UNREAD_MESSAGE, EMPTY_TEST_WALLET_MESSAGE, EMPTY_WALLET_MESSAGE, NO_ACCOUNT_YET_MESSAGE, isHorizonNotFound, loadPayingAccount } from '../horizonError'
import { passkeyErrorMessage } from '../passkeyAuth'

describe('a paying account that does not exist', () => {
  const notFound = Object.assign(new Error('Not Found'), { name: 'NotFoundError', response: { status: 404 } })

  it('recognises Horizon saying 404, in either shape', () => {
    expect(isHorizonNotFound(notFound)).toBe(true)
    expect(isHorizonNotFound({ response: { status: 404 } })).toBe(true)
    expect(isHorizonNotFound({ response: { status: 400 } })).toBe(false)
    expect(isHorizonNotFound(new Error('Not Found'))).toBe(false)
    expect(isHorizonNotFound(null)).toBe(false)
  })

  it('says the wallet is empty instead of "Not Found"', async () => {
    await expect(loadPayingAccount(() => Promise.reject(notFound))).rejects.toThrow(EMPTY_WALLET_MESSAGE)
  })

  it('says it in the words of a test wallet where asked', async () => {
    await expect(loadPayingAccount(() => Promise.reject(notFound), EMPTY_TEST_WALLET_MESSAGE)).rejects.toThrow(EMPTY_TEST_WALLET_MESSAGE)
  })

  // Breaks: somebody with money reads that no money has reached their account, because their connection dropped.
  it('does not call an account empty when the SDK only failed to read it', async () => {
    const silent = new rpc.Server('https://rpc.example')
    const { httpClient } = silent as unknown as { httpClient: { post: unknown } }
    httpClient.post = () => Promise.reject(new Error('Network Error'))
    const read = () => silent.getAccount(Keypair.random().publicKey())
    await expect(loadPayingAccount(read, EMPTY_TEST_WALLET_MESSAGE)).rejects.toThrow(ACCOUNT_UNREAD_MESSAGE)
    expect(passkeyErrorMessage(await read().catch((e: unknown) => e))).toBe(ACCOUNT_UNREAD_MESSAGE)
  })

  it('no screen shows "Not Found" as it is', () => {
    expect(passkeyErrorMessage(new Error('Not Found'))).toBe(NO_ACCOUNT_YET_MESSAGE)
  })

  it('passes an account, and any other failure, straight through', async () => {
    await expect(loadPayingAccount(() => Promise.resolve('account'))).resolves.toBe('account')
    const other = new Error('network down')
    await expect(loadPayingAccount(() => Promise.reject(other))).rejects.toBe(other)
  })
})
