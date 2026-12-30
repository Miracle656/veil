'use client'

/**
 * Yield. On mainnet, one place to lend Circle's USDC, Blend's Fixed v2.1 pool
 * (components/yield/LendScreen.tsx), closed to the public while lib/yield/open.ts
 * says so; what is in can always be taken out. The rest of this describes testnet.
 *
 * On testnet: where USDC (Blend test) earns, side by side. Blend's Testnet
 * v2.1 pool and DeFindex's USDC vault, by estimated rate, each with labels
 * that open how Veil knows what they say, and Spectra greyed, as it is on
 * mainnet only. Blend's older TestnetV2 pool is there for who has money in it,
 * to take out or move. From the spending account: get test USDC with test
 * XLM, put it into a place, move all of it from one place to another, or
 * withdraw all of it. A plant at the top grows with what is in the places
 * (components/yield/Plant.tsx); the figures and labels behind each rate wait
 * under "How Veil knows", so what a user needs comes first.
 *
 * lib/yield/venues.ts reads the places and lib/yield/labels.ts their labels;
 * lib/yield/move.ts and lib/yield/testUsdc.ts send, each after one passkey
 * approval. hooks/useYield.ts keeps what is read. The screen states facts and
 * never advises: a higher rate is named only when it is at least one point
 * more and the money can come out now (components/yield/ui.ts).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowUpRight, X } from 'lucide-react'

import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { EmptyTestWallet } from '@/components/defi/EmptyTestWallet'
import { TryTestnet } from '@/components/defi/TryTestnet'
import { Row, explorer, shortAddress } from '@/components/defi/screen'
import { ShowAround } from '@/components/tour/ShowAround'
import { PageHeader, Pending } from '@/components/ui/primitives'
import { TestFeesNote } from '@/components/ui/TestFeesNote'
import { HalfMoveNotice } from '@/components/yield/HalfMoveNotice'
import { LabelSheet, type ShownLabel } from '@/components/yield/LabelSheet'
import { LendScreen } from '@/components/yield/LendScreen'
import { PlaceList } from '@/components/yield/PlaceList'
import { Plant } from '@/components/yield/Plant'
import { YieldTicket, type YieldAction } from '@/components/yield/YieldTicket'
import { ASSET, betterRateFor, heldIn, plantStage, rateOnHeld, timedOut } from '@/components/yield/ui'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { formatApy } from '@/lib/blendReserves'
import { isPending } from '@/hooks/useReads'
import { useTestMoney } from '@/hooks/useTestMoney'
import { useTestUsdcQuote, useYield } from '@/hooks/useYield'
import { peekFeePayerAddress } from '@/lib/feePayer'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { beginTx, endTx } from '@/lib/txState'
import { UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { lookUpMove, type LookedUp } from '@/lib/yield/lookUp'
import { finishMove, moveAll, putIn, takeOutAll } from '@/lib/yield/move'
import { rememberTry, yieldIsOpen } from '@/lib/yield/open'
import { DEFAULT_XLM_IN, formatUnits, getBlendTestUsdc, parseUnits } from '@/lib/yield/testUsdc'
import { choosesAmount, forgetHalfMove, halfMoveOf, type HalfMove } from '@/lib/yield/unfinished'
import {
  RATE_NOTE,
  SPECTRA_GREYED,
  betterRateLine,
  formatAmount,
  sortVenues,
  type BetterRate,
  type YieldVenue,
} from '@/lib/yield/venues'

interface Said {
  text: string
  ok: boolean
  links?: { label: string; hash: string }[]
}
type Notice = Said | null

/** How long to wait before the network is asked again about a move's transaction it has not confirmed. */
const LOOK_AGAIN_MS = 15_000

const NO_ACCOUNT = 'This device has no spending account yet. Return to the dashboard and tap "Set up fee-payer".'

/** A sentence for whatever stopped an action: the passkey, a place, or the network. */
function explain(e: unknown): string {
  if (e instanceof UnconfirmedTransactionError) {
    return 'The network did not confirm it, so it may still have gone through. See the transaction, or read the places again, before you try again.'
  }
  const text = passkeyErrorMessage(e)
  return timedOut(text)
    ? 'The network did not confirm it in time, so it may still have gone through. Read the places again before you try again.'
    : text
}

/** "10:02", in this device's time. */
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** " It can still go through until 10:32.", from a transaction's time bounds; nothing when it has none. */
const stillUntil = (validUntil: number | null) =>
  validUntil === null ? '' : ` It can still go through until ${clock(validUntil * 1000)}.`

/** What the vault did with money put in, when its answer says. A pool lends what it is given. */
function idleAfter(place: { kind: 'pool' | 'vault' }, invested: boolean | null): string {
  if (place.kind !== 'vault' || invested === null) return ''
  return invested
    ? ' The vault passed it on to its strategy.'
    : ' It sits idle in the vault: the vault did not pass it on to its strategy, so it earns nothing while it stays there.'
}

/** What the network said of a move's transaction it had not confirmed, in words, and whether that settles it. */
function lookedUpNotice({ which, outcome, was }: LookedUp): { notice: Said; settled: boolean } {
  const { amount, fromName, toName } = was
  const validUntil = which === 'first' ? (was.first?.validUntil ?? null) : (was.sent?.validUntil ?? null)
  const links = [{ label: `See the ${which} transaction`, hash: which === 'second' && was.sent ? was.sent.hash : was.withdrawHash }]
  if (outcome === 'not-yet' || outcome === 'unknown') {
    const text =
      outcome === 'not-yet'
        ? `The network has not taken the ${which} transaction yet.` +
          (validUntil === null ? ' Check again in a moment.' : `${stillUntil(validUntil)} Check again after that.`)
        : `The network could not say just now whether the ${which} transaction went through. Check again in a moment.`
    return { notice: { text, ok: false, links }, settled: false }
  }
  const through = outcome === 'went-through'
  const text =
    which === 'first'
      ? through
        ? `The first transaction went through: your money came out of ${fromName} and is in your spending account. ` +
          `It has not gone into ${toName}. You can finish the move at the top of this screen.`
        : `The first transaction, out of ${fromName}, did not go through, so the move did not happen. What you have in each place is shown below.`
      : through
        ? `The second transaction went through: ${amount === null ? 'it' : `${formatUnits(amount)} ${ASSET}`} went into ${toName}. The move is finished.`
        : `The second transaction did not go through, so nothing went into ${toName}. You can finish the move now.`
  return { notice: { text, ok: which === 'second' && through, links }, settled: true }
}

export default function YieldPage() {
  const router = useRouter()
  useInactivityLock()

  /** Null until the browser says which network it is on: the server cannot know. */
  const network = useWalletNetwork()
  const mainnet = network === 'mainnet'
  /** Whether money can be put in and moved here. Taking it out never asks. */
  const [open, setOpen] = useState(false)
  /** It is closed here, and this browser has no wallet on this network. */
  const [nobody, setNobody] = useState(false)

  /** The account that lends, or why there is none. Null until the wallet has been asked, and nothing is read before. */
  const [account, setAccount] = useState<{ owner: string | null; error?: unknown } | null>(null)
  const owner = account?.owner ?? null

  const [action, setAction] = useState<YieldAction>('put')
  const [putTo, setPutTo] = useState<string | null>(null)
  const [xlmText, setXlmText] = useState(() => formatUnits(DEFAULT_XLM_IN))
  /** How often money went in. The form starts empty again after each. */
  const [puts, setPuts] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  /** The move that is not finished, if there is one. */
  const [half, setHalf] = useState<HalfMove | null>(null)
  const [checking, setChecking] = useState(false)
  /** The network was asked about that move, and could not say. */
  const [unanswered, setUnanswered] = useState(false)
  const [shown, setShown] = useState<ShownLabel | null>(null)

  const testMoney = useTestMoney(network === 'testnet' ? owner : null)
  // Read again once the test money has come, as after anything sent.
  const { group, spending, labels, readAll } = useYield({ owner, enabled: account !== null, busy: busy !== null || testMoney.filling })
  const quote = useTestUsdcQuote(parseUnits(xlmText), account !== null && action === 'get')

  useEffect(() => {
    if (network === null) return
    if (!walletSession.getItem('invisible_wallet_address')) {
      // Closed, and nobody here who could have anything to take out: only the way to testnet is left to show.
      const asked = new URLSearchParams(window.location.search).has('try')
      if (!asked && !yieldIsOpen(network) && walletLocal.getItem('invisible_wallet_address') === null) setNobody(true)
      else router.replace('/lock')
      return
    }
    // "/yield?try=mainnet" opens it in this browser while it is closed to
    // others, and is remembered. Blocked storage keeps it closed then, as
    // lib/yield/move.ts would.
    rememberTry(window.location.search)
    setOpen(yieldIsOpen(network))
    // Reading needs only the spending account's address, as on the dashboard;
    // its key is needed only when something is sent.
    const spendingAddress = peekFeePayerAddress()
    setAccount(spendingAddress ? { owner: spendingAddress } : { owner: null, error: new Error(NO_ACCOUNT) })
    // A move from an earlier visit is shown at once, then looked up.
    if (spendingAddress) setHalf(halfMoveOf(spendingAddress))
  }, [router, network])

  // In order here whatever order they arrive in: by rate, highest first, then any not read.
  const venues = useMemo(() => sortVenues(group?.value?.venues ?? []), [group])
  const placesPending = isPending(group)
  /** The places could not be read at all: what is in them is not known, never nothing. */
  const placesFailed = group !== undefined && group.error !== undefined && group.value === undefined
  const greyed = group?.value?.greyed ?? [SPECTRA_GREYED]
  const better = venues.map((venue) => betterRateFor(venues, venue)).filter((b): b is BetterRate => b !== null)
  const totalHeld = venues.reduce((sum, venue) => sum + heldIn(venue), 0n)
  const heldRate = rateOnHeld(venues)
  const someUnread = venues.some((venue) => venue.figures === null)
  const noneRead = placesFailed || (venues.length > 0 && venues.every((venue) => venue.figures === null))

  // A balance that could not be read again is unknown, not what it was before the last action.
  const noAccount = account?.error !== undefined
  const funds = spending?.error === undefined ? spending?.value : undefined
  const fundsPending = !noAccount && isPending(spending)
  const spendingUsdc = funds === null ? 0n : funds ? (funds.canHold ? funds.usdc : 0n) : undefined

  /** Why no other move starts, and nothing goes into the same place, while one is unfinished. */
  const unfinishedNotice: Said = { text: 'Your last move is not finished. Settle it first, at the top of this screen.', ok: false }

  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(what)
    setNotice(null)
    beginTx()
    try {
      await work()
    } catch (e) {
      // A transaction that may have gone through is never said to be cancelled: it is linked, to look up.
      if (e instanceof UnconfirmedTransactionError) {
        setNotice({ text: explain(e), ok: false, links: [{ label: 'See the transaction', hash: e.hash }] })
      } else {
        setNotice(isPasskeyCancellation(e) ? { text: 'Cancelled. Nothing was sent.', ok: true } : { text: explain(e), ok: false })
      }
    } finally {
      endTx()
      readMove()
      // Reads everything again too: hooks/useYield.ts waits while something is sent.
      setBusy(null)
    }
  }

  /** The unfinished move as this device has it now: lib/yield/move.ts keeps it, step by step. */
  const readMove = useCallback(() => setHalf(owner ? halfMoveOf(owner) : null), [owner])

  /** Forgets it: the person leaves the money where it is. */
  const leave = () => {
    if (owner) forgetHalfMove(owner)
    setHalf(null)
    setUnanswered(false)
  }

  /**
   * Asks the network about a transaction of the move it did not confirm. `asked`
   * is false when the page asks by itself as it opens: it then says only what
   * is settled, since the notice at the top says the rest.
   */
  const lookUp = useCallback(
    async (asked: boolean) => {
      if (!owner) return
      setChecking(true)
      try {
        const looked = await lookUpMove(owner)
        setUnanswered(looked?.outcome === 'unknown')
        if (looked) {
          const said = lookedUpNotice(looked)
          if (asked || said.settled) setNotice(said.notice)
          if (said.settled) readAll()
        } else if (asked) {
          setNotice({ text: 'That move was finished, or left, in another window.', ok: true })
          readAll()
        }
      } catch (e) {
        if (asked) setNotice({ text: explain(e), ok: false })
      } finally {
        readMove()
        setChecking(false)
      }
    },
    [owner, readAll, readMove],
  )
  // Once as the page opens, then again while one of its transactions is not confirmed.
  const openedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!owner || openedFor.current === owner) return
    openedFor.current = owner
    void lookUp(false)
  }, [owner, lookUp])
  const waits = half !== null && (half.first !== null || half.sent !== null)
  useEffect(() => {
    if (!waits || unanswered || checking || busy !== null) return
    const again = setTimeout(() => void lookUp(false), LOOK_AGAIN_MS)
    return () => clearTimeout(again)
  }, [waits, unanswered, checking, busy, lookUp])

  const onGet = (xlmIn: bigint, atLeast: bigint) =>
    run('get', async () => {
      const bought = await getBlendTestUsdc(xlmIn, atLeast)
      const got = bought.received === null ? `at least ${formatUnits(bought.minimum)}` : formatUnits(bought.received)
      setNotice({
        text:
          `Swapped ${formatUnits(xlmIn)} test XLM for ${got} ${ASSET}.` +
          (bought.trustlineHash ? ` Your spending account can now hold ${ASSET}.` : ''),
        ok: true,
        links: [
          ...(bought.trustlineHash ? [{ label: 'See the trustline', hash: bought.trustlineHash }] : []),
          { label: 'See the swap', hash: bought.swapHash },
        ],
      })
      // What it was got for comes next.
      setAction('put')
    })

  const onPut = (venue: YieldVenue, amount: bigint) => {
    if (half?.to.id === venue.id && !choosesAmount(half)) return setNotice(unfinishedNotice)
    return run('put', async () => {
      // A half-done move whose amount could not be read is finished by putting in what the person chose.
      const finishing = half !== null && half.to.id === venue.id && choosesAmount(half)
      const put = await (finishing ? finishMove({ to: half.to, amount: null }, amount) : putIn(venue, amount))
      setNotice({
        text:
          `Put ${formatUnits(put.amount)} ${ASSET} into ${venue.name}.` +
          (finishing ? ' The move is finished.' : '') +
          idleAfter(venue, put.invested),
        ok: true,
        links: [{ label: 'See the transaction', hash: put.hash }],
      })
      setPuts((n) => n + 1)
    })
  }

  const onOut = (venue: YieldVenue) =>
    run('out', async () => {
      const out = await takeOutAll(venue)
      const stays = out.left
        ? ` ${formatAmount(out.left)} ${ASSET} stays in ${venue.name}, earning, because the pool had no more free. Take it out as borrowers repay.`
        : ''
      setNotice({
        text:
          (out.amount === null
            ? `Withdrew ${out.left ? 'what was free' : 'all of it'} from ${venue.name} to your spending account. How much arrived could not be read.`
            : `Withdrew ${formatUnits(out.amount)} ${ASSET} from ${venue.name} to your spending account.`) +
          stays +
          (out.trustlineHash ? ' It took two transactions: the first lets your spending account hold USDC, which locks 0.5 XLM.' : ''),
        ok: true,
        links: out.trustlineHash
          ? [
              { label: 'See the first transaction', hash: out.trustlineHash },
              { label: 'See the withdrawal', hash: out.hash },
            ]
          : [{ label: 'See the transaction', hash: out.hash }],
      })
    })

  /** Moves all of it, or on mainnet `amount` of it, since one deposit has a most. */
  const onMove = (from: YieldVenue, to: YieldVenue, amount: bigint | null = null) => {
    if (half) return setNotice(unfinishedNotice)
    return run('move', async () => {
      const moved = await (amount === null ? moveAll(from, to) : moveAll(from, to, amount))
      if (moved.status === 'moved') {
        setNotice({
          text: `Moved ${formatUnits(moved.amount)} ${ASSET} from ${from.name} to ${to.name}, in two transactions.` + idleAfter(to, moved.invested),
          ok: true,
          links: [
            { label: `See the first, out of ${from.name}`, hash: moved.withdrawHash },
            { label: `See the second, into ${to.name}`, hash: moved.depositHash },
          ],
        })
        return
      }
      if (moved.status === 'withdraw-failed') {
        setNotice({
          text: `Nothing moved. The first transaction, out of ${from.name}, did not go through: ${moved.error}`,
          ok: false,
        })
        return
      }
      if (moved.status === 'withdraw-unconfirmed') {
        setNotice({
          text:
            `The first transaction, out of ${from.name}, was sent, but the network did not confirm it. It may have gone through, ` +
            `or it may still.${stillUntil(moved.sent.validUntil)} Nothing else was sent. Check it at the top of this screen before you try again.`,
          ok: false,
          links: [{ label: 'See the first transaction', hash: moved.sent.hash }],
        })
        return
      }
      const { unfinished, sent } = moved
      const what = unfinished.amount === null ? 'What came out' : `${formatUnits(unfinished.amount)} ${ASSET}`
      if (sent) {
        setNotice({
          text:
            `The move stopped halfway. ${what} came out of ${from.name} into your spending account. The second transaction, ` +
            `into ${to.name}, was sent, but the network did not confirm it, so it may have gone in. Check it at the top of this ` +
            'screen before you put anything more in.',
          ok: false,
          links: [
            { label: 'See the first transaction', hash: moved.withdrawHash },
            { label: 'See the second transaction', hash: sent.hash },
          ],
        })
        return
      }
      setNotice({
        text:
          `The move stopped halfway. ${what} came out of ${from.name} and is in your spending account. ` +
          `It did not go into ${to.name}. You can finish it at the top of this screen.`,
        ok: false,
        links: [{ label: 'See the first transaction', hash: moved.withdrawHash }],
      })
    })
  }

  const onFinish = () => {
    if (!half) return
    const move = half
    if (move.amount === null) {
      // How much arrived could not be read: the amount is the person's to choose.
      setAction('put')
      setPutTo(move.to.id)
      setTimeout(() => document.getElementById('yield-usdc')?.focus(), 0)
      return
    }
    const amount = move.amount
    void run('finish', async () => {
      const put = await finishMove({ to: move.to, amount })
      setNotice({
        text: `Put ${formatUnits(put.amount)} ${ASSET} into ${move.toName}. The move is finished.` + idleAfter(move.to, put.invested),
        ok: true,
        links: [{ label: 'See the transaction', hash: put.hash }],
      })
    })
  }

  if (nobody) {
    return (
      <>
        <PageHeader
          title="Yield"
          lead="Lend dollars and earn the interest borrowers pay. It is closed on mainnet for now, and works on testnet."
          action={<ShowAround place="yield" />}
        />
        <div data-tour-instead="">
          <TryTestnet />
        </div>
      </>
    )
  }

  // Nor is it said to be closed before this browser was asked.
  if (network === null || (mainnet && account === null)) return <PageHeader title="Yield" action={<ShowAround place="yield" />} />

  const accountLink = owner && (
    <a
      href={explorer('account', owner)}
      target="_blank"
      rel="noreferrer"
      className="veil-mono veil-inline text-[0.875rem] text-muted"
    >
      {shortAddress(owner)}
    </a>
  )

  return (
    <>
      <div className="veil-yield" data-tour-hold={busy !== null ? '' : half !== null ? 'self' : undefined} data-tour-wait={placesPending || undefined}>
        <PageHeader
          title="Yield"
          lead={
            mainnet
              ? 'Lend USDC from your spending account, and earn the interest borrowers pay.'
              : 'See what Blend’s v2.1 lending pool and a DeFindex vault pay on test dollars, and move yours between them.'
          }
          action={<ShowAround place="yield" />}
        />
        {!mainnet && (
          <ul className="veil-facts">
            <li>On testnet</li>
            <li>Test dollars, no value</li>
          </ul>
        )}

        <EmptyTestWallet money={testMoney} />

        {noAccount && (
          <p className="veil-error" role="alert">
            {explain(account?.error)}
          </p>
        )}

        {half && (
          <HalfMoveNotice
            move={half}
            owner={owner}
            funds={funds}
            busy={checking ? 'check' : busy}
            unanswered={unanswered}
            onFinish={onFinish}
            onCheck={() => void lookUp(true)}
            onLeave={leave}
          />
        )}

        {mainnet ? (
          <LendScreen
            open={open}
            group={group}
            labels={labels}
            onLabel={setShown}
            funds={funds}
            fundsPending={fundsPending}
            owner={owner}
            move={half}
            account={accountLink}
            action={action}
            onAction={setAction}
            busy={busy}
            readAt={group?.value ? clock(group.value.readAt) : null}
            onReadAgain={readAll}
            onPut={onPut}
            onOut={onOut}
            onMove={onMove}
          />
        ) : (
        /* Placed by area (app/styles/yield.css): the places, then the ticket
           and the spending account; beside each other where they fit. */
        <div className="veil-yield-grid">
          <section aria-labelledby="yield-group" data-area="places" className="veil-yield-group">
            <div className="veil-yield-garden" role="group" aria-label="Yours in the places">
              <Plant stage={placesPending || noneRead ? 0 : plantStage(totalHeld)} className="veil-yield-garden__plant" />
              <div className="veil-yield-garden__words">
                <p className="veil-yield-garden__label">Yours in the places</p>
                <p className="veil-yield-garden__figure">
                  {placesPending ? <Pending width="3em" /> : noneRead ? '—' : formatAmount(totalHeld)}
                </p>
                <p className="veil-small">
                  {placesPending
                    ? '\u00a0'
                    : noneRead
                      ? 'What you have in them could not be read.'
                      : heldRate !== null
                        ? `${ASSET}${someUnread ? ' in the places read' : ''}, earning an estimated ${formatApy(heldRate)} a year.`
                        : someUnread
                          ? 'Nothing in the places read. The plant grows with what you put in.'
                          : 'Nothing in yet. The plant grows with what you put in.'}
                </p>
              </div>
            </div>

            <header className="veil-yield-group__head">
              <div>
                <h2 id="yield-group" className="veil-h2">
                  {group?.value?.label ?? ASSET}
                </h2>
                <p className="veil-small">
                  Highest rate first.{group?.value ? ` Read at ${clock(group.value.readAt)}.` : ''}
                </p>
              </div>
              <button type="button" onClick={readAll} disabled={account === null || busy !== null} className="veil-chip">
                Read again
              </button>
            </header>

            {group?.error !== undefined && (
              <p className="veil-error" role="alert">
                {group.value
                  ? 'The places did not answer just now. What is shown is from the last read.'
                  : 'The places could not be read just now.'}
              </p>
            )}

            {better.map((b) => (
              <p key={b.from.id} className="veil-yield-better">
                {betterRateLine(b)}
              </p>
            ))}

            <PlaceList venues={venues} greyed={greyed} pending={placesPending} labels={labels} onLabel={setShown} />

            <details className="veil-yield-note">
              <summary>How the rates are estimated</summary>
              <p className="veil-hint">{RATE_NOTE}</p>
            </details>
          </section>

          <YieldTicket
            key={puts}
            area="ticket"
            action={action}
            onAction={setAction}
            venues={venues}
            pending={placesPending}
            failed={placesFailed}
            putTo={putTo}
            onPutTo={setPutTo}
            spending={funds}
            spendingPending={fundsPending}
            xlmText={xlmText}
            onXlmText={setXlmText}
            quote={quote}
            busy={busy}
            ready={owner !== null && !testMoney.empty}
            onGet={onGet}
            onPut={onPut}
            onMove={onMove}
            onOut={onOut}
          />

          <section aria-label="Your spending account" data-area="side" className="veil-yield-part">
            <header>
              <h2 className="veil-h3">Spending account</h2>
              {accountLink}
            </header>
            <dl className="veil-rows">
              <Row label={ASSET}>
                {noAccount ? '—' : fundsPending ? <Pending /> : funds === undefined ? 'could not be read' : spendingUsdc ? formatAmount(spendingUsdc) : 'none yet'}
              </Row>
              <Row label="Test XLM free">
                {noAccount ? '—' : fundsPending ? <Pending /> : funds === undefined ? 'could not be read' : formatAmount(funds === null ? 0n : funds.xlm)}
              </Row>
            </dl>
            <p className="veil-hint">
              It pays each network fee in test XLM. {ASSET} is Blend’s test token, apart from the wallet’s Circle test USDC.
            </p>
            <TestFeesNote className="veil-hint" />
          </section>
        </div>
        )}
      </div>

      {shown && <LabelSheet shown={shown} onClose={() => setShown(null)} />}

      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`veil-say veil-say--start ${notice.ok ? 'on-paper' : 'on-coral'}`}>
          <div className="flex items-start gap-3">
            <p>{notice.text}</p>
            <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="veil-say__close">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {notice.links?.map((link) => (
            <a key={link.hash} href={explorer('tx', link.hash)} target="_blank" rel="noreferrer" className="veil-link">
              {link.label} <ArrowUpRight size={18} aria-hidden="true" />
            </a>
          ))}
        </div>
      )}
    </>
  )
}
