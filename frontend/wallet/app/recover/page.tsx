'use client'

import { NetworkSwitcher } from '@/components/NetworkSwitcher'
import { inclusionFee } from '@/lib/fees'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { Shout } from '@/components/defi/Shout'
import { Front } from '@/components/ui/Front'
import { Job, Stage, WholeAddress } from '@/components/ui/Job'
import { isIOSInAppBrowser } from '@/lib/iosBrowser'
import { derToRawSignature, bufferToHex, hexToUint8Array } from '@veil/utils'
import { FEE_PAYER_PRF_SALT, evaluateFeePayerPrf } from '@veil/prf'
import { PHRASE_KEY_ID, adoptPhraseFeePayer, ensureFeePayer, hasNoPasskeyHere, makeWayFor } from '@/lib/feePayer'
import { getNetwork } from '@/lib/network'
import {
  rpc as SorobanRpc, Contract, TransactionBuilder, BASE_FEE,
  Account, Keypair, scValToNative,
} from '@stellar/stellar-sdk'
import { keepPhraseKey, passkeyOpensAnother, WORDS_BRING_BACK } from '@/lib/phraseSigner'
import { deriveP256KeyPair, phraseSpendingKey, plainPhrase } from '@/lib/recovery'
import { takeUnlockReturn } from '@/lib/unlockReturn'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { TX_VALID_SECONDS } from '@/lib/txValidity'
// TODO(#1003): remove platform limitation warning when multi-origin wallets are live
import { SIGN_IN_LIMITATION_MESSAGE } from '@/lib/platformLimitation'

const network = getNetwork()

type Step = 'idle' | 'checking' | 'passkey' | 'done' | 'error'

/** What is wrong, and which part of the form it is about. */
type Problem = { at: 'address' | 'phrase' | 'wallet'; text: string }

const wordsIn = (phrase: string) => phrase.trim().split(/\s+/).filter(Boolean).length

const notFound = () =>
  `Veil could not find this wallet on ${network.displayName}. Its address is for one network only. If it came from the other one, switch at the top and try again.`

/** Setting up Paper Backup puts the wallet on Stellar, so a wallet that is not there has no words. */
const WORDS_NEVER_SAVED =
  'If this is the right network, this wallet was never set up on Stellar, so no words were saved on it and they cannot open it. Open it in the browser where you made it, with its passkey.'

/** The same for a passkey: what this page reads to know it is the right one is not there yet. */
const PASSKEY_NOT_YET =
  'If this is the right network, this wallet was never set up on Stellar. Until it is, its passkey opens it only in the browser where you made it.'

const WORDS_NOT_LISTED =
  'Those 12 words do not open this wallet. Check each word, their order, and the address. If all are right, the words were never saved on the wallet, or were taken off it. Then only its passkey opens it.'

/** The reasons thrown below are already plain. These are the ones that come from the browser and the Stellar SDK. */
function plainReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  if (/invalid contract id/i.test(msg)) return 'That address has a mistake in it. Copy it again from your other device.'
  if (/invalid mnemonic/i.test(msg)) return 'Veil could not read those 12 words. Leave one space between each word and the next.'
  // Stellar's own errors can arrive as a plain object, which has no words to show.
  if (/failed to fetch|load failed|network ?error|status code|timeout|\[object/i.test(msg)) {
    return 'Veil could not reach Stellar. Check your connection and try again.'
  }
  return msg
}

export default function RecoverPage() {
  const router = useRouter()
  const [step, setStep]               = useState<Step>('idle')
  const [error, setError]             = useState<Problem | null>(null)
  const [kept, setKept]               = useState(false)
  const [walletInput, setWalletInput] = useState('')
  const [tab, setTab]                 = useState<'passkey' | 'paper'>('passkey')
  const [mnemonicInput, setMnemonicInput] = useState('')
  const addressField = useRef<HTMLInputElement>(null)
  const phraseField  = useRef<HTMLTextAreaElement>(null)

  // Read after mount: the server sees neither the browser's name nor its storage.
  const [inAppBrowser, setInAppBrowser] = useState(false)
  const [hasWallet, setHasWallet]       = useState(false)
  /** The wallet here, when it came back with its words: this is where they are typed again. */
  const [again, setAgain]               = useState<string | null>(null)
  /** What its new passkey does not bring along, for the same wallet. */
  const [another, setAnother]           = useState<string | null>(null)
  const onMainnet = useWalletNetwork() === 'mainnet'
  useEffect(() => {
    try { setInAppBrowser(isIOSInAppBrowser()) } catch { /* no navigator */ }
    const here = walletLocal.getItem('invisible_wallet_address')
    setHasWallet(here !== null)
    if (here && hasNoPasskeyHere()) {
      setAgain(here)
      setAnother(passkeyOpensAnother())
      setTab('paper')
      setWalletInput(here)
    }
  }, [])

  /** Nothing has been asked of anyone yet: say what to put right, and go to it. */
  function putRight(at: 'address' | 'phrase', text: string) {
    setError({ at, text })
    ;(at === 'address' ? addressField : phraseField).current?.focus()
  }

  const wrongAddress = (typed: string) =>
    putRight(
      'address',
      typed.startsWith('G')
        ? 'That one starts with G, so it is a spending address. Use the one that starts with C.'
        : 'That is not a wallet address. It starts with C and has 56 letters and numbers.',
    )

  async function handleRecover() {
    const walletAddress = walletInput.trim()
    if (!walletAddress.startsWith('C') || walletAddress.length !== 56) {
      wrongAddress(walletAddress)
      return
    }

    setError(null)
    setStep('checking')

    try {
      const server = new SorobanRpc.Server(network.rpcUrl)

      // ── 1. Fetch on-chain signers ────────────────────────────────────────
      const dummyKp      = Keypair.random()
      const sourceAcct   = new Account(dummyKp.publicKey(), '0')
      const walletContract = new Contract(walletAddress)

      const tx = new TransactionBuilder(sourceAcct, {
        fee: inclusionFee(),
        networkPassphrase: network.networkPassphrase,
      })
        .addOperation(walletContract.call('get_signers'))
        .setTimeout(TX_VALID_SECONDS)
        .build()

      const sim = await server.simulateTransaction(tx)
      if (SorobanRpc.Api.isSimulationError(sim)) {
        throw new Error(`${notFound()} ${PASSKEY_NOT_YET}`)
      }

      const simResult  = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result
      if (!simResult) throw new Error('Stellar gave no answer about this wallet. Try again in a moment.')

      // Parse the XDR ScVal directly — avoids scValToNative runtime differences
      // get_signers returns Map<u32, BytesN<65>> → SCV_MAP of (SCV_U32, SCV_BYTES) entries
      let publicKeys: Uint8Array[] = []
      try {
        const entries = simResult.retval.map() as Array<{ val: () => { bytes: () => Buffer } }>
        publicKeys = entries.map(e => new Uint8Array(e.val().bytes()))
      } catch {
        // Fallback: scValToNative handles all possible return shapes
        const raw = scValToNative(simResult.retval)
        if (Array.isArray(raw)) {
          publicKeys = raw as Uint8Array[]
        } else if (raw instanceof Map) {
          publicKeys = Array.from((raw as Map<number, Uint8Array>).values())
        } else {
          publicKeys = Object.values(raw as Record<string, Uint8Array>)
        }
      }
      if (publicKeys.length === 0) throw new Error('No passkey or phrase is set on this wallet, so Veil cannot open it.')

      // ── 2. Discoverable passkey assertion ────────────────────────────────
      // Empty allowCredentials lets the OS show ALL available passkeys so
      // the user can pick the right one even on a new device.
      setStep('passkey')
      const challenge = crypto.getRandomValues(new Uint8Array(32))
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge,
          allowCredentials: [],
          userVerification: 'required',
          // What the spending account is made from, so that it needs no prompt of its own below.
          extensions: { prf: { eval: { first: new Uint8Array(FEE_PAYER_PRF_SALT).buffer } } } as AuthenticationExtensionsClientInputs,
        },
      }) as PublicKeyCredential | null

      if (!assertion) throw new Error('The passkey was cancelled. Try again.')

      const response      = assertion.response as AuthenticatorAssertionResponse
      const authData      = new Uint8Array(response.authenticatorData)
      const clientDataJSON = new Uint8Array(response.clientDataJSON)
      const sigDer        = new Uint8Array(response.signature)
      const rawSig        = derToRawSignature(sigDer.buffer.slice(sigDer.byteOffset, sigDer.byteOffset + sigDer.byteLength) as ArrayBuffer)

      // ── 3. Verify signature against each on-chain public key ─────────────
      // WebAuthn signed: SHA-256(authData || SHA-256(clientDataJSON))
      // SubtleCrypto ECDSA hashes internally so we pass authData || SHA-256(clientDataJSON)
      const clientDataHash = new Uint8Array(
        await crypto.subtle.digest('SHA-256', clientDataJSON.buffer as ArrayBuffer)
      )
      const message = new Uint8Array([...authData, ...clientDataHash])

      let matchedHex: string | null = null

      for (const pubKeyBytes of publicKeys) {
        try {
          const cryptoKey = await crypto.subtle.importKey(
            'raw',
            pubKeyBytes.buffer as ArrayBuffer,
            { name: 'ECDSA', namedCurve: 'P-256' },
            false,
            ['verify']
          )
          const valid = await crypto.subtle.verify(
            { name: 'ECDSA', hash: { name: 'SHA-256' } },
            cryptoKey,
            rawSig.buffer as ArrayBuffer,
            message.buffer as ArrayBuffer
          )
          if (valid) {
            matchedHex = bufferToHex(pubKeyBytes)
            break
          }
        } catch {
          // Try next key
        }
      }

      if (!matchedHex) {
        throw new Error(
          'That passkey does not open this wallet. Check the address, or choose another passkey.'
        )
      }

      // The wallet's stored WebAuthn origin is deliberately NOT checked here.
      //
      // A wallet made in the mobile app cannot sign for its *contract* on the
      // web. That is not a reason to refuse the recovery: the passkey above has
      // just been proved against the contract's own signer, and the spending
      // account is an ordinary Stellar account whose key this passkey rebuilds
      // and which the web signs for perfectly well. Refusing here locked a user
      // out of 31 USDC on 2026-11-14: the phone app had adopted a new spending
      // account after a reinstall, and this page was the only other way in.
      //
      // The lock page had the same gate removed in 18669291 for the same
      // reason. The limitation is reported where it bites: every contract
      // signing path maps OriginMismatch through walletContractErrorMessage.

      // ── 4. Restore localStorage + session ────────────────────────────────
      // First, as it asks which wallet is here now: any stale state from another
      // one goes, and this one keeps a spending key that is only in this browser.
      const kept = makeWayFor(walletAddress)
      walletLocal.setItem('invisible_wallet_address',    walletAddress)
      walletLocal.setItem('invisible_wallet_key_id',     assertion.id)
      walletLocal.setItem('invisible_wallet_public_key', matchedHex)
      walletSession.setItem('invisible_wallet_address', walletAddress)

      // Re-establish the fee-payer for the recovered wallet. Using the same
      // credential reconstructs the same key: a PRF-capable credential yields the
      // PRF-derived fee-payer, a legacy one the credential-ID derivation —
      // matching whichever mode the wallet was created with (ADR 0003).
      //
      // The passkey has just answered, and a browser may refuse a second prompt
      // this long after the tap, as iOS Safari does. So what it gave above is
      // used. One that gave nothing is asked as before, and a refusal then says
      // no more than its first answer: it makes no key.
      const made = (assertion.getClientExtensionResults?.() as { prf?: { results?: { first?: ArrayBuffer | ArrayBufferView } } } | undefined)?.prf?.results?.first
      await ensureFeePayer(made
        ? async () => (ArrayBuffer.isView(made) ? new Uint8Array(made.buffer, made.byteOffset, made.byteLength) : new Uint8Array(made))
        : () => evaluateFeePayerPrf(assertion.id).catch(() => null))

      setKept(kept)
      setStep('done')
      setTimeout(() => router.push(takeUnlockReturn() ?? '/dashboard'), kept ? 5000 : 800)

    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setError({
        at: 'wallet',
        text: msg.includes('NotAllowedError') || msg.includes('not allowed')
          ? 'The passkey was cancelled, or took too long. Try again.'
          : plainReason(err),
      })
      setStep('error')
    }
  }

  async function handlePaperRecover() {
    const walletAddress = walletInput.trim()
    if (!walletAddress.startsWith('C') || walletAddress.length !== 56) {
      wrongAddress(walletAddress)
      return
    }
    const mnemonic = plainPhrase(mnemonicInput)
    if (wordsIn(mnemonic) !== 12) {
      const count = wordsIn(mnemonic)
      putRight('phrase', `The phrase has 12 words. You typed ${count}.`)
      return
    }

    setError(null)
    setStep('checking')

    try {
      const server = new SorobanRpc.Server(network.rpcUrl)
      const dummyKp      = Keypair.random()
      const sourceAcct   = new Account(dummyKp.publicKey(), '0')
      const walletContract = new Contract(walletAddress)

      const tx = new TransactionBuilder(sourceAcct, {
        fee: inclusionFee(),
        networkPassphrase: network.networkPassphrase,
      })
        .addOperation(walletContract.call('get_signers'))
        .setTimeout(TX_VALID_SECONDS)
        .build()

      const sim = await server.simulateTransaction(tx)
      if (SorobanRpc.Api.isSimulationError(sim)) {
        throw new Error(`${notFound()} ${WORDS_NEVER_SAVED}`)
      }

      const simResult  = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result
      if (!simResult) throw new Error('Stellar gave no answer about this wallet. Try again in a moment.')

      let publicKeys: Uint8Array[] = []
      try {
        const entries = simResult.retval.map() as Array<{ val: () => { bytes: () => Buffer } }>
        publicKeys = entries.map(e => new Uint8Array(e.val().bytes()))
      } catch {
        const raw = scValToNative(simResult.retval)
        if (Array.isArray(raw)) {
          publicKeys = raw as Uint8Array[]
        } else if (raw instanceof Map) {
          publicKeys = Array.from((raw as Map<number, Uint8Array>).values())
        } else {
          publicKeys = Object.values(raw as Record<string, Uint8Array>)
        }
      }
      if (publicKeys.length === 0) throw new Error('No passkey or phrase is set on this wallet, so Veil cannot open it.')

      // Derive keypair from paper phrase
      const { publicKey, privateKey } = deriveP256KeyPair(mnemonic)
      const matchedHex = bufferToHex(publicKey)

      const isMatched = publicKeys.some(pubKeyBytes => bufferToHex(pubKeyBytes) === matchedHex)
      if (!isMatched) {
        throw new Error(WORDS_NOT_LISTED)
      }

      // Before anything is stored, as it may have to ask Stellar.
      const spending = await phraseSpendingKey(mnemonicInput, network.horizonUrl)

      // When this wallet is already here, with a spending key that is only in
      // this browser, that key stays.
      const kept = makeWayFor(walletAddress)

      // Store in storage
      walletLocal.setItem('invisible_wallet_address',    walletAddress)
      walletLocal.setItem('invisible_wallet_key_id',     PHRASE_KEY_ID)
      walletLocal.setItem('invisible_wallet_public_key', matchedHex)
      walletSession.setItem('invisible_wallet_address', walletAddress)
      keepPhraseKey(privateKey)

      if (!kept) adoptPhraseFeePayer(spending.key, { asTyped: spending.asTyped })

      setKept(kept)
      setStep('done')
      setTimeout(() => router.push(takeUnlockReturn() ?? '/dashboard'), kept ? 5000 : 800)
    } catch (err: unknown) {
      setError({ at: 'wallet', text: plainReason(err) })
      setStep('error')
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    void (tab === 'passkey' ? handleRecover() : handlePaperRecover())
  }

  const problemAt = (at: Problem['at']) => (error?.at === at ? error.text : null)
  const filling = step === 'idle' || step === 'error'
  const ready = walletInput.length >= 10 && (tab === 'passkey' || mnemonicInput.trim().length > 0)

  const form = (
    <form onSubmit={onSubmit} className="veil-form on-sand">
      <h2 className="sr-only">Your wallet</h2>

      <div role="group" aria-label="How to recover it" className="veil-seg justify-self-start">
        {([['passkey', 'Passkey'], ['paper', 'Paper Backup']] as const).map(([way, name]) => (
          <button
            key={way}
            type="button"
            className="!px-[18px]"
            aria-pressed={tab === way}
            onClick={() => setTab(way)}
          >
            {name}
          </button>
        ))}
      </div>

      {problemAt('wallet') && (
        <p role="alert" className="veil-error">
          {problemAt('wallet')}
        </p>
      )}

      {inAppBrowser && tab === 'passkey' && (
        <p role="status" className="veil-note">
          You&rsquo;re in another app&rsquo;s browser, which may not open your passkey. Tap the &hellip; menu and choose{' '}
          <strong>Open in Safari</strong> first.
        </p>
      )}

      {hasWallet && walletInput !== again && (
        <p role="note" className="veil-note">
          This browser already has a wallet. <strong>Move its money out first.</strong> Recovering another one here
          removes it, and Veil may not be able to bring it back.
        </p>
      )}

      {/* The same wallet, opened another way: its own address stays, and the spending account does not. */}
      {tab === 'passkey' && another && walletInput === again && (
        <p role="note" className="veil-note [overflow-wrap:anywhere]">
          {another}
        </p>
      )}

      <div>
        <label htmlFor="recover-address" className="veil-label">
          Wallet address
        </label>
        <input
          ref={addressField}
          id="recover-address"
          className="input-field mono"
          type="text"
          placeholder="C…"
          value={walletInput}
          onChange={e => { setWalletInput(e.target.value.trim()); setError(null) }}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={problemAt('address') ? 'recover-address-error' : 'recover-address-hint'}
          aria-invalid={problemAt('address') ? true : undefined}
        />
        {problemAt('address') ? (
          <p id="recover-address-error" role="alert" className="veil-error mt-2">
            {problemAt('address')}
          </p>
        ) : (
          <p id="recover-address-hint" className="veil-hint">
            {tab === 'paper'
              ? 'You need it as well as the words. It starts with C.'
              : 'Find this on another device where your wallet is open. It starts with C.'}
          </p>
        )}
      </div>

      {tab === 'paper' && (
        <div>
          <label htmlFor="recover-phrase" className="veil-label">
            Your 12 words
          </label>
          <textarea
            ref={phraseField}
            id="recover-phrase"
            className="input-field mono block resize-none"
            rows={3}
            value={mnemonicInput}
            onChange={e => { setMnemonicInput(e.target.value); setError(null) }}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby={problemAt('phrase') ? 'recover-phrase-error' : 'recover-phrase-hint'}
            aria-invalid={problemAt('phrase') ? true : undefined}
          />
          {problemAt('phrase') ? (
            <p id="recover-phrase-error" role="alert" className="veil-error mt-2">
              {problemAt('phrase')}
            </p>
          ) : (
            <p id="recover-phrase-hint" className="veil-hint">
              In the order you wrote them down, in small letters, with one space between them.
            </p>
          )}
        </div>
      )}

      <p id="platform-limitation-notice" role="note" className="veil-note">
        {SIGN_IN_LIMITATION_MESSAGE}
      </p>

      <div className="veil-form__go">
        <button type="submit" className="btn-gold" disabled={!ready}>
          {tab === 'passkey' ? 'Verify with passkey' : 'Recover with phrase'}
        </button>
        <button type="button" className="btn-ghost" onClick={() => router.push('/')}>
          Back
        </button>
      </div>
    </form>
  )

  // Receive calls it the contract address, so this does too.
  const help = (
    <div className="grid gap-x-10 gap-y-7 lg:grid-cols-2">
      <section className="veil-point">
        <h2 className="veil-h3">Where the address is</h2>
        <p className="veil-small">
          On your other device, open Receive and copy the contract address.
          {onMainnet &&
            ' If it is not ready there yet, keep using your wallet on that device. You can recover it here once the address is ready.'}
        </p>
        <p className="veil-small mt-2">
          No other device? {tab === 'paper' && 'Look beside your 12 words, where Veil asks you to write it. '}Somebody who
          paid that address can find it in their payment.
        </p>
      </section>
      {tab === 'paper' ? (
        <section className="veil-point">
          <h2 className="veil-h3">Where the 12 words are</h2>
          <p className="veil-small">
            You wrote them down when you set up Paper Backup in Settings. If you never did, use your passkey.
          </p>
          <h2 className="veil-h3 mt-7">What they bring back</h2>
          <p className="veil-small">{WORDS_BRING_BACK}</p>
        </section>
      ) : (
        <section className="veil-point">
          <h2 className="veil-h3">Testnet or Mainnet</h2>
          <p className="veil-small">
            Your address is different on each. Choose the one it came from at the top.
          </p>
        </section>
      )}
    </div>
  )

  /** The address being looked for, whole, so it can be checked while there is nothing else to do. */
  const which = <WholeAddress value={walletInput} />

  const checking = (
    <Stage is="wait" title="Finding your wallet">
      {which}
      <p className="veil-text">Veil is reading it on Stellar. This takes a few seconds.</p>
    </Stage>
  )

  const passkey = (
    <Stage is="wait" title="Waiting for your passkey">
      <p className="veil-text">
        Approve it on your device. If it asks a second time, approve that too: it opens your spending account, where
        your money is.
      </p>
    </Stage>
  )

  const done = (
    <Stage is="done" title="Wallet recovered">
      {which}
      {kept && (
        <p className="veil-text">
          This browser kept the spending account it already had. Your other devices may open a different one.
        </p>
      )}
      <p className="veil-text">Opening it now.</p>
    </Stage>
  )

  return (
    <Front action={<NetworkSwitcher className="w-[212px]" />}>
      <Job
        title={<Shout lines={['Recover your', 'wallet *']} thing="card" />}
        lead={
          filling &&
          (tab === 'passkey'
            ? 'Type its address, then approve with the passkey you use for it.'
            : 'Type its address and the 12 words you wrote down.')
        }
        // An error comes back to the form, with what was typed still in it.
        step={filling ? 'form' : step}
        side={filling && help}
      >
        {{ idle: form, error: form, checking, passkey, done }[step]}
      </Job>
    </Front>
  )
}
