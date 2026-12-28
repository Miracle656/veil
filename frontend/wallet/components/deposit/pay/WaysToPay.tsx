'use client'

/** How else to pay it: with Veil's own Send, the address for a wallet, as text and as a QR, and the command for a terminal. */
import { useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { QRCodeSVG } from 'qrcode.react'
import { ArrowUpRight, Check, Copy } from 'lucide-react'

import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { WholeAddress } from '@/components/ui/Job'
import { depositAssets, type PayRequest } from '@/lib/depositAddresses'
import { DEPOSIT_NETWORKS } from '@/lib/depositNetworks'
import { sendPath } from '@/lib/depositToPay'
import { NETWORK_NOT_KEPT_MESSAGE, setActiveNetwork } from '@/lib/network'
import { hasWalletHere } from '@/lib/walletStorage'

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

interface Ways {
  request: PayRequest
  missing: bigint | null
  /** The page knows what came in so far. */
  known: boolean
  /** It has looked for a while and does not know yet: it can be paid all the same, with a word about it. */
  late: boolean
  /** A payment from here was sent, and it is not known what became of it. */
  unsure: boolean
  /** The page is making a payment itself. */
  busy: boolean
  /** This browser's own Send paid the address a moment ago, and the page has not seen it come in. */
  doubt: boolean
  /** All that was asked for came in: nothing invites anybody to pay it again. */
  done: boolean
}

/** The place on the page, for the link under the first button. */
export const VEIL = 'pay-with-veil'

/**
 * To Send in the visitor's own Veil, with everything filled in, on the link's
 * network. Whoever has to unlock a wallet there, or to make one, comes back to
 * the same payment (lib/unlockReturn.ts). Nothing is paid before they sign it.
 */
function PayWithVeil({ request, missing, known, late, unsure, busy, doubt }: Omit<Ways, 'done'>) {
  const [state, setState] = useState<'ready' | 'opening' | 'failed'>('ready')
  // Null until the browser says it: the server cannot know.
  const mine = useWalletNetwork()
  const moves = mine !== null && mine !== request.network && hasWalletHere()
  // The browser's Back can bring this page back as it was left.
  useEffect(() => {
    const again = (event: PageTransitionEvent) => { if (event.persisted) setState('ready') }
    window.addEventListener('pageshow', again)
    return () => window.removeEventListener('pageshow', again)
  }, [])
  const { mostAtOnce } = DEPOSIT_NETWORKS[request.network]
  /** What is still to come is more than Veil pays at a time. */
  const large = mostAtOnce !== null && request.asset !== null && (missing ?? request.amount ?? 0n) > BigInt(mostAtOnce) * 10_000_000n
  const partly = request.amount !== null && missing !== null && missing > 0n && missing < request.amount
  const send = sendPath(partly ? { ...request, rest: missing } : request)
  return (
    <section className="veil-point" id={VEIL}>
      <h2 className="veil-h2">Pay with your Veil wallet</h2>
      <p className="veil-text">
        Send opens with {partly ? 'the rest of the payment' : 'the payment'} filled in, and you sign it with your passkey. With no wallet
        {request.network === 'testnet' ? ' on the test network' : ''} yet, you make one on the way and come back to this payment.
      </p>
      {moves && request.network === 'testnet' && (
        <p className="veil-small">Your Veil is on mainnet now. This moves it to the test network, and your mainnet wallet stays as it is.</p>
      )}
      {moves && request.network === 'mainnet' && (
        <p className="veil-small">Your Veil is on the test network now. This moves it to mainnet, where the money is real.</p>
      )}
      {mostAtOnce !== null && (
        <p className="veil-small">
          This is new with real money, so Veil pays at most {mostAtOnce} XLM, {mostAtOnce} USDC or {mostAtOnce} EURC at a time.
          {large && ' This one is for more, so with Veil you pay it in parts.'} A new wallet is empty: it needs
          money first, and a little XLM for the fee.
        </p>
      )}
      {!known && late && !unsure && !busy && (
        <p className="veil-small">
          <strong>Veil could not check yet whether this was paid already.</strong>{' '}
          {request.kind !== 'account' && 'For a link that is some days old that can take a few minutes. '}If you paid it before, do not pay it again.
        </p>
      )}
      {(known || late) && !unsure && !busy ? (
        <Link
          href={send}
          prefetch={false}
          className="veil-btn"
          onClick={(e) => {
            // In a new tab, Send itself says that it is for the other network.
            if (e.metaKey || e.ctrlKey || e.shiftKey) return
            // On a slow connection this page stays for some seconds after the press.
            setState('opening')
            if (mine === request.network) return
            e.preventDefault()
            if (!setActiveNetwork(request.network, send)) setState('failed')
          }}
        >
          <span aria-live="polite">{state === 'opening' ? 'Opening Send…' : 'Pay with Veil'}</span>
        </Link>
      ) : (
        <>
          <button type="button" className="veil-btn" disabled>Pay with Veil</button>
          <p className="veil-hint m-0!">{doubt ? 'The payment you sent a moment ago comes first.' : busy ? 'The payment with test money comes first.' : 'This page is finding out whether it was paid already.'}</p>
        </>
      )}
      {state === 'failed' && <p role="alert" className="veil-error">{NETWORK_NOT_KEPT_MESSAGE}</p>}
    </section>
  )
}

/** Every part of it is a known contract, the address that was checked, or digits, so nothing in it can be another command. */
function commandFor({ kind, network, address, asset }: PayRequest, missing: bigint | null): { command: string; sends: string } {
  const code = asset ?? 'XLM'
  const token = depositAssets(network).find((one) => one.code === code)!
  const amount = missing ?? SOME[code]
  const command = (kind === 'account' ? [
    `stellar tx new payment --network ${network} --source-account YOUR_KEY`,
    `--destination ${address}`,
    `--asset ${token.event}`,
    `--amount ${amount}`,
  ] : [
    `stellar contract invoke --network ${network} --source-account YOUR_KEY`,
    `--id ${token.contract} -- transfer`,
    `--from YOUR_KEY --to ${address}`,
    `--amount ${amount}`,
  ]).join(' ')
  return { command, sends: money(amount, code) }
}

export function WaysToPay({ done, ...ways }: Ways) {
  const { request, missing, known, late, unsure, busy } = ways
  const { address, network } = request
  // Its key keeps it the same part when others come and go above it: whoever is on its link stays there.
  const what = (
    <section key="what" className="veil-point">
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
  // Not even the whole address: somebody could pay it again. How it ends stands beside the payment.
  if (done) return <>{what}</>
  // Whoever opens the link again after they paid would find the QR here while the page still looks for the payment.
  // Nor is it here while a payment is on its way.
  if ((!known && !late) || unsure || busy) {
    return (
      <>
        <PayWithVeil {...ways} />
        <section className="veil-point">
          <h2 className="veil-h2">Pay from another wallet</h2>
          <p className="veil-text">The address and its QR come here once this page knows {request.amount === null ? 'what came in so far' : 'that it was not paid already'}.</p>
        </section>
        {what}
      </>
    )
  }

  const { command, sends } = commandFor(request, missing)
  return (
    <>
      <PayWithVeil {...ways} />
      <section className="veil-point">
        <h2 className="veil-h2">Pay from another wallet</h2>
        <p className="veil-text">
          {request.kind === 'account'
            ? `By their own code, Stellar Lab, xBull and Albedo can pay an address like this${network === 'mainnet' && request.asset !== 'USDC' && request.asset !== 'EURC' ? ', and Kraken says that it sends XLM to one' : ''}. Another wallet or an exchange may refuse it.`
            : 'Stellar Lab, and Freighter from version 5.52.0, say that they can pay an address like this. Exchanges, xBull and Albedo cannot yet.'}
        </p>
        {!known && <p className="veil-text"><strong>If you paid it before, do not pay it again.</strong> This page does not know yet whether it was paid.</p>}
        <p className="veil-text">
          {known && missing !== null && missing > 0n && request.asset && <><strong>Send exactly {money(missing, request.asset)}.</strong>{' '}</>}
          Leave the memo empty. If your wallet refuses the address, pay with Veil above, or ask for another way to pay.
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
        {request.kind === 'account' && (
          <p className="veil-small">
            Before you send, check that your wallet still shows the address that starts with M. If it shows only one that starts with G, it left out the number that
            says who paid. The money would arrive, but this page could not see it. If that happened, do not pay again: show your transaction to the person who asked you.
          </p>
        )}
        <p className="veil-small"><strong>{NETWORK_WORDS[network].careful}</strong></p>
      </section>
      <section className="veil-point">
        <h2 className="veil-h2">Pay from the command line</h2>
        <p className="veil-text">
          {!known && 'This page does not know yet whether it was paid. If you paid it before, do not pay it again. '}
          {NETWORK_WORDS[network].command}
          This sends {sends}. The command counts in the smallest unit, with 7 decimals, so the number in it is longer. It needs the Stellar command line{request.kind === 'account' ? '' : ', version 30.0.1 or newer'}. Write the name of your own
          key in place of YOUR_KEY{request.kind === 'account' ? '' : ', in both places'}.
        </p>
        <pre className="veil-paylink__command"><code>{command}</code></pre>
        <CopyButton value={command}>Copy command</CopyButton>
      </section>
      {what}
    </>
  )
}
