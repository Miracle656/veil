/**
 * One deposit address in full: how it stands, the QR and the whole address to
 * give away, what came in and from whom, and its name and place on the list.
 */
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowUpRight, Check, Copy, Download, Link2, Share } from 'lucide-react'
import { QRCodeCanvas } from 'qrcode.react'

import { explorer, shortAddress } from '@/components/defi/screen'
import { WholeAddress } from '@/components/ui/Job'
import {
  payLink,
  renameDepositAddress,
  takeOffDepositAddress,
  type ChangedList,
  type DepositAddress,
} from '@/lib/depositAddresses'
import { downloadBrandedQr } from '@/lib/downloadBrandedQr'
import type { CameIn, MuxedDeposit } from '@/lib/muxedDeposits'
import { getNetworkName } from '@/lib/network'
import { timeLabel } from '@/lib/timeLabel'

import { money, standingInFull } from './words'

/** Payments, newest first: how much, from whom, when, and the transaction. */
export function CameInList({ deposits, of }: { deposits: readonly MuxedDeposit[]; of?: (deposit: MuxedDeposit) => ReactNode }) {
  return (
    <ul className="veil-depo-in">
      {[...deposits].reverse().map((deposit) => (
        <li key={deposit.eventId}>
          <span className="veil-words">
            <strong>{money(deposit.amount, deposit.asset)}</strong>
            <small>
              {of?.(deposit)}From{' '}
              <a
                href={explorer(deposit.from.startsWith('C') ? 'contract' : 'account', deposit.from)}
                target="_blank"
                rel="noreferrer"
                className="veil-inline veil-mono"
              >
                {shortAddress(deposit.from)}
              </a>
              , {timeLabel(Date.parse(deposit.at))}
            </small>
          </span>
          <a href={explorer('tx', deposit.txHash)} target="_blank" rel="noreferrer" className="veil-link">
            Transaction <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        </li>
      ))}
    </ul>
  )
}

export function OpenAddress({ wallet, address, cameIn, onChanged, onTakenOff }: {
  wallet: string
  address: DepositAddress
  cameIn: CameIn
  onChanged: (next: ChangedList) => void
  onTakenOff: (next: ChangedList) => void
}) {
  const id = useId()
  const qr = useRef<HTMLDivElement>(null)
  const link = payLink(address, window.location.origin)
  /** What was just copied, for a moment, or that the browser would not. */
  const [copied, setCopied] = useState<'link' | 'address' | 'refused' | null>(null)
  const [doing, setDoing] = useState<'rename' | 'take-off' | null>(null)
  const [name, setName] = useState(address.name)
  const [refused, setRefused] = useState<string | null>(null)

  const copy = async (what: 'link' | 'address', text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(what)
      window.setTimeout(() => setCopied((now) => (now === what ? null : now)), 2000)
    } catch {
      setCopied('refused')
    }
  }
  const share = async () => {
    if (typeof navigator.share !== 'function') return copy('link', link)
    try {
      await navigator.share({ title: 'Pay with Stellar', url: link })
    } catch { /* put away by the person */ }
  }
  const saveQr = () => {
    const canvas = qr.current?.querySelector('canvas')
    // By its last characters: all addresses of one wallet begin alike. Not by its name, which only the owner sees.
    if (canvas) void downloadBrandedQr({ qrCanvas: canvas, filename: `veil-deposit-${address.address.slice(-8)}.png`, address: address.address })
  }
  /** Closes the question, and takes the keyboard back to the button that opened it. */
  const more = useRef<HTMLDivElement>(null)
  const putBack = () => {
    const which = doing === 'rename' ? 0 : 1
    setDoing(null)
    setTimeout(() => more.current?.querySelectorAll('button')[which]?.focus(), 0)
  }
  const rename = (event: FormEvent) => {
    event.preventDefault()
    const result = renameDepositAddress(wallet, address.id, name)
    if (!result.ok) return setRefused(result.reason)
    onChanged(result)
    putBack()
  }

  return (
    <div className="veil-depo-open on-sand">
      <div className="veil-depo-open__give">
        <div ref={qr} className="veil-depo-open__qr">
          <QRCodeCanvas
            // On the canvas itself, which is already an image to a screen reader.
            aria-label={`QR code of the deposit address for ${address.name}`}
            value={address.address}
            size={240}
            bgColor="#ffffff"
            fgColor="#0F0F0F"
            // H, for the mark in the middle: see app/receive/page.tsx.
            level="H"
            imageSettings={{ src: '/veil-qr-mark.svg', height: 55, width: 55, excavate: true }}
          />
        </div>
        <div className="veil-depo-open__words">
          <p className="veil-h2">{standingInFull(address, cameIn)}</p>
          <div>
            <WholeAddress value={address.address} />
            {/* The address itself does not say which network it is for. */}
            <p className="veil-small">
              For {getNetworkName() === 'mainnet' ? 'mainnet' : 'the test network'} only. Few wallets can pay an address like this
              yet, so send the pay link: it says how.
            </p>
          </div>
          <div className="veil-depo-open__go">
            <button type="button" className="btn-gold" onClick={() => copy('link', link)}>
              {copied === 'link' ? <Check size={18} aria-hidden="true" /> : <Link2 size={18} aria-hidden="true" />}
              <span aria-live="polite">{copied === 'link' ? 'Copied' : 'Copy pay link'}</span>
            </button>
            <button type="button" className="btn-ghost" onClick={() => copy('address', address.address)}>
              {copied === 'address' ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
              <span aria-live="polite">{copied === 'address' ? 'Copied' : 'Copy address'}</span>
            </button>
            <button type="button" className="btn-ghost" onClick={share}>
              <Share size={18} aria-hidden="true" /> Share link
            </button>
            <button type="button" className="btn-ghost" onClick={saveQr}>
              <Download size={18} aria-hidden="true" /> Save QR
            </button>
            <a href={link} target="_blank" rel="noopener" className="btn-ghost">
              Pay page <ArrowUpRight size={18} aria-hidden="true" />
            </a>
          </div>
          {copied === 'refused' && (
            <p role="alert" className="veil-error">Your browser did not let Veil copy. Select the address above and copy it yourself.</p>
          )}
          {address.note && <p className="veil-small">The payer reads: “{address.note}”</p>}
        </div>
      </div>

      {cameIn.deposits.length > 0 && (
        <section aria-labelledby={`${id}-in`} className="veil-depo-open__part">
          <h3 id={`${id}-in`} className="veil-h3">What came in</h3>
          <CameInList deposits={cameIn.deposits} />
        </section>
      )}
      {cameIn.others.length > 0 && (
        <section aria-labelledby={`${id}-others`} className="veil-depo-open__part">
          <h3 id={`${id}-others`} className="veil-h3">Came in, but not in {address.asset}</h3>
          <p className="veil-small">This is in your wallet too. It does not count toward what you asked for.</p>
          <CameInList deposits={cameIn.others} />
        </section>
      )}

      <div className="veil-depo-open__part">
        {doing === 'rename' ? (
          <form className="veil-depo-open__rename" onSubmit={rename}>
            <label htmlFor={`${id}-name`} className="veil-label">Its name</label>
            <div>
              <input
                id={`${id}-name`}
                className="input-field"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="off"
                autoFocus
                aria-invalid={refused ? true : undefined}
                aria-describedby={refused ? `${id}-refused` : undefined}
              />
              <button type="submit" className="veil-btn">Save</button>
              <button type="button" className="veil-btn veil-btn--line" onClick={putBack}>Cancel</button>
            </div>
            {refused && <p id={`${id}-refused`} role="alert" className="veil-error">{refused}</p>}
          </form>
        ) : doing === 'take-off' ? (
          <div className="veil-depo-open__sure" role="group" aria-labelledby={`${id}-sure`}>
            <p id={`${id}-sure`}>
              Take {address.name} off your list? The address can still be paid, and the money still comes to your wallet. Veil
              no longer shows it under this name.
            </p>
            <div>
              <button type="button" className="veil-btn" onClick={() => onTakenOff(takeOffDepositAddress(wallet, address.id))}>
                Take it off
              </button>
              <button type="button" className="veil-btn veil-btn--line" autoFocus onClick={putBack}>Keep it</button>
            </div>
          </div>
        ) : (
          <div ref={more} className="veil-depo-open__more">
            <p className="veil-small">Made {timeLabel(address.madeAt)}</p>
            <button
              type="button"
              className="veil-chip"
              onClick={() => {
                setName(address.name)
                setRefused(null)
                setDoing('rename')
              }}
            >
              Rename
            </button>
            <button type="button" className="veil-chip" onClick={() => setDoing('take-off')}>Take off the list</button>
          </div>
        )}
      </div>
    </div>
  )
}
