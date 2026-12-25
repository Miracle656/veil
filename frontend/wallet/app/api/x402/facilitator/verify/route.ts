/**
 * Veil's x402 facilitator, POST /verify: would this payment settle? (lib/x402Facilitator.ts). Stellar testnet
 * only; it settles payments from Veil v2 wallets, and Veil pays the fee.
 */
import { facilitatorPost } from '@/lib/x402Facilitator'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export function POST(req: Request) {
  return facilitatorPost(req, 'verify')
}
