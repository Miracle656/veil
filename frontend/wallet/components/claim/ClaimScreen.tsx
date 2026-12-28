'use client'

/**
 * The page behind a money link, for somebody who may never have heard of Veil:
 * how much it is, read from the ledger, and one button that takes it. Whoever has
 * no wallet gets one on the way, with their passkey, without leaving the page.
 *
 * useClaim knows what the link is and does the taking. This says it.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'

import { figure, money } from '@/components/deposit/words'
import { Shout, type ShoutThing } from '@/components/defi/Shout'
import { Front } from '@/components/ui/Front'
import { Job, Stage, TxLink } from '@/components/ui/Job'
import { LENT, type LinkMoney, type OpenLink } from '@/lib/claimMoney'
import { isIOS, isNonSafariIOS } from '@/lib/iosBrowser'
import type { WrongCode } from '@/lib/linkCode'
import type { VeilNetworkName } from '@/lib/network'

import { hasPasskeys, useClaim, type Claim } from './useClaim'

const NETWORK: Record<VeilNetworkName, { name: string; money: string; show: string; other: string }> = {
  mainnet: { name: 'Real money', money: 'Real money, on Stellar.', show: 'Show real money', other: 'This is real money, and your Veil shows test money now.' },
  testnet: { name: 'Test money', money: 'Test money. It has no value.', show: 'Show test money', other: 'This is test money, and your Veil shows real money now.' },
}

/** The words of the title set its size, so that a long amount fits a phone. */
function Page({ network, lines, children }: { network?: VeilNetworkName; lines: readonly string[]; children: ReactNode }) {
  const longest = Math.max(...lines.map((line) => line.replace(' *', '').length))
  return (
    <div className="veil-paylink veil-claim" style={{ '--chars': longest } as CSSProperties}>
      <Front action={network && <p className="veil-state">{NETWORK[network].name}</p>}>{children}</Front>
    </div>
  )
}

/** A link with nothing to take, in a sentence or two. */
function Nothing({ lines, children, go }: { lines: readonly string[]; children: ReactNode; go?: ReactNode }) {
  return (
    <Page lines={lines}>
      <div className="veil-open">
        <Shout lines={lines} />
        <p className="veil-lead" role="alert">{children}</p>
        {go}
      </div>
    </Page>
  )
}

const said = ({ asset, amount }: LinkMoney) => money(amount, asset)
const titleOf = ({ asset, amount }: LinkMoney, rest = 'for you'): { lines: string[]; thing: ShoutThing } => ({ lines: [`${figure(amount)} ${asset} *`, rest], thing: asset })
const WAITING = { lines: ['Money *', 'for you'], thing: 'card' as ShoutThing }

/** The whole link, to be opened somewhere else. Where there is no clipboard it is shown, selected. */
function CopyLink({ href, line }: { href: string; line?: boolean }) {
  const [is, setIs] = useState<'copied' | 'shown' | null>(null)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => { if (is === 'shown') field.current?.select() }, [is])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(href)
      setIs('copied')
    } catch {
      setIs('shown')
    }
  }
  return (
    <>
      <button type="button" className={`veil-btn${line ? ' veil-btn--line' : ''}`} onClick={() => void copy()}>
        {is === 'copied' ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
        <span aria-live="polite">{is === 'copied' ? 'Copied' : 'Copy the link'}</span>
      </button>
      {is === 'shown' && <input ref={field} className="input-field mono" aria-label="The link, to be copied" readOnly value={href} onFocus={(event) => event.target.select()} />}
    </>
  )
}

const CUT = [['Part of the link', 'is missing'], 'Copy the whole link from the message and open it again.'] as const
/** A link that says nothing which can be looked for. */
const WRONG: Record<WrongCode, readonly [readonly string[], string]> = {
  missing: CUT,
  cut: CUT,
  changed: [['This link', 'is not right'], 'A part of it was changed on the way. Copy it from the message once more, or ask for it again.'],
  'other-network': [['This link', 'is not right'], 'It mixes up real money and test money. Copy it from the message once more, or ask for it again.'],
}

/** The browser to open it in. On an iPhone only Safari is sure to bring the key back. */
const browserName = () => (isIOS() ? 'Safari' : 'Chrome')

export function ClaimScreen() {
  const claim = useClaim()
  const { link, looked, now } = claim

  if (link && 'bad' in link) {
    const [lines, words] = WRONG[link.bad]
    return <Nothing lines={lines}>{words}</Nothing>
  }
  if (now.is === 'done') return <Done claim={claim} done={now} />
  if (!link || !looked) return <Reading claim={claim} />
  const { found } = looked
  if (found.is === 'gone') return <Gone claim={claim} gone={found} />
  if (found.is === 'other-coin' || !('key' in link)) return <Nothing lines={['Veil does not', 'know this coin']}>So it does not take it.</Nothing>
  return <Open claim={claim} found={found} network={link.network} note={link.note} />
}

function Reading({ claim: { link, unread, look } }: { claim: Claim }) {
  return (
    <Page network={link && 'network' in link ? link.network : undefined} lines={WAITING.lines}>
      <Job step={unread ? 'unread' : 'reading'} title={<Shout {...WAITING} />} lead="Somebody sent you this link.">
        {unread ? (
          <Stage is="check" title="Not read yet" go={<button type="button" className="veil-btn" onClick={look}>Try again</button>}>
            <p className="veil-text" role="alert">Veil could not reach Stellar. The money is where it was.</p>
          </Stage>
        ) : (
          <Stage is="wait" title="Looking into the link">
            <p className="veil-text">Veil asks Stellar what is in it.</p>
          </Stage>
        )}
      </Job>
    </Page>
  )
}

function Gone({ claim: { me, home }, gone: { into, sender, money: went } }: { claim: Claim; gone: { into: string | null; sender: string | null; money: LinkMoney | null } }) {
  const wallet = <button type="button" className="veil-btn" onClick={home}>Open wallet</button>
  const what = went ? said(went) : 'The money'
  if (into === null) return <Nothing lines={['There is no money', 'in this link']}>It was taken, taken back, or never made. Ask whoever sent it.</Nothing>
  if (into === me && into === sender) return <Nothing lines={['You took it', 'back']} go={wallet}>{what} came back to your wallet from this link.</Nothing>
  if (into === me) return <Nothing lines={['You have it', 'already']} go={wallet}>{what} came to your wallet with this link.</Nothing>
  if (into === sender) return <Nothing lines={['There is nothing', 'in it now']}>Whoever sent it took the money back. Ask them.</Nothing>
  return <Nothing lines={['Somebody', 'took it']}>The link was opened before, and the money went to somebody else.</Nothing>
}

function Done({ claim: { link, home }, done: { hash, got, back, madeHere } }: { claim: Claim; done: Extract<Claim['now'], { is: 'done' }> }) {
  const network = link && 'network' in link ? link.network : 'mainnet'
  const { lines, thing } = titleOf(got, back ? 'is back' : 'is yours')
  const cameBack = got.beside > 0n ? `${said(got)} and ${money(got.beside, 'XLM')} are back.` : `${said(got)} is back.`
  return (
    <Page network={network} lines={lines}>
      <Job step="done" title={<Shout lines={lines} thing={thing} />} lead={NETWORK[network].money}>
        <Stage is="done" title={back ? 'You took it back' : 'It is yours'} go={<button type="button" className="veil-btn" onClick={home}>Open wallet</button>}>
          <p className="veil-text" role="status">{back ? cameBack : `${said(got)} is in your wallet.`}</p>
          {madeHere && <p className="veil-text">Your wallet is in this browser. Open app.useveilapp.xyz here to see it again.</p>}
          <p><TxLink hash={hash} network={network} /></p>
        </Stage>
      </Job>
    </Page>
  )
}

/** What a part of the page says: another `step` is another part, with a heading of its own. */
interface Part { step: string; stage: ReactNode }

function Open({ claim, found, network, note }: { claim: Claim; found: OpenLink; network: VeilNetworkName; note: string }) {
  const { visitor, looked, can } = claim
  const { lines, thing } = titleOf(found)
  const { step, stage } = partOf(claim, found, network)
  // Somebody whose account is not open yet, and will be with this.
  const opens = visitor === 'new' || (looked!.taker === null && can === 'yes' && visitor === 'open')
  return (
    <Page network={network} lines={lines}>
      <Job
        step={step}
        title={<Shout lines={lines} thing={thing} />}
        lead={
          <>
            {note && <span className="veil-claim__note">They wrote: <q dir="auto">{note}</q></span>}
            {NETWORK[network].money}{' '}
            {found.beside > 0n && `${money(found.beside, 'XLM')} comes with it, for fees. That is yours too.`}
            {found.asset === 'XLM' && opens && `${money(looked!.base * 2n, 'XLM')} of it stays in your account for as long as it is open.`}
          </>
        }
        side={visitor === 'new' && step === 'ready' && (
          <>
            <p><button type="button" className="veil-link" onClick={claim.recover}>I have a Veil wallet already</button></p>
            <p className="veil-small">
              By making a wallet you agree to our{' '}
              <a href="https://www.useveilapp.xyz/terms" target="_blank" rel="noreferrer" className="veil-inline text-fg">Terms</a>
              {' '}and{' '}
              <a href="https://www.useveilapp.xyz/privacy" target="_blank" rel="noreferrer" className="veil-inline text-fg">Privacy Policy</a>.
            </p>
          </>
        )}
      >
        {stage}
      </Job>
    </Page>
  )
}

function partOf({ now, says, visitor, halfMade, me, can, inside, otherNetwork, href, take, showNetwork, recover, tryInside }: Claim, found: OpenLink, network: VeilNetworkName): Part {
  const trouble = says && <p className="veil-error" role="alert">{says}</p>
  const button = (words: string, press = take) => <button type="button" className="veil-btn" onClick={press}>{words}</button>
  const haveOne = <p><button type="button" className="veil-link" onClick={recover}>I have a Veil wallet already</button></p>
  const text = (words: ReactNode) => <p className="veil-text">{words}</p>

  switch (now.is) {
    case 'passkey':
      return { step: 'passkey', stage: <Stage is="wait" title="Waiting for your passkey">{text('Use your face, your finger or your phone’s PIN.')}</Stage> }
    case 'setting-up':
      return { step: 'setting-up', stage: <Stage is="wait" title="Setting up your wallet">{text('Your phone may ask for your passkey once more.')}</Stage> }
    case 'sending':
      return { step: 'sending', stage: <Stage is="wait" title="Taking it">{text('This takes a few seconds.')}</Stage> }
    case 'asking':
      return { step: 'asking', stage: <Stage is="wait" title="It may be yours already">{text('Stellar has not said yet. Veil keeps asking.')}</Stage> }
    case 'failed': {
      const [title, words] = {
        refused: ['It did not go through', 'Nothing was taken, and the money is still in the link.'],
        busy: ['Stellar is busy', 'The money waits in the link. Try again in a few minutes.'],
        unread: ['Not read yet', 'Veil could not reach Stellar. The money is where it was.'],
      }[now.why]
      return { step: `failed ${now.why}`, stage: <Stage is="failed" title={title} go={button('Try again')}><p className="veil-text" role="alert">{words}</p></Stage> }
    }
  }

  const noPasskeys = visitor === 'new' && !hasPasskeys()
  if (inside) {
    const browser = browserName()
    return {
      step: 'inside',
      stage: (
        <Stage is="check" title={`Open it in ${browser}`} go={
          <>
            <CopyLink href={href} />
            {/* A guess can be wrong. With test money it costs nothing to find out. */}
            {network === 'testnet' && <p><button type="button" className="veil-link" onClick={tryInside}>Try it here anyway</button></p>}
          </>
        }>
          {text(`This page is open inside another app, which cannot keep a wallet. Open the link in ${browser}. The money waits.`)}
        </Stage>
      ),
    }
  }
  if (otherNetwork) {
    return { step: 'other-network', stage: <Stage is="check" title={NETWORK[network].name} go={<>{button(NETWORK[network].show, showNetwork)}{trouble}</>}>{text(NETWORK[network].other)}</Stage> }
  }
  if (now.is === 'other-browser' || noPasskeys) {
    return {
      step: 'other-browser',
      stage: (
        <Stage is="check" title="Try another browser" go={<CopyLink href={href} />}>
          {text(`This browser cannot make a key that your passkey brings back. Open the link in ${isNonSafariIOS() ? 'Safari' : 'Safari or Chrome'}. The money waits.`)}
        </Stage>
      ),
    }
  }
  if (me !== null && found.sender === me) {
    return { step: 'own', stage: <Stage is="check" title="This is your own link" go={<>{button('Take it back')}{trouble}</>}>{text('Nobody has taken it yet.')}</Stage> }
  }
  const lent = money(LENT[found.asset], 'XLM')
  switch (can) {
    case 'too-little':
      return {
        step: 'too-little',
        stage: (
          <Stage is="check" title="It cannot open an account for you" go={visitor === 'new' && haveOne}>
            {text('There is too little XLM in this link for a new account. Ask whoever sent it to make another. Somebody with a wallet can take it.')}
          </Stage>
        ),
      }
    case 'closed-to-you':
      return { step: 'closed', stage: <Stage is="check" title={`Your account cannot take ${found.asset}`}>{text('The issuer has closed it for this account. The money waits.')}</Stage> }
    case 'not-ready':
      return {
        step: 'not-ready',
        stage: (
          <Stage is="check" title="Not ready for a new wallet" go={visitor === 'new' && haveOne}>
            {text('Ask whoever sent it to open Money links in Veil and press Get it ready.')}
          </Stage>
        ),
      }
    case 'cannot-lend':
      return { step: 'cannot-lend', stage: <Stage is="check" title="This is an older link">{text(`Veil needs ${lent} of yours for a few seconds, and your spending account has less than that to spare.`)}</Stage> }
  }

  const ready = 'Nobody has taken it yet'
  if (visitor === 'new') {
    return {
      step: 'ready',
      stage: (
        <Stage is="check" title={ready} go={
          <>
            {button(halfMade ? 'Take it' : 'Make a wallet and take it')}
            {trouble}
            <p className="veil-hint">You use your face, your finger or your phone’s PIN. No email, no phone number. It costs you nothing.</p>
          </>
        } />
      ),
    }
  }
  return {
    step: 'ready',
    stage: (
      <Stage is="check" title={ready} go={<>{button('Take it')}{trouble}</>}>
        {text('It goes to your spending account.')}
        {can === 'lends' && text(`This is an older link. Veil needs ${lent} of yours for a few seconds.`)}
      </Stage>
    ),
  }
}
