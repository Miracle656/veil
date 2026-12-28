/**
 * @jest-environment node
 */
import { Address, scValToNative } from '@stellar/stellar-sdk'

const mockSubmit = jest.fn()
const mockPredicted: { salt?: number; address: string }[] = []
jest.mock('../submit', () => ({ ...jest.requireActual('../submit'), submitThrough: (...args: unknown[]) => mockSubmit(...args) }))
jest.mock('../passkey', () => ({ assertWithPrf: async () => ({ prfFirst: new Uint8Array(32).fill(7) }) }))
jest.mock('@noble/post-quantum/ml-dsa.js', () => ({
  ml_dsa65: { keygen: () => ({ publicKey: new Uint8Array(1952).fill(5), secretKey: new Uint8Array(4032) }) },
}))
jest.mock('@veil/v2', () => {
  const real = jest.requireActual('@veil/v2')
  return {
    ...real,
    predictAccountAddress: (opts: { salt?: number }) => {
      const address = real.predictAccountAddress(opts)
      mockPredicted.push({ salt: opts.salt, address })
      return address
    },
  }
})

import { createMainAccount, startSession } from '../test'

const passkey = { credentialId: new Uint8Array([1]), publicKey: new Uint8Array(65).fill(4), source: 'wallet' } as const

// Breaks: somebody who comes back to Agent limits with their Veil passkey reads "HostError: Error(Storage, ExistingValue)".
it('makes another wallet at each visit, with the same passkey', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}) })) as never
  const asked: number[] = []
  mockSubmit.mockImplementation(async (_server, _network, _payer, call) => {
    if (call.fn !== 'deploy') return {}
    asked.push(scValToNative(call.args[2]))
    return { returnValue: Address.fromString(mockPredicted[mockPredicted.length - 1].address).toScVal() }
  })
  for (let visit = 0; visit < 2; visit++) await createMainAccount(await startSession(passkey))
  // The factory is given the number the address was worked out with.
  expect(asked).toEqual(mockPredicted.map(({ salt }) => salt))
  expect(new Set(mockPredicted.map(({ address }) => address)).size).toBe(2)
})
