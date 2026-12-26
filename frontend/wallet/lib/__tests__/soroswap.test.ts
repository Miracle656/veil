/** What is said to a person when Soroswap gives no price (lib/soroswap.ts). */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

const mockQuote = jest.fn()
jest.mock('@soroswap/sdk', () => ({
  SoroswapSDK: jest.fn(() => ({ quote: mockQuote })),
  SupportedNetworks: {}, SupportedProtocols: {}, TradeType: {},
}))

const ASKED = { tokenIn: 'CIN', tokenOut: 'COUT', amountIn: '1', slippageBps: 50, feePayerAddress: '' }
const ask = async (key: string) => {
  jest.resetModules()
  process.env.NEXT_PUBLIC_SOROSWAP_API_KEY = key
  return (await import('../soroswap')).getSoroswapQuote(ASKED)
}
const before = process.env.NEXT_PUBLIC_SOROSWAP_API_KEY
let warned: jest.SpyInstance

beforeEach(() => { warned = jest.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => {
  warned.mockRestore()
  if (before === undefined) delete process.env.NEXT_PUBLIC_SOROSWAP_API_KEY
  else process.env.NEXT_PUBLIC_SOROSWAP_API_KEY = before
})

it('without its key there is nothing to tell a person: the console has it', async () => {
  expect(await ask('')).toEqual({ ok: false, kind: 'unavailable', reason: '' })
  expect(warned).toHaveBeenCalledTimes(1)
})

it('when it does not answer, a person is told so', async () => {
  mockQuote.mockRejectedValue(new Error('offline'))
  expect(await ask('a-key')).toEqual({ ok: false, kind: 'unavailable', reason: 'Soroswap could not be reached.' })
})
