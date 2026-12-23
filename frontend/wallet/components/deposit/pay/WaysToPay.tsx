'use client'

/** How else to pay it: the address for a wallet, as text and as a QR, and the command for a terminal. */
import { useState, type ReactNode } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { ArrowUpRight, Check, Copy } from 'lucide-react'

import { WholeAddress } from '@/components/ui/Job'
import { depositAssets, type PayRequest } from '@/lib/depositAddresses'

import { money } from '../words'
import { NETWORK_WORDS, SOME } from './words'

function CopyButton({ value, children }: { value: string; children: ReactNode }) {
  const [said, setSaid] = useState<'copied' | 'not' | null>(null)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setSaid('copied')
    } catch {
      setSaid('not')
    }
    setTimeout(() => setSaid(null), 2_500)
  }
  return (
    <button type="button" className="veil-btn veil-btn--sm veil-btn--line" onClick={() => void copy()}>
      {said === 'copied' ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
      <span aria-live="polite">{said === 'copied' ? 'Copied' : said === 'not' ? 'Select it and copy it' : children}</span>
    </button>
  )
}

/** Every part of it is a known contract, the address that was checked, or digits, so nothing in it can be another command. */
function commandFor({ network, address, asset }: PayRequest, missing: bigint | null): { command: string; sends: string } {
  const code = asset ?? 'XLM'
  const token = depositAssets(network).find((one) => one.code === code)!.contract
  const amount = missing ?? SOME[code]
  const command = [
    `stellar contract invoke --network ${network} --source-account YOUR_KEY`,
    `--id ${token} -- transfer`,
    `--from YOUR_KEY --to ${address}`,
    `--amount ${amount}`,
  ].join(' ')
  return { command, sends: money(amount, code) }
}

export function WaysToPay({ request, missing, known, done }: {
  request: PayRequest
  missing: bigint | null
  /** The page knows what came in so far. */
  known: boolean
  /** All that was asked for came in: nothing invites anybody to pay it again. */
  done: boolean
}) {
  const { address, network } = request
  const what = (
    <section className="veil-point">
      <h2 className="veil-h3">What is this page?</h2>
      <p className="veil-small">
        Veil is a wallet on Stellar that opens with a passkey. The person who asks you for this payment made this address in their own Veil wallet. Anybody can
        see on Stellar which wallet an address like this belongs to, and what came in.
      </p>
      <p>
        <a href="https://www.useveilapp.xyz" target="_blank" rel="noopener noreferrer" className="veil-link">
          About Veil <ArrowUpRight size={18} aria-hidden="true" />
        </a>
      </p>
    </section>
  )
  if (done) {
    return (
      <>
        <section className="veil-point">
          <h2 className="veil-h2">The address that was paid</h2>
          <WholeAddress value={address} />
        </section>
        {what}
      </>
    )
  }

  const { command, sends } = commandFor(request, missing)
  return (
    <>
      <section className="veil-point">
        <h2 className="veil-h2">Pay from a wallet</h2>
        <p className="veil-text">
          Stellar Lab, and Freighter from version 5.52.0, say that they can pay an address like this. Exchanges, xBull, Albedo and Veil’s own Send cannot yet.
        </p>
        <div className="veil-paylink__address">
          <div className="veil-paylink__qr">
            <QRCodeSVG
              value={address}
              size={200}
              title="QR code of the address"
              bgColor="#ffffff"
              fgColor="#0F0F0F"
              // H, because the mark covers some of it (as on Receive).
              level="H"
              imageSettings={{ src: '/veil-qr-mark.svg', height: 44, width: 44, excavate: true }}
            />
          </div>
          <div>
            <WholeAddress value={address} />
            <CopyButton value={address}>Copy address</CopyButton>
          </div>
        </div>
        <p className="veil-small"><strong>{NETWORK_WORDS[network].careful}</strong></p>
      </section>
      <section className="veil-point">
        <h2 className="veil-h2">Pay from the command line</h2>
        <p className="veil-text">
          {!known && 'This page does not know yet whether it was paid, so wait for that first. '}
          This sends {sends}. The command counts in the smallest unit, with 7 decimals, so the number in it is longer. It needs the Stellar command line, version
          30.0.1 or newer. Write the name of your own key in place of YOUR_KEY, in both places.
        </p>
        <pre className="veil-paylink__command"><code>{command}</code></pre>
        <CopyButton value={command}>Copy command</CopyButton>
      </section>
      {what}
    </>
  )
}
