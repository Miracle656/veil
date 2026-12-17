/**
 * What comes before the agent can do anything: a passkey, a test wallet, and
 * then its key, which is given in the panel beside this one.
 */
import { Check } from 'lucide-react'

import { MarkBackdrop } from '@/components/defi/MarkBackdrop'
import { Pill } from '@/components/ui/primitives'
import { createTestPasskey, walletPasskey, type TestPasskey } from '@/lib/v2/passkey'

import { Act, body, errorText, hint } from './ui'

const STEPS = ['A test wallet', 'The agent’s key', 'Let it shop'] as const

function Steps({ at }: { at: number }) {
  return (
    <ol className="veil-steps" aria-label="Steps">
      {STEPS.map((name, i) => (
        <li key={name} data-state={i < at ? 'done' : i === at ? 'now' : 'next'} aria-current={i === at ? 'step' : undefined}>
          <span>{i < at ? <Check size={12} strokeWidth={3} aria-label="Done" /> : i + 1}</span>
          {name}
        </li>
      ))}
    </ol>
  )
}

export type Testing = { passkey: TestPasskey['source']; veilPays: boolean }

export function Setup({
  hasWalletPasskey,
  starting,
  startError,
  testing,
  wallet,
  busy,
  onBegin,
  onCreate,
}: {
  /** Null until this browser has been looked at. */
  hasWalletPasskey: boolean | null
  starting: boolean
  startError: string | null
  /** What the visit runs on, once it has started. */
  testing: Testing | null
  wallet: string | null
  busy: string | null
  onBegin: (pick: () => Promise<TestPasskey> | TestPasskey | null) => void
  onCreate: () => void
}) {
  return (
    <section aria-label="Set up" data-area="stage" className="veil-agent-stage">
      <div className="veil-feature-hero__ground" aria-hidden="true" />
      <MarkBackdrop />

      <div className="relative z-[1] flex flex-col items-start gap-4 max-w-[560px]">
        <Steps at={wallet ? 1 : 0} />

        {!testing && (
          <>
            <h2 className="veil-agent-title">An agent that pays only the shops you approve</h2>
            <p className={body}>
              Give an agent, such as Veil&apos;s assistant, a key of its own. It can send XLM up to a daily limit, and
              only to the shops on your list. Only your passkey changes the list or takes the key away. The wallet
              itself enforces all of it, on every payment.
            </p>
            <p className={body}>
              Try it on testnet, with a wallet made for this visit. Your Veil wallet and its money are not touched, and
              closing the page forgets the test one.
            </p>
            {hasWalletPasskey === null ? (
              <span className="skeleton mt-1 h-[41px] w-[184px] !rounded-pill" aria-hidden="true" />
            ) : (
              <div className="flex flex-wrap gap-2 mt-1">
                {hasWalletPasskey && (
                  <Pill variant="primary" disabled={starting} onClick={() => onBegin(walletPasskey)}>
                    Use my Veil passkey
                  </Pill>
                )}
                <Pill
                  variant={hasWalletPasskey ? 'ghost' : 'primary'}
                  disabled={starting}
                  onClick={() => onBegin(createTestPasskey)}
                >
                  Make a test passkey
                </Pill>
              </div>
            )}
            {starting ? (
              <p className={hint} role="status">Getting test funds and opening three test shops…</p>
            ) : (
              hasWalletPasskey !== null && (
                <p className={hint}>
                  {hasWalletPasskey
                    ? 'Your Veil passkey is only asked to sign test transactions. A test passkey is named “Veil v2 testnet test” and is safe to delete afterwards.'
                    : 'There is no Veil wallet in this browser, so this makes a passkey of its own, named “Veil v2 testnet test”. It is safe to delete afterwards.'}
                </p>
              )
            )}
            {startError && (
              <p role="alert" className={errorText}>
                {startError}
              </p>
            )}
          </>
        )}

        {testing && !wallet && (
          <>
            <h2 className="veil-agent-title">Now create the test wallet</h2>
            <p className={body}>
              Testing with {testing.passkey === 'wallet' ? 'your Veil passkey' : 'a test passkey'}. Everything this
              wallet does is signed twice: by that passkey, and by a post-quantum key (ML-DSA-65).
            </p>
            <p className={body}>
              {testing.veilPays
                ? 'Veil pays the network fees, so the wallet never spends XLM on them.'
                : 'This server does not pay fees, so a test account pays them.'}
            </p>
            <div className="flex items-center gap-3 mt-1">
              <Act id="wallet" busy={busy} variant="primary" onClick={onCreate}>
                Create the test wallet
              </Act>
              <span className={hint}>1 passkey prompt</span>
            </div>
          </>
        )}

        {wallet && (
          <>
            <h2 className="veil-agent-title">Now give the agent its key</h2>
            <p className={body}>
              Set a daily limit and pick the shops it may pay, under “What you allow”. The key can send XLM to those
              shops and do nothing else: not another token, not another contract, not its own list.
            </p>
          </>
        )}
      </div>
    </section>
  )
}
