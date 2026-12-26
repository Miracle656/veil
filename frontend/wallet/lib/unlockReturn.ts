/**
 * The page unlocking goes back to.
 *
 * Every page sends a locked visitor to /lock by itself, so the page is noted
 * in one place, components/UnlockReturn.tsx, and read by the lock page. What is
 * kept is a path of this app and its query, never anything secret, in this
 * tab's sessionStorage, and it is used once.
 *
 * A request in a link comes back as the link: the page reads its query as if
 * it had just been opened, and the person reads and approves it as ever. It
 * does not come back
 * - once something was sent from that page, so a payment made is not filled in
 *   again: the page comes back without its query. A page that fills in a
 *   payment also takes the query out of the address (lib/linkInAddress.ts),
 *   which holds when the page is loaded again and this memory is gone;
 * - when another app asked for it (lib/connect.ts). That request is kept, and
 *   shown again, by components/ConnectResume.tsx. After the idle lock it is
 *   gone, and a payment without it would never be told to the app that asked.
 *   So unlocking leads Home then, as it does when there is nothing to go to.
 */
import { readPending } from './connectWindow'
import { txBegun } from './txState'
import { walletSession } from './walletStorage'

export const UNLOCK_RETURN_KEY = 'veil_unlock_return'

/** The pages that lock, by their exact path. A test compares them with app/. */
const PAGES: ReadonlySet<string> = new Set([
  '/activity', '/agent', '/assets', '/assets/usdy', '/bulk-payout', '/buy', '/cashout', '/dashboard', '/earn',
  '/invest', '/m', '/mt', '/names', '/nfts', '/pay-per-use', '/perps', '/pools', '/privacy/send', '/privacy/unshield', '/receive',
  '/receive/addresses', '/receive/other-chain', '/send', '/settings', '/settings/agent', '/settings/allowances',
  '/settings/danger', '/settings/fee-payer', '/settings/passkeys', '/settings/profile', '/settings/security', '/swap', '/vault',
  '/veil-ians', '/withdraw', '/yield',
])
/** A token's page is named by its asset code. */
const TOKEN_PAGE = /^\/token\/[A-Za-z0-9]{1,12}$/
/** The page of a money link is /m or /mt, and that of an older one is named by its balance. The key is never in here (lib/claimLink.ts). */
const CLAIM_PAGE = /^\/claim\/[0-9a-f]{72}$/

/** Its payments do not go through beginTx (lib/txState.ts), so whether one was sent is not known: never with its query. */
const NEVER_WITH_QUERY = '/privacy/send'

const LONGEST = 2_000

/** Whether this is one of the app's own pages that lock, with or without a query, and nothing else. */
export function isReturnable(page: string): boolean {
  if (page.length > LONGEST || /[\s#\\]/.test(page)) return false
  const path = page.split('?', 1)[0]
  return PAGES.has(path) || TOKEN_PAGE.test(path) || CLAIM_PAGE.test(path)
}

/** The page on screen, or the last one before /lock. In memory: a full page load starts again. */
let visit: { path: string; query: string; begun: number; fromApp: boolean } | null = null

function forget(): void {
  try { window.sessionStorage.removeItem(UNLOCK_RETURN_KEY) } catch { /* blocked: nothing is kept either */ }
}

/** Keeps the page on screen for the next unlock. The idle lock calls it after it has cleared the session. */
export function keepForUnlock(): void {
  if (!visit) return
  const withQuery = visit.query !== '' && visit.begun === txBegun() && visit.path !== NEVER_WITH_QUERY
  const page = withQuery ? `${visit.path}?${visit.query}` : visit.path
  if (visit.fromApp || !isReturnable(page)) { forget(); return }
  try { window.sessionStorage.setItem(UNLOCK_RETURN_KEY, page) } catch { /* blocked: unlocking leads Home */ }
}

/**
 * Called for each page as it is shown, /lock included. A page opened locked is
 * kept at once, since /lock may be reached by a full page load. One opened
 * unlocked is kept when it is left for /lock. Making or recovering a wallet
 * stands between the page and the person too, so what is kept stays through it.
 */
export function visitPage(path: string, query: string): void {
  if (path === '/' || path === '/recover') {
    visit = null
    return
  }
  if (path === '/lock') {
    keepForUnlock()
    visit = null
    return
  }
  visit = { path, query, begun: txBegun(), fromApp: readPending() !== null }
  if (walletSession.getItem('invisible_wallet_address')) forget()
  else keepForUnlock()
}

/** The page unlocking would go back to. Reading it here does not use it up. */
export function peekUnlockReturn(): string | null {
  try {
    const page = window.sessionStorage.getItem(UNLOCK_RETURN_KEY)
    return page !== null && isReturnable(page) ? page : null
  } catch {
    return null
  }
}

/** The page to go back to, once, or null for Home. Checked again as it is read. */
export function takeUnlockReturn(): string | null {
  try {
    const page = window.sessionStorage.getItem(UNLOCK_RETURN_KEY)
    forget()
    return page !== null && isReturnable(page) ? page : null
  } catch {
    return null
  }
}
