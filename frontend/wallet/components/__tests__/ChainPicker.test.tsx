import * as React from 'react'
Object.assign(globalThis, { React })

import { fireEvent, render, screen, within } from '@testing-library/react'

import { ChainPicker } from '../defi/ChainPicker'
import { BASE_SEPOLIA, SOURCE_CHAINS } from '../../lib/cctpChains'
import type { DeliveryInfo } from '../../lib/cctpDeposit'

// jsdom has <dialog> but not its methods.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})

const info: DeliveryInfo = {
  relayer: 'G',
  network: 'testnet',
  sources: SOURCE_CHAINS.map(({ name, domain, fast }) => ({ name, domain, fastFeeBps: fast ? 1.3 : null })),
}

function open(props: Partial<React.ComponentProps<typeof ChainPicker>> = {}) {
  const onPick = jest.fn()
  const onClose = jest.fn()
  const view = render(<ChainPicker open current={BASE_SEPOLIA} info={info} onPick={onPick} onClose={onClose} {...props} />)
  return { ...view, onPick, onClose, dialog: screen.getByRole('dialog', { name: 'Where is your USDC?' }) }
}
const chain = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })

describe('ChainPicker', () => {
  it('offers every source chain with its own mark, and starts on the chosen one', () => {
    const { dialog } = open()
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(SOURCE_CHAINS.length)
    for (const { name } of SOURCE_CHAINS) expect(chain(name).querySelectorAll('svg path').length).toBeGreaterThan(0)
    expect(chain('Base Sepolia').getAttribute('aria-current')).toBe('true')
    expect(document.activeElement).toBe(chain('Base Sepolia'))
  })

  it("shows Circle's fee as a percentage, and none where Circle takes none", () => {
    open()
    expect(chain('Arbitrum Sepolia').textContent).toContain('0.013% fee')
    expect(chain('Polygon Amoy').textContent).toContain('No fee')
  })

  it('claims no fee it does not know', () => {
    const { rerender, onPick, onClose } = open({ info: undefined })
    expect(chain('Arbitrum Sepolia').textContent).toBe('Arbitrum Sepolia')
    // Circle quotes no Fast: the transfer is free and slow, so the time is what to say.
    rerender(<ChainPicker open current={BASE_SEPOLIA} info={null} onPick={onPick} onClose={onClose} />)
    expect(chain('Linea Sepolia').textContent).toBe('Linea Sepolia6 to 32 hours')
  })

  it('says which chains a real transfer has come from', () => {
    const { dialog } = open()
    expect(dialog.textContent).toContain('Veil has delivered real transfers from Base Sepolia.')
    expect(dialog.textContent).toContain('still to be tested')
  })

  it('hands over the chain picked', () => {
    const { onPick } = open()
    fireEvent.click(chain('OP Sepolia'))
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ name: 'OP Sepolia', domain: 2 }))
  })

  it('closes from the button and from a click outside, and not from a click inside', () => {
    const { dialog, onClose, onPick } = open()
    fireEvent.click(screen.getByText(/Pick the chain your EVM wallet/))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(dialog)
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(onPick).not.toHaveBeenCalled()
  })
})
