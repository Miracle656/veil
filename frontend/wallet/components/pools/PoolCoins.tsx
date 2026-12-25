import { TokenIcon } from '@/components/ui/primitives'
import type { Pool } from '@/lib/pools/list'

/** A pool's two tokens, one coin over the other. The names stand beside it, so it says nothing itself. */
export function PoolCoins({ pool, size }: { pool: Pool; size: number }) {
  return (
    <span className="veil-pool-coins" aria-hidden="true">
      {[pool.a.token, pool.b.token].map((token) => (
        <TokenIcon key={token.key} code={token.code} verified={token.verified} size={size} alt="" />
      ))}
    </span>
  )
}
