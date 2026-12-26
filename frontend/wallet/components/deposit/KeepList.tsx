/** The list as a file: saving it, and reading one back. The list is on this device alone, and names cannot be had back from the network. */
import { useRef, useState } from 'react'

import { depositListFile, readDepositListFile, type ChangedList } from '@/lib/depositAddresses'
import { keyMayBeLostText } from '@/lib/feePayer'

const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`

function saveAs({ name, text }: { name: string; text: string }) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // Later, as some browsers read it only after the click.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function KeepList({ wallet, any, onChanged }: {
  wallet: string
  /** Whether there is anything on the list to save. */
  any: boolean
  onChanged: (next: ChangedList) => void
}) {
  const file = useRef<HTMLInputElement>(null)
  const [said, setSaid] = useState<{ text: string; ok: boolean } | null>(null)

  const readBack = async (picked: File | undefined) => {
    if (!picked) return
    const result = readDepositListFile(wallet, await picked.text().catch(() => ''))
    if (!result.ok) return setSaid({ text: result.reason, ok: false })
    onChanged(result)
    const { added, already, unreadable } = result
    setSaid({
      text: [
        added > 0 ? `Added ${count(added, 'address', 'addresses')}.` : 'Nothing to add.',
        already > 0 ? `${count(already, 'was', 'were')} here already.` : '',
        unreadable > 0 ? `${count(unreadable, 'entry', 'entries')} could not be read.` : '',
      ].filter(Boolean).join(' '),
      ok: true,
    })
  }

  return (
    <section aria-labelledby="deposit-keep" className="veil-depo-side">
      <h2 id="deposit-keep" className="veil-h3">{any ? 'Keep your list' : 'Have a saved list?'}</h2>
      <p className="veil-small">
        {any
          ? `The names are in this browser and nowhere else. If you clear it or lose this device, the names are gone${
              // With a key that is in this browser alone, the money would go too, and the page says that of the key.
              keyMayBeLostText() ? '' : ', but never the money'
            }. Save them to a file to keep them.`
          : 'Veil keeps the names only in the browser where you made them, and the money does not depend on them. Read the file you saved, and the names are back on this page.'}
      </p>
      <div className="veil-depo-side__go">
        {any && <button type="button" className="veil-chip" onClick={() => saveAs(depositListFile(wallet))}>Save to a file</button>}
        <button type="button" className="veil-chip" onClick={() => file.current?.click()}>Read a saved file</button>
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          hidden
          aria-label="A saved list of deposit addresses"
          onChange={(event) => {
            void readBack(event.target.files?.[0])
            // So that the same file can be picked again.
            event.target.value = ''
          }}
        />
      </div>
      {said && <p role={said.ok ? 'status' : 'alert'} className={said.ok ? 'veil-small' : 'veil-error'}>{said.text}</p>}
    </section>
  )
}
