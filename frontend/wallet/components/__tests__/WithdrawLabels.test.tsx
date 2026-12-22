/** Withdraw and Deposit: every field is found by its label, and the Withdraw errors are read out. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Account, Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: async () => {} }))
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
const mockDiscover = jest.fn()
const mockInitiateDeposit = jest.fn()
jest.mock('../../lib/sep24', () => ({
  ...jest.requireActual('../../lib/sep24'),
  discoverAnchorInfo: (domain: string) => mockDiscover(domain),
  getSep10Jwt: async () => 'jwt',
  initiateDeposit: (...args: unknown[]) => mockInitiateDeposit(...args),
  initiateWithdraw: async () => ({ id: 'w1', url: 'about:blank' }),
  getTransactionStatus: async () => ({ id: 'w1', status: 'incomplete' }),
}))
const horizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn() }
jest.mock('@veil/testnet-fees', () => ({
  assembleCall: (tx: unknown) => tx,
  signCall: (tx: unknown) => tx,
  tooDearMessage: () => null,
}))
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import WithdrawPage from '../../app/withdraw/page'
import { DepositModal } from '../DepositModal'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const spending = Keypair.random()
const WALLET = 'C' + 'A'.repeat(55)
const ANCHORS_BEFORE = process.env.NEXT_PUBLIC_SEP24_ANCHORS

/** The label element whose text is exactly `text`. */
const labelNamed = (text: string | RegExp) => screen.getByText(text, { selector: 'label' }) as HTMLLabelElement

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletSession.setItem('veil_signer_secret', spending.secret())
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  horizon.loadAccount.mockImplementation(async () => Object.assign(new Account(spending.publicKey(), '1'), {
    balances: [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }],
    subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  }))
  mockDiscover.mockResolvedValue({ transferServerUrl: 'https://anchor.example', webAuthEndpoint: '', networkPassphrase: '', homeDomain: '' })
  mockInitiateDeposit.mockResolvedValue({ id: 'd1', url: 'about:blank' })
})
afterEach(() => {
  cleanup()
  if (ANCHORS_BEFORE === undefined) delete process.env.NEXT_PUBLIC_SEP24_ANCHORS
  else process.env.NEXT_PUBLIC_SEP24_ANCHORS = ANCHORS_BEFORE
})

describe('Withdraw page', () => {
  const open = async () => {
    render(<WithdrawPage />)
    await screen.findByRole('option', { name: /50\.0000 available/ })
  }

  it('finds Asset, Amount and Anchor by their labels', async () => {
    await open()

    const asset = screen.getByLabelText('Asset')
    expect(asset.tagName).toBe('SELECT')
    expect((asset as HTMLSelectElement).value).toBe('XLM|')

    const amount = screen.getByLabelText(/^Amount/)
    expect(amount.tagName).toBe('INPUT')
    expect(amount.getAttribute('type')).toBe('number')

    const anchor = screen.getByLabelText('Anchor')
    expect(anchor.tagName).toBe('INPUT')
    expect(anchor.getAttribute('placeholder')).toBe('testanchor.stellar.org')

    // Three different fields, each with its own id.
    expect(new Set([asset.id, amount.id, anchor.id]).size).toBe(3)
  })

  it('moves the focus to the field when its label is clicked', async () => {
    const user = userEvent.setup()
    await open()

    await user.click(labelNamed('Asset'))
    expect(document.activeElement).toBe(screen.getByLabelText('Asset'))

    await user.click(labelNamed(/^Amount/))
    expect(document.activeElement).toBe(screen.getByLabelText(/^Amount/))

    await user.click(labelNamed('Anchor'))
    expect(document.activeElement).toBe(screen.getByLabelText('Anchor'))
  })

  it('keeps the Amount label connected when it names the asset', async () => {
    await open()
    expect(labelNamed(/^Amount/).textContent).toBe('Amount (XLM)')
    expect(screen.getByLabelText('Amount (XLM)')).toBe(screen.getByLabelText(/^Amount/))
  })

  it('reads a form error out as an alert', async () => {
    await open()
    expect(screen.queryByRole('alert')).toBeNull()

    // The whole balance: nothing would be left for the reserve.
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '50' } })
    fireEvent.change(screen.getByLabelText('Anchor'), { target: { value: 'anchor.example' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })) })

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toMatch(/^Withdrawing 50 XLM would leave less than .* XLM for the base reserve\.$/)
    expect(mockDiscover).not.toHaveBeenCalled()
    // Still on the form: the fields are there to correct.
    expect(screen.getByLabelText(/^Amount/)).toBeTruthy()
  })

  it('reads the error on the "Something went wrong" screen out as an alert', async () => {
    mockDiscover.mockRejectedValue(new Error('The anchor did not answer.'))
    await open()

    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('Anchor'), { target: { value: 'anchor.example' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })) })

    await screen.findByText('Something went wrong')
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('The anchor did not answer.')
  })
})

describe('Deposit modal', () => {
  const open = () => render(<DepositModal mode="deposit" walletAddress={WALLET} onClose={() => {}} />)

  it('finds Anchor and Asset by their labels when there are two anchors', () => {
    process.env.NEXT_PUBLIC_SEP24_ANCHORS = 'alpha-anchor.example, beta-anchor.example'
    open()

    const anchor = screen.getByLabelText('Anchor') as HTMLSelectElement
    expect(anchor.tagName).toBe('SELECT')
    expect(Array.from(anchor.options).map(o => o.value)).toEqual(['alpha-anchor.example', 'beta-anchor.example'])

    const asset = screen.getByLabelText('Asset') as HTMLSelectElement
    expect(asset.tagName).toBe('SELECT')
    expect(Array.from(asset.options).map(o => o.value)).toEqual(['USDC', 'XLM'])

    expect(anchor.id).not.toBe(asset.id)
  })

  it('moves the focus to the field when its label is clicked', async () => {
    process.env.NEXT_PUBLIC_SEP24_ANCHORS = 'alpha-anchor.example, beta-anchor.example'
    const user = userEvent.setup()
    open()

    await user.click(labelNamed('Anchor'))
    expect(document.activeElement).toBe(screen.getByLabelText('Anchor'))

    await user.click(labelNamed('Asset'))
    expect(document.activeElement).toBe(screen.getByLabelText('Asset'))
  })

  it('uses the anchor chosen through the labelled field', async () => {
    process.env.NEXT_PUBLIC_SEP24_ANCHORS = 'alpha-anchor.example, beta-anchor.example'
    const user = userEvent.setup()
    open()

    await user.selectOptions(screen.getByLabelText('Anchor'), 'beta-anchor.example')
    await user.selectOptions(screen.getByLabelText('Asset'), 'XLM')
    const start = screen.getAllByRole('button').find(b => b.className.includes('btn-gold'))!
    await act(async () => { fireEvent.click(start) })

    await waitFor(() => expect(mockDiscover).toHaveBeenCalledWith('beta-anchor.example'))
    await waitFor(() => expect(mockInitiateDeposit).toHaveBeenCalled())
    expect(mockInitiateDeposit.mock.calls[0][1]).toEqual({ assetCode: 'XLM', account: WALLET })
  })

  it('shows only the Asset field with one anchor, still labelled', () => {
    process.env.NEXT_PUBLIC_SEP24_ANCHORS = 'alpha-anchor.example'
    open()

    expect(screen.queryByLabelText('Anchor')).toBeNull()
    expect(screen.getByLabelText('Asset').tagName).toBe('SELECT')
  })

  it('gives two open sheets different ids', () => {
    process.env.NEXT_PUBLIC_SEP24_ANCHORS = 'alpha-anchor.example, beta-anchor.example'
    render(
      <>
        <DepositModal mode="deposit" walletAddress={WALLET} onClose={() => {}} />
        <DepositModal mode="withdraw" walletAddress={WALLET} onClose={() => {}} />
      </>,
    )
    const ids = [...screen.getAllByLabelText('Anchor'), ...screen.getAllByLabelText('Asset')].map(el => el.id)
    expect(ids).toHaveLength(4)
    expect(new Set(ids).size).toBe(4)
  })
})
