import { within } from '../timeLimit'

describe('within', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('gives the answer, and leaves no timer behind', async () => {
    await expect(within(Promise.resolve('read'), 1_000)).resolves.toBe('read')
    expect(jest.getTimerCount()).toBe(0)
  })

  it('gives null when the answer takes too long', async () => {
    const late = within(new Promise(() => {}), 1_000)
    jest.advanceTimersByTime(1_000)
    await expect(late).resolves.toBeNull()
  })

  it('passes a failure on', async () => {
    await expect(within(Promise.reject(new Error('refused')), 1_000)).rejects.toThrow('refused')
  })
})
