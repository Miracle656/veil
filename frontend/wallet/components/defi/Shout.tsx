/**
 * A page's opening words, set as the website sets its own: Anton, in capitals,
 * one line to a string. A `*` in a line is where the thing the words are about
 * stands among them: Veil's silver card, or a coin. Its parent is a size
 * container (.veil-feature), so the words fill the column whatever its width.
 */
import Image from 'next/image'

import { TOKEN_LOGOS } from '@/components/ui/primitives'

export type ShoutThing = 'card' | 'XLM' | 'USDC'

function Thing({ is }: { is: ShoutThing }) {
  if (is !== 'card') {
    return (
      <span className="veil-obj veil-obj--coin" data-coin={is}>
        <Image src={TOKEN_LOGOS[is]} alt="" width={120} height={120} />
      </span>
    )
  }
  return (
    <span className="veil-obj veil-obj--card" aria-hidden="true">
      <svg viewBox="0 0 96 96" focusable="false">
        <rect x="22" y="26" width="52" height="12" rx="6" />
        <rect x="28" y="44" width="40" height="12" rx="6" opacity="0.5" />
        <rect x="34" y="62" width="28" height="12" rx="6" opacity="0.22" />
      </svg>
    </span>
  )
}

export function Shout({ id, lines, thing }: { id?: string; lines: readonly string[]; thing: ShoutThing }) {
  return (
    <h1 id={id} className="veil-shout veil-enter">
      {lines.map((line) => {
        const [before, after] = line.split('*')
        return (
          // A space between lines, so it reads as a sentence where the lines are not seen.
          <span key={line}>
            {before}
            {after !== undefined && <Thing is={thing} />}
            {after}{' '}
          </span>
        )
      })}
    </h1>
  )
}
