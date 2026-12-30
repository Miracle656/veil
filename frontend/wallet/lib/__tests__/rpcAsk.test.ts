/** @jest-environment node */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

import { BUSY_MESSAGE, RpcAnswered, ask, whenFree } from '../rpcAsk'

/** A full node's answer: a refusal with a code of its own since stellar-rpc 30.0.1, and a simulation's error before that. */
const REFUSED = { code: -32004, message: 'preflight queue full; retry later' }
const IN_THE_RESULT = { error: 'preflight queue full', latestLedger: 1 }

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe('whenFree', () => {
  it('asks a full node again, and gives its answer', async () => {
    const simulate = jest.fn().mockRejectedValueOnce(REFUSED).mockResolvedValueOnce(IN_THE_RESULT).mockResolvedValue('the answer')
    const asked = whenFree(simulate)
    await jest.runAllTimersAsync()
    await expect(asked).resolves.toBe('the answer')
    expect(simulate).toHaveBeenCalledTimes(3)
  })

  it('waits before it asks again, longer each time', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0)
    const simulate = jest.fn().mockRejectedValue(REFUSED)
    const asked = whenFree(simulate).catch(() => {})
    const times: number[] = []
    const start = Date.now()
    simulate.mockImplementation(async () => {
      times.push(Date.now() - start)
      throw REFUSED
    })
    await jest.runAllTimersAsync()
    await asked
    expect(times).toEqual([400, 1200, 2800])
  })

  it('says that Stellar is busy when it stays so, and that nothing was sent', async () => {
    const simulate = jest.fn().mockRejectedValue(REFUSED)
    const asked = expect(whenFree(simulate)).rejects.toThrow(BUSY_MESSAGE)
    await jest.runAllTimersAsync()
    await asked
    expect(simulate).toHaveBeenCalledTimes(4)
    expect(BUSY_MESSAGE).toContain('Nothing was sent')
  })

  it('passes everything else on as it came, at once', async () => {
    const refusal = { code: -32602, message: 'invalid parameters' }
    const refused = jest.fn().mockRejectedValue(refusal)
    await expect(whenFree(refused)).rejects.toBe(refusal)
    expect(refused).toHaveBeenCalledTimes(1)

    const failed = { error: 'HostError: Error(Contract, #1)' }
    await expect(whenFree(async () => failed)).resolves.toBe(failed)
    await expect(whenFree(async () => undefined)).resolves.toBeUndefined()
  })

  it('is around every simulation that the wallet asks for itself', () => {
    const root = join(__dirname, '..', '..')
    const code = ['lib', 'app', 'components']
      .flatMap((folder) => (readdirSync(join(root, folder), { recursive: true }) as string[]).map((file) => join(folder, file)))
      .filter((file) => /\.tsx?$/.test(file) && !/__tests__|\.d\.ts$/.test(file))
    const bare = code.flatMap((file) =>
      readFileSync(join(root, file), 'utf8')
        .split('\n')
        .filter((line) => /\w\.simulateTransaction\(/.test(line) && !/whenFree\(\(\) => [\w.]+\.simulateTransaction\(/.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    )
    expect(code.length).toBeGreaterThan(100)
    expect(bare).toEqual([])
  })
})

describe('ask', () => {
  const answers = (...bodies: object[]) => {
    const fetching = jest.fn()
    for (const body of bodies) fetching.mockResolvedValueOnce({ ok: true, json: async () => body })
    global.fetch = fetching as unknown as typeof fetch
    return fetching
  }

  it('asks a full node again, whichever way it says so', async () => {
    const fetching = answers({ error: REFUSED }, { result: IN_THE_RESULT }, { result: { latestLedger: 2 } })
    const asked = ask('https://rpc.example', 'simulateTransaction', {})
    await jest.runAllTimersAsync()
    await expect(asked).resolves.toEqual({ latestLedger: 2 })
    expect(fetching).toHaveBeenCalledTimes(3)
  })

  it('does not ask again what the node refused', async () => {
    const fetching = answers({ error: { code: -32602, message: 'invalid parameters' } })
    await expect(ask('https://rpc.example', 'getEvents', {})).rejects.toBeInstanceOf(RpcAnswered)
    expect(fetching).toHaveBeenCalledTimes(1)
  })
})
