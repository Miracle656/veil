import { TX_VALID_SECONDS, applyTxDeadline } from '../txValidity'

/** A builder double that records which deadline call it received. */
function builder() {
  return {
    setTimeout: jest.fn(),
    setTimebounds: jest.fn(),
  }
}

describe('applyTxDeadline', () => {
  it('gives a transaction ninety seconds, not thirty', () => {
    expect(TX_VALID_SECONDS).toBe(90)
  })

  it("uses the network's clock when Horizon answers", async () => {
    const b = builder()
    // A phone running ten minutes slow: the network's deadline is far ahead of
    // anything the device's own clock would produce.
    const networkMax = Math.floor(Date.now() / 1000) + 600 + TX_VALID_SECONDS
    const horizon = { fetchTimebounds: jest.fn().mockResolvedValue({ minTime: 0, maxTime: networkMax }) }

    await applyTxDeadline(b, horizon)

    expect(horizon.fetchTimebounds).toHaveBeenCalledWith(TX_VALID_SECONDS)
    expect(b.setTimebounds).toHaveBeenCalledWith(0, networkMax)
    expect(b.setTimeout).not.toHaveBeenCalled()
  })

  it("falls back to the device's clock when Horizon fails, without throwing", async () => {
    const b = builder()
    const horizon = { fetchTimebounds: jest.fn().mockRejectedValue(new Error('offline')) }

    await expect(applyTxDeadline(b, horizon)).resolves.toBeUndefined()

    expect(b.setTimeout).toHaveBeenCalledWith(TX_VALID_SECONDS)
    expect(b.setTimebounds).not.toHaveBeenCalled()
  })

  it('does not wait on a Horizon that never answers', async () => {
    jest.useFakeTimers()
    try {
      const b = builder()
      const horizon = { fetchTimebounds: jest.fn().mockReturnValue(new Promise(() => {})) }

      const done = applyTxDeadline(b, horizon)
      await jest.advanceTimersByTimeAsync(3_000)
      await done

      expect(b.setTimeout).toHaveBeenCalledWith(TX_VALID_SECONDS)
    } finally {
      jest.useRealTimers()
    }
  })

  it('ignores a deadline that is not a usable number', async () => {
    const b = builder()
    const horizon = { fetchTimebounds: jest.fn().mockResolvedValue({ minTime: 0, maxTime: 'soon' }) }

    await applyTxDeadline(b, horizon)

    expect(b.setTimeout).toHaveBeenCalledWith(TX_VALID_SECONDS)
  })

  it("uses the device's clock when there is no Horizon to ask", async () => {
    const b = builder()
    await applyTxDeadline(b)
    expect(b.setTimeout).toHaveBeenCalledWith(TX_VALID_SECONDS)
  })
})
