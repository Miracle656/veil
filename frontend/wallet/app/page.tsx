'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { Keypair } from '@stellar/stellar-sdk'
import { Shout } from '@/components/defi/Shout'
import { Front } from '@/components/ui/Front'
import { Stage, WholeAddress, useStepFocus } from '@/components/ui/Job'
import { OnboardingTutorial } from '@/components/OnboardingTutorial'
import { useInvisibleWallet } from '@veil/sdk'
import { useContractAddress } from '@/hooks/useContractAddress'
import { ensureFeePayer, getFeePayerMode } from '@/lib/feePayer'
import { buildFriendbotUrl, getNetwork, walletConfig } from '@/lib/network'
import { trackWalletCreated } from '@/lib/supabase'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { isIOSInAppBrowser, passkeyFailureMessage } from '@/lib/iosBrowser'
// TODO(#1003): remove platform limitation warning when multi-origin contract ships
import { WALLET_CREATION_LIMITATION_MESSAGE } from '@/lib/platformLimitation'

type Step = 'landing' | 'registering' | 'deploying' | 'done'

export default function OnboardingPage() {
  const router = useRouter()
  const [step, setStep] = useState<Step>('landing')
  // Resolved after mount: the user agent is not available during SSR, and a
  // server-rendered guess would be wrong for every other visitor.
  const [inAppBrowser, setInAppBrowser] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [address, setAddress] = useState<string | null>(null)
  const [spending, setSpending] = useState<string | null>(null)
  const contract = useContractAddress(address)
  const [showTutorial, setShowTutorial] = useState(false)
  const words = useStepFocus<HTMLDivElement>(step)

  useEffect(() => {
    // If a wallet already exists, go straight to the lock/unlock screen
    const existingWallet = walletLocal.getItem('invisible_wallet_address')
    if (existingWallet) {
      router.replace('/lock')
      return
    }
    const seen = localStorage.getItem('veil_seen_tutorial')
    if (!seen) {
      setShowTutorial(true)
    }
  }, [])

  const handleTutorialComplete = () => {
    localStorage.setItem('veil_seen_tutorial', '1')
    setShowTutorial(false)
  }

  // Warn before they tap rather than after it fails: an in-app webview
  // cannot create a passkey at all, and finding that out from a WebAuthn
  // error that says the user denied permission helps nobody.
  useEffect(() => {
    try { setInAppBrowser(isIOSInAppBrowser()) } catch { /* no navigator */ }
  }, [])

  const wallet = useInvisibleWallet(walletConfig)

  async function handleCreate() {
    setError(null)
    let success = false
    let signerKeypair: Keypair | null = null
    try {
      const hasStoredPasskey =
        !!walletLocal.getItem('invisible_wallet_key_id')
        && !!walletLocal.getItem('invisible_wallet_public_key')

      if (!hasStoredPasskey) {
        setStep('registering')
        const result = await wallet.register()
        if (!result) throw new Error('Registration returned no result')
      }

      setStep('deploying')
      // Derive fee-payer deterministically from the passkey credential ID.
      // On cache clear the same passkey → same credential ID → same keypair.
      const credentialId = walletLocal.getItem('invisible_wallet_key_id')
      if (!credentialId) throw new Error('Passkey credential not found after registration')
      // Establish the fee-payer for this new wallet. Fresh wallets use the
      // passkey-bound PRF derivation (ADR 0003); authenticators without PRF fall
      // back to the legacy credential-ID derivation. ensureFeePayer persists the
      // seed per mode — PRF → sessionStorage only, legacy → localStorage.
      const established = await ensureFeePayer()
      if (!established) {
        // Asked and dismissed, when its passkey makes the key. Otherwise the passkey was not what was missing.
        throw new Error(getFeePayerMode()?.startsWith('prf')
          ? 'Your passkey was not used, so the wallet is not ready yet. Tap Create wallet again and approve it.'
          : 'Veil could not make the key of your spending account in this browser, so the wallet is not ready yet.')
      }
      signerKeypair = established
      const signerSecret = signerKeypair.secret()

      // The public key is not secret — keep it in localStorage for display and
      // funding retries regardless of derivation mode.
      walletLocal.setItem('veil_signer_public_key', signerKeypair.publicKey())

      // Testnet only: give the spending account some XLM so the wallet is
      // usable straight away. Best-effort — a faucet hiccup must not stop a
      // wallet from being created, since nothing below depends on it.
      if (getNetwork().name === 'testnet') {
        const friendbotUrl = buildFriendbotUrl(signerKeypair.publicKey())
        if (friendbotUrl) {
          await fetch(friendbotUrl).catch(() => null)
        }
      }

      // No deploy here. The wallet address is a pure function of the factory,
      // the network and the passkey's public key — `register` already computed
      // and stored it — so it is known before the contract is there. On mainnet
      // this screen shows it once the contract is, and the spending address until then.
      // Deploying at creation put a brand new mainnet user in front of "fund
      // this signer account" before they had a wallet at all. The contract is
      // deployed on first use instead (lib/walletDeployment.ts), as on mobile.
      const walletAddress = walletLocal.getItem('invisible_wallet_address')
      if (!walletAddress) throw new Error('Could not work out your wallet address. Try again.')

      walletSession.setItem('invisible_wallet_address', walletAddress)
      setAddress(walletAddress)
      setSpending(signerKeypair.publicKey())
      setStep('done')
      success = true

      // Track wallet creation (fire-and-forget — never blocks the flow)
      trackWalletCreated(walletAddress, signerKeypair.publicKey())
    } catch (err: unknown) {
      // WebAuthn's own NotAllowedError text blames the user for something they
      // did not do and names no way out. Where the environment explains it —
      // an in-app webview that cannot create a passkey at all — say that
      // instead; otherwise show what actually went wrong.
      setError(passkeyFailureMessage(err) ?? (err instanceof Error ? err.message : String(err)))
      setStep('landing')
    }

    // Navigate outside try/catch so a routing error can't reset the page to 'landing'.
    // On mainnet the screen stays until "Open wallet" is pressed: it says which
    // address to receive with, and that takes longer than a moment to read.
    if (success && getNetwork().name !== 'mainnet') {
      await new Promise(r => setTimeout(r, 1200))
      router.push('/dashboard')
    }
  }

  function handleContinue() {
    router.push('/dashboard')
  }

  return (
    <Front>
      {showTutorial && <OnboardingTutorial onComplete={handleTutorialComplete} />}
      <div ref={words} className="veil-open">
        {/* The same first line as the website, so a visitor who tapped "Create
            a wallet" there lands on the same promise. */}
        <Shout lines={['The passkey wallet', 'for everyday * money', 'on Stellar *']} thing={['card', 'XLM']} />

        {step === 'landing' && (
          <>
            <p className="veil-lead">
              Hold dollars, send them in seconds, buy airtime, pay bills and cash out to your bank. There is no seed
              phrase. You unlock it the way you unlock your phone.
            </p>
            {inAppBrowser && (
              <p role="status" className="veil-note on-sand">
                You&rsquo;re in another app&rsquo;s browser, which can&rsquo;t create a passkey. Tap the &hellip; menu and
                choose <strong>Open in Safari</strong> first.
              </p>
            )}
            <div className="veil-open__go">
              <button id="onboarding-create" type="button" className="veil-btn" onClick={handleCreate}>
                Create wallet
              </button>
              <button id="onboarding-recover" type="button" className="veil-btn veil-btn--line" onClick={() => router.push('/recover')}>
                Recover existing wallet
              </button>
            </div>
            {error && (
              <p role="alert" className="veil-error">
                {error}
              </p>
            )}
            <div className="veil-open__small">
              {/* TODO(#1003): remove platform limitation warning when multi-origin contract ships */}
              <p id="platform-limitation-notice">{WALLET_CREATION_LIMITATION_MESSAGE}</p>
              <p>
                By creating or recovering a wallet you agree to our{' '}
                {/* Underlined: a link told apart from its sentence by colour alone
                    fails the accessibility audit, and is invisible to anyone who
                    cannot see the colour. */}
                <a href="https://www.useveilapp.xyz/terms" target="_blank" rel="noreferrer" className="veil-inline text-fg">Terms</a>
                {' '}and{' '}
                <a href="https://www.useveilapp.xyz/privacy" target="_blank" rel="noreferrer" className="veil-inline text-fg">Privacy Policy</a>.
              </p>
            </div>
          </>
        )}

        {step === 'registering' && (
          <Stage is="wait" title="Waiting for your passkey">
            <p className="veil-text">Approve the passkey prompt on your device.</p>
          </Stage>
        )}
        {step === 'deploying' && (
          <Stage is="wait" title="Setting up your wallet">
            <p className="veil-text">This takes a few seconds.</p>
          </Stage>
        )}
        {step === 'done' && address && (
          <Stage
            is="done"
            title="Wallet created"
            go={
              <button type="button" className="btn-gold" onClick={handleContinue}>
                Open wallet
              </button>
            }
          >
            {contract.show ? (
              <div>
                <p className="veil-label">Your wallet address</p>
                <WholeAddress value={address} />
              </div>
            ) : (
              <div>
                <p className="veil-label">Your spending address</p>
                {spending && <WholeAddress value={spending} />}
                <p className="veil-hint">{contract.line}</p>
              </div>
            )}
          </Stage>
        )}
      </div>
    </Front>
  )
}
