/** The list of coins that Send and Swap open under a coin's button. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { fireEvent, render, screen } from '@testing-library/react'

import { getUsdcIssuer } from '../../lib/network'
import { AssetMenu, type AssetOption } from '../AssetMenu'

const reason = 'Not the USDC that Veil knows, so it can’t be swapped'
const coins: AssetOption[] = [
  { key: 'native', code: 'XLM', issuer: null, balance: '41.5000000' },
  { key: 'other', code: 'USDC', issuer: 'G' + 'A'.repeat(55), balance: '5.0000000', disabledReason: reason },
  { key: 'usdc', code: 'USDC', issuer: getUsdcIssuer(), balance: '64.2567899' },
]
const onSelect = jest.fn()
const open = (selectedKey: string | null = null) => render(<AssetMenu label="Coins" options={coins} selectedKey={selectedKey} onSelect={onSelect} onClose={() => {}} anchorRef={{ current: null }} placement="popover" />)
const at = () => coins[screen.getAllByRole('option').indexOf(document.activeElement as HTMLElement)]?.key
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key })

// Breaks: a screen reader never comes to the coin that is shut, nor to the reason.
it('stops the arrows at every coin, and picks none that is shut', () => {
  open()
  expect(at()).toBe('native')
  press('ArrowDown')
  expect(at()).toBe('other')
  expect(document.activeElement!.textContent).toContain(reason)
  fireEvent.click(document.activeElement!)
  expect(onSelect).not.toHaveBeenCalled()
  press('ArrowDown')
  expect(at()).toBe('usdc')
  press('Home')
  expect(at()).toBe('native')
  press('End')
  expect(at()).toBe('usdc')
})

it('does not open on a coin that is shut', () => {
  open('other')
  expect(at()).toBe('native')
})

// Breaks: the last coins lie under a phone's bar, and nothing says that there are more.
it('is brought into view whole when it opens', () => {
  const { scrollIntoView } = Element.prototype
  const brought: unknown[] = []
  Element.prototype.scrollIntoView = function (how) { brought.push([this, how, at()]) }
  try {
    open('usdc')
    expect(brought).toEqual([[screen.getByRole('listbox'), { block: 'nearest' }, 'usdc']])
  } finally {
    Element.prototype.scrollIntoView = scrollIntoView
  }
})

it('keeps the short address of who made a coin in one piece', () => {
  open()
  const issuer = getUsdcIssuer()
  expect(screen.getByText(`${issuer.slice(0, 4)}…${issuer.slice(-4)}`).className).toContain('whitespace-nowrap')
  expect(screen.getByText(/^USD Coin ·/).textContent).toMatch(new RegExp(`${issuer.slice(0, 4)}…${issuer.slice(-4)}$`))
})

// Breaks: 64.2568 is typed as it is shown, and there is less than that.
it('says no more of a coin than there is', () => {
  open()
  expect(screen.getAllByRole('option')[2].textContent).toContain('64.2567')
})
