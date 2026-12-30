/**
 * Veil's fee payer for v2 wallets, on testnet (docs/V2_FEE_RELAY.md).
 *
 * POST { func, auth }: one contract call (base64 HostFunction XDR) and its
 * signed authorizations (base64 SorobanAuthorizationEntry XDR). If it is a
 * call Veil pays for (lib/v2/relayPolicy.ts), the fee payer becomes the
 * transaction's source, pays the fee and submits it. The answer is the
 * transaction's hash, the fee charged and the call's return value.
 *
 * GET: the fee payer's address and the most it pays for one call, so the
 * wallet can simulate with the right source before it signs.
 *
 * The fee payer authorises nothing. Authorizations that borrow the
 * transaction's source are refused before simulation. The simulation runs in
 * enforce mode, so a call that needs a signature it was not given fails
 * instead of having one recorded for it.
 *
 * Set V2_RELAYER_SECRET_KEY (server only, no NEXT_PUBLIC_ prefix) to a funded
 * testnet account. Without it the route answers 503 and the v2 test page pays
 * from its own throwaway test account, as before.
 *
 * The fee payer itself (its key, queue, budget and fee caps) is in
 * lib/v2/feePayer.ts, shared with Veil's x402 facilitator.
 */

import { xdr } from '@stellar/stellar-sdk'

import {
  MAX_FEE_STROOPS,
  authOf,
  isVeilWallet,
  oneAtATime,
  prepareAsFeePayer,
  relayerKey,
  scope,
  sendAsFeePayer,
  short,
  testnetServer,
  xlm,
} from '@/lib/v2/feePayer'
import { createWindowLimiter, planRelay } from '@/lib/v2/relayPolicy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const CALLS_PER_HOUR = 60
const WALLETS_PER_HOUR = 12
const HOUR_MS = 3_600_000
/** Base64 XDR, generous for a passkey plus an ML-DSA-65 signature. */
const MAX_XDR_CHARS = 64_000
const MAX_AUTH_SENT = 16

const callsByCaller = createWindowLimiter(CALLS_PER_HOUR, HOUR_MS)
const walletsByCaller = createWindowLimiter(WALLETS_PER_HOUR, HOUR_MS)

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

const notOffered = () => json({ error: 'Veil is not paying fees on this server.' }, 503)

const callerOf = (req: Request) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'

export async function GET() {
  const key = relayerKey()
  if (!key) return notOffered()
  return json({
    relayer: key.publicKey(),
    network: 'testnet',
    maxFeeXlm: xlm(MAX_FEE_STROOPS),
    maxCreateFeeXlm: xlm(MAX_FEE_STROOPS),
  })
}

type Decoded = { func: xdr.HostFunction; auth: xdr.SorobanAuthorizationEntry[] }

function decode(body: unknown): Decoded | null {
  if (!body || typeof body !== 'object') return null
  const { func, auth } = body as { func?: unknown; auth?: unknown }
  if (typeof func !== 'string' || func.length > MAX_XDR_CHARS) return null
  if (!Array.isArray(auth) || auth.length > MAX_AUTH_SENT) return null
  if (!auth.every((entry) => typeof entry === 'string' && entry.length <= MAX_XDR_CHARS)) return null
  try {
    return {
      func: xdr.HostFunction.fromXDR(func, 'base64'),
      // Array.from makes the list in this module's realm. The XDR writer checks
      // `instanceof Array`, which an array parsed by another realm (as in a
      // test runner) fails.
      auth: Array.from(auth as string[], (entry) => xdr.SorobanAuthorizationEntry.fromXDR(entry, 'base64')),
    }
  } catch {
    return null
  }
}

export async function POST(req: Request) {
  const key = relayerKey()
  if (!key) return notOffered()

  const call = decode(await req.json().catch(() => null))
  if (!call) {
    return json({ error: 'Send { func, auth }: one contract call and its signed authorizations, as base64 XDR.' }, 400)
  }
  const plan = planRelay(call.func, call.auth, scope)
  if (!plan.ok) return json({ error: plan.reason }, 403)

  const caller = callerOf(req)
  if (!callsByCaller.take(caller)) return json({ error: 'Too many calls from here. Try again within the hour.' }, 429)
  if (plan.kind === 'create-wallet' && !walletsByCaller.take(caller)) {
    return json({ error: 'Too many new wallets from here. Try again within the hour.' }, 429)
  }

  const server = testnetServer()
  try {
    for (const wallet of plan.wallets) {
      if (!(await isVeilWallet(server, wallet))) {
        return json({ error: 'Only Veil v2 wallets may sign a call Veil pays for.' }, 403)
      }
    }

    return await oneAtATime(async () => {
      const ready = await prepareAsFeePayer(server, key, call)
      if (!ready.ok && ready.outside !== undefined) {
        return json({ error: `Veil pays only for calls that stay within its own v2 contracts. This one runs ${ready.outside}.` }, 403)
      }
      if (!ready.ok) return json({ error: `The network refused this call: ${short(ready.sim.error)}` }, 422)
      // What is signed must still be only the wallets' own authorizations.
      if (!planRelay(call.func, authOf(ready.prepared), scope).ok) return json({ error: 'The call changed while it was prepared.' }, 422)

      if (ready.fee > MAX_FEE_STROOPS) {
        return json({ error: `This call would cost up to ${xlm(ready.fee)} XLM, more than the ${xlm(MAX_FEE_STROOPS)} XLM Veil pays for it.` }, 422)
      }
      const sent = await sendAsFeePayer(server, key, ready.prepared, ready.fee, caller)
      if (!sent.ok) return json({ error: sent.error, ...(sent.hash ? { hash: sent.hash } : {}) }, sent.status)
      return json({
        hash: sent.hash,
        feeXlm: xlm(sent.feeStroops),
        txBytes: ready.prepared.toEnvelope().toXDR().length,
        returnValue: sent.returnValue?.toXDR('base64') ?? null,
      })
    })
  } catch (error: unknown) {
    console.error('[v2 relay]', error instanceof Error ? error.message : error)
    return json({ error: 'The network could not be reached. Try again.' }, 502)
  }
}
