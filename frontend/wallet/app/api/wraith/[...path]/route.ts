import { PROXY_MAX_BODY_BYTES, PROXY_METHODS, forwardedHeaders, proxiedPath } from '@/lib/wraithProxy'

/**
 * A way to the backend for browsers that cannot reach its host.
 *
 * Why this exists and when a browser uses it: `lib/wraithBase.ts`.
 * What it will and will not carry: `lib/wraithProxy.ts`.
 *
 * It adds nothing and decides nothing. A request for an allowed path goes to
 * the backend as it came, and the backend's answer comes back as it was,
 * status included, so the wallet's own handling of errors, retries and
 * "service is waking up" behaves exactly as it does on a direct connection.
 *
 * Nothing about a request is logged here. Some of these carry identity
 * details (a NIN, a bank account); they pass through and are not kept.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
/** The backend's slowest routes wait on the payment provider. */
export const maxDuration = 30

const UPSTREAM_TIMEOUT_MS = 25_000

/** Server-side override first, so the proxy can be pointed elsewhere without a rebuild of the client. */
function upstream(): string {
  return (process.env.WRAITH_UPSTREAM_URL ?? process.env.NEXT_PUBLIC_WRAITH_URL ?? '').replace(/\/+$/, '')
}

function refuse(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } })
}

async function forward(request: Request, context: { params: Promise<{ path?: string[] }> }): Promise<Response> {
  const base = upstream()
  if (!base) return refuse(503, 'The backend is not configured.')

  if (!PROXY_METHODS.has(request.method)) return refuse(405, 'Method not allowed.')

  const { path: segments = [] } = await context.params
  const path = proxiedPath(segments)
  if (!path) return refuse(404, 'Not found.')

  let body: ArrayBuffer | undefined
  if (request.method !== 'GET') {
    body = await request.arrayBuffer()
    if (body.byteLength > PROXY_MAX_BODY_BYTES) return refuse(413, 'Request is too large.')
  }

  const search = new URL(request.url).search
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS)
  try {
    const answer = await fetch(`${base}${path}${search}`, {
      method: request.method,
      headers: forwardedHeaders(request.headers),
      body: body && body.byteLength > 0 ? body : undefined,
      signal: controller.signal,
      cache: 'no-store',
      redirect: 'manual',
    })
    return new Response(await answer.arrayBuffer(), {
      status: answer.status,
      headers: {
        'content-type': answer.headers.get('content-type') ?? 'application/json',
        'cache-control': 'no-store',
      },
    })
  } catch {
    // 503 is one of the statuses the wallet already treats as "try again
    // shortly", which is the truth here.
    return refuse(503, 'The backend did not answer.')
  } finally {
    clearTimeout(timer)
  }
}

export const GET = forward
export const POST = forward
export const DELETE = forward
