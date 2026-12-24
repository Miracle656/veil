/**
 * One deposit address in full: how it stands, the QR and the whole address to
 * give away, what came in and from whom, and its name and place on the list.
 * Once it has all it asked for it is a receipt (Receipt), and what it could be
 * paid with again is put away until the owner asks for it.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ArrowUpRight, Check, Copy, Download, Link2, Share } from 'lucide-react'
import { QRCodeCanvas } from 'qrcode.react'

import { shortAddress } from '@/components/defi/screen'
import { WholeAddress } from '@/components/ui/Job'
import {
  payLink,
  renameDepositAddress,
  takeOffDepositAddress,
  type ChangedList,
  type DepositAddress,
} from '@/lib/depositAddresses'
import { contractAddressesWork, onlyMovedElsewhere } from '@/lib/depositKind'
import { DEPOSITS_ON_MAINNET } from '@/lib/depositsOpen'
import { downloadBrandedQr } from '@/lib/downloadBrandedQr'
import { keyMayBeLostText } from '@/lib/feePayer'
import type { CameIn } from '@/lib/muxedDeposits'
import { getNetworkName } from '@/lib/network'
import { timeLabel } from '@/lib/timeLabel'
import type { WalletSetup } from '@/lib/walletSetup'

import { CameInList } from './CameInList'
import { MoveIt, Receipt } from './Receipt'
import { isPaid, standingInFull } from './words'

/** What the owner has to know about where the money goes. */
function WhereItLands({ address, spending, setup }: { address: DepositAddress; spending: string | null; setup: WalletSetup | 'reading' }) {
  if (address.kind === 'account') {
    const mayBeLost = spending === address.on && getNetworkName() === 'mainnet' ? keyMayBeLostText() : null
    return (
      <>
        <p className="veil-small">The money lands in your spending account. You can use it at once.</p>
        {mayBeLost && <p role="note" className="veil-error">{mayBeLost}</p>}
      </>
    )
  }
  const only = onlyMovedElsewhere(setup)
  if (only) return <p><strong>{only}</strong> New addresses pay your spending account, where you can use the money at once.</p>
  if (setup !== 'unknown') return null
  return <p className="veil-small">Stellar does not answer just now, so Veil does not know yet whether this website can move what comes in here.</p>
}

export function OpenAddress({ wallet, spending, setup, address, cameIn, onChanged, onTakenOff }: {
  wallet: string
  /** The spending account of this browser, as far as it is known. */
  spending: string | null
  setup: WalletSetup | 'reading'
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

  const network = getNetworkName()
  /** An address of a kind that is not paid on this network is kept with what came in, and not given out. */
  const works = address.kind === 'account' || contractAddressesWork(network)
  /** On another account than this browser's: its key is not here, and a list read back from a file could hold a stranger's. */
  const notOurs = address.kind === 'account' && spending !== null && spending !== address.on
  /** All that was asked for came in: whoever sees the address, the QR or the link now could pay it twice. */
  const finished = isPaid(address, cameIn)
  /** The owner asked to see it all the same. */
  const [again, setAgain] = useState(false)
  const stands = <p className="veil-h2">{standingInFull(address, cameIn)}</p>
  const toUse = address.kind === 'contract' && (setup === 'this-website' || setup === 'not-set-up') && <MoveIt />

  // It can be paid while its owner has the keyboard on one of the buttons that go then.
  const card = useRef<HTMLDivElement>(null)
  const onButtons = useRef(false)
  useEffect(() => {
    if (finished && onButtons.current && document.activeElement === document.body) {
      card.current?.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true })
    }
  }, [finished])

  return (
    <div ref={card} className={`veil-depo-open ${finished ? 'on-teal' : 'on-sand'}`}>
      {finished && (
        <Receipt address={address} cameIn={cameIn} spending={spending} setup={setup}>
          {!notOurs && works && (
            <button type="button" className="veil-inline veil-depo-paid__again" aria-expanded={again} aria-controls={again ? `${id}-give` : undefined} onClick={() => setAgain(!again)}>
              {again ? 'Hide the address' : 'Show the address again'}
            </button>
          )}
        </Receipt>
      )}
      {finished && !again ? null : notOurs ? (
        <div className="veil-depo-open__part">
          {stands}
          <p>
            <strong>This address pays another spending account</strong>, <span className="veil-mono">{shortAddress(address.on)}</span>, and not the one that this browser has
            now. So Veil does not show it here to give away. What came in before is still listed.
          </p>
        </div>
      ) : !works ? (
        <div className="veil-depo-open__part">
          {stands}
          <p className="veil-text">Veil does not pay addresses like this one on mainnet yet. Do not give it to anybody. Make a new one instead.</p>
        </div>
      ) : (
      <div
        id={`${id}-give`}
        className="veil-depo-open__give"
        data-after={finished || undefined}
        onFocus={() => { onButtons.current = true }}
        // A button that goes has no next one: that is not leaving it.
        onBlur={(event) => { if (event.relatedTarget) onButtons.current = false }}
      >
        <div ref={qr} className="veil-depo-open__qr">
          <QRCodeCanvas
            // On the canvas itself, which is already an image to a screen reader.
            aria-label="QR code of this deposit address"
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
          {finished ? <p><strong>This one was paid already.</strong> If somebody pays it again, you are paid twice.</p> : stands}
          <div>
            <WholeAddress value={address.address} />
            {/* The address itself does not say which network it is for. */}
            <p className="veil-small">
              For {network === 'mainnet' ? 'mainnet' : 'the test network'} only.
              {!finished && (network === 'mainnet' && !DEPOSITS_ON_MAINNET
                ? ' While this is a trial, the pay link opens only in a browser that is in the trial too. For anybody else it says not to pay.'
                : address.kind === 'account'
                  ? ' Not every wallet or exchange can pay an address like this, so send the pay link: it says how.'
                  : ' Few wallets can pay an address like this yet, so send the pay link: it says how.')}
            </p>
          </div>
          {!finished && <WhereItLands address={address} spending={spending} setup={setup} />}
          <div className="veil-depo-open__go">
            <button type="button" className={finished ? 'btn-ghost' : 'btn-gold'} onClick={() => copy('link', link)}>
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
          {!finished && address.note && <p className="veil-small">The payer reads: “{address.note}”</p>}
        </div>
      </div>
      )}

      {!finished && cameIn.deposits.length > 0 && (
        <section aria-labelledby={`${id}-in`} className="veil-depo-open__part">
          <h3 id={`${id}-in`} className="veil-h3">What came in</h3>
          <CameInList deposits={cameIn.deposits} network={network} all />
          {toUse}
        </section>
      )}
      {cameIn.others.length > 0 && (
        <section aria-labelledby={`${id}-others`} className="veil-depo-open__part">
          <h3 id={`${id}-others`} className="veil-h3">Came in, but not in {address.asset}</h3>
          <p className="veil-small">This came in too. It does not count toward what you asked for.</p>
          <CameInList deposits={cameIn.others} network={network} all dated={finished} />
          {cameIn.deposits.length === 0 && toUse}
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
              Take {address.name} off your list? The address can still be paid, and the money still comes to {address.kind === 'account' && spending !== null && spending !== address.on ? 'the account it was made for' : 'your wallet'}. Veil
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
