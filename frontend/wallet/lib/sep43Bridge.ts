/**
 * SEP-43 popup bridge protocol for Veil.
 *
 * The Stellar Wallets Kit adapter (`sdk/src/stellarWalletsKit.ts`) opens a
 * popup at `https://app.useveilapp.xyz/connect/sep43` when it cannot find
 * `window.veil` — that is, every desktop or mobile browser where Veil is not
 * the in-app dApp browser. This module holds the protocol constants and the
 * pure logic (no `window`, no signing) so the page component can focus on
 * rendering and the rules here can be tested in isolation.
 *
 * Protocol (all messages carry `veil: VEIL_PROTOCOL`)
 * ────────────────────────────────────────────────────
 * Wallet → caller on load:  { veil, type: 'ready' }
 * Caller → wallet:          { veil, id, type: 'request', method, chain, network, params }
 * Wallet → caller on ok:    { veil, id, type: 'result', result }
 * Wallet → caller on fail:  { veil, id, type: 'error', error: { code, message } }
 *
 * Methods the bridge handles
 * ──────────────────────────
 *  connect         params: {}                       → { address }
 *  sign            params: { payload, submit? }     → { blob, address }
 *  signAuthEntry   params: { payload }              → { signature, address }
 *  signMessage     params: { message }              → { signature, address }
 *
 * Security notes
 * ──────────────
 * The only origins the bridge will accept requests from are the ones registered
 * in CONNECT_APPS and CONNECT_TEST_APPS (lib/connect.ts). `event.source` is
 * compared against the popup handle the adapter kept after `window.open`, and
 * `event.origin` is compared here. Both checks are required: `origin` alone
 * does not prove the sender is the direct opener; `source` alone would allow
 * any frame on the right origin.
 *
 * Nothing here is a window and nothing reads `process.env`, so it is safe to
 * import in tests without a DOM.
 */

import { CONNECT_APPS, CONNECT_TEST_APPS } from './connect'

export const VEIL_PROTOCOL = 1

/** Marker on every message either side sends. */
export const VEIL_MSG_KEY = 'veil' as const

/**
 * Every origin registered in CONNECT_APPS and CONNECT_TEST_APPS, deduped.
 * These are the only origins that may open the bridge popup and receive signed
 * results. The list is derived at module load time so it stays in sync with
 * connect.ts automatically.
 */
export function getAllowedBridgeOrigins(): readonly string[] {
  const seen = new Set<string>()
  for (const app of [...Object.values(CONNECT_APPS), ...Object.values(CONNECT_TEST_APPS)]) {
    for (const o of app.origins) seen.add(o)
  }
  return [...seen]
}

export type Sep43Method = 'connect' | 'sign' | 'signAuthEntry' | 'signMessage'

export interface Sep43Request {
  id: string
  method: Sep43Method
  chain: string
  network: string
  params: Record<string, unknown>
}

export type Sep43Reply =
  | { type: 'result'; result: unknown }
  | { type: 'error'; error: { code: number; message: string } }

/** Sent as the first message to tell the opener we are listening. */
export function readyMessage(): Record<string, unknown> {
  return { [VEIL_MSG_KEY]: VEIL_PROTOCOL, type: 'ready' }
}

export function resultMessage(id: string, result: unknown): Record<string, unknown> {
  return { [VEIL_MSG_KEY]: VEIL_PROTOCOL, id, type: 'result', result }
}

export function errorMessage(id: string, code: number, message: string): Record<string, unknown> {
  return { [VEIL_MSG_KEY]: VEIL_PROTOCOL, id, type: 'error', error: { code, message } }
}

/** True when the message is a bridge request the page should handle. */
export function isBridgeMessage(data: unknown): data is { veil: number } {
  if (typeof data !== 'object' || data === null) return false
  return (data as Record<string, unknown>)[VEIL_MSG_KEY] === VEIL_PROTOCOL
}

/**
 * Parse an incoming postMessage into a typed request, or return a reason to
 * reject it. The caller must already have checked `event.origin` and
 * `event.source` before calling this.
 */
export type ParseResult =
  | { ok: true; request: Sep43Request }
  | { ok: false; reason: string }

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/
const KNOWN_METHODS: readonly string[] = ['connect', 'sign', 'signAuthEntry', 'signMessage']

export function parseBridgeMessage(data: unknown): ParseResult {
  if (!isBridgeMessage(data)) return { ok: false, reason: 'Not a bridge message.' }
  const d = data as Record<string, unknown>
  if (d.type !== 'request') return { ok: false, reason: 'Not a request.' }

  const id = d.id
  if (typeof id !== 'string' || !REQUEST_ID.test(id)) {
    return { ok: false, reason: 'Missing or invalid request id.' }
  }

  const method = d.method
  if (typeof method !== 'string' || !KNOWN_METHODS.includes(method)) {
    return { ok: false, reason: `Unknown method: ${String(method)}` }
  }

  const chain = d.chain
  if (chain !== 'stellar') {
    return { ok: false, reason: `Unsupported chain: ${String(chain)}` }
  }

  const network = d.network
  if (network !== 'mainnet' && network !== 'testnet') {
    return { ok: false, reason: `Unsupported network: ${String(network)}` }
  }

  const params = d.params
  if (typeof params !== 'object' || params === null) {
    return { ok: false, reason: 'Params must be an object.' }
  }

  return {
    ok: true,
    request: {
      id,
      method: method as Sep43Method,
      chain,
      network,
      params: params as Record<string, unknown>,
    },
  }
}

/**
 * Is this origin allowed to use the bridge?
 *
 * An origin is allowed when it is registered in CONNECT_APPS or
 * CONNECT_TEST_APPS. The check is exact: scheme, host and port all matter.
 * No suffix matching, no wildcard.
 *
 * In development mode (`isDev = true`) localhost origins are also allowed so
 * you can try the bridge page locally without deploying it.
 */
export function isAllowedBridgeOrigin(origin: string, isDev = false): boolean {
  if (getAllowedBridgeOrigins().includes(origin)) return true
  if (isDev && /^https?:\/\/localhost(:\d+)?$/.test(origin)) return true
  return false
}

/**
 * Describe the action being requested in one plain-language sentence.
 *
 * Shown in the approval dialog so the user knows what they are agreeing to
 * before the passkey prompt appears.
 */
export function describeRequest(req: Sep43Request): string {
  switch (req.method) {
    case 'connect':
      return 'Share your wallet address.'
    case 'sign': {
      const submit = req.params.submit === true
      return submit
        ? 'Sign and submit a transaction to the Stellar network.'
        : 'Sign a transaction (it will not be submitted automatically).'
    }
    case 'signAuthEntry':
      return 'Authorise a Soroban contract entry with your passkey.'
    case 'signMessage':
      return 'Sign a message with your wallet.'
    default:
      return 'Complete a wallet operation.'
  }
}

/** Extract the XDR payload (transaction or auth entry) from sign/signAuthEntry params. */
export function extractPayload(params: Record<string, unknown>): string | null {
  const p = params.payload
  return typeof p === 'string' && p.length > 0 ? p : null
}

/** Extract the message from signMessage params. */
export function extractMessage(params: Record<string, unknown>): string | null {
  const m = params.message
  return typeof m === 'string' && m.length > 0 ? m : null
}
