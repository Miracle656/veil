import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { LIVE_PAUSE_MS, onLiveActivity, openActivityFeed } from '@/lib/activityFeed'
import { assetKey, assetsOf, isRead, portfolioOf } from '@/lib/homePortfolio'
import { refreshHome, rememberActivity, type HomePart } from '@/lib/homeRefresh'
import { EMPTY_HOME, homeOf, subscribeHome } from '@/lib/homeSnapshot'

const ALL: ReadonlySet<HomePart> = new Set<HomePart>(['balances', 'quotes', 'lending', 'activity'])

/** Payments that arrive together are read together. */

/**
 * What Home shows: the last known numbers at once, and new ones as they come.
 *
 * Reads again when the screen opens, when its tab comes back to the front, when
 * the connection comes back, and when the live feed reports a payment.
 *
 * @param spending the G… spending account. Undefined while that is still being
 *   worked out, and nothing is read until then.
 */
export function useHome(wallet: string | null, spending: string | null | undefined) {
  const home = useSyncExternalStore(subscribeHome, () => (wallet ? homeOf(wallet) : EMPTY_HOME), () => EMPTY_HOME)
  const [waiting, setWaiting] = useState(ALL)
  const [failed, setFailed] = useState(false)

  const account = useRef(spending)
  account.current = spending
  const run = useRef(0)

  const refresh = useCallback(async () => {
    if (!wallet || account.current === undefined) return
    const mine = ++run.current
    setWaiting(ALL)
    const complete = await refreshHome(wallet, account.current, (part) => {
      if (mine === run.current) setWaiting((parts) => new Set([...parts].filter((p) => p !== part)))
    })
    if (mine === run.current) setFailed(!complete)
  }, [wallet])

  useEffect(() => {
    if (wallet) openActivityFeed(wallet, homeOf(wallet).activity ?? [])
  }, [wallet])

  useEffect(() => { void refresh() }, [refresh, spending])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = onLiveActivity(() => {
      if (wallet) rememberActivity(wallet)
      timer ??= setTimeout(() => {
        timer = undefined
        void refresh()
      }, LIVE_PAUSE_MS)
    })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [wallet, refresh])
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh() }
    const onOnline = () => void refresh()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
    }
  }, [refresh])

  const portfolio = useMemo(() => portfolioOf(home), [home])
  const unpriced = useMemo(
    () =>
      assetsOf(home).some((asset) => Number(asset.balance) > 0 && !home.quotes[assetKey(asset)]) ||
      home.poolShares.some(({ liquidity_pool_id: id = '' }) => !home.pools[id]),
    [home],
  )

  /** Still to come for the first time. A part that is known is never pending: it is being renewed. */
  const pending = {
    total: isRead(home) ? unpriced && waiting.has('quotes') : waiting.has('balances'),
    assets: !isRead(home) && waiting.has('balances'),
    lending: home.lending === null && waiting.has('lending'),
    activity: home.activity === null && waiting.has('activity'),
  }

  return { home, portfolio, pending, waiting, failed, refresh }
}
