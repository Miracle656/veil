'use client'

/**
 * The agent's side of Agent limits: the shops it can try to pay, the list it
 * can try to change, and Veil's assistant, which decides for itself. Every try
 * is sent for real; the wallet answers.
 */
import { useState, type ReactNode } from 'react'

import { panel } from '@/components/defi/screen'
import { Pending, Pill } from '@/components/ui/primitives'
import { AGENT_PAYMENT_XLM, ASSISTANT_QUESTION_CHARS, type AssistantStep, type Shop } from '@/lib/v2/agentLimits'

import { OWN_LIST, Outcome, type Entry } from './ActivityLog'
import { Act, ShopIcon, errorText, field, heading, hint } from './ui'

/** How the agent pays a shop: buying from its paid API over x402, or a plain transfer. */
export type How = 'x402' | 'direct'
export type Answer = { question: string; reply?: string; error?: string }

const EXAMPLES = ['Get me lunch and something to read', 'Buy some fresh fruit']

export function AgentPanel({
  shops,
  list,
  received,
  unread,
  keyRemoved,
  log,
  busy,
  step,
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
  onTry: (shop: Shop, how: How) => void
  onSelfAdd: (shop: Shop) => void
  children: ReactNode
}) {
  const [how, setHow] = useState<How>('x402')
  const lastAbout = (about: string) => log.find((entry) => entry.about === about)
  // It tries to add a shop it may not pay; when it may pay them all, any shop.
  const target = shops.find(({ address }) => !list?.includes(address)) ?? shops[0]
  const selfAdd = lastAbout(OWN_LIST)
  const doIt = how === 'x402' ? `Buy for ${AGENT_PAYMENT_XLM} XLM` : `Pay ${AGENT_PAYMENT_XLM} XLM`

  return (
    <section aria-label="What the agent does" data-area="stage" className={`${panel} p-5 min-w-0`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h2 className={heading}>What the agent does</h2>
        <div className="inline-flex p-[3px] rounded-pill border border-lilac/30" role="group" aria-label="How the agent pays">
          {(['x402', 'direct'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={how === option}
              disabled={busy !== null}
              onClick={() => setHow(option)}
              className={`px-3 py-[6px] rounded-pill text-[12px] transition-colors ${
                how === option ? 'bg-lilac text-near-black font-semibold' : 'text-white/60 hover:text-white/80'
              }`}
            >
              {option === 'x402' ? 'Buys over x402' : 'Pays directly'}
            </button>
          ))}
        </div>
      </div>
      <p className={`${hint} mt-2`}>
        {how === 'x402'
          ? `Each shop has a paid API that asks ${AGENT_PAYMENT_XLM} XLM over x402, settled by Veil’s own facilitator. `
          : ''}
        The agent signs with its own key, so you see no prompt. Whether it goes through is up to the wallet.
      </p>

      <div className="veil-shops">
        <ul>
          {shops.map((shop) => {
            const last = lastAbout(shop.address)
            const id = `${how === 'x402' ? 'buy' : 'pay'}:${shop.address}`
            const working = busy === id || (step?.kind === 'buying' && step.shop === shop.name)
            const got = received[shop.address]
            return (
              <li key={shop.address} className="veil-shop" data-tone={working ? undefined : last?.tone} data-working={working}>
                <span className="veil-shop__icon">
                  <ShopIcon name={shop.name} size={20} />
                </span>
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
                  label={how === 'x402' ? `${doIt} from ${shop.name}` : `${doIt} to ${shop.name}`}
                  onClick={() => onTry(shop, how)}
                  className="veil-shop__try"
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
        </ul>
      </div>

      {target && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-[14px] border border-border-dim px-4 py-3">
          <div className="min-w-0 flex-1 basis-[240px] text-[13px] leading-relaxed text-white/60">
            <p>Let it try to put {target.name} on its own list.</p>
            {selfAdd && <Outcome entry={selfAdd} />}
          </div>
          <Act id="self-add" busy={busy} label={`Try it: put ${target.name} on its own list`} onClick={() => onSelfAdd(target)}>
            Try it
          </Act>
        </div>
      )}

      <div className="mt-5 pt-5 border-t border-border-dim">{children}</div>
    </section>
  )
}

/** Say what you want, and Veil's assistant spends from the agent's key to get it. */
export function Assistant({
  ready,
  busy,
  step,
  answer,
  onAsk,
}: {
  /** Whether this server runs the assistant: null until it answers. */
  ready: boolean | null
  busy: string | null
  step: AssistantStep | null
  answer: Answer | null
  /** Says whether the assistant finished. */
  onAsk: (question: string) => Promise<boolean>
}) {
  const [question, setQuestion] = useState('')
  const asked = question.trim()

  return (
    <div data-testid="assistant">
      <h3 className={heading}>Or ask Veil&apos;s assistant</h3>
      <p className={`${hint} mt-1`}>
        Say what you want. The assistant, which runs on Claude, picks the shops and pays with the agent&apos;s key. The
        key stays in this page, and the wallet still decides what goes through.
      </p>

      {ready === false ? (
        <p className="mt-3 text-[13px] text-white/60">The assistant is not set up on this server.</p>
      ) : (
        <>
          <form
            className="flex gap-2 items-center mt-3"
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
              className={field}
              data-testid="assistant-question"
            />
            <Pill type="submit" variant="primary" disabled={busy !== null || !asked || ready !== true}>
              {busy === 'ask' ? 'Working…' : 'Ask'}
            </Pill>
          </form>
          {!answer && (
            <div className="flex flex-wrap gap-2 mt-2.5">
              {EXAMPLES.map((example) => (
                <button key={example} type="button" onClick={() => setQuestion(example)} className="veil-agent-example">
                  {example}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {answer && (
        <div className="mt-4 flex flex-col gap-2 text-[14px] leading-relaxed" data-testid="assistant-answer">
          <p className="self-end max-w-[85%] rounded-[14px] rounded-br-[4px] bg-surface-md px-3.5 py-2 text-off-white">
            <span className="sr-only">You: </span>
            {answer.question}
          </p>
          {answer.reply && (
            <p className="self-start max-w-[85%] rounded-[14px] rounded-bl-[4px] bg-lilac/10 border border-lilac/20 px-3.5 py-2 text-off-white">
              <span className="sr-only">Assistant: </span>
              {answer.reply}
            </p>
          )}
          {answer.error && (
            <p role="alert" className={errorText}>
              {answer.error}
            </p>
          )}
        </div>
      )}
      {step && (
        <p className={`${hint} mt-3`} role="status">
          {step.kind === 'thinking' ? 'The assistant is thinking…' : `Buying from ${step.shop}…`}
        </p>
      )}
    </div>
  )
}
