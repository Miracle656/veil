'use client'

/**
 * The page behind a pay link: what is asked for, on which network, to which
 * address, and whether it was paid. Then the ways to pay it: with test money and
 * no wallet at all, with the visitor's own Veil, from another wallet, or from the
 * command line.
 *
 * readPayLink decides what of the link is used. What it refuses is not shown,
 * and there is then nothing to pay.
 */
import { useEffect, useMemo, type CSSProperties, type ReactNode } from 'react'

import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { Shout, type ShoutThing } from '@/components/defi/Shout'
import { Front } from '@/components/ui/Front'
import { Job, Stage } from '@/components/ui/Job'
import { useDepositPayee } from '@/hooks/useDepositPayee'
import { useDepositsOpen } from '@/hooks/useDepositsOpen'
import { useDepositsPaid } from '@/hooks/useDepositsPaid'
import { readPayLink, type PayRequest } from '@/lib/depositAddresses'
import { CANNOT_PAY } from '@/lib/depositPayee'
import { settlePaid } from '@/lib/depositsPaid'

import { CameInList } from '../CameInList'
import { figure, moneyOf } from '../words'
import { PayState } from './PayState'
import { usePayments, type Payments } from './usePayments'
import { useTestPayment } from './useTestPayment'
import { WaysToPay } from './WaysToPay'
import { NETWORK_WORDS } from './words'

/** `lines` set the size of the title: a long amount has to fit as well. */
function Page({ network, lines, children }: { network?: string; lines: readonly string[]; children: ReactNode }) {
  const longest = Math.max(...lines.map((line) => line.replace(' *', '').length))
  return (
    <div className="veil-paylink" style={{ '--chars': longest } as CSSProperties}>
      <Front action={network && <p className="veil-state">{network}</p>}>{children}</Front>
    </div>
  )
}

export function PayScreen({ address, query }: { address: string; query: string }) {
  const forMainnet = useMemo(() => new URLSearchParams(query).get('n') === 'mainnet', [query])
  const open = useDepositsOpen(forMainnet ? 'mainnet' : 'testnet')
  // `open` is part of what the link comes to: it can change in another tab.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const link = useMemo(() => readPayLink(address, query), [address, query, open])
  // Whether mainnet is open is for the browser to say. Until it has, this says neither that there is something to pay nor that there is not.
  if (open === null) {
    return (
      <Page lines={OPENING}>
        <div className="veil-open" data-short>
          <Shout lines={OPENING} />
          <p className="veil-lead">Opening it… Do not pay anything yet.</p>
          {/* Without scripts this is all there will be, and what the server says of the link is then the answer. The browser leaves alone what is in it. */}
          <noscript>{!link.ok && <p className="veil-small">{link.reason}</p>}</noscript>
        </div>
      </Page>
    )
  }
  // Another link is another page: nothing that came in for one is shown on the next.
  if (link.ok) return <PayIfReady key={`${address}?${query}`} request={link} />
  return <Nothing reason={link.reason} />
}

const OPENING = ['A payment', 'request']
const NOTHING = ['Nothing to', 'pay here']

function Nothing({ reason }: { reason: string }) {
  return (
    <Page lines={NOTHING}>
      <div className="veil-open" data-short>
        <Shout lines={NOTHING} />
        <p className="veil-lead" role="alert">{reason}</p>
        <p className="veil-small">Money sent to a wrong address does not come back, so this page shows no address.</p>
      </div>
    </Page>
  )
}

/**
 * What is behind the address is looked up first: on mainnet always, and on testnet
 * too when that is an ordinary account (lib/depositPayee.ts). Until it is known that
 * it can be paid there is no address here, and nothing to press but to ask again.
 */
function PayIfReady({ request }: { request: PayRequest }) {
  const payee = useDepositPayee(request.network, request.contract, request)
  const { is } = payee
  if (is === 'ready') return <PayNow request={request} />
  if (is === 'not-there' || is === 'not-veil') return <Nothing reason={CANNOT_PAY[is]} />
  if (is === 'not-open' || is === 'cannot-hold') return <MaybePaid request={request} payee={payee} />
  return <NotReady request={request} payee={payee} />
}

function PayNow({ request }: { request: PayRequest }) {
  return <Pay request={request} payments={usePayments(request)} />
}

type PayeeRead = ReturnType<typeof useDepositPayee>

/**
 * The account cannot take what the link asks for now. It may have before: what was
 * paid is still said to be paid, and of a part that came in only the rest needs room.
 */
function MaybePaid({ request, payee }: { request: PayRequest; payee: PayeeRead }) {
  const payments = usePayments(request)
  const { state, totals, deposits } = payments.cameIn
  const rest = state === 'part' ? request.amount! - totals[request.asset!]! : null
  const forRest = useDepositPayee(request.network, request.contract, { asset: request.asset, amount: rest ?? request.amount })
  if ((request.amount !== null && (state === 'paid' || state === 'over')) || (rest !== null && forRest.is === 'ready')) {
    return <Pay request={request} payments={payments} />
  }
  return (
    <NotReady request={request} payee={payee}>
      {deposits.length > 0 && (
        <>
          <p className="veil-text">Before, {moneyOf(totals)} came in here.</p>
          <CameInList deposits={deposits} network={request.network} summed />
        </>
      )}
    </NotReady>
  )
}

function NotReady({ request, payee: { is, again }, children }: { request: PayRequest; payee: PayeeRead; children?: ReactNode }) {
  const account = request.kind === 'account'
  const { lines, thing } = titleOf(request, false)
  const network = NETWORK_WORDS[request.network]
  return (
    <Page network={network.name} lines={lines}>
      <Job step={is} title={<Shout lines={lines} thing={thing} />} lead={`Somebody asks you for this payment on ${network.on}. ${network.money}`}>
        {is === 'reading' ? (
          <Stage is="wait" title={account ? 'Looking up the account that is paid' : 'Looking up the wallet that is paid'}>
            <p className="veil-text">Veil shows the address once it knows that {account ? 'the account can take the payment' : 'the wallet is on Stellar'}.</p>
          </Stage>
        ) : (
          <Stage is="check" title="Not ready to pay" go={<button type="button" className="veil-btn" onClick={again}>Try again</button>}>
            {is !== 'ready' && <p className="veil-text" role="alert">{CANNOT_PAY[is]}</p>}
            {children}
          </Stage>
        )}
      </Job>
    </Page>
  )
}

/** The page's opening words: what to do, or that it is done. */
function titleOf({ asset, amount }: PayRequest, paid: boolean): { lines: [string, string]; thing: ShoutThing } {
  const thing = asset === 'XLM' || asset === 'USDC' ? asset : 'card'
  if (asset && amount !== null) return { lines: [paid ? 'Paid' : 'Pay', `${figure(amount)} ${asset} *`], thing }
  return { lines: asset ? ['Pay in', `${asset} *`] : ['Pay any', 'amount *'], thing }
}

function Pay({ request, payments }: { request: PayRequest; payments: Payments }) {
  const test = useTestPayment(request, payments)
  const { state, deposits, others } = payments.cameIn
  // What the visitor's own Send paid here a moment ago, until this page has seen it come in.
  const sent = useDepositsPaid(request.address, request.network)
  const seen = new Set([...deposits, ...others].map(({ txHash }) => txHash))
  const own = sent.find(({ hash, is }) => is !== 'gone' && !seen.has(hash)) ?? null
  const cameIn = sent.find(({ hash, is }) => is !== 'landed' && seen.has(hash))?.hash
  useEffect(() => { if (cameIn) settlePaid(cameIn, 'landed') }, [cameIn])
  // Where no amount was asked for it is never done, as the owner's list has it too:
  // somebody else's payment must not tell the next payer that they have paid.
  const paid = request.amount !== null && (state === 'paid' || state === 'over')
  const { lines, thing } = titleOf(request, paid)
  const network = NETWORK_WORDS[request.network]

  return (
    <Page network={network.name} lines={lines}>
      <Job
        // One step for all of it: it can be paid while somebody reads, and that must not move them. PayState moves who pressed.
        step="pay"
        title={<Shout lines={lines} thing={thing} />}
        lead={
          paid
            ? `The payment came in to the wallet of the person who asked for it, on ${network.on}. ${network.money}`
            : `Somebody asks you for this payment. It goes straight to their own wallet on ${network.on}. ${network.money}`
        }
        side={<WaysToPay request={request} missing={test.missing} known={payments.checked} late={payments.late} unsure={test.now.is === 'unsure' || own !== null} doubt={own !== null} busy={test.now.is === 'paying' || test.now.is === 'arriving'} done={paid} />}
      >
        <PayState request={request} payments={payments} test={test} sent={own} />
      </Job>
    </Page>
  )
}
