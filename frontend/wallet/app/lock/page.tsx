'use client'

import { NetworkSwitcher } from '@/components/NetworkSwitcher'
import { useState, useCallback, useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { CreateWallet } from '@/components/CreateWallet'
import { Shout } from '@/components/defi/Shout'
import { Front } from '@/components/ui/Front'
import { computeWalletAddress, useInvisibleWallet } from '@veil/sdk'
import { ensureFeePayer } from '@/lib/feePayer'
import { FEE_PAYER_PRF_SALT, type PrfEvaluator } from '@veil/prf'
import { NETWORKS, getNetwork, getNetworkName, walletConfig } from '@/lib/network'
import { fillTestAccount } from '@/lib/testMoney'
import { adoptPasskeyFromOtherNetwork, hasWalletHere, hasWalletOnOther, openingMakesWallet, walletLocal, walletSession } from '@/lib/walletStorage'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { peekUnlockReturn, takeUnlockReturn } from '@/lib/unlockReturn'
import { money } from '@/components/deposit/words'
import { readHandOver, toPay } from '@/lib/depositToPay'
// TODO(#1003): remove platform limitation warning when multi-origin wallets are live
import { SIGN_IN_LIMITATION_MESSAGE } from '@/lib/platformLimitation'

/**
 * The wallet address for a stored passkey public key, or null: the active network's, unless another is asked for.
 *
 * Accepts the 65-byte uncompressed key as hex or base64, since both encodings
 * have been written to this slot over time; anything else is treated as absent
 * rather than guessed at.
 */
function deriveAddress(stored: string | null, net = getNetwork()): string | null {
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
  if (!net.factoryContractId) return null
  try {
    return computeWalletAddress(net.factoryContractId, bytes, net.networkPassphrase)
  } catch {
    return null
  }
}

/** What this browser's storage has, read once: opening or making a wallet here changes it. */
interface Here {
  /** There is a wallet to unlock. */
  wallet: boolean
  /** Unlocking makes it, with the other network's passkey. */
  makes: boolean
  /** The other network has a wallet here too, which stays as it is. */
  other: boolean
}

/**
 * Which wallet the button opens, and which money is in it. The two networks'
 * wallets open with one passkey, so a person who came by "Try it with test
 * money", or back from it, is told which one this is.
 */
function whichWallet({ wallet, makes, other }: Here): string {
  if (getNetworkName() === 'testnet') {
    const mainnetStays = 'Your mainnet wallet stays as it is.'
    if (!wallet) {
      return other
        ? `There is no test wallet in this browser yet. It takes a passkey and a few seconds, and Veil fills it with test money, which has no value. ${mainnetStays}`
        : 'There is no wallet in this browser yet. It takes a passkey and a few seconds. This one is on testnet: Veil fills it with test money, which has no value.'
    }
    if (makes) return `This makes a test wallet with the passkey you already have. Veil fills it with test money, which has no value. ${mainnetStays}`
    return `This opens your test wallet. Test money has no value.${other ? ` ${mainnetStays}` : ''}`
  }
  if (!wallet) return 'There is no wallet in this browser yet. It takes a passkey and a few seconds. There is no seed phrase to write down.'
  if (makes) return 'You have no mainnet wallet in this browser yet. This makes one with the passkey you already have. It is for real money. Your test wallet stays as it is.'
  return 'Use your passkey to open it. Veil also locks itself after a while with no activity.'
}

/** Said to somebody who was sent here in the middle of a payment, which waits for them. */
function whatWaits(): string | null {
  const page = peekUnlockReturn()
  if (!page?.startsWith('/send?')) return null
  const query = new URLSearchParams(page.slice('/send?'.length))
  if (!query.get('to')) return null
  const request = readHandOver(query)
  if (request && !request.ok) return null
  const asks = request && toPay(request)
  return `Then you come back to your payment${asks ? ` of ${money(asks, request.asset!)}` : ''}.`
}

// ── Lock screen ───────────────────────────────────────────────────────────────
export default function LockPage() {
  const router = useRouter()

  const wallet = useInvisibleWallet(walletConfig)

  const [error, setError]           = useState<string | null>(null)
  const [isUnlocking, setIsUnlocking] = useState(false)
  /** The passkey's id is gone from this browser, and only recovering brings the wallet back. */
  const [lost, setLost] = useState(false)
  /** Null until this browser's storage was read. */
  const [here, setHere] = useState<Here | null>(null)
  useEffect(() => setHere({ wallet: hasWalletHere(), makes: openingMakesWallet(), other: hasWalletOnOther() }), [])
  const [waits, setWaits] = useState<string | null>(null)
  useEffect(() => setWaits(whatWaits()), [])
  const makes = here?.makes === true
  const back = waits && <span className="mt-3 block font-semibold">{waits}</span>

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
        setError('This browser no longer has the passkey of your wallet.')
        setLost(true)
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
          const bytes = ArrayBuffer.isView(prfFirst)
            ? new Uint8Array(prfFirst.buffer, prfFirst.byteOffset, prfFirst.byteLength)
            : new Uint8Array(prfFirst)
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
      //
      // One that is stored comes first, always. login() gives null too when
      // Stellar did not answer, and the address of a wallet that came back with
      // its 12 words, or with a second passkey, is not the one its key here
      // gives: working it out again put another wallet in its place.
      const publicKey = walletLocal.getItem('invisible_wallet_public_key')
      if (!sessionAddress) {
        const kept = walletLocal.getItem('invisible_wallet_address')
        // Except one that cannot be on this network: the other's, which the
        // one-time move to storage per network could leave here.
        const other = NETWORKS[getNetworkName() === 'mainnet' ? 'testnet' : 'mainnet']
        if (kept !== deriveAddress(publicKey, other)) sessionAddress = kept
      }
      if (!sessionAddress) {
        const derived = deriveAddress(publicKey)
        if (derived) {
          const onChain = await wallet.login({ walletAddress: derived })
          sessionAddress = onChain?.walletAddress ?? derived
          walletLocal.setItem('invisible_wallet_address', sessionAddress)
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
      const payer = await ensureFeePayer(prfEvaluator, { newHere: makes }).catch(() => null)
      // A mainnet wallet's passkey opens a testnet wallet here too, which has nothing in it the first time.
      if (payer) await fillTestAccount(payer.publicKey())

      // Back to the page that was opened, or Home. The page is given once, so
      // the button stays busy until this screen is left.
      unlocked = true
      router.replace(takeUnlockReturn() ?? '/dashboard')

    } catch (err: unknown) {
      setError(
        isPasskeyCancellation(err)
          ? `Your passkey was not used, so the wallet ${makes ? 'was not made' : 'is still locked'}. Try again.`
          : passkeyErrorMessage(err),
      )
    } finally {
      if (!unlocked) setIsUnlocking(false)
    }
  }, [wallet, router, makes])

  const busy = isUnlocking || wallet.isPending

  if (!here?.wallet) {
    return (
      <Front action={<NetworkSwitcher className="w-[212px]" />}>
        {here && <CreateWallet short title={<Shout lines={['Make your', 'wallet *']} thing="card" />} lead={<>{whichWallet(here)}{back}</>} />}
      </Front>
    )
  }

  return (
    <Front action={<NetworkSwitcher className="w-[212px]" />}>
      <div className="veil-open" data-short>
        <Shout lines={[makes ? 'Make your' : 'Unlock your', 'wallet *']} thing="card" />
        {/* This screen is both the way back in after the inactivity lock and the
            first one for anyone returning with a wallet, so it does not claim
            either reason. */}
        <p className="veil-lead">{whichWallet(here)}{back}</p>
        <p id="platform-limitation-notice" role="note" className="veil-note">
          {SIGN_IN_LIMITATION_MESSAGE}
        </p>
        <button type="button" onClick={handleUnlock} disabled={busy} className="veil-btn">
          {busy ? (makes ? 'Making it…' : 'Verifying…') : makes ? 'Make it with my passkey' : 'Unlock with passkey'}
        </button>
        {error && (
          <p role="alert" className="veil-error">
            {error}
            {lost && <> <Link href="/recover" className="veil-inline">Recover your wallet</Link></>}
          </p>
        )}
      </div>
    </Front>
  )
}
