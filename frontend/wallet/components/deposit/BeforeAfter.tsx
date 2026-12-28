/**
 * What a deposit address is for, told as one example: the same two payments,
 * first to one address for everybody, then to one each. For somebody who has no
 * address yet, and on mainnet, where the feature is closed. Nobody's data, and
 * nothing in it can be pressed or copied. Two lists with headings, so a screen
 * reader hears the same story in the same order (Safari needs the role for that).
 */
import { useId } from 'react'

export function BeforeAfter() {
  const id = useId()
  return (
    <section className="veil-depo-eg" aria-labelledby={id}>
      <p id={id} className="veil-depo-eg__tag">Example</p>
      <div className="veil-depo-eg__halves">
        <div>
          <h2 className="veil-h3">You gave everybody your address</h2>
          <ul role="list">
            <li><strong>+5 XLM</strong> <span className="veil-depo-eg__from">from <span className="veil-mono">GBTH…7QKD</span></span></li>
            <li><strong>+5 XLM</strong> <span className="veil-depo-eg__from">from <span className="veil-mono">GDEB…X3RJ</span></span></li>
            <li><span>Who still owes you?</span> <b className="veil-depo-eg__end">No idea.</b></li>
          </ul>
        </div>
        <div>
          <h2 className="veil-h3">You gave each one a deposit address</h2>
          <ul role="list">
            <li><b className="veil-depo-eg__name">Kemi</b> <strong>+5 XLM</strong> <span className="veil-state veil-depo-eg__end" data-tone="up">Paid</span></li>
            <li><b className="veil-depo-eg__name">Bola</b> <strong>+5 XLM</strong> <span className="veil-state veil-depo-eg__end" data-tone="up">Paid</span></li>
            <li><b className="veil-depo-eg__name">Chidi</b> <span className="veil-state veil-depo-eg__end" data-tone="off">Waiting</span></li>
          </ul>
        </div>
      </div>
      <p className="veil-text">The money goes to the same wallet both times. A deposit address is just your address with a name tag on it.</p>
    </section>
  )
}
