// Copied from frontend/wallet/lib/horizonAsk.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from './onPhone'
/**
 * Questions to Horizon as plain JSON, for deposit addresses on the spending
 * account (M…). The Stellar SDK's own client cannot be told to stop.
 */
import { NETWORKS, type VeilNetworkName } from './network'
import { ANSWER_LIMIT_MS, wait } from './rpcAsk'

const TRIES = 3
const FIRST_WAIT_MS = 500

/** Horizon's answer. `body` is null when it has no such account: that is an answer too. */
export interface HorizonAnswer {
  body: Record<string, unknown> | null
}

async function once(url: string, signal?: AbortSignal): Promise<HorizonAnswer> {
  const stop = new AbortController()
  const end = () => stop.abort()
  const timer = setTimeout(end, ANSWER_LIMIT_MS)
  signal?.addEventListener('abort', end)
  if (signal?.aborted) end()
  try {
    // Never from the browser's own store: a payment that came in a moment ago must be seen.
    const response = await fetch(url, { signal: stop.signal, cache: 'no-store' })
    if (response.status !== 404 && !response.ok) throw new Error(`Horizon answered ${response.status}.`)
    return { body: response.status === 404 ? null : ((await response.json()) as Record<string, unknown>) }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', end)
  }
}

/** Reads `path` on `network`, tried again when no answer came. Throws when none did. */
export async function askHorizon(network: VeilNetworkName, path: string, signal?: AbortSignal): Promise<HorizonAnswer> {
  for (let tries = 1; ; tries++) {
    try {
      return await once(`${NETWORKS[network].horizonUrl}${path}`, signal)
    } catch (error) {
      if (tries >= TRIES || signal?.aborted) throw error
      await wait(FIRST_WAIT_MS * 2 ** (tries - 1), signal)
    }
  }
}

/**
 * The last ledger that Horizon on `network` has. It is asked for by itself: the
 * header Latest-Ledger comes with an account, and not with what the account was
 * paid. Asked once, and throws when there is no answer.
 */
export async function horizonLedger(network: VeilNetworkName, signal?: AbortSignal): Promise<number> {
  const { body } = await once(`${NETWORKS[network].horizonUrl}/`, signal)
  const ledger = body?.history_latest_ledger
  if (typeof ledger !== 'number' || !Number.isInteger(ledger) || ledger <= 0) throw new Error('Horizon did not say its last ledger.')
  return ledger
}
