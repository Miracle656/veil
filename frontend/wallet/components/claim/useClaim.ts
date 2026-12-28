/**
 * A money link's page, without its looks: the link that was opened, what is in
 * it, who the visitor is, and the one thing they can do. The key of the link is
 * in here and in lib/claimLink.ts and goes nowhere else.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useInvisibleWallet } from '@veil/sdk'

import { closeLink, goOnAfterUnlock, openLink, readClaimLink, type ClaimLink } from '@/lib/claimLink'
import { canTake, lookUp, takeMoney, type CanTake, type Looked, type OpenLink } from '@/lib/claimMoney'
import { peekFeePayerAddress, peekFeePayerKeypair, spendingKeyOnlyHere } from '@/lib/feePayer'
import { isInsideAnotherApp } from '@/lib/iosBrowser'
import { WalletNotReady, makeWallet } from '@/lib/makeWallet'
import { NETWORK_NOT_KEPT_MESSAGE, getNetworkName, setActiveNetwork, walletConfig, type VeilNetworkName } from '@/lib/network'
import type { WrongCode } from '@/lib/linkCode'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { beginTx, endTx } from '@/lib/txState'
import { hasWalletHere, hasWalletOnOther, walletSession } from '@/lib/walletStorage'

type GoodLink = Extract<ClaimLink, { ok: true }>

/** Who opened it: somebody without a wallet in this browser, or with one that is locked or open. */
export type Visitor = 'new' | 'locked' | 'open'

/** What goes on after the button was pressed, and how it ended. */
export type Now =
  | { is: 'still' }
  | { is: 'passkey' }
  | { is: 'setting-up' }
  | { is: 'sending' }
  /** The answer was lost, and the ledger is being asked. */
  | { is: 'asking' }
  | { is: 'done'; hash: string; got: OpenLink; back: boolean; madeHere: boolean }
  | { is: 'failed'; why: 'refused' | 'busy' | 'unread' }
  /** This browser makes no key that comes back with the passkey. */
  | { is: 'other-browser' }

export interface Claim {
  /** Null until the address was read. `over`: a link that ended in this tab, by its account alone. */
  link: GoodLink | { over: true; network: VeilNetworkName; account: string } | { bad: WrongCode } | null
  looked: Looked | null
  /** Stellar did not answer. */
  unread: boolean
  visitor: Visitor
  /** Somebody new whose passkey was made, and who has to approve it once more. */
  halfMade: boolean
  /** The visitor's spending account, as far as this browser knows it. */
  me: string | null
  can: CanTake
  /** The visitor has a wallet here, and it is on the other network. */
  otherNetwork: boolean
  /** The page is open inside another app. */
  inside: boolean
  now: Now
  /** Said under the button. */
  says: string | null
  /** The link as it was sent, to be copied. */
  href: string
  look: () => void
  take: () => void
  /** Show the network that the link is on. */
  showNetwork: () => void
  /** To where a wallet that is not in this browser is brought back. */
  recover: () => void
  tryInside: () => void
  home: () => void
}

const NOT_USED = 'Your passkey was not used, so nothing was taken. The money waits.'
/** Some phones ask for a new passkey twice, and the second time only after another tap. */
const ONCE_MORE = 'Your passkey is made. Press once more and approve it. The money waits.'
const NOT_ASKED = `${NOT_USED} If your phone does not ask for it, open the link in Safari or Chrome.`

const visitorNow = (): Visitor =>
  walletSession.getItem('invisible_wallet_address') && peekFeePayerKeypair() ? 'open' : hasWalletHere() ? 'locked' : 'new'
/** A browser without passkeys at all: said before anybody presses. */
export const hasPasskeys = () => typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials

export function useClaim(): Claim {
  const router = useRouter()
  const wallet = useInvisibleWallet(walletConfig)
  const [link, setLink] = useState<Claim['link']>(null)
  const [looked, setLooked] = useState<Looked | null>(null)
  const [unread, setUnread] = useState(false)
  const [visitor, setVisitor] = useState<Visitor>('new')
  const [inside, setInside] = useState(false)
  const [now, setNow] = useState<Now>({ is: 'still' })
  const [says, setSays] = useState<string | null>(null)
  const href = useRef('')
  /** What was read right after a wallet was unlocked for it: it is taken without another press. */
  const [goOn, setGoOn] = useState<Looked | null>(null)
  /** There is a passkey, and no key of the spending account yet. */
  const [halfMade, setHalfMade] = useState(false)
  const busy = useRef(false)
  const closed = useRef(0)
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => { gone.current = true }
  }, [])

  const network = link && 'network' in link ? link.network : null
  const account = link && 'account' in link ? link.account : null
  const oldId = link && 'oldId' in link ? link.oldId : null
  const otherNetwork = network !== null && getNetworkName() !== network
  const me = link === null || otherNetwork ? null : peekFeePayerAddress()

  // ── What the link is, and what is in it ──

  const read = useCallback(async (which: { network: VeilNetworkName; account: string; oldId: string | null }, go = false) => {
    setUnread(false)
    let answered = false
    try {
      const mine = getNetworkName() === which.network ? peekFeePayerAddress() : null
      const answer = await lookUp({ ...which, me: mine })
      answered = true
      if (gone.current) return answered
      if (answer.found.is === 'gone') closeLink(which.network, which.account)
      setLooked(answer)
      if (go) setGoOn(answer)
    } catch {
      if (!gone.current) setUnread(true)
    }
    return answered
  }, [])

  const open = useCallback(() => {
    if (busy.current) return
    const within = isInsideAnotherApp()
    const kept = openLink({ inside: within })
    setInside(within)
    setLooked(null)
    setNow({ is: 'still' })
    setSays(null)
    setVisitor(visitorNow())
    if ('over' in kept) {
      setLink({ ...kept.over, over: true })
      void read({ ...kept.over, oldId: null })
      return
    }
    href.current = kept.href
    const said = readClaimLink(kept.href)
    if (!said.ok) {
      setLink({ bad: said.why })
      return
    }
    // Somebody without a wallet has chosen no network, so the link's is theirs. This loads the page again.
    if (getNetworkName() !== said.network && !hasWalletHere() && !hasWalletOnOther() && setActiveNetwork(said.network)) return
    setLink(said)
    void read(said, kept.go)
  }, [read])

  useEffect(() => {
    open()
    // A link pasted over one that was cut changes only what stands after the #, and the browser loads nothing.
    window.addEventListener('hashchange', open)
    return () => window.removeEventListener('hashchange', open)
  }, [open])

  const found = looked?.found.is === 'open' ? looked.found : null
  // An account that is not known here yet is seen once the wallet is unlocked.
  const can: CanTake = !looked || !network || (visitor === 'locked' && me === null) ? 'yes' : canTake(looked, network)

  // ── Taking it ──

  const leave = useCallback((page: string, thenTake: boolean) => {
    if (thenTake) goOnAfterUnlock(true)
    router.push(page)
  }, [router])

  async function take() {
    if (busy.current || !link || !('key' in link) || !found) return
    if (visitor === 'locked') {
      leave('/lock', true)
      return
    }
    busy.current = true
    setSays(null)
    beginTx()
    try {
      await takeNow(link, found)
    } finally {
      endTx()
      busy.current = false
    }
  }

  async function takeNow({ network, key, account, oldId }: GoodLink, got: OpenLink) {
    const realMoney = network === 'mainnet'
    let spending = visitor === 'open' ? peekFeePayerKeypair() : null
    let madeHere = false
    if (!spending) {
      try {
        spending = (await makeWallet(() => wallet.register(), {
          onPasskey: () => setNow({ is: 'passkey' }),
          onSetUp: () => setNow({ is: 'setting-up' }),
          key: realMoney ? 'comes-back' : 'asked',
        })).spending
      } catch (error) {
        if ((error as { name?: string } | null)?.name === 'InvalidStateError' && hasWalletHere()) {
          leave('/lock', true)
          return
        }
        if (error instanceof WalletNotReady && error.why !== 'passkey') {
          setNow({ is: 'other-browser' })
          return
        }
        setNow({ is: 'still' })
        if (error instanceof WalletNotReady) {
          setHalfMade(true)
          setSays(ONCE_MORE)
        } else if (isPasskeyCancellation(error)) {
          closed.current++
          setSays(closed.current > 1 ? NOT_ASKED : NOT_USED)
        } else {
          setSays('Veil could not make a wallet in this browser, so nothing was taken. The money waits. Try again, or open the link in Safari or Chrome.')
        }
        return
      }
      madeHere = true
      // From here on there is a wallet, whatever comes of the taking.
      setVisitor('open')
    } else if (realMoney && !looked?.taker && spendingKeyOnlyHere()) {
      setNow({ is: 'other-browser' })
      return
    }

    setNow({ is: 'sending' })
    try {
      const back = got.sender === spending.publicKey()
      const end = await takeMoney({ network, key, oldId, spending, onLate: () => setNow({ is: 'asking' }) })
      if (end.is === 'taken') {
        closeLink(network, account)
        setNow({ is: 'done', hash: end.hash, got, back, madeHere })
        return
      }
      // What stood in the way is said by what is in the link now.
      const answered = await read({ network, account, oldId })
      setNow(end.is === 'refused' || end.is === 'busy' ? { is: 'failed', why: end.is } : answered ? { is: 'still' } : { is: 'failed', why: 'unread' })
    } catch {
      setNow({ is: 'failed', why: 'unread' })
    }
  }

  const doTake = useRef(take)
  doTake.current = take
  // By what was read, and not by a mark: the browser may show this page again as it was left, before it was unlocked.
  useEffect(() => {
    if (!goOn || goOn !== looked) return
    setGoOn(null)
    goOnAfterUnlock(false)
    if (visitor === 'open' && found && found.sender !== me && can === 'yes' && !otherNetwork && !inside) void doTake.current()
  }, [goOn, looked, visitor, found, me, can, otherNetwork, inside])

  return {
    link, looked, unread, visitor, halfMade, me, can, otherNetwork, inside, now, says,
    href: href.current,
    look: () => { if (network && account) void read({ network, account, oldId }) },
    take: () => void take(),
    showNetwork: () => { if (network && !setActiveNetwork(network)) setSays(NETWORK_NOT_KEPT_MESSAGE) },
    recover: () => leave('/recover', false),
    tryInside: () => setInside(false),
    home: () => router.push('/dashboard'),
  }
}
