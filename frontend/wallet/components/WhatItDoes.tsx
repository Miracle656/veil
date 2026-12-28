/**
 * What a call that an app asks for would do, as Veil read it from the network
 * (lib/connectInvoke.ts): for the window of Veil Connect and for an app that is
 * connected through WalletConnect.
 */
import type { Approval, Movement } from '@/lib/connectInvoke'

export const label: React.CSSProperties = { fontSize: '0.8rem', opacity: 0.6 }
export const mono: React.CSSProperties = {
  fontFamily: 'Inconsolata, monospace',
  fontSize: '0.8rem',
  wordBreak: 'break-all',
  opacity: 0.85,
}

/** The line above the sums. A call that is not read as a payment may still move money by its contract's own rules, so nothing is promised about it. */
export const whatItTakes = (money: boolean, approvals: Approval[]): string => {
  if (money) return 'Money this will take from you'
  return approvals.length > 0 ? 'Veil cannot tell whether this takes money from you. Read every call below before you approve.' : 'This does not take any money from you'
}

/** Each sum that leaves, in the coin that Veil knows by its issuer, or else by its whole contract, and the whole address it goes to. */
export function MoneyThatLeaves({ movements }: { movements: Movement[] }) {
  return (
    <>
      {movements.map((m, i) => (
        <div key={i}>
          <p>
            {m.amount !== null ? `${m.amount} ${m.code}` : `${m.raw.toString()} units of an unverified token`}
            {' from your '}
            {m.from === 'wallet' ? 'wallet' : 'spending account'}
            {m.to === null ? ', destroyed (burned)' : ', sent to'}
          </p>
          {m.to !== null && <p style={mono}>{m.to}</p>}
          {m.amount === null && (
            <>
              <p style={label}>Token contract (Veil does not recognise it, so check it yourself)</p>
              <p style={mono}>{m.token}</p>
            </>
          )}
        </div>
      ))}
    </>
  )
}

/** Every call that is approved, with the ones inside it. */
export function EverythingApproved({ approvals, open }: { approvals: Approval[]; open?: boolean }) {
  if (approvals.length === 0) return null
  return (
    <details open={open}>
      <summary style={{ cursor: 'pointer', opacity: 0.8 }}>Everything you are approving</summary>
      {approvals.map((a, i) => (
        <div key={i} style={{ marginTop: '0.6rem' }}>
          <p style={label}>As your {a.signer === 'wallet' ? 'wallet' : 'spending account'}</p>
          {a.calls.map((c, j) => (
            <div key={j} style={{ marginLeft: `${c.depth * 0.9}rem`, marginTop: '0.35rem' }}>
              <p style={mono}>{c.method}({c.args.join(', ')})</p>
              <p style={{ ...mono, opacity: 0.55 }}>on {c.contract}</p>
            </div>
          ))}
        </div>
      ))}
    </details>
  )
}
