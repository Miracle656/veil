/** What an account had that was closed into another: Horizon says it in the effects of the operation. */
import { withClosed } from '../closedAccounts'
import { askHorizon } from '../horizonAsk'

jest.mock('../horizonAsk', () => ({ askHorizon: jest.fn() }))
const ask = askHorizon as jest.Mock

const ME = 'G-ME'
const merge = (id: string, into = ME) => ({ id, type: 'account_merge', into })
const effects = (...records: object[]) => ({ body: { _embedded: { records } } })
beforeEach(() => ask.mockReset())

it('puts the amount to an account that was closed into this one, and asks for nothing else', async () => {
  ask.mockResolvedValue(effects({ type: 'account_removed' }, { type: 'account_credited', account: ME, amount: '1.9999400' }))
  const others = [{ id: '2', type: 'payment' }, merge('3', 'G-SOMEBODY')]
  expect(await withClosed('testnet', ME, [merge('1'), ...others])).toEqual([{ ...merge('1'), amount: '1.9999400' }, ...others])
  expect(ask.mock.calls).toEqual([['testnet', '/operations/1/effects?limit=20']])
  // It never changes, so it is asked for once.
  await withClosed('testnet', ME, [merge('1')])
  expect(ask).toHaveBeenCalledTimes(1)
})

it('leaves it as it was when there is no answer, and asks again the next time', async () => {
  ask.mockRejectedValueOnce(new Error('no answer'))
  expect(await withClosed('testnet', ME, [merge('9')])).toEqual([merge('9')])
  ask.mockResolvedValue(effects({ type: 'account_credited', account: ME, amount: '2' }))
  expect(await withClosed('testnet', ME, [merge('9')])).toEqual([{ ...merge('9'), amount: '2' }])
})
