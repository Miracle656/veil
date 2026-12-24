import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { render, screen } from '@testing-library/react'

import { Job, Stage, WholeAddress } from '../ui/Job'

const at = (step: 'form' | 'check' | 'done') => (
  <Job title={<h1>Send money</h1>} step={step}>
    {step === 'form' ? (
      <form>
        <h2>Your payment</h2>
        <input aria-label="Amount" />
      </form>
    ) : (
      <Stage is={step} title={step === 'check' ? 'Check it, then sign' : 'Sent'} amount="12.5" unit="USDC" />
    )}
  </Job>
)

describe('Job', () => {
  it('moves the keyboard to each new step, and leaves it alone on the first', () => {
    const { rerender } = render(at('form'))
    expect(document.activeElement).toBe(document.body)

    rerender(at('check'))
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Check it, then sign' }))

    rerender(at('done'))
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Sent' }))
  })

  it('does not take the keyboard away when the same step is drawn again', () => {
    const { rerender } = render(at('check'))
    rerender(at('form'))
    screen.getByLabelText('Amount').focus()

    rerender(at('form'))
    expect(document.activeElement).toBe(screen.getByLabelText('Amount'))
  })
})

it('writes a whole address in fours, and copies it without gaps', () => {
  const address = 'G' + 'ABCDEFG2'.repeat(6) + 'WXYZ234'
  const { container } = render(<WholeAddress value={address} />)
  expect(container.textContent).toBe(address)
  expect(container.querySelectorAll('.veil-address > span')).toHaveLength(14)
})
