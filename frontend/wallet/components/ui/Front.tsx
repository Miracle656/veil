/**
 * A screen outside the menu: welcome, unlock, recover. The name stands at the
 * top, as it does on the website, and what the screen says takes the rest of
 * the window: a `Job`, or a `.veil-open` with its words in the middle.
 */
import type { ReactNode } from 'react'

import { VeilWordmark } from './VeilMark'

export function Front({ action, children }: {
  /** On the right of the name: the network, or a way back. */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="veil-front">
      <header className="veil-front__bar">
        <VeilWordmark />
        {action}
      </header>
      <main className="veil-front__main">{children}</main>
    </div>
  )
}
