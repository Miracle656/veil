/** The helper's two steps in the v2 wallet's test: what counts as the wallet refusing, and going on after an answer that never came. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Keypair } from '@stellar/stellar-sdk'

const mockSubmit = jest.fn()
jest.mock('../v2/submit', () => ({ ...jest.requireActual('../v2/submit'), submitThrough: (...call: unknown[]) => mockSubmit(...call) }))

import { V2_TESTNET } from '../v2/config'
import { revokeAllowance, useAllowance as spendAllowance, type Session } from '../v2/test'

const refusal = new Error('HostError: Error(Auth, InvalidAction) (Error(Contract, #3221))')
const offline = new Error('Failed to fetch')
const receipt = { hash: 'aa' }
const session = () =>
  ({
    deployment: V2_TESTNET,
    submitter: Keypair.random(),
    relay: null,
    main: { address: V2_TESTNET.factory, quantumPublicKey: new Uint8Array(1952) },
    allowance: { helper: Keypair.random(), ruleId: 1 },
  }) as unknown as Session

beforeEach(() => mockSubmit.mockReset())

// Breaks: a network that is down is shown as the wallet holding the helper to its limit.
it('takes only a contract’s own error as a refusal, and does not pay twice when tried again', async () => {
  const s = session()
  mockSubmit.mockResolvedValueOnce(receipt).mockRejectedValueOnce(offline)
  await expect(spendAllowance(s)).rejects.toThrow('Failed to fetch')
  mockSubmit.mockRejectedValue(refusal)
  await expect(spendAllowance(s)).resolves.toEqual({ receipt, overLimitRefused: true, selfGrantRefused: true })
  expect(mockSubmit).toHaveBeenCalledTimes(4)
})

it('removes the allowance once, and says when the helper could still pay', async () => {
  const s = session()
  mockSubmit.mockResolvedValueOnce(receipt).mockRejectedValueOnce(offline)
  await expect(revokeAllowance(s)).rejects.toThrow('Failed to fetch')
  mockSubmit.mockResolvedValue({ hash: 'bb' })
  await expect(revokeAllowance(s)).resolves.toEqual({ receipt, helperRefusedAfter: false })
  expect(mockSubmit).toHaveBeenCalledTimes(3)
})
