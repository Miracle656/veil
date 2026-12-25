/**
 * An app that is connected through WalletConnect is answered by the wallet's own
 * contract. When that takes no approval from this website, it is said before the
 * camera, an app or the passkey is asked for anything.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrKey } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }) }))
jest.mock('jsqr', () => () => null)
let mockProposal: object | null = null
const mockConnect = { pair: jest.fn(), approveSession: jest.fn(), rejectSession: jest.fn() }
jest.mock('../../hooks/useWalletConnect', () => ({ useWalletConnect: () => ({ ...mockConnect, sessions: [], isReady: true, pendingProposal: mockProposal }) }))
const mockAnswer = jest.fn(async () => undefined)
const mockRespond = jest.fn(async () => undefined)
jest.mock('../../lib/walletConnect', () => ({
  getWalletConnectClient: async () => ({ respondSessionRequest: mockRespond }),
  getWalletConnectSessions: () => [],
  handleSignXdrRequest: () => mockAnswer(),
  readRequest: async () => ({ is: 'question' }),
}))
const mockPasskey = jest.fn(async () => undefined)
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: () => mockPasskey() }))
let mockSetup: () => Promise<string> = async () => 'android-app'
jest.mock('../../lib/walletDeployment', () => ({ ...jest.requireActual('../../lib/walletDeployment'), getWalletSetup: () => mockSetup() }))

import DappsPage from '../../app/dapps/page'
import { walletSession } from '../../lib/walletStorage'
import { ConnectDAppModal } from '../ConnectDAppModal'
import { WalletConnectApprovalModal } from '../WalletConnectApprovalModal'

const camera = jest.fn(async () => { throw new Error('No camera here.') })
const text = () => document.body.textContent!.replace(/ /g, ' ')
const button = (name: string) => screen.queryByRole('button', { name }) as HTMLButtonElement | null
const ELSEWHERE = ['android-app', 'another-passkey', 'other-settings']

beforeEach(() => {
  jest.clearAllMocks()
  mockProposal = null
  mockSetup = async () => 'android-app'
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: camera } })
  walletSession.setItem('invisible_wallet_address', StrKey.encodeContract(Buffer.alloc(32, 5)))
})
afterEach(() => { cleanup(); sessionStorage.clear() })

const openDialog = () => act(async () => { render(<ConnectDAppModal isOpen onClose={() => {}} />) })
const ask = async () => {
  await act(async () => { render(<WalletConnectApprovalModal />) })
  await act(async () => { window.dispatchEvent(new CustomEvent('wc:request', { detail: { id: 7, topic: 'x', params: { request: {} } } })) })
}

it.each(ELSEWHERE)('is not offered on the page of apps, which says why (%s)', async (setup) => {
  mockSetup = async () => setup
  await act(async () => { render(<DappsPage />) })
  await waitFor(() => expect(screen.getByRole('note').textContent).toContain('nothing that an app asks for can be approved on this website.'))
  expect(button('Connect dApp')).toBeNull()
  expect(text()).not.toContain('you approve it here')
})

it.each(ELSEWHERE)('the dialog says so, and asks for no camera (%s)', async (setup) => {
  mockSetup = async () => setup
  await openDialog()
  await waitFor(() => expect(screen.getByRole('note').textContent).toContain('nothing that an app asks for can be approved on this website.'))
  expect(button('Scan QR')).toBeNull()
  expect(camera).not.toHaveBeenCalled()
})

it('the dialog can only refuse an app that asked before', async () => {
  mockProposal = { id: 1 }
  await openDialog()
  await waitFor(() => expect(screen.getByRole('note')).toBeTruthy())
  expect(button('Approve')).toBeNull()
  await act(async () => { fireEvent.click(button('Reject')!) })
  expect(mockConnect.rejectSession).toHaveBeenCalledTimes(1)
  expect(mockConnect.approveSession).not.toHaveBeenCalled()
})

// Breaks: the passkey is asked first, and the refusal comes after.
it('what a connected app asks for has no approval, and the app is answered', async () => {
  await ask()
  await waitFor(() => expect(screen.getByRole('note').textContent).toContain('this cannot be approved on this website.'))
  expect(button('Approve')).toBeNull()
  await act(async () => { fireEvent.click(button('Reject')!) })
  expect(mockRespond).toHaveBeenCalledTimes(1)
  expect(mockPasskey).not.toHaveBeenCalled()
})

it('nothing can be approved while the wallet is read, and a wallet of this website goes on as before', async () => {
  let say!: (setup: string) => void
  mockSetup = () => new Promise((resolve) => { say = resolve })
  await ask()
  expect(button('Approve')!.disabled).toBe(true)
  await act(async () => say('this-website'))
  await act(async () => { fireEvent.click(button('Approve')!) })
  expect(mockPasskey).toHaveBeenCalledTimes(1)
  expect(mockAnswer).toHaveBeenCalledTimes(1)
  cleanup()
  mockSetup = async () => 'this-website'
  await openDialog()
  await waitFor(() => expect(camera).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('note')).toBeNull()
  cleanup()
  await act(async () => { render(<DappsPage />) })
  expect(button('Connect dApp')).toBeTruthy()
  expect(text()).toContain('When it asks to connect, you approve it here, and only the wallet can sign for you.')
})
