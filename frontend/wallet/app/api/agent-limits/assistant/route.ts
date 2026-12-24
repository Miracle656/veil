/**
 * Veil's assistant shopping on /agent-limits, Stellar testnet only
 * (lib/agentAssistant.ts). Claude decides what to buy; the page pays with the
 * agent's key, which never reaches this server.
 *
 * GET says whether it can answer here. POST `{ question }` starts a
 * conversation and POST `{ token, results }` continues it.
 */
import { assistantPost, assistantStatus } from '@/lib/agentAssistant'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export function GET() {
  return assistantStatus()
}

export function POST(req: Request) {
  return assistantPost(req)
}
