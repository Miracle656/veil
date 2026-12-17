import { act, renderHook } from '@testing-library/react'

import { isPending, useReads } from '../useReads'

/** A read the test answers when it likes. */
function held<T>() {
  let give!: (value: T) => void
  let fail!: (error: Error) => void
  const reading = new Promise<T>((resolve, reject) => { give = resolve; fail = reject })
  return { reading, give, fail }
}

describe('useReads', () => {
  it('is pending until something is read or fails', async () => {
    const { result } = renderHook(() => useReads<number>())
    expect(isPending(result.current[0].xlm)).toBe(true)
    await act(() => result.current[1]('xlm', Promise.reject(new Error('offline'))))
    expect(isPending(result.current[0].xlm)).toBe(false)
    expect(result.current[0].xlm.value).toBeUndefined()
  })

  it('keeps the last value beside an error, and drops the error when it is read again', async () => {
    const { result } = renderHook(() => useReads<number>())
    await act(() => result.current[1]('xlm', Promise.resolve(1)))
    await act(() => result.current[1]('xlm', Promise.reject(new Error('offline'))))
    expect(result.current[0].xlm).toMatchObject({ value: 1, error: new Error('offline') })
    await act(() => result.current[1]('xlm', Promise.resolve(2)))
    expect(result.current[0].xlm).toEqual({ value: 2, at: expect.any(Number) })
  })

  it('drops an answer that comes after a later one’s, and keeps each name apart', async () => {
    const { result } = renderHook(() => useReads<string>())
    const slow = held<string>()
    const other = held<string>()
    let first!: Promise<void>
    act(() => { first = result.current[1]('xlm', slow.reading); void result.current[1]('btc', other.reading) })
    await act(() => result.current[1]('xlm', Promise.resolve('new')))
    await act(async () => { slow.give('old'); other.give('bitcoin'); await first })
    expect(result.current[0].xlm.value).toBe('new')
    expect(result.current[0].btc.value).toBe('bitcoin')
  })

  it('starts from what an earlier visit read', () => {
    const { result } = renderHook(() => useReads({ xlm: { value: 1, at: 5 } }))
    expect(result.current[0].xlm).toEqual({ value: 1, at: 5 })
  })
})
