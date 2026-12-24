import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
// @stellar/stellar-sdk needs these at module load; jsdom omits them.
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

import { ActivityLog, OWN_LIST, type Entry } from '../agentLimits/ActivityLog'
import { AgentBar } from '../agentLimits/AgentBar'
import { AgentPanel, Assistant } from '../agentLimits/AgentPanel'
import { AllowForm, AllowPanel } from '../agentLimits/AllowPanel'
import { SHOP_NAMES, type Shop } from '../../lib/v2/agentLimits'

const mockDear = jest.fn(async () => false)
jest.mock('../../lib/testnetStorage', () => ({ storageIsDear: () => mockDear() }))

const shops: Shop[] = SHOP_NAMES.map((name) => ({ name, address: Keypair.random().publicKey() }))
const [cafe, bookshop, market] = shops
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const key = { limitXlm: 3, removed: false }

describe('AllowForm', () => {
  it('waits for a test wallet', () => {
    const onGrant = jest.fn()
    const { rerender } = render(<AllowForm ready={false} busy={null} problem={null} onGrant={onGrant} />)
    expect(button('Give the agent its key').disabled).toBe(true)
    screen.getByText('Make the test wallet first.')
    rerender(<AllowForm ready busy={null} problem={null} onGrant={onGrant} />)
    fireEvent.click(button('Give the agent its key'))
    expect(onGrant).toHaveBeenCalledWith(5, ['Cafe'])
  })

  it('gives the limit and the shops that were picked', () => {
    const onGrant = jest.fn()
    render(<AllowForm ready busy={null} problem={null} onGrant={onGrant} />)
    fireEvent.change(screen.getByLabelText('Daily limit'), { target: { value: '2.5' } })
    fireEvent.click(button('Market'))
    fireEvent.click(button('Cafe'))
    fireEvent.click(button('Give the agent its key'))
    expect(onGrant).toHaveBeenCalledWith(2.5, ['Market'])
  })

  it('says what is wrong, and gives no key meanwhile', () => {
    render(<AllowForm ready busy={null} problem={null} onGrant={jest.fn()} />)
    fireEvent.change(screen.getByLabelText('Daily limit'), { target: { value: '99' } })
    screen.getByText(/^At most 15 XLM a day/)
    fireEvent.click(button('Cafe'))
    screen.getByText('Pick at least one shop.')
    expect(button('Give the agent its key').disabled).toBe(true)
  })
})

describe('AllowPanel', () => {
  function open(props: Partial<React.ComponentProps<typeof AllowPanel>> = {}) {
    const onChange = jest.fn().mockResolvedValue(true)
    const onReadAgain = jest.fn()
    const view = render(
      <AllowPanel
        agentKey={key}
        spent={1}
        shops={shops}
        list={[cafe.address]}
        unread={false}
        listContract="C"
        busy={null}
        problem={null}
        onChange={onChange}
        onTakeAway={jest.fn()}
        onReadAgain={onReadAgain}
        {...props}
      />,
    )
    return { ...view, onChange, onReadAgain }
  }

  it('lists who may be paid as the contract holds it, and the other shops apart', () => {
    const { onChange } = open()
    const listed = within(screen.getByTestId('recipient-list')).getAllByRole('listitem')
    expect(listed.map((row) => row.getAttribute('data-address'))).toEqual([cafe.address])
    fireEvent.click(button('Remove Cafe'))
    fireEvent.click(button('Add Bookshop'))
    expect(onChange.mock.calls.map(([what, address]) => [what, address])).toEqual([
      ['remove', cafe.address],
      ['add', bookshop.address],
    ])
  })

  it('shows the list as still to come until it is read, and says when it could not be', () => {
    const { container, rerender, onReadAgain } = open({ list: null })
    expect(container.querySelectorAll('.skeleton').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('recipient-list')).toBeNull()
    rerender(
      <AllowPanel
        agentKey={key} spent={0} shops={shops} list={null} unread listContract="C" busy={null} problem={null}
        onChange={jest.fn()} onTakeAway={jest.fn()} onReadAgain={onReadAgain}
      />,
    )
    expect(container.querySelectorAll('.skeleton')).toHaveLength(0)
    fireEvent.click(button('Try again'))
    expect(onReadAgain).toHaveBeenCalledTimes(1)
  })

  it('keeps the list it last read, says it may be old, and claims no amount', () => {
    const { container, onReadAgain } = open({ unread: true, spent: null })
    screen.getByText(/may be out of date/)
    expect(container.textContent).toContain('— of 3 XLM spent')
    expect(within(screen.getByTestId('recipient-list')).getAllByRole('listitem')).toHaveLength(1)
    fireEvent.click(button('Try again'))
    expect(onReadAgain).toHaveBeenCalledTimes(1)
  })

  it('refuses a muxed address on the page, before any passkey prompt', () => {
    const { onChange } = open()
    const muxed = StrKey.encodeMed25519PublicKey(
      Buffer.concat([StrKey.decodeEd25519PublicKey(market.address), Buffer.alloc(8, 1)]),
    )
    fireEvent.change(screen.getByLabelText('Or any other address'), { target: { value: muxed } })
    fireEvent.click(button('Add this address'))
    screen.getByText(/not the muxed one/)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps a typed address when adding it fails, and clears it once it is on the list', async () => {
    const { onChange } = open()
    const field = screen.getByLabelText<HTMLInputElement>('Or any other address')
    const address = Keypair.random().publicKey()
    fireEvent.change(field, { target: { value: ` ${address} ` } })
    onChange.mockResolvedValueOnce(false)
    await act(async () => void fireEvent.click(button('Add this address')))
    expect(onChange).toHaveBeenLastCalledWith('add', address, 'paste')
    expect(field.value).toContain(address)
    fireEvent.click(button('Add this address'))
    await waitFor(() => expect(field.value).toBe(''))
  })

  it('allows nothing once the key is taken away', () => {
    open({ agentKey: { ...key, removed: true }, list: null })
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    screen.getByText(/^Nothing\./)
  })
})

describe('AgentPanel', () => {
  const entry = (id: number, rest: Partial<Entry>): Entry => ({ id, who: 'Agent', text: '', tone: 'done', ...rest })
  function open(props: Partial<React.ComponentProps<typeof AgentPanel>> = {}) {
    const onTry = jest.fn()
    const onSelfAdd = jest.fn()
    const { unmount } = render(
      <AgentPanel
        shops={shops} list={[cafe.address]} received={{}} unread={false} keyRemoved={false} log={[]} busy={null} step={null} x402 assistantFirst
        onTry={onTry} onSelfAdd={onSelfAdd} {...props}
      >
        {null}
      </AgentPanel>,
    )
    return { onTry, onSelfAdd, unmount }
  }
  const card = (name: string) => screen.getByText(name, { selector: '.veil-shop__name' }).closest('li')!

  it('lets every shop be tried, listed or not: the wallet decides', () => {
    const { onTry } = open()
    expect(card('Cafe').textContent).toContain('On your list')
    expect(card('Market').textContent).toContain('Not on your list')
    fireEvent.click(button('Buy for 1 XLM from Market'))
    fireEvent.click(button('Pays directly'))
    fireEvent.click(button('Pay 1 XLM to Market'))
    expect(onTry.mock.calls).toEqual([[market, 'x402'], [market, 'direct']])
  })

  // Breaks: a visitor's first press on a server without Veil's facilitator is an error.
  it("opens on paying directly without Veil's facilitator, and says so instead of failing at a press", () => {
    const { onTry } = open({ x402: false })
    expect(button('Pays directly').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(button('Pay 1 XLM to Cafe'))
    expect(onTry).toHaveBeenCalledWith(cafe, 'direct')
    fireEvent.click(button('Buys over x402'))
    screen.getByText(/^Buying over x402 is not set up on this server/)
    for (const shop of shops) expect(button(`Buy for 1 XLM from ${shop.name}`).disabled).toBe(true)
    fireEvent.click(button('Pays directly'))
    expect(button('Pay 1 XLM to Cafe').disabled).toBe(false)
  })

  it('opens on x402 with it', () => {
    open()
    expect(button('Buys over x402').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByText(/not set up/)).toBeNull()
  })

  it('says nothing about the list before it is read, or when it could not be', () => {
    const { unmount } = open({ list: null })
    expect(card('Cafe').textContent).not.toMatch(/on your list/i)
    expect(card('Cafe').querySelector('.skeleton')).not.toBeNull()
    unmount()
    open({ list: null, unread: true })
    expect(card('Cafe').textContent).toContain('List not read')
    expect(card('Cafe').querySelector('.skeleton')).toBeNull()
  })

  it("shows each shop's latest outcome on its own card", () => {
    open({
      received: { [cafe.address]: 1 },
      log: [
        entry(2, { about: cafe.address, tone: 'refused', text: 'Cafe was not on the list.' }),
        entry(1, { about: cafe.address, text: 'Paid Cafe 1 XLM.' }),
      ],
    })
    expect(card('Cafe').textContent).toContain('Refused by the wallet. Cafe was not on the list.')
    expect(card('Cafe').textContent).toContain('got 1 XLM')
    expect(card('Cafe').textContent).not.toContain('Paid Cafe')
    expect(card('Cafe').dataset.tone).toBe('refused')
    expect(card('Market').dataset.tone).toBeUndefined()
  })

  it('tries to add a shop the agent may not pay, and shows what came of it', () => {
    const { onSelfAdd } = open({ log: [entry(1, { about: OWN_LIST, tone: 'refused', text: 'Only your passkey changes the list.' })] })
    fireEvent.click(button('Try it: put Bookshop on its own list'))
    expect(onSelfAdd).toHaveBeenCalledWith(bookshop)
    screen.getByText(/Only your passkey changes the list\./)
  })

  it('marks the shop the assistant is buying from', () => {
    open({ busy: 'ask', step: { kind: 'buying', shop: 'Bookshop', note: '' } })
    expect(card('Bookshop').dataset.working).toBe('true')
    expect(card('Cafe').dataset.working).toBe('false')
    expect(button('Buy for 1 XLM from Cafe').disabled).toBe(true)
  })
})

describe('Assistant', () => {
  const ask = () => screen.getByLabelText<HTMLInputElement>('What should the assistant buy?')

  it('keeps the question when it could not finish', async () => {
    const onAsk = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    render(<Assistant x402 ready busy={null} step={null} answer={null} onAsk={onAsk} />)
    fireEvent.click(button('Buy some fresh fruit'))
    await act(async () => void fireEvent.click(button('Ask')))
    expect(onAsk).toHaveBeenCalledWith('Buy some fresh fruit')
    expect(ask().value).toBe('Buy some fresh fruit')
    await act(async () => void fireEvent.click(button('Ask')))
    expect(ask().value).toBe('')
  })

  it('says it cannot buy where x402 is not set up', () => {
    render(<Assistant x402={false} ready busy={null} step={null} answer={null} onAsk={jest.fn()} />)
    screen.getByText('The assistant buys over x402, which is not set up on this server.')
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('offers no question on a server without the assistant', () => {
    render(<Assistant x402 ready={false} busy={null} step={null} answer={null} onAsk={jest.fn()} />)
    screen.getByText('The assistant is not set up on this server.')
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('AgentBar and ActivityLog', () => {
  const figure = (label: string) => screen.getByText(label).nextElementSibling!

  it('says that high fees are test money once, only while storage on testnet is dear', async () => {
    const paid = (id: number): Entry => ({
      id, who: 'You', text: 'Gave the agent a key.', tone: 'done', proof: { hash: 'ab'.repeat(32), feeXlm: 95.1127, byVeil: true },
    })
    const { unmount } = render(<ActivityLog log={[paid(1), paid(2)]} />)
    await act(async () => undefined)
    expect(screen.queryByTestId('test-fees-note')).toBeNull()
    unmount()
    mockDear.mockResolvedValueOnce(true)
    render(<ActivityLog log={[paid(1), paid(2)]} />)
    expect((await screen.findAllByTestId('test-fees-note')).map((note) => note.textContent)).toEqual([
      'These fees are test money. Storing data on the test network costs far more than usual at the moment.',
    ])
  })

  it('claims no figure it has not read', () => {
    const bar = { wallet: 'C'.padEnd(56, 'A'), agentKey: null, spent: 0, veilPays: true }
    const { rerender } = render(<AgentBar {...bar} balance={null} />)
    expect(figure('Balance').querySelector('.skeleton')).not.toBeNull()
    rerender(<AgentBar {...bar} balance={undefined} />)
    expect(figure('Balance').textContent).toBe('—')
    rerender(<AgentBar {...bar} balance={0} />)
    expect(figure('Balance').textContent).toBe('0 XLM')
  })

  it('tells a refusal from a failure, and links what reached the network', () => {
    const hash = 'ab'.repeat(32)
    render(
      <ActivityLog
        log={[
          { id: 2, who: 'Agent', tone: 'refused', text: 'Cafe was not on the list.' },
          { id: 1, who: 'You', tone: 'failed', text: 'Adding Cafe failed: timeout' },
          { id: 0, who: 'You', tone: 'done', text: 'Added Cafe.', proof: { hash, feeXlm: 0.0127, byVeil: true } },
        ]}
      />,
    )
    const [refused, failed, done] = screen.getAllByRole('listitem')
    expect(refused.textContent).toBe('Agent: Refused by the wallet. Cafe was not on the list.')
    expect(failed.textContent).not.toContain('Refused')
    expect(within(done).getByRole('link').getAttribute('href')).toBe(`https://stellar.expert/explorer/testnet/tx/${hash}`)
    expect(done.textContent).toContain('fee 0.0127 XLM, paid by Veil')
  })
})
