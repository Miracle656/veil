'use client'

/**
 * The agent's side of Agent limits: Veil's assistant, which decides for itself
 * and comes first where this server runs it, the shops the agent can try to
 * pay, and the list it can try to change. The wallet answers every try.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Pending } from '@/components/ui/primitives'
import { AGENT_PAYMENT_XLM, ASSISTANT_QUESTION_CHARS, type AssistantStep, type Shop } from '@/lib/v2/agentLimits'

import { OWN_LIST, Outcome, type Entry } from './ActivityLog'
import { SHOPPING_ID } from './AgentBar'
import { Act, ShopIcon } from './ui'

/** How the agent pays a shop: buying from its paid API over x402, or a plain transfer. */
export type How = 'x402' | 'direct'
export type Answer = { question: string; reply?: string; error?: string }

const EXAMPLES = ['Get me lunch and something to read', 'Buy some fresh fruit']
/** What to ask for once a shop that was refused is on the list. */
const NOW: Record<string, string> = {
  Cafe: 'Now get me lunch',
  Bookshop: 'Now get me something to read',
  Market: 'Now buy some fresh fruit',
}

/**
 * Sentences to ask the assistant with. First the one that fits what just
 * happened: a shop the wallet refused, which has been put on the list since.
 */
export function examplesFor(log: readonly Entry[], shops: readonly Shop[], list: readonly string[] | null): string[] {
  const now = shops
    .filter(({ address, name }) => {
      const last = log.find(({ about }) => about === address)
      return last?.refused?.part === 'list' && list?.includes(address) && name in NOW
    })
    .map(({ name }) => NOW[name])
  return [...now, ...EXAMPLES]
}

export function AgentPanel({
  shops,
  list,
  received,
  unread,
  keyRemoved,
  log,
  busy,
  step,
  x402,
  assistantFirst,
  onTry,
  onSelfAdd,
  children,
}: {
  shops: Shop[]
  /** The addresses on the list. Null while it is read, and when it could not be. */
  list: string[] | null
  /** What each shop has received, by address. */
  received: Record<string, number>
  /** The last try to read the network failed. */
  unread: boolean
  keyRemoved: boolean
  log: Entry[]
  busy: string | null
  step: AssistantStep | null
  /** Whether Veil's facilitator runs on this server, which buying over x402 needs. */
  x402: boolean
  /** Whether the assistant can be asked here. Where it cannot, it comes last, saying so. */
  assistantFirst: boolean
  onTry: (shop: Shop, how: How) => void
  onSelfAdd: (shop: Shop) => void
  /** Veil's assistant. */
  children: ReactNode
}) {
  const [how, setHow] = useState<How>(x402 ? 'x402' : 'direct')
  const notHere = how === 'x402' && !x402
  const lastAbout = (about: string) => log.find((entry) => entry.about === about)
  // It tries to add a shop it may not pay; when it may pay them all, any shop.
  const target = shops.find(({ address }) => !list?.includes(address)) ?? shops[0]
  const selfAdd = lastAbout(OWN_LIST)
  const doIt = how === 'x402' ? `Buy for ${AGENT_PAYMENT_XLM} XLM` : `Pay ${AGENT_PAYMENT_XLM} XLM`

  return (
    <section id={SHOPPING_ID} aria-label="What the agent does" data-area="stage" className="veil-panel on-lilac">
      {assistantFirst && children}
      <div className="veil-agent-does">
        {assistantFirst ? <h3 className="veil-h3">Or try each shop yourself</h3> : <h2 className="veil-h2">What the agent does</h2>}
        <div className="veil-seg" role="group" aria-label="How the agent pays">
          {(['x402', 'direct'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={how === option}
              disabled={busy !== null}
              onClick={() => setHow(option)}
            >
              {option === 'x402' ? 'Buys over x402' : 'Pays directly'}
            </button>
          ))}
        </div>
      </div>
      <p className="veil-small">
        {notHere ? (
          'Buying over x402 is not set up on this server: it needs Veil’s own facilitator. Choose “Pays directly” to see the wallet decide.'
        ) : (
          <>
            {how === 'x402'
              ? `Each shop has a paid API that asks ${AGENT_PAYMENT_XLM} XLM over x402, settled by Veil’s own facilitator. `
              : ''}
            The agent signs with its own key, so you see no prompt. Whether it goes through is up to the wallet.
          </>
        )}
      </p>

      <ul className="veil-shops">
        {shops.map((shop) => {
          const last = lastAbout(shop.address)
          const id = `${how === 'x402' ? 'buy' : 'pay'}:${shop.address}`
          const working = busy === id || (step?.kind === 'buying' && step.shop === shop.name)
          const got = received[shop.address]
          return (
            <li key={shop.address} className="veil-shop" data-tone={working ? undefined : last?.tone} data-working={working}>
              {working ? <span className="spinner" aria-hidden="true" /> : <ShopIcon name={shop.name} />}
              <span className="veil-shop__name">
                {shop.name}
                <small>
                  {keyRemoved ? (
                    'Key taken away'
                  ) : list === null ? (
                    unread ? (
                      'List not read'
                    ) : (
                      <Pending label="Reading the list" />
                    )
                  ) : list.includes(shop.address) ? (
                    'On your list'
                  ) : (
                    'Not on your list'
                  )}
                  {got ? ` · got ${got} XLM` : ''}
                </small>
              </span>
              <Act
                id={id}
                busy={busy}
                disabled={notHere}
                label={how === 'x402' ? `${doIt} from ${shop.name}` : `${doIt} to ${shop.name}`}
                onClick={() => onTry(shop, how)}
              >
                {doIt}
              </Act>
              {last && !working && (
                <span key={last.id} className="veil-shop__last">
                  <Outcome entry={last} />
                </span>
              )}
            </li>
          )
        })}
        {target && (
          <li className="veil-shop is-self">
            <span className="veil-shop__name">
              Its own list
              <small>Let it try to put {target.name} on it.</small>
            </span>
            <Act id="self-add" busy={busy} label={`Try it: put ${target.name} on its own list`} onClick={() => onSelfAdd(target)}>
              Try it
            </Act>
            {selfAdd && (
              <span key={selfAdd.id} className="veil-shop__last">
                <Outcome entry={selfAdd} />
              </span>
            )}
          </li>
        )}
      </ul>

      {!assistantFirst && children}
    </section>
  )
}

/** Say what you want, and Veil's assistant spends from the agent's key to get it. */
export function Assistant({
  ready,
  x402,
  busy,
  step,
  answer,
  examples = EXAMPLES,
  refusals = [],
  onAsk,
}: {
  /** Whether this server runs the assistant: null until it answers. */
  ready: boolean | null
  /** Whether it can buy here: it pays over x402. */
  x402: boolean
  busy: string | null
  step: AssistantStep | null
  answer: Answer | null
  /** Sentences to ask with, the best first. */
  examples?: readonly string[]
  /** What the wallet refused while it worked on the last question. */
  refusals?: readonly Entry[]
  /** Says whether the assistant finished. */
  onAsk: (question: string) => Promise<boolean>
}) {
  const [question, setQuestion] = useState('')
  const asked = question.trim()
  const usable = ready !== false && x402

  // An answer is read as soon as it comes, so it is brought into the window whole.
  const said = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (answer?.reply || answer?.error) said.current?.scrollIntoView?.({ block: 'nearest' })
  }, [answer])

  return (
    <div data-testid="assistant" className={`veil-assistant ${usable ? 'is-first' : ''}`}>
      {usable ? <h2 className="veil-h2">Ask Veil&apos;s assistant to shop</h2> : <h3 className="veil-h3">Veil&apos;s assistant</h3>}
      <p className="veil-small">
        Say what you want. The assistant, which runs on Claude, picks the shops and pays with the agent&apos;s key. The
        key stays in this page, and the wallet still decides what goes through.
      </p>

      {ready === false ? (
        <p>The assistant is not set up on this server.</p>
      ) : !x402 ? (
        <p>The assistant buys over x402, which is not set up on this server.</p>
      ) : (
        <>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              if (asked && (await onAsk(asked))) setQuestion('')
            }}
          >
            <input
              aria-label="What should the assistant buy?"
              autoComplete="off"
              maxLength={ASSISTANT_QUESTION_CHARS}
              placeholder="What should it buy?"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              className="input-field"
              data-testid="assistant-question"
            />
            <button type="submit" className="veil-btn" disabled={busy !== null || !asked || ready !== true}>
              {busy === 'ask' ? 'Working…' : 'Ask'}
            </button>
          </form>
          <div className="flex flex-wrap gap-2">
            {examples.map((example) => (
              <button key={example} type="button" onClick={() => setQuestion(example)} className="veil-chip">
                {example}
              </button>
            ))}
          </div>
        </>
      )}

      {answer && (
        <div ref={said} className="veil-assistant__said" data-testid="assistant-answer">
          <p>
            <span>You: </span>
            {answer.question}
          </p>
          {answer.reply && (
            <p>
              <span>Assistant: </span>
              {answer.reply}
            </p>
          )}
          {refusals.map((entry) => (
            <Outcome key={entry.id} entry={entry} />
          ))}
          {answer.error && (
            <p role="alert" className="veil-error">
              {answer.error}
            </p>
          )}
        </div>
      )}
      {step && (
        <p className="veil-small" role="status">
          {step.kind === 'thinking' ? 'The assistant is thinking…' : `Buying from ${step.shop}…`}
        </p>
      )}
    </div>
  )
}
