/**
 * components/PhraseKeyLock.tsx: while the key of a wallet's 12 words is in the
 * tab, every page locks, and one tab's lock is every tab's. Real: the key's own
 * module and both storages. Fake: the clock and the router.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, render } from '@testing-library/react'

const router = { replace: jest.fn(), push: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/cashout' }))

import { PhraseKeyLock } from '../PhraseKeyLock'
import { LAST_LOCKED, holdsPhraseKey, keepPhraseKey } from '../../lib/phraseSigner'
import { beginTx, endTx } from '../../lib/txState'

const minutes = (n: number) => act(() => { jest.advanceTimersByTime(n * 60_000) })
beforeEach(() => {
  jest.useFakeTimers()
  localStorage.clear()
  sessionStorage.clear()
  router.replace.mockClear()
})
afterEach(() => jest.useRealTimers())

// Breaks: a shared computer left on Cash out, Settings or Receive still moves all the money hours later, with no prompt.
it('locks a page that has no lock of its own, after the time set in Settings and not while it is used', () => {
  keepPhraseKey(new Uint8Array(32).fill(1))
  render(<PhraseKeyLock />)
  minutes(4)
  act(() => { window.dispatchEvent(new Event('mousemove')) })
  minutes(4)
  expect(holdsPhraseKey()).toBe(true)
  minutes(1.1)
  expect(holdsPhraseKey()).toBe(false)
  expect(router.replace).toHaveBeenCalledWith('/lock')
  expect(router.replace).toHaveBeenCalledTimes(1)
})

// Breaks: a tab opened from this one keeps its copy of the key after the lock.
it('locks at once when another tab says so', () => {
  keepPhraseKey(new Uint8Array(32).fill(1))
  render(<PhraseKeyLock />)
  minutes(1)
  localStorage.setItem(LAST_LOCKED(), String(Date.now()))
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: LAST_LOCKED() })) })
  expect(holdsPhraseKey()).toBe(false)
  expect(router.replace).toHaveBeenCalledWith('/lock')
})

// Breaks: the computer slept past the time, and the first touch counts as use before anybody asks whether it is over.
it('finds itself locked at the first touch after a long sleep', () => {
  keepPhraseKey(new Uint8Array(32).fill(1))
  render(<PhraseKeyLock />)
  jest.setSystemTime(Date.now() + 8 * 3_600_000)
  act(() => { window.dispatchEvent(new Event('mousemove')) })
  expect(holdsPhraseKey()).toBe(false)
})

it('waits for a payment that is under way, and does nothing for a wallet with a passkey', () => {
  render(<PhraseKeyLock />)
  sessionStorage.setItem('invisible_wallet_address', 'C')
  minutes(60)
  expect(router.replace).not.toHaveBeenCalled()
  expect(sessionStorage.getItem('invisible_wallet_address')).toBe('C')
  keepPhraseKey(new Uint8Array(32).fill(1))
  beginTx()
  minutes(6)
  expect(router.replace).not.toHaveBeenCalled()
  endTx()
  minutes(1)
  expect(router.replace).toHaveBeenCalledWith('/lock')
})

// Breaks: with two tabs on a phone, where the one behind stands still, every change of tab locks the other, and the 12 words are typed again each time.
it('does not lock the tab where the words were typed again when it hears late of the lock before', () => {
  keepPhraseKey(new Uint8Array(32).fill(1))
  minutes(1)
  localStorage.setItem(LAST_LOCKED(), String(Date.now())) // another tab locked, and this one stood still
  const lock = localStorage.getItem(LAST_LOCKED())
  minutes(1) // there, the words were typed again meanwhile
  render(<PhraseKeyLock />)
  expect(holdsPhraseKey()).toBe(false)
  expect(localStorage.getItem(LAST_LOCKED())).toBe(lock)
})

// Breaks: the clock was fast when Veil locked, and the words that are typed now count as older than that lock.
it('takes words typed now, whatever clock the last lock was noted by', () => {
  localStorage.setItem(LAST_LOCKED(), String(Date.now() + 86_400_000))
  keepPhraseKey(new Uint8Array(32).fill(1))
  render(<PhraseKeyLock />)
  minutes(1)
  expect(holdsPhraseKey()).toBe(true)
})
