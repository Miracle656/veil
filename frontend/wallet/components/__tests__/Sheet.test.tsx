import * as React from 'react'
Object.assign(globalThis, { React })

import { fireEvent, render, screen } from '@testing-library/react'

import { Sheet } from '../ui/Sheet'

// jsdom has <dialog> but not its methods. As in a browser, `close` is heard
// after the code that closed it has run, not during it.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return
    this.removeAttribute('open')
    setTimeout(() => this.dispatchEvent(new Event('close')))
  }
})

const heard = () => React.act(async () => void (await new Promise((done) => setTimeout(done, 5))))

function show(props: Partial<React.ComponentProps<typeof Sheet>> = {}) {
  const onClose = jest.fn()
  const view = render(
    <Sheet title="Where is it?" lead="Pick one." onClose={onClose} {...props}>
      <button type="button">First</button>
      <button type="button" data-first="">Second</button>
    </Sheet>,
  )
  return { ...view, onClose, dialog: () => screen.getByRole('dialog', { name: 'Where is it?' }) as HTMLDialogElement }
}

describe('Sheet', () => {
  it('opens as a dialog named by its heading, with the focus where the work starts', () => {
    const { dialog } = show()
    expect(dialog().open).toBe(true)
    expect(dialog().className).toContain('on-sand')
    expect(document.activeElement?.textContent).toBe('Second')
  })

  it('asks to be closed by its button, by a click beside it and by Escape', async () => {
    const { dialog, onClose } = show()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(dialog())
    fireEvent.click(screen.getByRole('button', { name: 'First' }))
    expect(onClose).toHaveBeenCalledTimes(2)

    // Escape: the browser asks first, then closes it by itself.
    expect(fireEvent(dialog(), new Event('cancel', { cancelable: true }))).toBe(true)
    dialog().close()
    await heard()
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('stays open while something is being signed', async () => {
    const { dialog, onClose } = show({ stay: true })
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    fireEvent.click(dialog())
    expect(fireEvent(dialog(), new Event('cancel', { cancelable: true }))).toBe(false)
    // A second Escape closes a dialog whatever it says, so it opens itself again.
    dialog().close()
    await heard()
    expect(dialog().open).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('opens once in development, where React runs every effect twice', async () => {
    const onClose = jest.fn()
    render(
      <React.StrictMode>
        <Sheet title="Where is it?" onClose={onClose}>Here.</Sheet>
      </React.StrictMode>,
    )
    await heard()
    expect((screen.getByRole('dialog') as HTMLDialogElement).open).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('gives the focus back when it is taken off the page', () => {
    const before = document.body.appendChild(document.createElement('button'))
    before.focus()
    const { unmount } = show()
    expect(document.activeElement).not.toBe(before)
    unmount()
    expect(document.activeElement).toBe(before)
    before.remove()
  })
})
