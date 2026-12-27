'use client'

/**
 * Liquidity pools: Stellar's own, where two tokens wait for others to swap
 * through them. Money goes in from the spending account and comes back to it,
 * by the network's own operations. No contract takes part.
 *
 * Which pools are shown is decided in lib/pools/list.ts: only those between
 * tokens Veil verifies, and any the person is already in. What stops money
 * going in is in lib/pools/checks.ts, and lib/pools/send.ts asks it again
 * before the passkey. What is yours comes first, then the pools, and the block
 * to use one (components/pools). Nothing is chosen or typed in beforehand.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowUpRight, X } from 'lucide-react'

import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { clock, explorer, shortAddress } from '@/components/defi/screen'
import { PoolList } from '@/components/pools/PoolList'
import { PoolTicket, type PoolAction } from '@/components/pools/PoolTicket'
import { YourPools } from '@/components/pools/YourPools'
import { ShowAround } from '@/components/tour/ShowAround'
import { PageHeader } from '@/components/ui/primitives'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { usePools } from '@/hooks/usePools'
import { isPending } from '@/hooks/useReads'
import { hydrateCurrency, useCurrency } from '@/lib/currency'
import { peekFeePayerAddress } from '@/lib/feePayer'
import { inclusionFee } from '@/lib/fees'
import { getNetwork } from '@/lib/network'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import type { Pair } from '@/lib/pools/amounts'
import { LEAST_IN_POOL_USD, listPools, pairName, poolsIn, unsizedPools, type Pool } from '@/lib/pools/list'
import { putIntoPool, takeOutOfPool } from '@/lib/pools/send'
import { forgetSentPoolTx, poolTxOutcome, sentPoolTx, type SentPoolTx } from '@/lib/pools/unconfirmed'
import { beginTx, endTx } from '@/lib/txState'
import { UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import { walletSession } from '@/lib/walletStorage'

interface Notice {
  text: string
  ok: boolean
  hash?: string
}

/** How long before the network is asked again about a transaction it has not answered for. */
const ASK_AGAIN_MS = 6_000

/** What came of a transaction, once the network has said. */
const settled = ({ what, pool, hash }: SentPoolTx, through: boolean): Notice => ({
  text: through
    ? what === 'put-in'
      ? `It went through. Your money is in the ${pool} pool.`
      : `It went through. What you took out of the ${pool} pool is in your spending account.`
    : what === 'put-in'
      ? `It did not go through. Nothing went into the ${pool} pool.`
      : `It did not go through. Nothing came out of the ${pool} pool.`,
  ok: through,
  hash,
})

export default function PoolsPage() {
  const router = useRouter()
  useInactivityLock()

  /** Null until the browser says which network it is on: the server cannot know. */
  const network = useWalletNetwork()
  const { code, rate } = useCurrency()
  const currency = useMemo(() => ({ code, rate }), [code, rate])

  /** The spending account, null when this device has none, undefined until the wallet was asked. */
  const [owner, setOwner] = useState<string | null | undefined>(undefined)
  const [chosen, setChosen] = useState<string | null>(null)
  const [action, setAction] = useState<PoolAction>('put')
  const [busy, setBusy] = useState<PoolAction | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  /** Goes up with each transaction: a new ticket, so its amounts are not there to send again, and new figures. */
  const [round, setRound] = useState(0)
  /** The transaction the network has not answered for, if there is one. */
  const [sent, setSent] = useState<SentPoolTx | null>(null)
  const [checking, setChecking] = useState(false)
  const [unanswered, setUnanswered] = useState(false)

  const { pools, account, readAll } = usePools({ owner: owner ?? null, enabled: owner !== undefined && network !== null, busy: busy !== null, round })

  useEffect(() => {
    if (!walletSession.getItem('invisible_wallet_address')) {
      router.replace('/lock')
      return
    }
    hydrateCurrency()
    const address = peekFeePayerAddress()
    setOwner(address)
    if (address) setSent(sentPoolTx(address))
  }, [router])

  // A balance that could not be read again is unknown, not what it was before the last transaction.
  const mine = account?.error === undefined ? account?.value : undefined
  const read = pools?.value
  const all = useMemo(() => (read && network ? poolsIn(read.answers, network) : []), [read, network])
  const listed = useMemo(
    () => (read && network ? listPools(all, read.prices, Object.keys(mine?.shares ?? {}), network) : []),
    [read, all, mine, network],
  )
  const unsized = useMemo(
    () => (read && network ? unsizedPools(all, read.prices, Object.keys(mine?.shares ?? {}), network) : []),
    [read, all, mine, network],
  )
  const pool = all.find(({ id }) => id === chosen) ?? null
  const silent = Object.values(read?.answers ?? {}).filter(({ status }) => status === 'error').length

  /** `go`: 'stay' for the keyboard, which is still in the list; 'enter' takes the focus along, from Yours. */
  const open = (id: string, next: PoolAction, go: 'stay' | 'look' | 'enter') => {
    setChosen(id)
    setAction(next)
    setNotice(null)
    if (go === 'stay') return
    // Where the block is under the pools, it comes to the person who chose one.
    setTimeout(() => {
      const block = document.querySelector<HTMLElement>('.veil-pool-ticket')
      if (go === 'enter') block?.focus({ preventScroll: true })
      if (block && block.getBoundingClientRect().top > window.innerHeight * 0.6) block.scrollIntoView({ block: 'start' })
    }, 0)
  }

  const run = async (what: PoolAction, about: Pool, work: () => Promise<{ hash: string; stillLocked?: string | null }>) => {
    setBusy(what)
    setNotice(null)
    beginTx()
    try {
      const { hash, stillLocked } = await work()
      setNotice({
        text:
          what === 'put'
            ? `Done. Your ${pairName(about)} are in the pool.`
            : `Done. Your ${pairName(about)} are back in your spending account.${stillLocked ? ` ${stillLocked}` : ''}`,
        ok: true,
        hash,
      })
      setRound((n) => n + 1)
    } catch (e) {
      if (e instanceof UnconfirmedTransactionError) {
        // Held here too, for a browser that keeps nothing.
        setSent({ hash: e.hash, validUntil: e.validUntil ?? 0, what: what === 'put' ? 'put-in' : 'take-out', pool: pairName(about) })
        setUnanswered(false)
        setRound((n) => n + 1)
      } else {
        setNotice(isPasskeyCancellation(e) ? { text: 'Cancelled. Nothing was sent.', ok: true } : { text: passkeyErrorMessage(e), ok: false })
      }
    } finally {
      endTx()
      // Everything is read again when this ends: hooks/usePools.ts waits while something is sent.
      setBusy(null)
    }
  }

  const ask = useCallback(async () => {
    if (!sent || !owner) return
    setChecking(true)
    const outcome = await poolTxOutcome(sent, getNetwork())
    setChecking(false)
    setUnanswered(outcome === 'unknown')
    if (outcome !== 'went-through' && outcome !== 'did-not') return
    forgetSentPoolTx(owner, sent.hash)
    setSent(null)
    setNotice(settled(sent, outcome === 'went-through'))
    // Has it all read again.
    setRound((n) => n + 1)
  }, [sent, owner])
  useEffect(() => {
    if (!sent || checking) return
    const again = setTimeout(() => void ask(), ASK_AGAIN_MS)
    return () => clearTimeout(again)
  }, [sent, checking, ask])

  const inPools = mine && Object.keys(mine.shares).length > 0 ? mine : null

  return (
    <>
      <div className="veil-pools" data-tour-hold={busy !== null || sent !== null || undefined} data-tour-wait={isPending(pools) || undefined}>
        <PageHeader
          title="Liquidity pools"
          lead="Two tokens that others swap between. Put in some of both, and take them out whenever you like."
          action={<ShowAround place="pools" />}
        />
        {network === 'testnet' && (
          <ul className="veil-facts">
            <li>On testnet</li>
            <li>Test tokens, no value</li>
          </ul>
        )}

        <div className="veil-pools-grid">
          {account?.error !== undefined ? (
            <p data-area="yours" className="veil-error" role="alert">
              What you have in the pools could not be read just now.
            </p>
          ) : (
            inPools &&
            (read ? (
              <YourPools
                account={inPools}
                pools={all}
                answers={read.answers}
                prices={read.prices}
                currency={currency}
                disabled={busy !== null || sent !== null}
                onOpen={(id, next) => open(id, next, 'enter')}
              />
            ) : (
              pools?.error !== undefined && (
                <p data-area="yours" className="veil-error" role="alert">
                  You have money in {Object.keys(inPools.shares).length === 1 ? 'a pool' : `${Object.keys(inPools.shares).length} pools`}, but how much could not
                  be read just now.
                </p>
              )
            ))
          )}

          <section aria-labelledby="pools-list" data-area="list" className="veil-pools-all">
            <header>
              <div>
                <h2 id="pools-list" className="veil-h2">
                  Pools
                </h2>
                <p className="veil-small">{pools?.at ? `Largest first. Read at ${clock(pools.at)}.` : 'Largest first.'}</p>
              </div>
              <button type="button" onClick={readAll} disabled={isPending(pools) || busy !== null} className="veil-chip">
                Read again
              </button>
            </header>
            {pools?.error !== undefined && (
              <p className="veil-error" role="alert">
                {read ? 'The pools did not answer just now. What is shown is from the last read.' : 'The pools could not be read just now. Read them again in a moment.'}
              </p>
            )}
            {silent > 0 && pools?.error === undefined && (
              <p className="veil-error" role="alert">
                {silent === 1 ? 'One pool' : `${silent} pools`} did not answer just now, and may be missing here.
              </p>
            )}
            {unsized.length > 0 && (
              <p className="veil-error" role="alert">
                {unsized.length === 1
                  ? `${pairName(unsized[0])} is not shown just now. Its market price could not be read, so Veil cannot tell whether the pool is large enough to show.`
                  : `${unsized.length} pools are not shown just now. Their market prices could not be read, so Veil cannot tell which are large enough to show.`}
              </p>
            )}
            {isPending(pools) ? (
              <p className="veil-text" role="status">
                Reading the pools…
              </p>
            ) : (
              read && (
                <>
                  {listed.length > 0 ? (
                    <PoolList
                      pools={listed}
                      chosen={chosen}
                      onChoose={(id, byHand) => open(id, listed.find((row) => row.pool.id === id)?.takeOutOnly ? 'out' : 'put', byHand ? 'look' : 'stay')}
                      currency={currency}
                    />
                  ) : (
                    <p className="veil-text">There is no pool to show just now.</p>
                  )}
                  <p className="veil-hint">
                    Anybody can make a pool with copies of well known tokens. Veil shows the ones between tokens it has checked
                    {network === 'mainnet' ? ` that hold at least ${LEAST_IN_POOL_USD.toLocaleString('en-US')} dollars` : ''}.
                  </p>
                </>
              )
            )}
            {owner && (
              <p className="veil-hint" data-tour="pools-account">
                Money goes in from your spending account,{' '}
                <a href={explorer('account', owner)} target="_blank" rel="noreferrer" className="veil-mono veil-inline whitespace-nowrap">
                  {shortAddress(owner)}
                </a>
                , and comes back there.
              </p>
            )}
          </section>

          <PoolTicket
            key={round}
            pool={pool}
            unread={chosen !== null && !pool && !isPending(pools)}
            prices={read?.prices ?? {}}
            account={mine}
            noAccount={owner === null}
            accountFailed={account?.error !== undefined}
            bid={BigInt(network === null ? 0 : inclusionFee())}
            busy={busy}
            currency={currency}
            action={action}
            onAction={setAction}
            sent={sent}
            checking={checking}
            unanswered={unanswered}
            onCheck={() => void ask()}
            onPut={(of, most) => void run('put', of, async () => ({ hash: await putIntoPool(of, most) }))}
            onOut={(of, shares) => void run('out', of, () => takeOutOfPool(of, shares))}
          />
        </div>
      </div>

      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`veil-say ${notice.ok ? 'on-paper' : 'on-coral'}`}>
          <div className="flex items-start gap-3">
            <p>{notice.text}</p>
            <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="veil-say__close">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {notice.hash && (
            <a href={explorer('tx', notice.hash)} target="_blank" rel="noreferrer" className="veil-link">
              See the transaction <ArrowUpRight size={18} aria-hidden="true" />
            </a>
          )}
        </div>
      )}
    </>
  )
}
