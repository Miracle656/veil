/**
 * Questions to a Stellar RPC as plain JSON, for deposit addresses. The Stellar
 * SDK's own client cannot be told to stop, gives no error codes, and throws at
 * whatever holds a muxed contract address.
 */

const ANSWER_LIMIT_MS = 15_000
/** Asked this often before the RPC counts as down, with a wait in between that doubles. */
const TRIES = 3
const FIRST_WAIT_MS = 500

/** What the RPC refused, with its own code for why. */
export class RpcAnswered extends Error {
  constructor(readonly code: number, message: string) {
    super(message)
    this.name = 'RpcAnswered'
  }
}

/** Resolves after `ms`, or at once when told to stop. */
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    if (signal?.aborted) done()
    else signal?.addEventListener('abort', done)
  })
}

/** One try. Throws RpcAnswered when it is refused, and anything else when no answer came. */
export async function askOnce(url: string, method: string, params: object, signal?: AbortSignal): Promise<unknown> {
  // One of its own for each request: AbortSignal.any is missing in older browsers.
  const stop = new AbortController()
  const end = () => stop.abort()
  const timer = setTimeout(end, ANSWER_LIMIT_MS)
  signal?.addEventListener('abort', end)
  if (signal?.aborted) end()
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: stop.signal,
    })
    if (!response.ok) throw new Error(`The RPC answered ${response.status}.`)
    const { result, error } = (await response.json()) as { result?: unknown; error?: { code?: unknown; message?: unknown } }
    if (error) throw new RpcAnswered(Number(error.code), String(error.message))
    return result
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', end)
  }
}

/** An answer, tried again when none came. What the RPC refuses is not tried again: it would say the same. */
export async function ask(url: string, method: string, params: object, signal?: AbortSignal): Promise<unknown> {
  for (let tries = 1; ; tries++) {
    try {
      return await askOnce(url, method, params, signal)
    } catch (error) {
      if (error instanceof RpcAnswered || tries >= TRIES || signal?.aborted) throw error
      await wait(FIRST_WAIT_MS * 2 ** (tries - 1), signal)
    }
  }
}
