/**
 * What "Bring in USDC" (app/receive/other-chain) shows until the browser has
 * taken it over: its opening words, and the shape of the rest at the same size.
 * The server writes this, and it cannot know which network the wallet is on, so
 * nothing here depends on that.
 */
import { Shout } from '@/components/defi/Shout'
import { Pending } from '@/components/ui/primitives'

/** A line of words that is still to come. */
const Line = ({ of }: { of: string }) => <Pending className={of} />

export function BridgeWait() {
  return (
    <div className="veil-feature veil-bridgewait" aria-busy="true">
      <span className="sr-only" role="status">
        Loading
      </span>
      <div className="veil-job">
        <header data-area="words">
          <Shout lines={['Bring in', 'USDC *']} thing="USDC" />
          <p className="veil-lead">
            <Line of="is-long" />
          </p>
          <p className="veil-facts">
            <Line of="is-fact" />
            <Line of="is-fact" />
          </p>
        </header>

        <div data-area="form" className="veil-form on-sand" aria-hidden="true">
          {['send', 'receive'].map((amount) => (
            <div key={amount}>
              <div className="veil-form__line">
                <Pending />
                <Pending />
              </div>
              <div className={`veil-form__amount${amount === 'receive' ? ' is-said' : ''}`}>
                <span className="veil-amount">
                  <Pending width="1.6em" />
                </span>
              </div>
              {amount === 'receive' && <Line of="is-long" />}
            </div>
          ))}
          <div className="veil-options">
            <Line of="is-option" />
            <Line of="is-option" />
          </div>
          <div className="veil-rows">
            {[0, 1, 2].map((row) => (
              <div key={row}>
                <Pending width="6em" />
                <Pending width="8em" />
              </div>
            ))}
          </div>
          <Line of="is-button" />
        </div>

        <ol data-area="side" className="veil-way" aria-hidden="true">
          {[0, 1, 2].map((stop) => (
            <li key={stop}>
              <span className="veil-way__stop" />
              <div>
                <strong>
                  <Pending />
                </strong>
                <p className="veil-small">
                  <Line of="is-long" />
                </p>
              </div>
            </li>
          ))}
        </ol>
      </div>

      <div className="veil-sentit" aria-hidden="true">
        <div>
          <p className="veil-h2">
            <Pending width="7em" />
          </p>
          <p className="veil-text">
            <Line of="is-long" />
          </p>
        </div>
        <Line of="is-button" />
      </div>
    </div>
  )
}
