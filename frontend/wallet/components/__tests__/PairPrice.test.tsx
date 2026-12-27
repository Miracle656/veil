/** The line beside a swap: what one coin bought of the other in a week. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { render, screen, waitFor } from '@testing-library/react'

let mockNetwork: 'mainnet' | 'testnet'
jest.mock('../../lib/network', () => {
  const actual = jest.requireActual('../../lib/network')
  return { ...actual, getNetwork: () => actual.NETWORKS[mockNetwork] }
})

import { PairPrice } from '../swap/PairPrice'

const HOUR = 3_600_000
const usdc = { code: 'USDC', issuer: 'GA' }
const xlm = { code: 'XLM', issuer: null }
let answer: (body: unknown) => void

beforeEach(() => {
  mockNetwork = 'mainnet'
  globalThis.fetch = jest.fn(() => new Promise((done) => { answer = (body) => done({ ok: true, json: async () => body } as Response) })) as unknown as typeof fetch
})

/** Draws a week at one price, but for the hours, counted back from `end` hours ago, that have another. */
async function week(price: number, others: Record<number, number> = {}, end = 0) {
  const { container } = render(<PairPrice from={usdc} to={xlm} />)
  const records = Array.from({ length: 168 - end }, (_, i) => ({ timestamp: String(Date.now() - (i + end) * HOUR), avg: String(others[i] ?? price) }))
  answer({ _embedded: { records } })
  await waitFor(() => expect(container.querySelector('path')).not.toBeNull())
  const heights = [...container.querySelector('path')!.getAttribute('d')!.matchAll(/,([\d.]+)/g)].map(([, y]) => Number(y))
  return { container, heights, title: screen.getByRole('heading').textContent }
}

// Breaks: "9.08" over "8.255" beside the line, two numbers of nothing, and one looks far more exact than the other.
it('says the highest and the lowest price where they were, in the coin they are in', async () => {
  await week(8.9, { 100: 9.08, 101: 9.08, 102: 9.08, 20: 8.25512, 21: 8.25512, 22: 8.25512 })
  const [high, low] = [screen.getByText('9.080 XLM'), screen.getByText('8.255 XLM')]
  // The first of the 168 hours is 167 hours before the last, and the 102nd before it is 65 hours after the first.
  expect(parseFloat(high.style.left)).toBeCloseTo((65 / 167) * 100, 1)
  expect(high.style.top).toBe('0%')
  expect(parseFloat(low.style.left)).toBeCloseTo((145 / 167) * 100, 1)
  expect(low.style.top).toBe('100%')
  expect(screen.getByRole('img', { name: /^Between 8\.255 and 9\.080 XLM for 1 USDC since / })).toBeTruthy()
})

// Breaks: two dollars that differ by a fifth of a percent in the week look like a wild coin.
it('draws two coins that hardly move as a line that hardly moves', async () => {
  const { heights, title } = await week(1.0005, { 50: 1.0017, 51: 1.0017, 52: 0.9995, 53: 0.9995 })
  expect(title).toBe('1 USDC buys as much XLM as a week ago')
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(200 * 0.12)
  expect(Math.max(...heights)).toBeLessThan(200)
  expect(Math.min(...heights)).toBeGreaterThan(0)
})

it('fills the room with one that moves', async () => {
  const { heights, title } = await week(8, { 0: 8.4, 1: 8.4, 2: 8.4 })
  expect(title).toBe('1 USDC buys 5.0% more XLM than a week ago')
  expect([Math.min(...heights), Math.max(...heights)]).toEqual([0, 200])
})

const end = (container: HTMLElement) => container.querySelector('.veil-pairprice__days > :last-child')!.textContent

it('ends in "Now"', async () => {
  expect(end((await week(8)).container)).toBe('Now')
})

// Breaks: the last trade was three days ago, and the page calls its price the price of now.
it('ends in the day of the last trades when they are not of now, and says nothing of a change', async () => {
  const { container, title } = await week(8, {}, 72)
  expect(end(container)).toBe(new Date(Date.now() - 72 * HOUR).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))
  expect(title).toBe('What 1 USDC bought in XLM')
})

// Breaks: the coins under it jump each time the pair changes.
it('holds the room of the line while it is read, with the words under it', () => {
  const { container } = render(<PairPrice from={usdc} to={xlm} />)
  expect(container.querySelector('.veil-pairprice__days')!.textContent).toContain('Trades on Stellar’s own exchange')
})

// Breaks: somebody who tries Veil out reads that 1 XLM is 1.67 USDC, and nothing says why.
it('says on the test network that its prices are made up, and reads none', () => {
  mockNetwork = 'testnet'
  const { container } = render(<PairPrice from={usdc} to={xlm} />)
  expect(container.textContent).toBe('Test money has no value, and the prices here are made up.')
  expect(fetch).not.toHaveBeenCalled()
})
