/**
 * The offer to install Veil as an app: on Home only, and closed for good once
 * it is closed, however often Chrome offers it again.
 */
import * as React from 'react'
Object.assign(globalThis, { React })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

let mockPath = '/dashboard'
jest.mock('next/navigation', () => ({ usePathname: () => mockPath }))

import { InstallBanner } from '../../app/InstallBanner'

const DAY_MS = 24 * 60 * 60 * 1000
const chromeAgent = window.navigator.userAgent
let agent = chromeAgent
let installed = false

/** Chrome offers the install. The person answers its prompt with `outcome`. */
function chromeOffers(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const prompt = jest.fn(async () => {})
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome, platform: 'web' }),
  })
  act(() => void window.dispatchEvent(event))
  return { event, prompt }
}
const offer = () => screen.queryByRole('heading', { name: 'Install Veil' })

beforeEach(() => {
  localStorage.clear()
  mockPath = '/dashboard'
  agent = chromeAgent
  installed = false
  jest.spyOn(window.navigator, 'userAgent', 'get').mockImplementation(() => agent)
  Object.assign(window, { matchMedia: () => ({ matches: installed }) })
})
afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

it('is offered on Home, on a ground that cannot be seen through', () => {
  render(<InstallBanner />)
  expect(offer()).toBeNull()
  const { event } = chromeOffers()
  expect(event.defaultPrevented).toBe(true)
  expect(offer()).not.toBeNull()
  expect(offer()!.closest('aside')!.classList).toContain('on-sand')
})

// Breaks: the offer lies over the buttons of whatever the person is doing.
it.each(['/receive/other-chain', '/send', '/recover', '/', '/defi'])('stays off %s, and is there once back on Home', (path) => {
  mockPath = path
  const { rerender } = render(<InstallBanner />)
  chromeOffers()
  expect(offer()).toBeNull()
  mockPath = '/dashboard'
  rerender(<InstallBanner />)
  expect(offer()).not.toBeNull()
})

// Breaks: it comes back on every page after it was closed.
it('stays closed when Chrome offers it again, and on the next visit, for 90 days', () => {
  jest.useFakeTimers({ now: new Date('2026-12-22T04:00:00Z') })
  render(<InstallBanner />)
  chromeOffers()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(offer()).toBeNull()
  chromeOffers()
  expect(offer()).toBeNull()

  cleanup()
  jest.setSystemTime(Date.now() + 89 * DAY_MS)
  render(<InstallBanner />)
  chromeOffers()
  expect(offer()).toBeNull()

  cleanup()
  jest.setSystemTime(Date.now() + 2 * DAY_MS)
  render(<InstallBanner />)
  chromeOffers()
  expect(offer()).not.toBeNull()
})

it('opens Chrome’s own prompt once, and counts a no there as closing it', async () => {
  render(<InstallBanner />)
  const { prompt } = chromeOffers('dismissed')
  fireEvent.click(screen.getByRole('button', { name: 'Install' }))
  expect(prompt).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(localStorage.getItem('veil_install_dismissed')).not.toBeNull())
  chromeOffers()
  expect(offer()).toBeNull()
})

it('tells an iPhone how, where there is no prompt to open', () => {
  agent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile/15E148 Safari/604.1'
  render(<InstallBanner />)
  expect(offer()!.closest('aside')!.textContent!.replace(/\s+/g, ' ')).toContain('In Safari, tap Share, then Add to Home Screen.')
  expect(screen.queryByRole('button', { name: 'Install' })).toBeNull()
})

it('is not offered inside the installed app', () => {
  installed = true
  render(<InstallBanner />)
  chromeOffers()
  expect(offer()).toBeNull()
})
