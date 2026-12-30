/**
 * @jest-environment node
 *
 * Counting a new wallet (lib/supabase.ts): from the live site alone.
 */
const mockInsert = jest.fn(async (_row: unknown) => ({ error: null }))
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => ({ insert: mockInsert }) }) }))

import { trackWalletCreated } from '../supabase'

const openedAt = (origin: string) => Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { origin } } })

beforeEach(() => mockInsert.mockClear())
afterEach(() => Reflect.deleteProperty(globalThis, 'window'))

it('counts a wallet made on the live site, by its two public addresses', async () => {
  openedAt('https://app.useveilapp.xyz')
  await trackWalletCreated('CWALLET', 'GSPENDING')
  expect(mockInsert.mock.calls).toEqual([[{ contract_address: 'CWALLET', fee_payer_address: 'GSPENDING' }]])
})

// Breaks: a copy run from the source, or a preview, sends the addresses of the wallets made in it to Veil.
it.each(['http://localhost:3000', 'https://a-preview.vercel.app', 'http://app.useveilapp.xyz'])('sends nothing from %s', async (origin) => {
  openedAt(origin)
  await trackWalletCreated('CWALLET', 'GSPENDING')
  expect(mockInsert).not.toHaveBeenCalled()
})

it('goes on when it cannot be counted', async () => {
  openedAt('https://app.useveilapp.xyz')
  mockInsert.mockRejectedValueOnce(new Error('no answer'))
  await expect(trackWalletCreated('CWALLET', 'GSPENDING')).resolves.toBeUndefined()
})
