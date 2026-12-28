/**
 * What a link asked to be paid, taken out of the address while it is paid.
 *
 * Send, private Send, Swap and Earn fill their form in from the query, each
 * time the page is loaded. So once a payment was sent, or may have been, its
 * query must not be there to be read again: not after a reload, not after
 * unlocking (lib/unlockReturn.ts), not with the browser's Back.
 *
 * The query leaves as soon as the payment is confirmed, so that a reload or
 * another page opened in the middle does not leave it behind. It comes back
 * when nothing was sent. The form on screen is not touched either way.
 */
export interface LinkInAddress {
  /** Call just before the payment is sent: from here on the query stays out. */
  spent: () => void
  /** Call when it is over, however it ended. Puts the query back unless it was spent. */
  release: () => void
}

export function takeLinkOut(): LinkInAddress {
  const { pathname, search } = window.location
  let spent = false
  if (search) window.history.replaceState(null, '', pathname)
  return {
    spent: () => { spent = true },
    release: () => {
      const stillHere = window.location.pathname === pathname && window.location.search === ''
      if (search && !spent && stillHere) window.history.replaceState(null, '', pathname + search)
    },
  }
}
