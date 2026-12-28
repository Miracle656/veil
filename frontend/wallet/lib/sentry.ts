import * as Sentry from '@sentry/nextjs'

const STORAGE_KEY = 'veil_sentry_opt_in'

// Every kind of Stellar address: G… and C… (56 characters), and M… and W…, which
// have a number in them and are longer. Secret keys start with S.
const STELLAR_ADDRESS_RE = /[GCMW][A-Z2-7]{55,}/g
const STELLAR_SECRET_RE = /S[A-Z2-7]{55}/g
// What stands after the # of a money link: its code or key, and a note from one person to
// another. By the page it is on, by the length of a code, or by the older kind's s=.
const LINK_PAGE_RE = /(\/mt?\/?(?:\?[^\s#"'<>]*)?)(?:#|%23)[^\s"'<>]+/g
const LINK_RE = /(?:#|%23)(?:[1-9A-HJ-NP-Za-km-z]{25}|[^\s#"'<>]*\bs(?:=|%3D))[^\s"'<>]*/gi
// A transaction's hash leads to its accounts as surely as an address does.
const HASH_RE = /\b[0-9a-f]{64,72}\b/gi
// Amounts followed by a known asset code.
const AMOUNT_RE = /\b\d+(\.\d+)?\s+(XLM|USDC|BTC|ETH|xlm|usdc|btc|eth)\b/g
// A Nigerian identity number, and also a phone number.
const ELEVEN_DIGIT_RE = /\b\d{11}\b/g

export function getSentryOptIn(): boolean {
  if (typeof window === 'undefined') return false
  return window.localStorage.getItem(STORAGE_KEY) === 'true'
}

export function setSentryOptIn(value: boolean): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(STORAGE_KEY, String(value))
}

type SentryEvent = Parameters<NonNullable<Parameters<typeof Sentry.init>[0]['beforeSend']>>[0]

function scrubString(value: string): string {
  return value
    .replace(LINK_PAGE_RE, '$1#[link]')
    .replace(LINK_RE, '#[link]')
    .replace(STELLAR_ADDRESS_RE, '[address]')
    .replace(STELLAR_SECRET_RE, '[secret]')
    .replace(HASH_RE, '[hash]')
    .replace(AMOUNT_RE, '[amount]')
    .replace(ELEVEN_DIGIT_RE, '[redacted]')
}

/** Deeper than any event is. What lies below is left out rather than sent as it is. */
const DEEPEST = 12

/** `value` with every text in it scrubbed, however deep it lies. */
function scrubAll(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubString(value)
  if (value === null || typeof value !== 'object') return value
  if (depth >= DEEPEST) return undefined
  if (Array.isArray(value)) return value.map((one) => scrubAll(one, depth + 1))
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [scrubString(key), scrubAll(one, depth + 1)]))
}

/**
 * The whole event: what an error says, and also the trail that led to it, whose web
 * addresses and log lines name accounts too. One that cannot be scrubbed is not sent.
 */
export function scrubEvent(event: SentryEvent): SentryEvent | null {
  try {
    return scrubAll(event) as SentryEvent
  } catch {
    return null
  }
}

let initialized = false

export function initSentry(): void {
  if (typeof window === 'undefined') return
  if (!getSentryOptIn()) return
  if (initialized) return
  initialized = true

  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.NODE_ENV,
    tracesSampleRate: 0,
    beforeSend: scrubEvent,
    // What was pressed is noted with its label, and a label can hold a name or an amount.
    beforeBreadcrumb: (crumb) => (crumb.category?.startsWith('ui.') ? null : crumb),
  })
}

export function resetSentryInitForTesting(): void {
  initialized = false
}
