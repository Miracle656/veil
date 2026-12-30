/**
 * A page's opening words, set as the website sets its own: Anton, in capitals,
 * one line to a string. A `*` in a line is where the thing the words are about
 * stands among them: Veil's silver card, a coin, or Yield's plant. Its parent is a size
 * container (.veil-feature), so the words fill the column whatever its width.
 */
import Image from 'next/image'

import { TOKEN_LOGOS } from '@/components/ui/primitives'
import { Plant } from '@/components/yield/Plant'

export type ShoutThing = 'card' | 'XLM' | 'USDC' | 'EURC' | 'plant'

function Thing({ is }: { is: ShoutThing }) {
  if (is === 'plant') {
    // In flower: it grows in once, with the words.
    return (
      <span className="veil-obj veil-obj--plant">
        <Plant stage={4} />
      </span>
    )
  }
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

export function Shout({ id, lines, thing = [] }: {
  id?: string
  lines: readonly string[]
  /** What stands at the `*`, or a list when there is more than one. */
  thing?: ShoutThing | readonly ShoutThing[]
}) {
  const things = [thing].flat()
  let placed = 0
  return (
    <h1 id={id} className="veil-shout veil-enter">
      {lines.map((line) => {
        const [before, after] = line.split('*')
        // The object keeps to the word before it: on a phone, where the lines
        // run on, it would otherwise stand alone at the start of one.
        const word = before.trimEnd().lastIndexOf(' ') + 1
        return (
          // A space between lines, so it reads as a sentence where the lines are not seen.
          <span key={line}>
            {before.slice(0, word)}
            <span className="whitespace-nowrap">
              {before.slice(word)}
              {after !== undefined && <Thing is={things[placed++]} />}
            </span>
            {after}{' '}
          </span>
        )
      })}
    </h1>
  )
}
