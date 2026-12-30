'use client'

/**
 * Veil's v2 wallet, tried step by step on testnet with a real passkey: the
 * wallet, a helper with an allowance, and a private account (lib/v2/test.ts).
 * The accounts are made for the visit, and closing the page forgets them.
 *
 * The form's place holds the step that comes next and then what came of it.
 * The list beside it has them all, and takes you back to any that was done.
 */
import { useEffect, useRef, useState } from 'react'

import { Shout } from '@/components/defi/Shout'
import { Front } from '@/components/ui/Front'
import { Job, Stage } from '@/components/ui/Job'
import { TestFeesNote } from '@/components/ui/TestFeesNote'
import { StepList, type Steps } from '@/components/v2Test/StepList'
import { STEPS, numberOf, perform, type Line, type Step, type StepId } from '@/components/v2Test/steps'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { createTestPasskey, walletPasskey, type TestPasskey } from '@/lib/v2/passkey'
import { NoPrfError, startSession, type Session } from '@/lib/v2/test'

const prompts = (step: Step) => (step.noPrompt ? 'No passkey prompt' : '1 passkey prompt')

export function V2Test() {
  const [passkey, setPasskey] = useState<TestPasskey | null>(null)
  const [veilPays, setVeilPays] = useState(false)
  /** Null until this browser has been looked at. */
  const [hasWalletPasskey, setHasWalletPasskey] = useState<boolean | null>(null)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [steps, setSteps] = useState<Steps>({})
  const [at, setAt] = useState<StepId>('check')
  /** The passkey signs, and can't make the wallet's other key. */
  const [noPrf, setNoPrf] = useState(false)
  const session = useRef<Session | null>(null)

  useEffect(() => setHasWalletPasskey(walletPasskey() !== null), [])

  const isDone = (id: StepId) => steps[id]?.status === 'done'
  const isReady = (id: StepId) => {
    const { needs } = STEPS[numberOf(id) - 1]
    return !!passkey && (!needs || isDone(needs))
  }
  const running = Object.values(steps).some(({ status }) => status === 'running')

  async function begin(pick: () => Promise<TestPasskey> | TestPasskey | null) {
    setStarting(true)
    setStartError(null)
    try {
      const chosen = await pick()
      if (!chosen) throw new Error('No Veil wallet passkey was found in this browser.')
      session.current = await startSession(chosen)
      setVeilPays(session.current.relay !== null)
      setPasskey(chosen)
    } catch (error: unknown) {
      setStartError(passkeyErrorMessage(error))
    } finally {
      setStarting(false)
    }
  }

  function startOver() {
    session.current = null
    setPasskey(null)
    setSteps({})
    setAt('check')
    setNoPrf(false)
  }

  async function run(id: StepId) {
    const s = session.current
    if (!s) return
    setAt(id)
    setSteps((all) => ({ ...all, [id]: { status: 'running' } }))
    try {
      const result = await perform(id, s)
      const failed = result.lines.some(({ ok }) => ok === false)
      setNoPrf(id === 'check' && failed)
      setSteps((all) => ({ ...all, [id]: { status: failed ? 'failed' : 'done', result } }))
    } catch (error: unknown) {
      setNoPrf(error instanceof NoPrfError)
      setSteps((all) => ({ ...all, [id]: { status: 'failed', error: passkeyErrorMessage(error) } }))
    }
  }

  const step = STEPS[numberOf(at) - 1]
  const state = steps[at]
  const next = STEPS.find(({ id }) => !isDone(id) && isReady(id))
  const lines = state?.result && <Lines lines={state.result.lines} />
  const goButton = (of: Step, words = of.go) => (
    <button type="button" className="btn-gold" data-testid={`run-${of.id}`} disabled={running} onClick={() => void run(of.id)}>
      {words}
    </button>
  )
  const startOverButton = (words: string, solid = false) => (
    <button type="button" className={solid ? 'btn-gold' : 'btn-ghost'} onClick={startOver}>{words}</button>
  )

  const start = (
    <Stage
      is="check"
      title="Choose a passkey"
      go={
        <>
          {hasWalletPasskey && (
            <button type="button" className="btn-gold" disabled={starting} onClick={() => void begin(walletPasskey)} data-testid="use-wallet-passkey">
              Use my Veil passkey
            </button>
          )}
          <button
            type="button"
            className={hasWalletPasskey ? 'btn-ghost' : 'btn-gold'}
            disabled={starting || hasWalletPasskey === null}
            onClick={() => void begin(createTestPasskey)}
            data-testid="create-test-passkey"
          >
            Make a test passkey
          </button>
          {starting && <p role="status" className="veil-hint">Getting test money…</p>}
          {startError && <p role="alert" className="veil-error">{startError}</p>}
        </>
      }
    >
      <p className="veil-text">
        {hasWalletPasskey
          ? 'With your Veil passkey you see whether it can run this wallet. It is only asked to sign test transactions, and your own wallet is not touched.'
          : 'There is no Veil wallet in this browser, so this makes a passkey for the test.'}
      </p>
      <p className="veil-hint">
        A test passkey is called “Veil v2 testnet test”, and you can delete it afterwards. Keep it in Google Password
        Manager or in Apple’s Passwords app: not every passkey can make this wallet’s keys.
      </p>
    </Stage>
  )

  const waiting = !state && (
    <Stage is="check" title={`${numberOf(at)}. ${step.title}`} go={goButton(step)}>
      <p className="veil-text">{step.body}</p>
      {at === 'check' && (
        <p className="veil-hint" data-testid="session-ready">
          You use {passkey?.source === 'wallet' ? 'your Veil passkey' : 'a test passkey'}.{' '}
          {veilPays
            ? 'Veil pays the network’s fees, so the wallet never spends XLM on them.'
            : 'This server does not pay fees, so a test account pays them.'}
        </p>
      )}
      <p className="veil-hint">{prompts(step)}</p>
    </Stage>
  )

  const came =
    state?.status === 'running' ? (
      <Stage is="wait" title={step.doing}>
        <p className="veil-text">{step.noPrompt ? 'It signs with its own key, so you are not asked for anything.' : 'Approve it with your passkey. Stellar then takes a few seconds.'}</p>
      </Stage>
    ) : state?.status === 'failed' ? (
      noPrf ? (
        <Stage is="failed" title="This passkey can’t do it" go={startOverButton('Choose another passkey', true)}>
          <p role="alert" className="veil-text">
            Where it is kept, it can’t make keys yet. Use one kept in Google Password Manager or in Apple’s Passwords
            app.
          </p>
        </Stage>
      ) : (
        <Stage is="failed" title={state.result ? 'That should not have happened' : 'It did not finish'} go={<>{goButton(step, 'Try again')}{startOverButton('Start over')}</>}>
          <p role="alert" className="veil-text">{state.error ?? 'The wallet must not allow this. Please report it.'}</p>
          {lines}
        </Stage>
      )
    ) : state?.status === 'done' ? (
      <Stage
        is="done"
        title={step.done}
        go={
          <>
            {next && goButton(next)}
            {step.repeats && next?.id !== at && (
              <button type="button" className="btn-ghost" data-testid={`run-${at}`} disabled={running} onClick={() => void run(at)}>
                {numberOf(at)}. {step.title}, once more
              </button>
            )}
            {!next && startOverButton('Start over')}
          </>
        }
      >
        {lines}
        {state.result?.hash && <TestFeesNote className="veil-hint" />}
        <div className="veil-form__part">
          {next ? (
            <>
              <h3 className="veil-h3">Next: {numberOf(next.id)}. {next.title}</h3>
              <p>{next.body} {prompts(next)}.</p>
            </>
          ) : (
            <p>That was all of it. Closing the page forgets these accounts.</p>
          )}
        </div>
      </Stage>
    ) : null

  return (
    <Front>
      <Job
        step={passkey ? `${at}-${state?.status ?? 'idle'}` : 'start'}
        title={
          <>
            <Shout lines={['No seed phrase,', 'no fees *']} thing="card" />
            <p className="veil-lead">
              This is the second version of Veil’s wallet. Your passkey makes its keys each time you use it, so there is
              nothing to write down, and it pays no network fees.
            </p>
            <ul className="veil-facts">
              <li>On testnet</li>
              <li>Test money, no value</li>
              <li>Your own wallet is not touched</li>
            </ul>
          </>
        }
        side={
          <div className="veil-v2-steps">
            <StepList steps={steps} at={passkey ? at : null} locked={running} isReady={isReady} onLook={setAt} />
            <p className="veil-small">
              A testnet account made for this visit gives each new wallet its test XLM, and gets what they pay
              {passkey && !veilPays && ', and pays the fees'}. The helper’s key is an ordinary one (Ed25519), so it is
              limited, but not made to hold against quantum computers.
            </p>
          </div>
        }
      >
        {passkey ? came ?? waiting : start}
      </Job>
    </Front>
  )
}

const Lines = ({ lines }: { lines: Line[] }) => (
  <dl className="veil-rows">
    {lines.map(({ label, value, href }) => (
      <div key={label}>
        <dt>{label}</dt>
        <dd>{href ? <a href={href} target="_blank" rel="noopener noreferrer" className="veil-inline veil-mono">{value}</a> : value}</dd>
      </div>
    ))}
  </dl>
)
