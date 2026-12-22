'use client'

import { NetworkSwitcher } from '@/components/NetworkSwitcher'
import { useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { Shout } from '@/components/defi/Shout'
import { Front } from '@/components/ui/Front'
import { computeWalletAddress, useInvisibleWallet } from '@veil/sdk'
import { ensureFeePayer } from '@/lib/feePayer'
import { FEE_PAYER_PRF_SALT, type PrfEvaluator } from '@veil/prf'
import { getNetwork, getNetworkName, walletConfig } from '@/lib/network'
import { adoptPasskeyFromOtherNetwork, walletLocal, walletSession } from '@/lib/walletStorage'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { takeUnlockReturn } from '@/lib/unlockReturn'

/**
 * The active network's wallet address for a stored passkey public key, or null.
 *
 * Accepts the 65-byte uncompressed key as hex or base64, since both encodings
 * have been written to this slot over time; anything else is treated as absent
 * rather than guessed at.
 */
function deriveAddressForActiveNetwork(stored: string | null): string | null {
  if (!stored) return null
  let bytes: Uint8Array | null = null
  const trimmed = stored.trim()
  if (/^[0-9a-fA-F]{130}$/.test(trimmed)) {
    bytes = new Uint8Array(trimmed.match(/.{2}/g)!.map((h) => parseInt(h, 16)))
  } else {
    try {
      const bin = atob(trimmed.replace(/-/g, '+').replace(/_/g, '/'))
      if (bin.length === 65) bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    } catch {
      bytes = null
    }
  }
  if (!bytes || bytes.length !== 65 || bytes[0] !== 0x04) return null
  const net = getNetwork()
  if (!net.factoryContractId) return null
  try {
    return computeWalletAddress(net.factoryContractId, bytes, net.networkPassphrase)
  } catch {
    return null
  }
}

// ── Lock screen ───────────────────────────────────────────────────────────────
export default function LockPage() {
  const router = useRouter()

  const wallet = useInvisibleWallet(walletConfig)

  const [error, setError]           = useState<string | null>(null)
  const [isUnlocking, setIsUnlocking] = useState(false)

  const handleUnlock = useCallback(async () => {
    setError(null)
    setIsUnlocking(true)
    let unlocked = false

    try {
      // Step 1 — Require a real WebAuthn biometric assertion.
      // wallet.login() only checks localStorage + chain; it doesn't prompt the
      // device. We call navigator.credentials.get() with userVerification:
      // 'required' so the OS always shows Face ID / fingerprint / Windows Hello.
      // A passkey created on the other network is still this user's passkey.
      // Without this, switching to mainnet on this screen read an empty slot
      // and said "register again" to someone whose passkey worked perfectly.
      adoptPasskeyFromOtherNetwork()

      const keyId = walletLocal.getItem('invisible_wallet_key_id')
      if (!keyId) {
        setError('No passkey is saved in this browser yet. Create a wallet to set one up.')
        return
      }

      // For a PRF wallet we reuse this single unlock assertion to also derive the
      // fee-payer seed (ADR 0003) — piggybacking the PRF evaluation avoids a
      // second biometric prompt.
      let prfEvaluator: PrfEvaluator | undefined

      if (keyId !== 'recovery') {
        // Decode base64url key ID → ArrayBuffer
        const normalized = keyId.replace(/-/g, '+').replace(/_/g, '/')
        const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
        const binary = atob(padded)
        const idBuffer = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) idBuffer[i] = binary.charCodeAt(i)

        const challenge = crypto.getRandomValues(new Uint8Array(32))
        const saltBuf = new Uint8Array(FEE_PAYER_PRF_SALT).buffer
        const assertion = (await navigator.credentials.get({
          publicKey: {
            challenge,
            allowCredentials: [{ id: idBuffer, type: 'public-key' }],
            userVerification: 'required',
            extensions: { prf: { eval: { first: saltBuf } } } as AuthenticationExtensionsClientInputs,
          },
        })) as PublicKeyCredential | null

        const prfFirst = (
          assertion?.getClientExtensionResults() as {
            prf?: { results?: { first?: ArrayBuffer | ArrayBufferView } }
          }
        )?.prf?.results?.first
        if (prfFirst) {
          const bytes =
            prfFirst instanceof ArrayBuffer
              ? new Uint8Array(prfFirst)
              : new Uint8Array((prfFirst as ArrayBufferView).buffer)
          prfEvaluator = async () => bytes
        }
      }

      // Step 2 — Biometric confirmed; verify wallet exists on-chain and restore session.
      const result = await wallet.login()
      let sessionAddress = result?.walletAddress ?? null

      // login() only succeeds for a wallet already on chain. Wallets are now
      // created off-chain and deployed on first use, so "not deployed yet" is
      // a normal state, not a missing wallet. The address is a pure function of
      // the factory, the network and the passkey's public key, and the
      // assertion above already proved this person holds that passkey — so the
      // derived address is theirs whether or not the contract exists yet.
      if (!sessionAddress) {
        const derived = deriveAddressForActiveNetwork(
          walletLocal.getItem('invisible_wallet_public_key'),
        )
        if (derived) {
          const onChain = await wallet.login({ walletAddress: derived })
          sessionAddress = onChain?.walletAddress ?? derived
          walletLocal.setItem('invisible_wallet_address', sessionAddress)
        } else {
          sessionAddress = walletLocal.getItem('invisible_wallet_address')
        }
      }

      if (!sessionAddress) {
        // The passkey is real; this network just has no wallet for it yet.
        // Sending them to create one reuses the passkey — the create flow skips
        // registration when one is stored — instead of registering a second.
        setError(
          getNetworkName() === 'mainnet'
            ? 'Your passkey has no mainnet wallet yet. Taking you to create it…'
            : 'Your passkey has no wallet on this network yet. Taking you to create it…',
        )
        setTimeout(() => router.replace('/'), 1400)
        return
      }

      // The wallet's stored WebAuthn origin is deliberately NOT checked here.
      //
      // Being bound to another platform stops this wallet *signing* on the web;
      // it does not make the session invalid. Refusing the unlock turned that
      // into a lockout: the passkey assertion above had already succeeded, and
      // the holder still could not reach their own balances, history or
      // settings — all of which are reads that work fine. #1003 shipped the
      // warning as a gate here by mistake.
      //
      // The limitation is reported where it actually bites instead. Every
      // signing path (walletConnect, sweepContractBalance, guardian) maps the
      // contract's OriginMismatch (#9) through walletContractErrorMessage to
      // the same sentence, at the moment the user tries to move funds.

      const existing = walletSession.getItem('invisible_wallet_address')
      if (existing && existing !== sessionAddress) {
        sessionStorage.clear()
        setError('Account mismatch detected. Please register again.')
        return
      }
      walletSession.setItem('invisible_wallet_address', sessionAddress)

      // Re-establish the fee-payer for this session. PRF wallets re-derive the
      // seed from the assertion above (no extra prompt) and keep it in
      // sessionStorage only — nothing plaintext is restored to localStorage, so
      // the lock actually protects the key at rest (ADR 0003, C3). Legacy wallets
      // restore from localStorage without a prompt. Best-effort — a failure here
      // must not block entry to the wallet.
      await ensureFeePayer(prfEvaluator).catch(() => null)

      // Back to the page that was opened, or Home. The page is given once, so
      // the button stays busy until this screen is left.
      unlocked = true
      router.replace(takeUnlockReturn() ?? '/dashboard')

    } catch (err: unknown) {
      setError(passkeyErrorMessage(err))
    } finally {
      if (!unlocked) setIsUnlocking(false)
    }
  }, [wallet, router])

  const busy = isUnlocking || wallet.isPending

  return (
    <Front action={<NetworkSwitcher className="w-[212px]" />}>
      <div className="veil-open" data-short>
        <Shout lines={['Unlock your', 'wallet *']} thing="card" />
        {/* This screen is both the way back in after the inactivity lock and the
            first one for anyone returning with a wallet, so it does not claim
            either reason. */}
        <p className="veil-lead">
          Use your passkey to open it. Veil also locks itself after a while with no activity.
        </p>
        <button type="button" onClick={handleUnlock} disabled={busy} className="veil-btn">
          {busy ? 'Verifying…' : 'Unlock with passkey'}
        </button>
        {error && (
          <p role="alert" className="veil-error">
            {error}
          </p>
        )}
      </div>
    </Front>
  )
}
