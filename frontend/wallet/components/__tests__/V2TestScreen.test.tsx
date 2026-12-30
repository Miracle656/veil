/** The v2 wallet's page, step by step, with a stand-in for the network. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
// @stellar/stellar-sdk needs these at module load; jsdom omits them.
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, within } from '@testing-library/react'

import { V2Test } from '../../app/v2-test/V2Test'

jest.mock('../../lib/testnetStorage', () => ({ storageIsDear: async () => false }))
jest.mock('../../lib/v2/passkey', () => ({
  walletPasskey: () => ({ credentialId: new Uint8Array(), publicKey: new Uint8Array(65), source: 'wallet' }),
  createTestPasskey: jest.fn(),
}))
const mockReceipt = (id: string) => ({ hash: id.repeat(32), feeXlm: 0.01, instructions: 0, txBytes: 0, paidBy: 'GVEIL' })
const mockWallet = { address: 'C'.padEnd(56, 'W'), deploy: mockReceipt('aa'), keygenMs: 1 }
const mockPaid = { receipt: mockReceipt('bb'), signMs: 1, balanceXlm: 19, spentXlm: 1 }
jest.mock('../../lib/v2/test', () => ({
  FUND_XLM: 20,
  ALLOWANCE_XLM: 1.5,
  NoPrfError: class NoPrfError extends Error {},
  startSession: async () => ({ relay: {} }),
  checkPasskey: jest.fn(),
  createMainAccount: jest.fn(),
  payFromMain: jest.fn(),
  grantAllowance: jest.fn(async () => mockReceipt('cc')),
  useAllowance: jest.fn(),
}))
const network = jest.requireMock('../../lib/v2/test') as Record<'checkPasskey' | 'createMainAccount' | 'payFromMain' | 'useAllowance', jest.Mock>

const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })))
const step = (id: string) => screen.getByTestId(`step-${id}`)
const heading = () => document.querySelector('[data-area=form] h2')!.textContent
/** The buttons that do something, not those of the list. */
const offered = () => within(document.querySelector<HTMLElement>('[data-area=form]')!).getAllByRole('button').map(({ textContent }) => textContent)

beforeEach(async () => {
  network.checkPasskey.mockResolvedValue({ prf: true, twoOutputs: true, promptMs: 1 })
  network.createMainAccount.mockResolvedValue(mockWallet)
  network.payFromMain.mockResolvedValue(mockPaid)
  render(<V2Test />)
  await press('Use my Veil passkey')
})

// Breaks: the page stops after a step with nothing to press, or offers one before what it builds on.
it('goes from one step to the next, and keeps what came of each', async () => {
  expect(heading()).toBe('1. Check the passkey')
  await press('Check it')
  expect(offered()).toEqual(['Create the wallet', '1. Check the passkey, once more'])
  await press('Create the wallet')
  await press('Pay 1 XLM')
  expect(heading()).toBe('Paid, with no fee from the wallet')
  expect(offered()).toEqual(['Allow 1.5 XLM a day', '3. Pay from it, once more'])

  expect(within(step('main')).getByRole('link').getAttribute('href')).toBe(`https://stellar.expert/explorer/testnet/tx/${mockWallet.deploy.hash}`)
  expect(within(step('use')).queryByRole('button')).toBeNull()
  await press('Step 2: Create the wallet')
  expect(heading()).toBe('The wallet is there')
  expect(offered()).toEqual(['Allow 1.5 XLM a day'])
})

// Breaks: somebody whose passkey can't make keys is sent on to steps that can only fail.
it('asks for another passkey when this one can’t make keys', async () => {
  network.checkPasskey.mockResolvedValue({ prf: false, twoOutputs: false, promptMs: 1 })
  await press('Check it')
  expect(heading()).toBe('This passkey can’t do it')
  expect(screen.getByRole('alert').textContent).toContain('Google Password Manager')
  await press('Choose another passkey')
  expect(heading()).toBe('Choose a passkey')
  expect(step('check').dataset.status).toBe('idle')
})

// Breaks: a fee that the wallet paid, or a helper that got past its limit, is shown as a success.
it.each([
  ['payMain', () => network.payFromMain.mockResolvedValue({ ...mockPaid, spentXlm: 1.25 }), ['Pay 1 XLM'], '0.25 XLM: please report this'],
  ['use', () => network.useAllowance.mockResolvedValue({ receipt: mockReceipt('dd'), overLimitRefused: false, selfGrantRefused: true }), ['Allow 1.5 XLM a day', 'Let it try'], 'It went through: please report this'],
])('says that %s failed when the network did what it must not', async (id, happens, buttons, said) => {
  happens()
  await press('Check it')
  await press('Create the wallet')
  if (id === 'use') await press('Pay 1 XLM')
  for (const name of buttons) await press(name)
  expect(heading()).toBe('That should not have happened')
  expect(screen.getByRole('alert').textContent).toContain('Please report it')
  expect(step(id).dataset.status).toBe('failed')
  expect(step(id).textContent).toContain('It did not work.')
  screen.getByText(said)
})

// Breaks: after an error the page waits for ever, or the wallet can't be made any more.
it('says what went wrong, and tries again', async () => {
  network.createMainAccount.mockRejectedValueOnce(new Error('The network did not answer.'))
  await press('Check it')
  await press('Create the wallet')
  expect(screen.getByRole('alert').textContent).toBe('The network did not answer.')
  expect(offered()).toEqual(['Try again', 'Start over'])
  await press('Try again')
  expect(heading()).toBe('The wallet is there')
})
