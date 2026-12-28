'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

import { TestFeesNote } from '@/components/ui/TestFeesNote'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { createTestPasskey, walletPasskey, type TestPasskey } from '@/lib/v2/passkey'
import {
  ALLOWANCE_XLM,
  checkPasskey,
  createMainAccount,
  createPrivateAccount,
  grantAllowance,
  payFromMain,
  payFromPrivate,
  revokeAllowance,
  shareNothing,
  startSession,
  useAllowance,
  type PayResult,
  type Session,
} from '@/lib/v2/test'
import type { Receipt } from '@/lib/v2/submit'

type StepId = 'check' | 'main' | 'payMain' | 'grant' | 'use' | 'revoke' | 'private' | 'payPrivate'
type Line = { label: string; value: string; good?: boolean; href?: string }
type StepState = { status: 'idle' | 'running' | 'done' | 'failed'; lines: Line[]; error?: string }

const STEPS: { id: StepId; title: string; body: string; needs?: StepId; prompt: string }[] = [
  { id: 'check', title: 'Check the passkey', body: 'Can this passkey derive extra keys, and two of them in one prompt? Nothing is sent to the network.', prompt: '1 passkey prompt' },
  { id: 'main', title: 'Create the main account', body: 'A wallet that needs two signatures on everything: the passkey and a post-quantum key (ML-DSA-65).', needs: 'check', prompt: '1 passkey prompt' },
  { id: 'payMain', title: 'Pay from the main account', body: 'One prompt signs with both keys.', needs: 'main', prompt: '1 passkey prompt' },
  { id: 'grant', title: 'Give a helper an allowance', body: `A helper key may send up to ${ALLOWANCE_XLM} XLM a day from the main account. Only the owner can grant this.`, needs: 'main', prompt: '1 passkey prompt' },
  { id: 'use', title: 'The helper pays', body: 'The helper sends 1 XLM with no prompt. Then it tries to go over the limit, and to give itself more power. Both must be refused.', needs: 'grant', prompt: 'No prompt' },
  { id: 'revoke', title: 'Take the allowance away', body: 'The owner removes it. The helper must not be able to pay afterwards.', needs: 'use', prompt: '1 passkey prompt' },
  { id: 'private', title: 'Create a private account', body: 'A second account with keys of its own. Nothing on the ledger ties it to the main account.', needs: 'check', prompt: '1 passkey prompt' },
  { id: 'payPrivate', title: 'Pay from the private account', body: 'It signs with its own keys and never pays its own fee.', needs: 'private', prompt: '1 passkey prompt' },
]

const idle: StepState = { status: 'idle', lines: [] }
const explorer = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`
const account = (address: string) => `https://stellar.expert/explorer/testnet/contract/${address}`
const short = (s: string) => `${s.slice(0, 6)}...${s.slice(-6)}`
const yes = (ok: boolean, good: string, bad: string): Pick<Line, 'value' | 'good'> => ({ value: ok ? good : bad, good: ok })

/** Whether the payment took anything from the wallet besides the 1 XLM sent. */
function spentLine(r: PayResult): Line {
  const fee = Math.round((r.spentXlm - 1) * 1e7) / 1e7
  return { label: 'Fee taken from the wallet', ...yes(fee === 0, 'None', `${fee} XLM: report this`) }
}

function receiptLines(receipt: Receipt, what = 'Transaction'): Line[] {
  return [
    { label: what, value: short(receipt.hash), href: explorer(receipt.hash) },
    {
      label: 'Network fee',
      value: `${receipt.feeXlm.toFixed(4)} XLM, ${receipt.paidBy ? 'paid by Veil' : 'paid by the test account'}`,
    },
    { label: 'Size', value: `${(receipt.txBytes / 1024).toFixed(1)} KB, ${(receipt.instructions / 1e6).toFixed(1)} M instructions` },
  ]
}

export function V2Test() {
  const [passkey, setPasskey] = useState<TestPasskey | null>(null)
  const [veilPays, setVeilPays] = useState(false)
  const [hasWalletPasskey, setHasWalletPasskey] = useState(false)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [steps, setSteps] = useState<Record<StepId, StepState>>(
    () => Object.fromEntries(STEPS.map((s) => [s.id, idle])) as Record<StepId, StepState>,
  )
  const session = useRef<Session | null>(null)
  const busy = starting || Object.values(steps).some((s) => s.status === 'running')

  useEffect(() => {
    setHasWalletPasskey(walletPasskey() !== null)
  }, [])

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

  async function run(id: StepId) {
    const s = session.current
    if (!s) return
    setSteps((all) => ({ ...all, [id]: { status: 'running', lines: [] } }))
    try {
      const lines = await perform(id, s)
      setSteps((all) => ({ ...all, [id]: { status: lines.some((l) => l.good === false) ? 'failed' : 'done', lines } }))
    } catch (error: unknown) {
      setSteps((all) => ({ ...all, [id]: { status: 'failed', lines: [], error: passkeyErrorMessage(error) } }))
    }
  }

  return (
    <div className="wallet-shell" style={{ padding: '1.5rem 1.25rem 4rem' }}>
      <div style={{ maxWidth: 560, width: '100%', margin: '0 auto' }}>
        <p className="vw-label" style={{ color: 'var(--accent)' }}>Testnet only</p>
        <h1 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.625rem', color: 'var(--fg)', margin: '0.375rem 0 0.75rem' }}>
          Quantum-ready wallet test
        </h1>
        <p style={muted}>
          This runs the new wallet end to end with a real passkey: the main account, an allowance with a spending
          limit, and a private account. It uses test funds and accounts made for this visit. It does not touch your
          Veil wallet, and closing the page forgets everything.
        </p>

        {!passkey ? (
          <div className="card" style={{ marginTop: '1.25rem' }}>
            <p style={{ fontWeight: 600, fontSize: '0.9375rem', color: 'var(--fg)' }}>Choose a passkey to test with</p>
            <p style={{ ...muted, marginTop: '0.375rem' }}>
              {hasWalletPasskey
                ? 'Your Veil passkey is the truest test: it shows whether your real passkey can run the new wallet. It is only asked to sign test transactions.'
                : 'There is no Veil wallet in this browser, so the test makes a passkey of its own. It is named "Veil v2 testnet test" and is safe to delete afterwards.'}
            </p>
            <div style={{ display: 'flex', gap: '0.625rem', flexWrap: 'wrap', marginTop: '0.875rem' }}>
              {hasWalletPasskey && (
                <button type="button" className="btn-gold" style={{ width: 'auto' }} disabled={busy} onClick={() => begin(walletPasskey)} data-testid="use-wallet-passkey">
                  Use my Veil passkey
                </button>
              )}
              <button type="button" className={hasWalletPasskey ? 'btn-ghost' : 'btn-gold'} style={{ width: 'auto' }} disabled={busy} onClick={() => begin(createTestPasskey)} data-testid="create-test-passkey">
                Make a test passkey
              </button>
            </div>
            {starting && <p style={{ ...muted, marginTop: '0.75rem' }}>Getting test funds...</p>}
            {startError && <p role="alert" style={bad}>{startError}</p>}
          </div>
        ) : (
          <p style={{ ...muted, marginTop: '1rem' }} data-testid="session-ready">
            Testing with {passkey.source === 'wallet' ? 'your Veil passkey' : 'a test passkey made for this page'}.{' '}
            {veilPays
              ? 'Veil pays the network fees, so the new wallets never spend XLM on them.'
              : 'This server does not pay fees, so a test account pays them.'}
          </p>
        )}

        {passkey && <TestFeesNote className="veil-small mt-3" />}

        <ol style={{ listStyle: 'none', padding: 0, margin: '1.25rem 0 0', display: 'grid', gap: '0.75rem' }}>
          {STEPS.map((step, i) => {
            const state = steps[step.id]
            const ready = !!passkey && (!step.needs || steps[step.needs].status === 'done')
            return (
              <li key={step.id} className="card" data-testid={`step-${step.id}`} data-status={state.status}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', alignItems: 'flex-start' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <p style={{ fontWeight: 600, fontSize: '0.9375rem', color: 'var(--fg)' }}>
                      {i + 1}. {step.title}
                    </p>
                    <p style={{ ...muted, marginTop: '0.25rem' }}>{step.body}</p>
                    <p style={{ ...muted, fontSize: '0.75rem', marginTop: '0.25rem' }}>{step.prompt}</p>
                  </div>
                  <button
                    type="button"
                    className={state.status === 'done' ? 'btn-ghost' : 'btn-gold'}
                    style={{ flexShrink: 0, width: 'auto', minWidth: 96, padding: '0.5rem 1.125rem', fontSize: '0.875rem' }}
                    disabled={!ready || busy}
                    onClick={() => run(step.id)}
                    data-testid={`run-${step.id}`}
                  >
                    {state.status === 'running' ? 'Working...' : state.status === 'done' ? 'Again' : state.status === 'failed' ? 'Retry' : 'Run'}
                  </button>
                </div>
                {state.lines.length > 0 && (
                  <dl style={{ margin: '0.75rem 0 0', display: 'grid', gap: '0.25rem' }}>
                    {state.lines.map((line) => (
                      <Row key={line.label} line={line} />
                    ))}
                  </dl>
                )}
                {state.error && <p role="alert" style={bad}>{state.error}</p>}
              </li>
            )
          })}
        </ol>

        <p style={{ ...muted, marginTop: '1.25rem', fontSize: '0.75rem' }}>
          Each new wallet gets its test XLM from a throwaway testnet account, which also receives its payments.
          {veilPays ? " Veil's fee payer pays the fees." : ' That account pays the fees too.'} The helper key in steps
          4 to 6 is an ordinary Ed25519 key, so that part is limited but not quantum-safe.
        </p>
      </div>
    </div>
  )
}

function Row({ line }: { line: Line }) {
  const value: ReactNode = line.href ? (
    <a href={line.href} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>{line.value}</a>
  ) : (
    line.value
  )
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', fontSize: '0.8125rem' }}>
      <dt style={{ color: 'var(--muted)' }}>{line.label}</dt>
      <dd style={{ margin: 0, textAlign: 'right', fontFamily: 'var(--font-inconsolata), ui-monospace, monospace', color: line.good === false ? '#FF8A80' : line.good ? 'var(--up)' : 'var(--fg)' }}>
        {value}
      </dd>
    </div>
  )
}

async function perform(id: StepId, s: Session): Promise<Line[]> {
  switch (id) {
    case 'check': {
      const r = await checkPasskey(s)
      return [
        { label: 'Can derive keys', ...yes(r.prf, 'Yes', 'No: this passkey cannot run the new wallet') },
        { label: 'Two keys in one prompt', value: r.twoOutputs ? 'Yes' : 'No: finding accounts again takes more prompts', good: r.twoOutputs || undefined },
        { label: 'Prompt took', value: `${(r.promptMs / 1000).toFixed(1)} s` },
      ]
    }
    case 'main': {
      const r = await createMainAccount(s)
      return [
        { label: 'Account', value: short(r.address), href: account(r.address) },
        { label: 'Making the post-quantum key took', value: `${r.keygenMs} ms` },
        ...receiptLines(r.deploy, 'Created in'),
      ]
    }
    case 'payMain': {
      const r = await payFromMain(s)
      return [
        ...receiptLines(r.receipt, 'Paid 1 XLM in'),
        { label: 'Post-quantum signing took', value: `${r.signMs} ms` },
        { label: 'Balance now', value: `${r.balanceXlm} XLM` },
        spentLine(r),
      ]
    }
    case 'grant':
      return receiptLines(await grantAllowance(s), 'Granted in')
    case 'use': {
      const r = await useAllowance(s)
      return [
        ...receiptLines(r.receipt, 'Helper paid 1 XLM in'),
        { label: 'Second payment, over the limit', ...yes(r.overLimitRefused, 'Refused', 'WENT THROUGH: report this') },
        { label: 'Helper giving itself more power', ...yes(r.selfGrantRefused, 'Refused', 'WENT THROUGH: report this') },
      ]
    }
    case 'revoke': {
      const r = await revokeAllowance(s)
      return [
        ...receiptLines(r.receipt, 'Removed in'),
        { label: 'Helper paying afterwards', ...yes(r.helperRefusedAfter, 'Refused', 'WENT THROUGH: report this') },
      ]
    }
    case 'private': {
      const r = await createPrivateAccount(s, 0)
      return [
        { label: 'Account', value: short(r.address), href: account(r.address) },
        { label: 'Making its keys took', value: `${r.keygenMs} ms` },
        ...receiptLines(r.deploy, 'Created in'),
        ...(s.main ? [{ label: 'Shares keys with the main account', ...yes(shareNothing(s, 0), 'Nothing', 'YES: report this') }] : []),
      ]
    }
    case 'payPrivate': {
      const r = await payFromPrivate(s, 0)
      return [
        ...receiptLines(r.receipt, 'Paid 1 XLM in'),
        { label: 'Signing took', value: `${r.signMs} ms` },
        { label: 'Balance now', value: `${r.balanceXlm} XLM` },
        spentLine(r),
      ]
    }
  }
}

const muted = { fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.6 } as const
const bad = { fontSize: '0.8125rem', color: '#FF8A80', lineHeight: 1.5, marginTop: '0.625rem' } as const
