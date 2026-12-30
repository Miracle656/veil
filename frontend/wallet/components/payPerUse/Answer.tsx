/** What a paid address sent back, as text: somebody else's server wrote it. */
import { TxLink, WholeAddress } from '@/components/ui/Job'
import { describeAnswer } from '@/lib/payPerUseAnswer'

const IS_ADDRESS = /^[GC][A-Z2-7]{55}$/

/** A server names its own transaction, so it becomes a link only when it can be one. */
export const LedgerLink = ({ hash }: { hash: string }) => (/^[0-9a-f]{64}$/i.test(hash) ? <TxLink hash={hash} inline /> : hash)

export function Answer({ text }: { text: string }) {
  const { message, rows, raw } = describeAnswer(text)
  return (
    <>
      {message && <p className="font-lora text-[1.375rem] leading-snug [overflow-wrap:anywhere]">{message}</p>}
      {rows.length > 0 && (
        <dl className="veil-rows">
          {rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd className={row.mono && row.label !== 'Transaction' ? 'veil-mono' : undefined}>
                {row.label === 'Transaction' ? <LedgerLink hash={row.value} /> : IS_ADDRESS.test(row.value) ? <WholeAddress value={row.value} /> : row.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {raw !== null && (
        <details>
          <summary className="veil-small cursor-pointer">
            {message || rows.length ? 'Show exactly what the server sent' : 'What the server sent'}
          </summary>
          <pre className="veil-mono mt-2 whitespace-pre-wrap break-all text-[0.875rem]">{raw || '(nothing)'}</pre>
        </details>
      )}
    </>
  )
}
