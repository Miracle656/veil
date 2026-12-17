/**
 * Veil's x402 facilitator, GET /supported: what it settles and who pays the fee (lib/x402Facilitator.ts). Stellar testnet
 * only; it settles payments from Veil v2 wallets, and Veil pays the fee.
 */
import { facilitatorSupported } from '@/lib/x402Facilitator'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET() {
  return facilitatorSupported()
}
