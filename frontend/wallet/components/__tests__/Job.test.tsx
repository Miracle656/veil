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

describe('the heading of a new step, in a window of 768 with a bar over each end', () => {
  const brought = jest.fn()
  const { scrollIntoView } = Element.prototype
  const style = document.createElement('style')

  beforeEach(() => {
    brought.mockClear()
    Element.prototype.scrollIntoView = brought
    style.textContent = 'html { scroll-padding-top: 84px; scroll-padding-bottom: 72px; }'
    document.head.append(style)
  })
  afterEach(() => {
    jest.restoreAllMocks()
    Element.prototype.scrollIntoView = scrollIntoView
    style.remove()
  })

  /** Takes the step whose heading, 30 px high, starts at `top`. */
  const comesAt = (top: number) => {
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 30 } as DOMRect)
    const { rerender, unmount } = render(at('form'))
    rerender(at('check'))
    unmount()
  }

  // Breaks: a page is moved under somebody who already sees where they are.
  it.each([84, 300, 666])('is left where it is when it is seen, at %i', (top) => {
    comesAt(top)
    expect(brought).not.toHaveBeenCalled()
  })

  // Breaks: a button far down a phone opens a check whose first words are above the window.
  it.each([-400, 60, 670, 2000])('is brought to the top when it is not, at %i', (top) => {
    comesAt(top)
    expect(brought).toHaveBeenCalledTimes(1)
    expect(brought).toHaveBeenCalledWith({ block: 'start' })
    expect(brought.mock.contexts[0]).toHaveProperty('textContent', 'Check it, then sign')
  })

  it('counts as seen only with the room under it that its page asks for', () => {
    style.textContent += 'h2 { scroll-margin-bottom: 400px; }'
    comesAt(266)
    expect(brought).not.toHaveBeenCalled()
    comesAt(267)
    expect(brought).toHaveBeenCalledTimes(1)
  })

  // Breaks: the browser puts it in the middle of the window by itself, and the page moves twice.
  it('takes the keyboard without a scroll of its own', () => {
    const focus = jest.spyOn(HTMLElement.prototype, 'focus')
    comesAt(300)
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })
})

describe('the heading of a Stage, which is what a screen reader says of a new step', () => {
  const heading = (name: string) => screen.getByRole('heading', { name })

  it('comes with the sum and the first words', () => {
    render(
      <Stage is="check" title="Check it" amount="12.5" unit="USDC">
        <dl><dt>To</dt><dd>GABC</dd></dl>
        {false}
        <p>The fee comes on top.</p>
        <p>And more.</p>
      </Stage>,
    )
    expect(screen.getByRole('heading', { name: 'Check it', description: '12.5 USDC The fee comes on top.' })).toBe(heading('Check it'))
  })

  it('comes with the reason of a failure, and has nothing to add where a step has no words', () => {
    render(
      <>
        <Stage is="failed" title="It failed"><p id="why">The price dropped.</p></Stage>
        <Stage is="wait" title="Waiting" />
      </>,
    )
    expect(screen.getByRole('heading', { name: 'It failed', description: 'The price dropped.' })).toBe(heading('It failed'))
    expect(heading('Waiting').hasAttribute('aria-describedby')).toBe(false)
  })

  // Breaks: a receipt that is still being read is said to be nothing.
  it('passes over a sum that is still a grey bar', () => {
    render(
      <Stage is="done" title="You got">
        <p className="veil-form__said"><span className="skeleton" /></p>
        <p role="status">Reading what you got.</p>
      </Stage>,
    )
    expect(screen.getByRole('heading', { name: 'You got', description: 'Reading what you got.' })).toBe(heading('You got'))
  })
})

// Breaks: on a phone the coin takes a second line, and all that is under a sum moves as it comes.
it('says how long the figure of a Stage is, so that a page can draw it in one line with its coin', () => {
  render(<Stage is="done" title="You got" amount="41.5729517" unit="USDC" />)
  expect(screen.getByText(/^41\.5729517/).style.getPropertyValue('--chars')).toBe('10')
})

it('writes a whole address in fours, and copies it without gaps', () => {
  const address = 'G' + 'ABCDEFG2'.repeat(6) + 'WXYZ234'
  const { container } = render(<WholeAddress value={address} />)
  expect(container.textContent).toBe(address)
  expect(container.querySelectorAll('.veil-address > span')).toHaveLength(14)
})
