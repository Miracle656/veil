/** The sheet for what a connected app asks for: the whole of it is there before anything can be approved. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

const mockRead = jest.fn()
const mockAnswer = jest.fn(async (..._asked: unknown[]) => undefined)
jest.mock('../../lib/walletConnect', () => ({
  getWalletConnectClient: async () => ({}),
  getWalletConnectSessions: () => [{ topic: 't', peer: { name: 'A shop' } }],
  handleSignXdrRequest: (...asked: unknown[]) => mockAnswer(...asked),
  readRequest: () => mockRead(),
}))
jest.mock('../../lib/passkeyAuth', () => ({ requirePasskey: async () => undefined }))
jest.mock('../../hooks/useSessionWallet', () => ({ useSessionWallet: () => null }))
jest.mock('../../hooks/useWalletSetup', () => ({ useWalletSetup: () => null }))

import { WalletConnectApprovalModal } from '../WalletConnectApprovalModal'

const contract = StrKey.encodeContract(Buffer.alloc(32, 3))
const token = StrKey.encodeContract(Buffer.alloc(32, 4))
const to = Keypair.random().publicKey()
const event = { id: 1, topic: 't', params: {} }
const approve = () => screen.queryByRole('button', { name: 'Approve' }) as HTMLButtonElement | null
const said = () => screen.getByRole('dialog').textContent!
async function ask() {
  render(<WalletConnectApprovalModal />)
  await act(async () => { window.dispatchEvent(new CustomEvent('wc:request', { detail: event })) })
}
beforeEach(() => jest.clearAllMocks())
afterEach(cleanup)

it('shows the sum, the coin, the whole receiver, the contract and every call, and approves exactly that', async () => {
  let read!: (reading: unknown) => void
  mockRead.mockReturnValue(new Promise((resolve) => { read = resolve }))
  await ask()
  expect(approve()!.disabled).toBe(true)
  await act(async () => read({
    is: 'call', contract, method: 'buy', args: ['7'], digest: 'as-shown',
    movements: [
      { token, code: 'USDC', from: 'wallet', to, raw: 9_990_000_000n, amount: '999' },
      { token, code: null, from: 'wallet', to, raw: 5n, amount: null },
    ],
    approvals: [{ signer: 'wallet', calls: [{ depth: 0, contract, method: 'buy', args: ['7'] }, { depth: 1, contract: token, method: 'transfer', args: ['a', to, '9990000000'] }] }],
  }))
  for (const part of ['A shop', contract, 'buy(7)', '999 USDC from your wallet, sent to', to, '5 units of an unverified token', token, 'transfer(']) expect(said()).toContain(part)
  await act(async () => { fireEvent.click(approve()!) })
  expect(mockAnswer).toHaveBeenCalledWith(event, 'as-shown')
})

it('says that it cannot tell what a call takes when no payment is read in it', async () => {
  mockRead.mockResolvedValue({ is: 'call', contract, method: 'close', args: [to], digest: 'd', movements: [], approvals: [{ signer: 'wallet', calls: [{ depth: 0, contract, method: 'close', args: [to] }] }] })
  await ask()
  expect(said()).toContain('Veil cannot tell whether this takes money from you')
  expect(said()).not.toContain('does not take any money')
})

it('shows a message whole', async () => {
  mockRead.mockResolvedValue({ is: 'message', text: 'I owe you 100' })
  await ask()
  expect(said()).toContain('I owe you 100')
})

it('has no approval for what this wallet does not sign, and says why', async () => {
  mockRead.mockRejectedValue(new Error('This call would change your wallet itself.'))
  await ask()
  expect(said()).toContain('This call would change your wallet itself.')
  expect(approve()).toBeNull()
  expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy()
})
