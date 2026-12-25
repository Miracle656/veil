'use client'

import { PendingRows } from '@/components/ui/primitives'
import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { Keypair } from '@stellar/stellar-sdk'
import { ChevronLeft, KeyRound, Plus, Trash2 } from 'lucide-react'
import { useInvisibleWallet, createKeypairSigner, type SignerInfo } from '@veil/sdk'
import { walletConfig } from '@/lib/network'
import { ensureWalletDeployed, getDeploymentState } from '@/lib/walletDeployment'
import { ANOTHER_IN_THE_APP, SetUpElsewhere } from '@/components/SetUpElsewhere'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { useWalletSetup } from '@/hooks/useWalletSetup'
import { SignerName, signerKind } from '@/components/SignerName'
import { hasNoPasskeyHere } from '@/lib/feePayer'
import { passkeyOpensAnother } from '@/lib/phraseSigner'
import { readWordsOf } from '@/lib/recovery'
import { isNotFromHere } from '@/lib/walletSetup'
import { walletSession } from '@/lib/walletStorage'

/** The one signer being asked about. Nothing is sent from the list itself: a tap there only opens the question. */
type Asking = { signer: SignerInfo; to: 'remove' | 'replace' }

/**
 * What the person should know before a signer goes. The wallet that is live on
 * mainnet gives a new key the number of keys as its place, so once one that was
 * not the last is gone it can have no free place, and the SDK then adds none.
 */
function beforeRemoving(signer: SignerInfo, all: SignerInfo[], words: string | null): string[] {
  const kind = signerKind(signer.publicKey, words)
  const left = all.filter((s) => s !== signer)
  return [
    kind === 'words'
      ? 'These are your 12 words. After this they open nothing, and the paper you wrote them on is of no use for this wallet.'
      : kind === 'this-device'
        ? 'This is the passkey of this browser. After this, this browser cannot move what is in your wallet’s own address. Go on only if another passkey or your 12 words open this wallet.'
        : 'Whoever has this passkey cannot open the wallet with it after this. If you ever made 12 words, here or in another browser, this can be them, and they would stop working.',
    ...(left.some((s) => s.index >= left.length)
      ? [`This wallet may never take another passkey, or 12 words, after this. If you want 12 words, make them first, in Settings, Paper backup.${kind === 'this-device' ? '' : ' If you want a new passkey in its place, choose Replace.'}`]
      : []),
  ]
}

export default function PasskeysPage() {
  const router = useRouter()
  useInactivityLock()

  const [signers, setSigners] = useState<SignerInfo[]>([])
  const [address, setAddress] = useState<string | null>(null)
  const setup = useWalletSetup(address)
  /** The contract takes no change from this website: nothing here offers one. */
  const elsewhere = isNotFromHere(setup) ? setup : null
  /** The public key of this wallet's 12 words, when they were made in this browser. */
  const [words, setWords] = useState<string | null>(null)
  /** Open with its 12 words, and what a passkey would then not show. */
  const [byWords, setByWords] = useState(false)
  const [another, setAnother] = useState<string | null>(null)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null)

  const wallet = useInvisibleWallet(walletConfig)

  function getSignerKeypair(): Keypair {
    const secret = walletSession.getItem('veil_signer_secret')
    if (!secret) throw new Error('No signer key in session')
    return Keypair.fromSecret(secret)
  }

  /** 'loading' | 'ready' | an error message. */
  const [loadState, setLoadState] = useState<string>('loading')

  const fetchSigners = useCallback(async () => {
    setLoadState('loading')
    try {
      // Not on chain yet means no signer list to read — the passkey that created
      // the wallet is its signer, and the contract is deployed on first use.
      if ((await getDeploymentState(walletSession.getItem('invisible_wallet_address'))) === 'undeployed') {
        setSigners([])
        setLoadState('undeployed')
        return
      }
      const list = await wallet.getSigners()
      setSigners(list)
      setLoadState('ready')
    } catch (e) {
      console.error('Failed to fetch signers', e)
      // A wallet that has never spent has no contract to read, and the node
      // says so in whatever words it likes. Recognising that here as well as in
      // `getDeploymentState` is deliberate belt-and-braces: the alternative is
      // a Soroban HostError rendered verbatim on a settings screen, which is
      // what a tester actually saw.
      const message = e instanceof Error ? e.message : String(e)
      if (/missingvalue|non-existing value|not found|404/i.test(message)) {
        setSigners([])
        setLoadState('undeployed')
        return
      }
      setLoadState(
        e instanceof Error && e.message.length < 120
          ? e.message
          : 'Could not read the passkeys on this wallet.',
      )
    }
  }, [wallet.getSigners])

  useEffect(() => {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) { router.replace('/lock'); return }
    setAddress(addr)
    fetchSigners()
    setByWords(hasNoPasskeyHere())
    setAnother(passkeyOpensAnother())
    readWordsOf(addr).then((kept) => setWords(kept?.publicKey ?? null), () => { /* none is named then */ })
  }, [router, fetchSigners])

  /** `replaces`: the signer whose place the new passkey takes, in one transaction. */
  async function handleAddPasskey(replaces?: SignerInfo) {
    setAsking(null)
    setLoading(true)
    setStatus(null)
    try {
      const signer = createKeypairSigner(getSignerKeypair())
      // add_signer is answered by the contract, so it has to exist first.
      await ensureWalletDeployed(wallet.deploy, walletSession.getItem('invisible_wallet_address'))
      // Never register() here: it rewrites this browser's wallet address and
      // credential, rebinding it to a new, empty wallet and fee payer.
      // registerAdditionalSigner() adds a second key and leaves those alone.
      const res = await wallet.registerAdditionalSigner(signer, replaces && { replaces: replaces.publicKey })
      setStatus(
        res.status === 'active'
          ? { text: replaces ? `The new passkey is in place of #${res.signerIndex}. The old one no longer opens this wallet. Your wallet address is unchanged.` : `New passkey added at index ${res.signerIndex}. Your wallet address is unchanged.`, ok: true }
          : { text: 'Submitted. The wallet has not listed the new passkey yet — refresh in a moment.', ok: true },
      )
      await fetchSigners()
    } catch (err: unknown) {
      setStatus({ text: err instanceof Error ? err.message : String(err), ok: false })
    } finally {
      setLoading(false)
    }
  }

  async function handleRemovePasskey(index: number) {
    if (signers.length <= 1) return
    setAsking(null)
    setLoading(true)
    setStatus(null)
    try {
      const signer = createKeypairSigner(getSignerKeypair())
      await ensureWalletDeployed(wallet.deploy, walletSession.getItem('invisible_wallet_address'))
      await wallet.removeSigner(signer, index)
      setStatus({ text: `Passkey #${index} removed`, ok: true })
      await fetchSigners()
    } catch (err: unknown) {
      setStatus({ text: err instanceof Error ? err.message : String(err), ok: false })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="wallet-shell" style={{ padding: '1.5rem 1.25rem 4rem' }}>
      <div style={{ maxWidth: 480, width: '100%', margin: '0 auto' }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.75rem' }}>
          <button
            type="button"
            onClick={() => router.push('/settings')}
            aria-label="Back to settings"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--fg)', display: 'flex', padding: 0 }}
          >
            <ChevronLeft size={22} strokeWidth={1.75} />
          </button>
          <h1 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.375rem', color: 'var(--fg)' }}>
            Passkeys
          </h1>
        </div>

        <p style={{ fontSize: '0.875rem', color: 'var(--muted)', marginBottom: '1.75rem', lineHeight: 1.6 }}>
          Each passkey is a separate device credential. A second passkey, on another laptop, a phone or a security key, opens your wallet’s own address (C…) if one device is lost. It does not open your spending account (G…), which stays with the {byWords ? '12 words' : 'passkey or the browser'} you use now.{!elsewhere && <> It is added to this same wallet: your address{byWords ? ' stays as it is' : <>, this browser&apos;s passkey and your spending account stay as they are</>}.</>}{setup === 'this-website' && ' The wallet accepts passkeys from this website only, so the Veil mobile app cannot sign for it.'}
        </p>

        {/* A new passkey opens the wallet, and with it another spending account than the words do. */}
        {another && (
          <p role="note" className="veil-note" style={{ marginBottom: '1.75rem', overflowWrap: 'anywhere' }}>{another}</p>
        )}

        {/* Section label */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', marginBottom: '0.625rem' }}>
          <KeyRound size={16} color="var(--accent)" strokeWidth={1.75} />
          <p style={{ fontWeight: 500, fontSize: '0.8125rem', color: 'var(--muted)' }}>
            Registered passkeys
          </p>
        </div>

        {/* Signers list */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem', marginBottom: '1.5rem' }}>
          {/* Three states, not one. A failed read used to render as "Loading
              passkeys…" and stay there, so a wallet whose signers could not be
              fetched looked like a wallet that was still thinking about it,
              forever. On a screen about the keys that control the account, the
              difference between "none" and "we could not tell" matters. */}
          {signers.length === 0 && loadState === 'loading' && (
            <div className="card-md" style={{ padding: '0 1.25rem' }}>
              <PendingRows count={1} className="" icon={36} />
            </div>
          )}
          {signers.length === 0 && loadState === 'ready' && (
            <div className="card-md" style={{ textAlign: 'center', padding: '1.5rem' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--muted)' }}>
                No passkeys registered on this wallet yet.
              </p>
            </div>
          )}
          {signers.length === 0 && loadState === 'undeployed' && (
            <div className="card-md" style={{ textAlign: 'center', padding: '1.5rem' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--muted)', marginBottom: '0.375rem' }}>
                This passkey is your wallet&rsquo;s only signer.
              </p>
              <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                Your wallet is set up on-chain the first time it&rsquo;s needed. Adding a backup passkey does that now.
              </p>
            </div>
          )}
          {signers.length === 0 && loadState !== 'loading' && loadState !== 'ready' && loadState !== 'undeployed' && (
            <div className="card-md" style={{ textAlign: 'center', padding: '1.5rem' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--danger)', marginBottom: '0.5rem' }}>
                Could not read this wallet&rsquo;s passkeys.
              </p>
              <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                {loadState}
              </p>
              <button className="btn-secondary" style={{ marginTop: '0.875rem' }} onClick={() => void fetchSigners()}>
                Try again
              </button>
            </div>
          )}

          {signers.map((s) => {
            const kind = signerKind(s.publicKey, words)
            // The only thing here that opens the wallet, or its only one.
            const own = kind === 'this-device' || (byWords && kind === 'words')
            const truncated = `0x${s.publicKey.slice(0, 12)}…${s.publicKey.slice(-8)}`
            const canRemove = signers.length > 1 && !(byWords && kind === 'words')
            const question = asking?.signer === s ? asking.to : null

            return (
              <div
                key={s.index}
                className="card-md"
              >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <p style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--fg)' }}>
                      #{s.index}
                    </p>
                    <SignerName publicKey={s.publicKey} words={words} />
                  </div>
                  <p style={{ fontFamily: 'Inconsolata, monospace', fontSize: '0.75rem', color: 'var(--muted)', marginTop: '0.25rem', wordBreak: 'break-all' }}>
                    {truncated}
                  </p>
                </div>

                {!own && !elsewhere && (
                  <button type="button" className="veil-link" style={{ marginLeft: 'auto', flexShrink: 0, fontSize: '0.875rem' }} onClick={() => setAsking({ signer: s, to: 'replace' })} disabled={loading}>
                    Replace
                  </button>
                )}
                {!elsewhere && <button
                  type="button"
                  onClick={() => setAsking({ signer: s, to: 'remove' })}
                  disabled={loading || !canRemove}
                  aria-label={`Remove passkey #${s.index}`}
                  title={canRemove ? `Remove passkey #${s.index}` : byWords && kind === 'words' ? 'Your 12 words are all that opens this wallet here' : 'Cannot remove the last passkey'}
                  style={{
                    background: 'none',
                    border: 'none',
                    cursor: canRemove ? 'pointer' : 'not-allowed',
                    color: canRemove ? 'rgba(220,38,38,0.8)' : 'var(--faint)',
                    display: 'flex',
                    alignItems: 'center',
                    flexShrink: 0,
                    minWidth: 44, minHeight: 44, justifyContent: 'center',
                  }}
                >
                  <Trash2 size={16} strokeWidth={1.75} />
                </button>}
              </div>

              {question && (
                <div role="group" aria-label={question === 'remove' ? `Remove #${s.index}?` : `Replace #${s.index}?`} style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid var(--line)', display: 'grid', gap: '0.75rem', fontSize: '0.9375rem', lineHeight: 1.5 }}>
                  {question === 'remove'
                    ? beforeRemoving(s, signers, words).map((line) => <p key={line}>{line}</p>)
                    : (
                      <p>
                        {byWords ? `This device makes a new passkey, and it takes the place of #${s.index}.` : `The new passkey takes the place of #${s.index}. Make it on another phone or a security key: this device already has one for this wallet.`} {kind === 'words'
                          ? 'These are your 12 words: after this they open nothing.'
                          : 'Use this for a phone or key you have lost: after this it cannot open the wallet. If you ever made 12 words, here or in another browser, this can be them.'}
                      </p>
                    )}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.625rem' }}>
                    <button type="button" className="veil-btn veil-btn--sm" onClick={() => setAsking(null)}>Keep it</button>
                    <button type="button" className="veil-btn veil-btn--sm veil-btn--line" onClick={() => void (question === 'remove' ? handleRemovePasskey(s.index) : handleAddPasskey(s))}>
                      {question === 'remove' ? 'Yes, remove it' : 'Yes, replace it'}
                    </button>
                  </div>
                </div>
              )}
              </div>
            )
          })}
        </div>

        {/* Status */}
        {status && (
          <div className="card-md" style={{ marginBottom: '1rem', borderLeft: `3px solid ${status.ok ? 'var(--up)' : 'rgba(220,38,38,0.6)'}` }}>
            <p style={{ fontSize: '0.875rem', color: status.ok ? 'var(--up)' : 'rgba(220,38,38,0.9)' }}>
              {status.text}
            </p>
          </div>
        )}

        {elsewhere ? (
          <SetUpElsewhere setup={elsewhere} cannot="passkeys cannot be added or removed on this website">
            {elsewhere === 'android-app' && <p>{ANOTHER_IN_THE_APP}</p>}
          </SetUpElsewhere>
        ) : <>
        <button
          type="button"
          className="btn-gold"
          onClick={() => void handleAddPasskey()}
          disabled={loading}
          style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}
        >
          {loading ? (
            <span className="spinner" />
          ) : (
            <>
              <Plus size={16} strokeWidth={2} />
              Add passkey
            </>
          )}
        </button>

        <p style={{ fontSize: '0.75rem', color: 'var(--faint)', marginTop: '0.875rem', lineHeight: 1.5 }}>
          Adding a passkey asks this device to create one, using your face, fingerprint or screen lock. The new credential is stored on-chain alongside existing ones.
        </p>
        </>}
      </div>
    </div>
  )
}
