/**
 * What comes before the agent can do anything: a passkey, a test wallet, and
 * then its key, which is given in the panel beside this one. Until there is a
 * wallet this is the thing to do, so it is the block of colour.
 */
import { createTestPasskey, walletPasskey, type TestPasskey } from '@/lib/v2/passkey'

import { Act, WentWrong, type Problem } from './ui'

export type Testing = { passkey: TestPasskey['source']; veilPays: boolean }

export function Setup({
  hasWalletPasskey,
  starting,
  startError,
  testing,
  wallet,
  busy,
  problem,
  onBegin,
  onCreate,
  onAnotherPasskey,
}: {
  /** Null until this browser has been looked at. */
  hasWalletPasskey: boolean | null
  starting: boolean
  startError: string | null
  /** What the visit runs on, once it has started. */
  testing: Testing | null
  wallet: string | null
  busy: string | null
  /** What went wrong with the last button pressed. */
  problem: Problem | null
  onBegin: (pick: () => Promise<TestPasskey> | TestPasskey | null) => void
  onCreate: () => void
  /** Makes a test passkey to go on with, in place of the one that cannot. */
  onAnotherPasskey: () => void
}) {
  return (
    <section aria-label="Set up" data-area="stage" data-tour={wallet ? undefined : 'agent-setup'} className={`veil-panel veil-agent-stage ${wallet ? 'bg-card' : 'on-lilac'}`}>
      {!testing && (
        <>
          <h2 className="veil-agent-title">An agent that pays only the shops you approve</h2>
          <p className="veil-text">
            Give an agent, such as Veil&apos;s assistant, a key of its own. It can send XLM up to a daily limit, and
            only to the shops on your list. Only your passkey changes the list or takes the key away. The wallet
            itself enforces all of it, on every payment.
          </p>
          <p className="veil-text">
            Try it on testnet, with a wallet made for this visit. Your Veil wallet and its money are not touched, and
            closing the page forgets the test one.
          </p>
          <div className="veil-agent-stage__go" data-tour="agent-begin">
            {hasWalletPasskey === null ? (
              <span className="skeleton h-[52px] w-[204px] !rounded-pill" aria-hidden="true" />
            ) : (
              <div className="flex flex-wrap gap-3">
                {hasWalletPasskey && (
                  <button type="button" className="veil-btn" disabled={starting} onClick={() => onBegin(walletPasskey)}>
                    Use my Veil passkey
                  </button>
                )}
                <button
                  type="button"
                  className={`veil-btn ${hasWalletPasskey ? 'veil-btn--line' : ''}`}
                  disabled={starting}
                  onClick={() => onBegin(createTestPasskey)}
                >
                  Make a test passkey
                </button>
              </div>
            )}
            {starting ? (
              <p className="veil-small" role="status">
                Getting test funds and opening three test shops…
              </p>
            ) : (
              hasWalletPasskey !== null && (
                <p className="veil-small">
                  {hasWalletPasskey
                    ? 'Your Veil passkey is only asked to sign test transactions. A test passkey is named “Veil v2 testnet test” and is safe to delete afterwards.'
                    : 'There is no Veil wallet in this browser, so this makes a passkey of its own, named “Veil v2 testnet test”. It is safe to delete afterwards.'}
                </p>
              )
            )}
            {startError && (
              <p role="alert" className="veil-error">
                {startError}
              </p>
            )}
          </div>
        </>
      )}

      {testing && !wallet && (
        <>
          <h2 className="veil-agent-title">Now create the test wallet</h2>
          <p className="veil-text">
            Testing with {testing.passkey === 'wallet' ? 'your Veil passkey' : 'a test passkey'}. Everything this
            wallet does is signed twice: by that passkey, and by a post-quantum key (ML-DSA-65).
          </p>
          <p className="veil-text">
            {testing.veilPays
              ? 'Veil pays the network fees, so the wallet never spends XLM on them.'
              : 'This server does not pay fees, so a test account pays them.'}
          </p>
          <div className="veil-agent-stage__go" data-tour="agent-begin">
            <Act id="wallet" busy={busy} variant="primary" onClick={onCreate}>
              Create the test wallet
            </Act>
            {problem?.noPrf ? (
              <>
                <p role="alert" className="veil-error">
                  {problem.text} Use one kept in Google Password Manager, in Chrome, or in Apple’s Passwords app.
                </p>
                <Act id="another-passkey" busy={busy} onClick={onAnotherPasskey}>
                  Make another passkey
                </Act>
              </>
            ) : (
              <>
                <WentWrong problem={problem} at={['wallet', 'another-passkey']} />
                <p className="veil-small">1 passkey prompt</p>
              </>
            )}
          </div>
        </>
      )}

      {wallet && (
        <>
          <h2 className="veil-agent-title">Now give the agent its key</h2>
          <p className="veil-text">
            Set a daily limit and pick the shops it may pay, under “What you allow”. The key can send XLM to those
            shops and do nothing else: not another token, not another contract, not its own list.
          </p>
        </>
      )}
    </section>
  )
}
