/**
 * Which kind of Blend pool is read: v1 only when the pool's own settings are those of v1.
 */
const mockV1 = jest.fn()
const mockV2 = jest.fn()
jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: { load: (...asked: unknown[]) => mockV1(...asked) },
  PoolV2: { load: (...asked: unknown[]) => mockV2(...asked) },
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: { Supply: 0, Withdraw: 1 },
}))

import { nativeToScVal } from '@stellar/stellar-sdk'
import { loadPool } from '../lib/blend'

const { ReserveConfigV2 } = jest.requireActual<typeof import('@blend-capital/blend-sdk')>('@blend-capital/blend-sdk')

beforeEach(() => jest.resetAllMocks())

it('reads the older kind when the settings of the pool lack what v2 added', async () => {
  // In the words of blend-sdk itself, so that another version of it is noticed here.
  const names = ['c_factor', 'decimals', 'index', 'l_factor', 'max_util', 'r_base', 'r_one', 'r_three', 'r_two', 'reactivity', 'util'];
  const settings = nativeToScVal(Object.fromEntries(names.map((name) => [name, 1])), { type: Object.fromEntries(names.map((name) => [name, ['symbol', 'u32']])) }).toXDR('base64');
  mockV2.mockImplementation(async () => ReserveConfigV2.fromScVal(settings))
  mockV1.mockResolvedValue('v1')
  await expect(loadPool('POOL')).resolves.toBe('v1')
})

it.each(['Network Error', 'timeout of 8000ms exceeded', 'Unable to load reserve: missing ledger entries.'])('does not try the older kind after "%s"', async (message) => {
  mockV2.mockRejectedValue(new Error(message))
  await expect(loadPool('POOL')).rejects.toThrow(message)
  expect(mockV1).not.toHaveBeenCalled()
})
