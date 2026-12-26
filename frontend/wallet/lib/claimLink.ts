/**
 * A money link as somebody opens it (app/m, app/mt, and app/claim/[id] for the older
 * kind): what it says, and where its key is while the money is being taken.
 *
 * Whoever has the link has the money. So it goes to no server, and out of the
 * address bar as soon as it was read. Until the money is taken it is in this
 * tab's sessionStorage, because the page may be loaded again and a wallet may
 * have to be unlocked first. After that only the link's account is kept, which
 * is no secret. Inside another app the address stays as it is: the menu that
 * opens the page in the real browser hands that address on.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

import { readLink, seedOf, type WrongCode } from './linkCode'
import type { VeilNetworkName } from './network'

// ── What it says ───────────────────────────────────────────────────────────

export type ClaimLink =
  | {
      ok: true
      network: VeilNetworkName
      key: Keypair
      /** The link's account, G…. */
      account: string
      /** The balance that an older link is about, or null for the kind that is made now. */
      oldId: string | null
      /** A few words of whoever sent it. Empty when there are none that can be shown. */
      note: string
    }
  /** The words are those of lib/linkCode.ts. An older link that is not right is `changed`. */
  | { ok: false; why: WrongCode }

const MAX_NOTE = 80

/** Characters that show nothing and can make a line read as another one. */
const UNSEEN = /[\p{Cc}\u061C\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/gu
/** Web addresses and markup, which have no place in a note on Veil's own page. The app refuses the same when a link is made. */
const NOT_IN_A_NOTE = [
  /\b(?:https?|ftp|mailto|tel|javascript|data|vbscript|file|veil|web\+stellar)\s*:|\/\/\S/i,
  /\bwww\.[a-z0-9-]/i,
  /(?:^|[\s(@])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,})(?=$|[\s/:?#),.!])|[a-z0-9-][\u3002\uFF0E\uFF61][a-z]{2,}/i,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b|\[[0-9a-f:]+\]/i,
  /[<>`]|&#?\w+;|\[[^\]]*\]\([^)]*\)/,
]

function noteOf(raw: string | null): string {
  const note = (raw ?? '').replace(/\s+/gu, ' ').replace(UNSEEN, '').trim()
  return [...note].length > MAX_NOTE || NOT_IN_A_NOTE.some((one) => one.test(note)) ? '' : note
}

/** What the link says, from its whole address. Nothing in it is guessed: what is not right is refused. */
export function readClaimLink(href: string): ClaimLink {
  const link = readLink(href, sha256)
  if (link) {
    if (!link.ok) return { ok: false, why: link.why }
    const key = Keypair.fromRawEd25519Seed(Buffer.from(seedOf(link.secret, link.network, sha256)))
    return { ok: true, network: link.network, key, account: key.publicKey(), oldId: null, note: noteOf(link.note) }
  }
  return readOlderLink(href)
}

/** `/claim/<balance>?network=…&note=…#s=S…`, which nobody makes any more. */
function readOlderLink(href: string): ClaimLink {
  const url = new URL(href)
  const after = new URLSearchParams(url.hash.slice(1))
  const secrets = after.getAll('s')
  if (!secrets.some(Boolean)) return { ok: false, why: 'missing' }

  const oldId = /^\/claim\/([^/]+)\/?$/.exec(url.pathname)?.[1].toLowerCase() ?? ''
  const networks = url.searchParams.getAll('network')
  const [secret] = secrets
  const [network] = networks
  if (
    secrets.length !== 1 || networks.length !== 1 || (network !== 'mainnet' && network !== 'testnet')
    || !StrKey.isValidEd25519SecretSeed(secret) || !/^[0-9a-f]{72}$/.test(oldId)
  ) return { ok: false, why: 'changed' }

  const key = Keypair.fromSecret(secret)
  return { ok: true, network, key, account: key.publicKey(), oldId, note: noteOf(url.searchParams.get('note')) }
}

// ── Where it is meanwhile ──────────────────────────────────────────────────

const KEPT = 'veil_money_link'

/** `go`: take it without another press, once, because the person pressed before they had to unlock. */
type Kept = { href: string; go: boolean } | { over: { network: VeilNetworkName; account: string } }

/** The same as in sessionStorage, for a browser that keeps nothing there. */
let held: Kept | null = null

function keep(kept: Kept): boolean {
  held = kept
  try {
    window.sessionStorage.setItem(KEPT, JSON.stringify(kept))
    return true
  } catch {
    return false
  }
}

function readKept(): Kept | null {
  if (held) return held
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEPT) ?? 'null') as Partial<{ href: unknown; go: unknown; over: { network: unknown; account: unknown } }> | null
    if (typeof kept?.href === 'string') return { href: kept.href, go: kept.go === true }
    const { network, account } = kept?.over ?? {}
    if ((network === 'mainnet' || network === 'testnet') && typeof account === 'string' && StrKey.isValidEd25519PublicKey(account)) return { over: { network, account } }
  } catch {
    // Blocked, or not written here.
  }
  return null
}

/** Forgets the link that was open in this tab. */
export function forgetLink(): void {
  held = null
  try { window.sessionStorage.removeItem(KEPT) } catch { /* blocked: nothing is kept either */ }
}

/** The page of a link that is made now. */
const LINK_PAGE = /^\/mt?\/?$/
const OLDER_PAGE = /^\/claim\//
/** The page of a network, with nothing of a link in its address. The server knows that much of any link, for the title and the preview. */
const plainOf = (network: string | null) => (network === 'testnet' ? '/mt' : '/m')
/** The plain page for a link by its whole address. */
function pageOf(href: string): string {
  const { pathname, searchParams } = new URL(href)
  return plainOf(LINK_PAGE.test(pathname) ? (pathname.startsWith('/mt') ? 'testnet' : 'mainnet') : searchParams.get('network'))
}

/**
 * Takes the link out of the address bar. Next's router remembers the address too,
 * and learns of the change only once it is running, which is after this page's
 * own first effects: so it is told a moment later. Until then its state for the
 * Back button has to stay as it is.
 */
function clearAddress(plain: string): void {
  window.history.replaceState(window.history.state, '', plain)
  setTimeout(() => {
    if (window.location.pathname === plain && !window.location.hash) window.history.replaceState(null, '', plain)
  })
}

/**
 * The link of the page on screen, by its whole address: the one that was just
 * opened, or the one that this tab had before the page was loaded again or a
 * wallet was unlocked. `inside`: the page is open inside another app.
 */
export function openLink({ inside = false } = {}): Kept {
  const { href, pathname, search, hash } = window.location
  const kept = readKept()
  const plain = LINK_PAGE.test(pathname)
  // What is cut or changed counts too: it is what was opened, and not the link before it.
  if (plain ? hash.length > 1 : new URLSearchParams(hash.slice(1)).has('s')) {
    // The same link again, as it was opened first: that is still the one that was asked for.
    const go = kept !== null && 'href' in kept && kept.go && kept.href.endsWith(hash)
    // Out of the address only once it is safely in the tab.
    if (keep({ href, go }) && !inside) clearAddress(pageOf(href))
    return { href, go }
  }
  const same = kept && (plain
    ? pageOf(href) === ('href' in kept ? pageOf(kept.href) : plainOf(kept.over.network))
    : 'href' in kept && kept.href.startsWith(`${window.location.origin}${pathname}${search}#`))
  return same ? kept : { href, go: false }
}

/**
 * Call with `true` before the person leaves to unlock their wallet: the link is
 * then taken when they are back. Call with `false` once that was begun, or not
 * wanted any more, so that it never happens twice.
 */
export function goOnAfterUnlock(go: boolean): void {
  const kept = readKept()
  if (kept && 'href' in kept && kept.go !== go) keep({ ...kept, go })
}

/** The link is over, however it ended. Its key goes, and the page still knows which link it was. */
export function closeLink(network: VeilNetworkName, account: string): void {
  keep({ over: { network, account } })
  const { pathname, search, hash } = window.location
  if ((LINK_PAGE.test(pathname) && (hash || search)) || OLDER_PAGE.test(pathname)) clearAddress(plainOf(network))
}

/** The pages that stand between a link and its money. */
const BETWEEN: ReadonlySet<string> = new Set(['/m', '/mt', '/lock', '/recover', '/'])

/** Called for each page as it is shown (components/UnlockReturn.tsx). The account of a link that is over is no secret, and says which it was to somebody who comes back. */
export function linkVisit(path: string): void {
  if (BETWEEN.has(path) || OLDER_PAGE.test(path)) return
  const kept = readKept()
  if (!kept || !('over' in kept)) forgetLink()
}
