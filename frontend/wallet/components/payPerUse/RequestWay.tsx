/**
 * How a request is paid for with x402, in its four steps: you ask, the address
 * names its price, you pay, it answers. Each step says what was really asked,
 * paid and answered as soon as it is known. Drawn as the way in from another
 * chain is (components/defi/BridgeRoute.tsx).
 */
import type { ReactNode } from 'react'

import { VeilMark } from '@/components/ui/VeilMark'

/** What is known so far. A step without its word has not happened. */
export interface Asked {
  /** The address that was asked: its host and path. */
  where?: string
  /** Its price: "0.001 USDC". */
  price?: string
  /** What was paid, with its link to the ledger. */
  paid?: ReactNode
  /** The status it answered with once it was paid, or where it asked for nothing. */
  status?: number
}

export function RequestWay({ asked, now }: {
  asked: Asked
  /** The step under way, counted from 0. */
  now?: 0 | 2
}) {
  const { where, price, paid, status } = asked
  const steps: { mark: ReactNode; name: string; does: ReactNode; done: boolean }[] = [
    { mark: 'GET', name: 'You ask', does: where ?? 'With no payment yet.', done: where !== undefined && now !== 0 },
    { mark: '402', name: 'It names its price', does: price ?? 'Payment required, and how much.', done: price !== undefined },
    { mark: <VeilMark size={30} />, name: 'You pay', does: paid ?? 'With your passkey, inside your limit.', done: paid !== undefined },
    { mark: status ?? 200, name: 'It answers', does: status === undefined || status === 200 ? 'With what you asked for.' : 'But not with what you asked for.', done: status !== undefined },
  ]
  return (
    <ol className="veil-way" aria-label="How a request is paid for">
      {steps.map(({ mark, name, does, done }, i) => (
        <li key={name} data-state={i === now ? 'now' : done ? 'done' : undefined}>
          <span className="veil-way__stop">{typeof mark === 'object' ? mark : <b>{mark}</b>}</span>
          <div>
            <strong>{name}</strong>
            <p className="veil-small">{does}</p>
          </div>
        </li>
      ))}
    </ol>
  )
}
