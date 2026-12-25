import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { Keypair } from '@stellar/stellar-sdk'
import { deriveFeePayerSeedFromPrf, evaluateFeePayerPrf, type PrfEvaluator } from '@veil/prf'

import { deriveFeePayerKeypair } from './deriveFeePayer'
import { getNetwork, namespaceKey } from './network'
import { keepOldKey } from './oldKeys'
import { spendingKeyKindSlot, walletLocal, walletSession } from '@/lib/walletStorage'

/**
 * Single accessor for the fee-payer (sponsor) key — the one place the rest of
 * the app reads it from (ADR 0003). Two derivation modes, pinned per wallet:
 *
 *  - **prf** — the seed is derived from a WebAuthn PRF output, so it is
 *    passkey-bound (only an authenticator holding the credential can produce it)
 *    and the plaintext seed is kept in `sessionStorage` only, never
 *    `localStorage`. This fixes C2 (was derived from the non-secret credential
 *    ID) and C3 (was persisted in plaintext across sessions), and makes the
 *    inactivity lock meaningful — the seed is gone once the tab closes / locks.
 *
 *  - **legacy** — today's behaviour: seed = HKDF(credentialId), persisted in
 *    `localStorage`. Used for wallets created before this change and as the
 *    fallback when the authenticator does not support PRF, so no device is ever
 *    bricked (the fallback preserves the exact prior behaviour).
 *
 * The mode is decided once, at first establishment, and pinned in
 * `veil_feepayer_mode` so a wallet's fee-payer address never changes mid-life:
 * a wallet with an already-persisted secret stays legacy; a brand-new wallet
 * tries PRF and pins whichever mode actually worked.
 *
 * That pin is one for both networks, so it can be about the other one's wallet,
 * or gone after an account was merged there. A key that is stored is therefore
 * used as it is, whatever is pinned, and never replaced in {@link ensureFeePayer}.
 */

const ADDRESS = 'invisible_wallet_address'
const KEY_ID = 'invisible_wallet_key_id'
const SECRET = 'veil_signer_secret'
const PUBKEY = 'veil_signer_public_key'
const MODE = 'veil_feepayer_mode'
const DIAGNOSTICS = 'veil_feepayer_diagnostics'

/**
 * What app/recover stores as the passkey id of a wallet recovered from its
 * paper phrase, which has no passkey. Never derive a key from it: the word is
 * the same for every such wallet, so the key would be too, and anyone could
 * work it out.
 */
export const PHRASE_KEY_ID = 'recovery'

/**
 * How the fee-payer seed is produced.
 *
 *  - **prf-raw**   PRF output used directly as the Ed25519 seed. This is what
 *                  the MOBILE app does, so it is the interoperable variant and
 *                  the default for new wallets.
 *  - **prf-hkdf**  PRF output run through HKDF first. What the web wallet used
 *                  to do unconditionally — kept so wallets already pinned that
 *                  way keep their existing G-address.
 *  - **legacy**    HKDF over the (non-secret) credential ID. Pre-PRF wallets.
 *                  Preserved when probed on-chain as existing and funded so
 *                  pre-existing wallets are not stranded.
 *  - **random**    Secure random keypair (Keypair.random()), used for new wallets
 *                  when the authenticator gives no PRF output. The key is never
 *                  derived from public data, matching mobile's fallback.
 *  - **phrase**    Made from the 12-word recovery phrase by app/recover, for a
 *                  wallet that has no passkey here. Read back from storage,
 *                  never derived in this file.
 */
export type FeePayerMode = 'prf-raw' | 'prf-hkdf' | 'legacy' | 'random' | 'phrase'

/** Outcome of one candidate's on-chain existence probe (see {@link pickFundedCandidate}). */
export type FeePayerProbeStatus = 'exists' | 'not-found' | 'network-error' | 'not-probed'

/** One derivation candidate considered while establishing the fee-payer, and what the probe found. */
export type FeePayerCandidateResult = {
  mode: FeePayerMode
  publicKey: string
  status: FeePayerProbeStatus
}

/**
 * A record of how the active fee-payer was chosen, kept so Settings can show
 * "which G… am I paying from and why" without a debugger (issue #629), and so
 * a user can copy it verbatim into a bug report.
 */
export type FeePayerDiagnostics = {
  /** ISO timestamp of when this record was captured. */
  at: string
  /** Whether a PRF ceremony was attempted this run (skipped for an already-pinned legacy wallet). */
  prfAttempted: boolean
  /** Outcome of the PRF ceremony, when attempted; null when not attempted. */
  prfOutcome: 'success' | 'unavailable' | 'error' | null
  /** Error message from the PRF ceremony, when prfOutcome === 'error'. */
  prfError?: string
  /** Whether the Horizon existence probe actually ran (skipped once the mode is pinned). */
  probed: boolean
  /** Every derivation candidate considered, and its probe result. */
  candidates: FeePayerCandidateResult[]
  /** The derivation mode ultimately selected. */
  chosenMode: FeePayerMode
  /** The public key ultimately selected. */
  chosenPublicKey: string
}

// Session-scoped, in-memory cache. For the PRF mode this (plus sessionStorage)
// is the ONLY place the seed lives — it is re-derived via a passkey assertion
// when the session is cold. Cleared on lock via clearFeePayer().
let cached: Keypair | null = null
let cachedDiagnostics: FeePayerDiagnostics | null = null

const PASSKEY_NOT_USED =
  'Your passkey was not used, so your spending account is not open yet. Try again and approve it.'
const PASSKEY_GAVE_NONE =
  'Your passkey did not give the key of your spending account this time. Try again and approve it. If it still does not, recover your wallet.'

function hasWindow(): boolean {
  return typeof window !== 'undefined'
}

/** The pinned derivation mode for this wallet, or null if not yet established. */
export function getFeePayerMode(): FeePayerMode | null {
  if (!hasWindow()) return null
  const m = localStorage.getItem(MODE)
  // 'prf' is what older builds wrote, and it meant the HKDF variant.
  if (m === 'prf') return 'prf-hkdf'
  return m === 'prf-raw' || m === 'prf-hkdf' || m === 'legacy' || m === 'random' || m === 'phrase' ? m : null
}

/**
 * Whether the pinned mode only describes the other network's wallet. A random
 * key, a legacy one and a phrase's are always stored, so when this network has none
 * and the other has, the pin says nothing about this one: its wallet gets a key of
 * its own. Nor does a legacy pin say anything about a wallet being made: its key
 * comes from the passkey. On mainnet only for a wallet being made (`newHere`), or one whose address
 * is kept here without its key: another that is there may have had such a key,
 * with money on it, and another in its place would hide that it is gone.
 */
function pinIsAboutOther(newHere: boolean): boolean {
  const mode = getFeePayerMode()
  const onTestnet = getNetwork().name === 'testnet'
  if (newHere && mode === 'legacy') return true
  return (onTestnet || newHere || madeByPasskey()) && (mode === 'random' || mode === 'phrase' || mode === 'legacy')
    && localStorage.getItem(namespaceKey(SECRET, onTestnet ? 'mainnet' : 'testnet')) !== null
}

/**
 * Synchronous read of the established fee-payer secret for this session, without
 * triggering a passkey prompt. Returns the in-memory cache first, then the
 * session/local persisted secret (legacy). Callers that only need to *use* an
 * already-established key (the common case, mid-session) use this.
 */
export function peekFeePayerSecret(): string | null {
  if (cached) return cached.secret()
  if (!hasWindow()) return null
  return storedKey()
}

const storedKey = () => walletSession.getItem(SECRET) || walletLocal.getItem(SECRET)

/**
 * This network's address is kept here without its key. A random, legacy or
 * phrase key is always kept with its address, so this one is made by the
 * passkey, whatever the pin says.
 */
const madeByPasskey = () => !storedKey() && walletLocal.getItem(PUBKEY) !== null

/** Convenience: the established fee-payer Keypair, or null. Sync, no prompt. */
export function peekFeePayerKeypair(): Keypair | null {
  const secret = peekFeePayerSecret()
  if (!secret) return null
  try {
    return Keypair.fromSecret(secret)
  } catch {
    return null
  }
}

/**
 * The fee-payer's G… address, as far as this device knows it: the key itself
 * may still have to be established for the session. Null when there is none.
 */
export function peekFeePayerAddress(): string | null {
  return peekFeePayerKeypair()?.publicKey() ?? (hasWindow() ? walletLocal.getItem(PUBKEY) : null)
}

/**
 * How a kept key was made. `phrase-as-typed`: from a recovery phrase before
 * its spaces were evened out (lib/recovery.ts), so the same words typed plainly
 * make another.
 */
type KeyKind = FeePayerMode | 'phrase-as-typed'

/**
 * Keep `key` in `store`, and next to it how it was made and which key that is
 * about. The pinned mode cannot say: it is one for both networks, and another
 * tab may change it.
 */
function keepKey(store: typeof walletSession | typeof walletLocal, key: Keypair, kind: KeyKind): void {
  store.setItem(SECRET, key.secret())
  store.setItem(PUBKEY, key.publicKey())
  store.setItem(spendingKeyKindSlot(), `${kind} ${key.publicKey()}`)
}

function dropKey(store: typeof walletSession | typeof walletLocal): void {
  store.removeItem(SECRET)
  store.removeItem(PUBKEY)
  store.removeItem(spendingKeyKindSlot())
}

/**
 * The spending account that USDC from another chain may be sent to
 * (docs/CCTP_DEPOSIT.md): one this browser can sign for now, with a key that
 * can be had again. Null when there is none. By how its key was made:
 *
 *  - **prf-raw**   yes, once the key is here: the passkey makes it again, here
 *                  and in the phone app.
 *  - **phrase**    yes: the recovery phrase makes it again.
 *  - **prf-hkdf**  no: the passkey makes it too, but a browser that has no mode
 *                  pinned looks for the prf-raw account first and stops there.
 *  - **random**    no: its only copy is in this browser.
 *  - **legacy**    no: its key is not bound to the passkey, so it is for fees.
 *
 * How it was made is read next to the key itself, in this network's slot. A key
 * without that, or with that of another key, is not used.
 */
export function keepableSpendingAccount(): string | null {
  if (!hasWindow()) return null
  const keyId = walletLocal.getItem(KEY_ID)
  const store = walletSession.getItem(SECRET) ? walletSession : walletLocal
  const secret = store.getItem(SECRET)
  if (!keyId || !secret) return null
  const kind: KeyKind = keyId === PHRASE_KEY_ID ? 'phrase' : 'prf-raw'
  try {
    const account = Keypair.fromSecret(secret).publicKey()
    return store.getItem(spendingKeyKindSlot()) === `${kind} ${account}` ? account : null
  } catch {
    return null
  }
}

/**
 * Whether the key in `store` is random, so that neither the passkey nor the 12
 * words make it again. Null when that cannot be told. The note beside the key
 * says it. A key kept before there were notes is compared: the passkey's id
 * makes the legacy one, and what the passkey makes is never in localStorage.
 */
function isRandom(store: typeof walletSession | typeof walletLocal): boolean | null {
  const secret = store.getItem(SECRET)
  if (!secret) return false
  try {
    const account = Keypair.fromSecret(secret).publicKey()
    const [kind, about] = store.getItem(spendingKeyKindSlot())?.split(' ') ?? []
    if (about === account) return kind === 'random'
    const keyId = walletLocal.getItem(KEY_ID)
    if (!keyId) return null
    return keyId !== PHRASE_KEY_ID && walletLocal.getItem(SECRET) === secret && account !== legacyAddress(keyId)
  } catch {
    return false
  }
}

/** The address {@link deriveFeePayerKeypair} gives for a passkey id, without waiting, so a screen can ask while it draws. */
function legacyAddress(keyId: string): string {
  const id = new Uint8Array(Buffer.from(keyId.replace(/-/g, '+').replace(/_/g, '/'), 'base64'))
  const utf8 = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'))
  return Keypair.fromRawEd25519Seed(Buffer.from(hkdf(sha256, id, utf8('veil:feepayer:salt:v1'), utf8('veil:feepayer:ed25519:v1'), 32))).publicKey()
}

/** Said of a random key wherever {@link spendingKeyOnlyHere} matters: on Home, and before money is lent on mainnet. */
export const KEY_ONLY_HERE =
  'The key to your spending account is kept only in this browser. If its data is cleared, what is in that account, and what you have lent, cannot be reached.'

/** The same of a tab that still holds a key after the browser has lost the rest of the wallet. */
const KEY_ONLY_IN_TAB =
  'This browser has lost part of your wallet, and the key to your spending account may now be only in this tab. Move what is in that account to another one before you close this tab or Veil locks.'

/** Whether the only copy of the spending key is, or may be, the one in this browser. It goes by the key itself, whatever mode is pinned. */
export function spendingKeyOnlyHere(): boolean {
  return hasWindow() && isRandom(walletSession.getItem(SECRET) ? walletSession : walletLocal) !== false
}

/** What to say when {@link spendingKeyOnlyHere}. */
export const keyOnlyHereText = () => (walletLocal.getItem(SECRET) === storedKey() ? KEY_ONLY_HERE : KEY_ONLY_IN_TAB)

/** Said of a key that the passkey makes in an older way, which another browser may not look for. */
export const OLDER_KEY =
  'The key to your spending account is of an older kind, and another browser may not find it again with your passkey. Do not keep much money there.'

/**
 * What to say of the spending key before an address on its account is given away
 * with real money, or null when the passkey or the 12 words make that very key
 * again anywhere (keepableSpendingAccount).
 */
export const keyMayBeLostText = (): string | null =>
  spendingKeyOnlyHere() ? keyOnlyHereText() : keepableSpendingAccount() ? null : OLDER_KEY

/** Whether this wallet was recovered from its 12 words, and so has no passkey here to approve with. */
export function hasNoPasskeyHere(): boolean {
  return hasWindow() && walletLocal.getItem(KEY_ID) === PHRASE_KEY_ID
}

/** Said of such a wallet before the buttons that put money in or take it out, as each asks for the passkey. */
export const NO_PASSKEY_HERE =
  'This wallet was recovered from its 12 words and has no passkey here, so it cannot put money in or take it out yet.'

/**
 * Whether the spending account is not known here until the passkey has been
 * used: this browser has the wallet's passkey, and neither the key nor its
 * address. False when a passkey would not bring the key back either.
 */
export function needsPasskeyForSpending(): boolean {
  if (!hasWindow() || storedKey() || walletLocal.getItem(PUBKEY)) return false
  const keyId = walletLocal.getItem(KEY_ID)
  return !!keyId && keyId !== PHRASE_KEY_ID && !['random', 'phrase'].includes(getFeePayerMode() ?? '')
}

/**
 * The diagnostic record from the last time {@link ensureFeePayer} ran in this
 * session — which candidates were derived, which existed on-chain, and whether
 * a PRF ceremony was attempted/failed. Falls back to the persisted copy in
 * sessionStorage so a Settings page opened after the establishing call (e.g. a
 * fresh render of the same tab) can still show it. Returns null before
 * {@link ensureFeePayer} has run at least once this session.
 */
export function getFeePayerDiagnostics(): FeePayerDiagnostics | null {
  if (cachedDiagnostics) return cachedDiagnostics
  if (!hasWindow()) return null
  const raw = walletSession.getItem(DIAGNOSTICS)
  if (!raw) return null
  try {
    return JSON.parse(raw) as FeePayerDiagnostics
  } catch {
    return null
  }
}

/**
 * True when the active fee-payer is a silent PRF→legacy downgrade: a PRF
 * ceremony was attempted but did not produce a usable key, and legacy is what
 * ended up chosen. A wallet in this state will NOT reproduce the same
 * fee-payer address on a PRF-capable device (issue #629).
 */
export function isFeePayerPrfDowngrade(diagnostics: FeePayerDiagnostics | null = getFeePayerDiagnostics()): boolean {
  if (!diagnostics) return false
  return diagnostics.prfAttempted && diagnostics.prfOutcome !== 'success' && (diagnostics.chosenMode === 'legacy' || diagnostics.chosenMode === 'random')
}

/** Render a diagnostics record as plain text suitable for pasting into a bug report. */
export function formatFeePayerDiagnostics(diagnostics: FeePayerDiagnostics): string {
  const lines = [
    `Veil fee-payer diagnostics — ${diagnostics.at}`,
    `Chosen: ${diagnostics.chosenMode} (${diagnostics.chosenPublicKey})`,
    `PRF: ${diagnostics.prfAttempted ? diagnostics.prfOutcome ?? 'unknown' : 'not attempted'}${diagnostics.prfError ? ` — ${diagnostics.prfError}` : ''}`,
    `Probe: ${diagnostics.probed ? 'ran' : 'skipped (mode already pinned)'}`,
    'Candidates:',
    ...diagnostics.candidates.map((c) => `  - ${c.mode}: ${c.publicKey} [${c.status}]`),
  ]
  return lines.join('\n')
}

/**
 * Establish the fee-payer for this session, deriving it if necessary. Idempotent
 * and memoised — the interactive PRF assertion runs at most once per cold
 * session. Call this at session entry points (wallet create, recover, unlock,
 * dashboard mount) so later synchronous {@link peekFeePayerSecret} reads succeed.
 *
 * A wallet that is being made now always gets a key. For any other, there is
 * none, rather than the wrong one, when the passkey was not used or Stellar
 * cannot say which account it had: null for a passive call, and an error that
 * says why after a tap.
 *
 * @param evaluator injectable PRF ceremony, for tests / non-browser platforms.
 */
export async function ensureFeePayer(
  evaluator?: PrfEvaluator,
  options: {
    /**
     * True when this call is not the result of a tap: a page loading, an
     * effect running. Mobile browsers refuse a passkey prompt then, so a
     * failure says nothing about the passkey, and a passive call must never
     * answer it by creating a key. It returns null and leaves the tap-driven
     * "Set up fee-payer" to ask properly.
     */
    passive?: boolean
    /** True when this network's wallet is being made now, so it cannot have had a key before. */
    newHere?: boolean
  } = {},
): Promise<Keypair | null> {
  if (!hasWindow()) return cached
  // The idle lock empties the session and not this memory, and another tab may have opened another wallet meanwhile.
  // Only the key that is stored now is the wallet's. Any other is dropped, and the key is made or read again.
  if (cached && storedKey() === cached.secret()) return cached
  cached = null

  const existing = peekFeePayerSecret()
  const aboutOther = !existing && pinIsAboutOther(options.newHere === true)
  const pinned = aboutOther ? null : getFeePayerMode()

  // Fast path: the session already holds a secret under a pinned mode → reuse it
  // with no prompt. Still records a diagnostics entry (unless one from a fuller
  // run already exists this session) so Settings has something to show even
  // though no new derivation/probe happened.
  if (existing && pinned) {
    cached = Keypair.fromSecret(existing)
    if (!getFeePayerDiagnostics()) {
      setDiagnostics({
        at: new Date().toISOString(),
        prfAttempted: false,
        prfOutcome: null,
        probed: false,
        candidates: [{ mode: pinned, publicKey: cached.publicKey(), status: 'not-probed' }],
        chosenMode: pinned,
        chosenPublicKey: cached.publicKey(),
      })
    }
    return cached
  }

  const credentialId = walletLocal.getItem(KEY_ID)
  const stored = existing ? Keypair.fromSecret(existing) : null
  if (!credentialId || credentialId === PHRASE_KEY_ID || (stored && stored.publicKey() !== legacyAddress(credentialId))) {
    // No passkey to derive a key from: none is registered yet, or the wallet
    // came back from its phrase. The persisted secret is the only right one,
    // and without it the answer is no key, not another. The same for a stored
    // key that is not the legacy one: its mode went with the other network's
    // wallet, and it may be the only copy.
    cached = stored
    return cached
  }

  // The legacy key with no pinned mode is a wallet from before modes existed,
  // and its G-address may be funded. Treat it as pinned so no PRF ceremony runs
  // and the address cannot move.
  const effectiveMode: FeePayerMode | null = pinned ?? (existing ? 'legacy' : null)

  const candidates: Array<{ mode: FeePayerMode; kp: Keypair }> = []

  let prfAttempted = false
  let prfOutcome: FeePayerDiagnostics['prfOutcome'] = null
  let prfError: string | undefined

  if (effectiveMode !== 'legacy' && effectiveMode !== 'random') {
    prfAttempted = true
    try {
      const prf = await evaluateFeePayerPrf(credentialId, undefined, evaluator)
      if (prf && prf.length >= 32) {
        // Mobile uses the PRF output directly; the web used to HKDF it. Same
        // passkey, same PRF output, different seed — which is why a wallet
        // created on the phone resolved to a different (unfunded) G-address
        // here. Both are derived so whichever one actually exists can win.
        candidates.push({ mode: 'prf-raw', kp: Keypair.fromRawEd25519Seed(Buffer.from(prf.subarray(0, 32))) })
        const hkdf = await deriveFeePayerSeedFromPrf(prf)
        candidates.push({ mode: 'prf-hkdf', kp: Keypair.fromRawEd25519Seed(Buffer.from(hkdf)) })
        prfOutcome = 'success'
      } else {
        // Authenticator did not surface a PRF result — unsupported, not an error.
        prfOutcome = 'unavailable'
      }
    } catch (err) {
      // PRF cancelled/unsupported → probe legacy candidate below in case an
      // existing funded legacy account exists on-chain.
      prfOutcome = 'error'
      prfError = err instanceof Error ? err.message : String(err)
    }
  }

  // Include the legacy candidate so existing wallets funded under the credential-ID
  // scheme are discovered on-chain and not stranded. A wallet that is being made now
  // is not one of those, so its key is the passkey's or a random one.
  if (!options.newHere || effectiveMode === 'legacy') candidates.push({ mode: 'legacy', kp: await deriveFeePayerKeypair(credentialId) })

  // If the wallet was pinned, honour that exactly — moving a funded account
  // because a probe failed would be worse than a failed probe.
  let chosen: { mode: FeePayerMode; kp: Keypair }
  let probed = false
  let probeResults: FeePayerCandidateResult[] | null = null
  let unsure = false

  if (effectiveMode) {
    if (effectiveMode === 'random' && existing) {
      chosen = { mode: 'random', kp: Keypair.fromSecret(existing) }
    } else {
      const pinnedCandidate = candidates.find((c) => c.mode === effectiveMode)
      if (!pinnedCandidate) {
        // The wallet is pinned to a key that could not be produced this time:
        // the passkey prompt was blocked or dismissed, or a random key is no
        // longer in storage. This used to fall through to `candidates[0]`,
        // which is the legacy key, and then PIN it. So one blocked prompt
        // moved the wallet to a different, empty address for good, and the
        // money stayed on the real one. iOS Safari blocks every passkey prompt
        // that does not come from a tap, and this runs on page load, so it hit
        // iPhone users within hours of creating a wallet (2026-11-19).
        //
        // No key is better than the wrong key. Nothing is pinned and nothing
        // is stored; the caller shows "Set up fee-payer", and the tap that
        // follows is a gesture the browser will allow.
        return null
      }
      chosen = pinnedCandidate
    }
  } else if (aboutOther && !options.newHere && getNetwork().name === 'mainnet') {
    // Only the address that is kept here spoke against the pin, so only its own
    // key will do, whichever of the passkey's accounts Stellar has.
    const own = candidates.find((c) => c.kp.publicKey() === walletLocal.getItem(PUBKEY))
    if (own) {
      chosen = own
    } else if (options.passive || prfOutcome === 'success') {
      // Not asked properly yet, or this passkey does not make that one. Then
      // its key was another, and it is gone, as the pin says.
      return null
    } else {
      throw new Error(prfOutcome === 'error' ? PASSKEY_NOT_USED : PASSKEY_GAVE_NONE)
    }
  } else {
    probed = true
    const picked = await pickFundedCandidate(candidates)
    probeResults = picked.results
    unsure = !options.newHere && probeResults.some((r) => r.status === 'network-error')
    if (unsure) {
      // Stellar did not say whether one of the accounts this passkey may have
      // is there. Another one would be empty, and pinning it would keep the
      // wallet on it, so its money would look gone. No key is better, until
      // Stellar answers, than any but the one of the address that is kept here.
      // A wallet that is being made now cannot have had one.
      // Not the legacy one: its key is stored for good, which would settle it.
      const kept = candidates.find((c) => c.mode !== 'legacy' && c.kp.publicKey() === walletLocal.getItem(PUBKEY))
      if (kept) {
        chosen = kept
      } else if (options.passive) {
        return null
      } else {
        throw new Error('Veil could not reach Stellar. Check your connection and try again.')
      }
    } else if (picked.chosen) {
      // An existing funded account was found on-chain (e.g. legacy or PRF variant).
      // Honour the existing account so no user funds or trustlines are stranded.
      chosen = picked.chosen
    } else {
      // Genuinely new wallet (none of the candidate accounts exist on-chain).
      // If PRF succeeded, default to prf-raw (passkey-bound).
      // If PRF failed or was unsupported, do NOT derive a spending key from the
      // public credential ID. Generate a fresh random keypair instead (matching mobile).
      const prfCandidate = candidates.find((c) => c.mode === 'prf-raw' || c.mode === 'prf-hkdf')
      if (prfCandidate) {
        chosen = prfCandidate
      } else if (options.passive && (prfOutcome === 'error' || madeByPasskey())) {
        // The passkey was asked while the page was loading and the browser
        // refused, as iOS Safari always does without a tap. That says nothing
        // about whether this passkey can do PRF, so it is not a reason to give
        // the wallet a random key that lives only in this browser's storage.
        // Leave it unset; the "Set up fee-payer" tap asks again properly.
        return null
      } else if (!options.newHere && (prfOutcome === 'error' || madeByPasskey())) {
        // The same after a tap: the prompt was closed, or it failed. This wallet
        // may well have the account that its passkey makes, and a random key in
        // its place would show an empty one. A passkey that cannot make one
        // answers without it, which is no error, unless it made one before.
        throw new Error(prfOutcome === 'error' ? PASSKEY_NOT_USED : PASSKEY_GAVE_NONE)
      } else {
        chosen = { mode: 'random', kp: Keypair.random() }
      }
    }
  }

  // The passkey and the network took a while, and another tab may have stored a key meanwhile.
  const now = storedKey()
  if (now && now !== existing) return ensureFeePayer(evaluator, options)

  cached = chosen.kp
  // One pin serves both networks. When they differ it is mainnet's: testnet's key is found without it.
  // None is set while Stellar cannot say which account it is, so the next time asks again.
  if (!unsure && (!aboutOther || getNetwork().name === 'mainnet')) localStorage.setItem(MODE, chosen.mode)
  keepKey(walletSession, chosen.kp, chosen.mode)
  // Only the legacy and random variants cannot be re-derived purely from the passkey,
  // so they are persisted in localStorage; PRF seeds stay session-scoped (ADR 0003, C3).
  if (chosen.mode === 'legacy' || chosen.mode === 'random') {
    keepKey(walletLocal, chosen.kp, chosen.mode)
  }

  const finalCandidates: FeePayerCandidateResult[] = probeResults
    ?? candidates.map((c) => ({ mode: c.mode, publicKey: c.kp.publicKey(), status: 'not-probed' as const }))
  if (chosen.mode === 'random' && !finalCandidates.some((c) => c.mode === 'random')) {
    finalCandidates.push({ mode: 'random', publicKey: chosen.kp.publicKey(), status: 'not-probed' })
  }

  setDiagnostics({
    at: new Date().toISOString(),
    prfAttempted,
    prfOutcome,
    prfError,
    probed,
    candidates: finalCandidates,
    chosenMode: chosen.mode,
    chosenPublicKey: chosen.kp.publicKey(),
  })

  return chosen.kp
}

/**
 * Make way for the wallet being recovered. Call it before that one is stored.
 * What another wallet left goes. When `address` is the wallet that is already
 * here, a random key stays, as it has no other copy, and so does the pinned
 * mode, which the other network goes by too. Returns whether the key stayed.
 */
export function makeWayFor(address: string): boolean {
  // So does the key of another wallet's 12 words, wherever a copy of it is (lib/phraseSigner.ts).
  for (const s of [walletSession, walletLocal]) s.removeItem('invisible_wallet_recovery_private_key')
  const store = [walletLocal, walletSession].find((s) => s.getItem(ADDRESS) === address && isRandom(s))
  if (!store) {
    resetFeePayer()
    return false
  }
  cached = Keypair.fromSecret(store.getItem(SECRET)!)
  for (const s of [walletSession, walletLocal]) keepKey(s, cached, 'random')
  return true
}

/**
 * Take the spending key made from a wallet's recovery phrase, in place of
 * whatever another wallet left on this device. Kept in localStorage, as there
 * is no passkey to derive it from again. `asTyped`: it is the one the phrase
 * gave before its spaces were evened out (phraseSpendingKey in lib/recovery.ts).
 */
export function adoptPhraseFeePayer(key: Keypair, { asTyped = false } = {}): void {
  resetFeePayer()
  cached = key
  localStorage.setItem(MODE, 'phrase' satisfies FeePayerMode)
  for (const store of [walletSession, walletLocal]) keepKey(store, key, asTyped ? 'phrase-as-typed' : 'phrase')
}

/** What a retry did, or why it could not. */
export type PrfRetryResult =
  | {
      ok: true
      mode: 'prf-raw' | 'prf-hkdf'
      publicKey: string
      previousPublicKey: string
      /** True when the adopted account already existed on chain: an account that was found, not made. */
      foundOnChain?: boolean
    }
  | { ok: false; reason: 'already-prf' | 'no-passkey' | 'cancelled' | 'unsupported' | 'funded' | 'network' | 'not-kept'; message: string; detail?: string }

/**
 * Derive the fee payer from the passkey again, after a ceremony that did not
 * produce a PRF output the first time.
 *
 * `ensureFeePayer` cannot do this on its own. Once a wallet is pinned to
 * `random` it never asks the authenticator again (by design — re-deriving
 * silently would move the address out from under a funded account), so a
 * person who dismissed the passkey sheet once is pinned to a key no other
 * device can reproduce, with no way back. That is what this is for, and it is
 * deliberately only reachable from a button: iOS and Android both require a
 * user gesture for WebAuthn, and a ceremony started from a mount effect fails
 * with exactly the `NotAllowedError` that creates this state.
 *
 * The refusal that matters is `funded`. If the current fee payer holds
 * anything, adopting the derived key would overwrite the only copy of the
 * secret that can reach it — the account is not passkey-derived, which is
 * the whole problem — and the balance would be beyond reach of every future
 * install. So the move is offered only on an empty account, and refused
 * otherwise rather than done and reported. An empty one may have been given to
 * somebody already, so its key is kept (lib/oldKeys.ts), and without that
 * nothing changes.
 */
export async function retryPrfFeePayer(evaluator?: PrfEvaluator): Promise<PrfRetryResult> {
  if (!hasWindow()) return { ok: false, reason: 'network', message: 'Not available here.' }

  const pinned = getFeePayerMode()
  if (pinned === 'prf-raw' || pinned === 'prf-hkdf') {
    return { ok: false, reason: 'already-prf', message: 'This wallet already derives its fee payer from your passkey.' }
  }

  const credentialId = walletLocal.getItem(KEY_ID)
  if (!credentialId || credentialId === PHRASE_KEY_ID) {
    return { ok: false, reason: 'no-passkey', message: 'No passkey is registered in this browser.' }
  }

  const existing = peekFeePayerSecret()
  if (!existing) {
    return { ok: false, reason: 'no-passkey', message: 'There is no fee payer on this device to replace.' }
  }
  const current = Keypair.fromSecret(existing)

  // Ask the authenticator. A dismissed sheet lands here as an error, and is
  // reported as a cancellation rather than as "this device cannot do PRF" —
  // the two need different answers from the person reading it.
  let prf: Uint8Array | null = null
  try {
    prf = await evaluateFeePayerPrf(credentialId, undefined, evaluator)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const cancelled = err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'AbortError')
    return {
      ok: false,
      reason: cancelled ? 'cancelled' : 'unsupported',
      message: cancelled
        ? 'The passkey prompt was dismissed, so nothing changed. Tap again and complete it.'
        : 'This authenticator did not return a PRF result, so the fee payer cannot be derived from it.',
      detail: message,
    }
  }
  if (!prf || prf.length < 32) {
    return {
      ok: false,
      reason: 'unsupported',
      message: 'This authenticator does not support the PRF extension, so the fee payer cannot be derived from it.',
    }
  }

  // The passkey makes two possible keys, one for each way this wallet has ever
  // turned a PRF output into a seed. Which one a given wallet uses is not
  // something to guess: the ledger knows which account exists.
  const rawKey = Keypair.fromRawEd25519Seed(Buffer.from(prf.subarray(0, 32)))
  const hkdfKey = Keypair.fromRawEd25519Seed(Buffer.from(await deriveFeePayerSeedFromPrf(prf)))
  for (const [mode, key] of [['prf-raw', rawKey], ['prf-hkdf', hkdfKey]] as const) {
    if (key.publicKey() === current.publicKey()) {
      // Nothing to move; just record the mode so the ceremony is not repeated.
      localStorage.setItem(MODE, mode)
      keepKey(walletSession, key, mode)
      return { ok: true, mode, publicKey: key.publicKey(), previousPublicKey: current.publicKey() }
    }
  }

  const { horizonUrl } = getNetwork()
  /** true: exists. false: Horizon says there is no such account. null: could not tell. */
  const exists = async (publicKey: string): Promise<boolean | null> => {
    try {
      const res = await fetch(`${horizonUrl}/accounts/${publicKey}`)
      if (res.status === 404) return false
      return res.ok ? true : null
    } catch {
      return null
    }
  }

  // Refuse rather than strand. An account that does not exist on chain holds
  // nothing, and is the only case where swapping the key costs nothing.
  // Unknown must count as funded: the answer decides whether a key that may
  // control money is overwritten.
  const currentExists = await exists(current.publicKey())
  if (currentExists === null) {
    return { ok: false, reason: 'network', message: 'Could not reach the network to check the current fee payer. Nothing was changed.' }
  }

  if (currentExists) {
    return {
      ok: false,
      reason: 'funded',
      message:
        'The current fee payer exists on chain, so replacing its key here would put whatever it holds beyond reach. '
        + 'Move its balance out first, then try again.',
      detail: current.publicKey(),
    }
  }

  // The current account is empty. If the passkey already has an account on
  // chain, that is this wallet's real spending account and the one to go back
  // to: a wallet pushed onto another address by a blocked passkey prompt left
  // its money there (2026-11-19, iOS Safari). With neither on chain this is a
  // wallet that never had one, and prf-raw is the default.
  const rawExists = await exists(rawKey.publicKey())
  const hkdfExists = rawExists === true ? false : await exists(hkdfKey.publicKey())
  if (rawExists === null || hkdfExists === null) {
    return { ok: false, reason: 'network', message: 'Could not reach the network to look for your spending account. Nothing was changed.' }
  }
  const adoptedMode: 'prf-raw' | 'prf-hkdf' = !rawExists && hkdfExists ? 'prf-hkdf' : 'prf-raw'
  const derived = adoptedMode === 'prf-hkdf' ? hkdfKey : rawKey
  const foundOnChain = rawExists || hkdfExists

  if (!keepOldKey(current)) {
    return { ok: false, reason: 'not-kept', message: 'This browser could not write down the key of the address in use now, so nothing was changed.' }
  }

  cached = derived
  localStorage.setItem(MODE, adoptedMode)
  keepKey(walletSession, derived, adoptedMode)
  // A PRF seed is re-derivable from the passkey, so it must not be left in
  // localStorage the way the random key it replaces was (ADR 0003, C3).
  dropKey(walletLocal)

  setDiagnostics({
    at: new Date().toISOString(),
    prfAttempted: true,
    prfOutcome: 'success',
    probed: true,
    candidates: [
      { mode: pinned ?? 'random', publicKey: current.publicKey(), status: 'not-found' },
      { mode: 'prf-raw', publicKey: rawKey.publicKey(), status: rawExists ? 'exists' : 'not-found' },
      {
        mode: 'prf-hkdf',
        publicKey: hkdfKey.publicKey(),
        status: rawExists ? 'not-probed' : hkdfExists ? 'exists' : 'not-found',
      },
    ],
    chosenMode: adoptedMode,
    chosenPublicKey: derived.publicKey(),
  })

  return {
    ok: true,
    mode: adoptedMode,
    publicKey: derived.publicKey(),
    previousPublicKey: current.publicKey(),
    foundOnChain,
  }
}

/** Cache + persist a diagnostics record (sessionStorage — metadata only, no secret). */
function setDiagnostics(diagnostics: FeePayerDiagnostics): void {
  cachedDiagnostics = diagnostics
  walletSession.setItem(DIAGNOSTICS, JSON.stringify(diagnostics))
}

/**
 * Pick the candidate whose account already exists on-chain.
 *
 * The variants are all deterministic, so the only question is which one this
 * wallet was actually created with — and the ledger already knows. Probing beats
 * guessing: guessing wrong strands the user on an unfunded fee-payer with no
 * error message and no way to pay the fee that would fix it.
 *
 * Stops at the first hit — the remaining candidates are recorded as
 * `not-probed` rather than checked, so a genuinely new wallet still only costs
 * up to 3 requests. Returns a null `chosen` when none exist (a genuinely new
 * wallet), leaving the caller to take the first candidate — prf-raw, which is
 * what mobile produces, so a wallet created here stays recoverable there.
 */
async function pickFundedCandidate(
  candidates: Array<{ mode: FeePayerMode; kp: Keypair }>,
): Promise<{ chosen: { mode: FeePayerMode; kp: Keypair } | null; results: FeePayerCandidateResult[] }> {
  const { horizonUrl } = getNetwork()
  const results: FeePayerCandidateResult[] = []
  let chosen: { mode: FeePayerMode; kp: Keypair } | null = null

  for (const candidate of candidates) {
    if (chosen) {
      results.push({ mode: candidate.mode, publicKey: candidate.kp.publicKey(), status: 'not-probed' })
      continue
    }
    try {
      const res = await fetch(`${horizonUrl}/accounts/${candidate.kp.publicKey()}`)
      if (res.ok) {
        results.push({ mode: candidate.mode, publicKey: candidate.kp.publicKey(), status: 'exists' })
        chosen = candidate
      } else {
        // Only a 404 says that the account is not there. Asked too often (429) or a fault says nothing about it.
        results.push({ mode: candidate.mode, publicKey: candidate.kp.publicKey(), status: res.status === 404 ? 'not-found' : 'network-error' })
      }
    } catch {
      // Network trouble — try the next rather than claiming this one is absent.
      results.push({ mode: candidate.mode, publicKey: candidate.kp.publicKey(), status: 'network-error' })
    }
  }
  return { chosen, results }
}

/**
 * Drop the in-memory + session copies of the fee-payer (call on inactivity
 * lock). For a PRF-mode wallet nothing recoverable remains afterwards — the seed
 * is re-derived from the passkey on the next {@link ensureFeePayer}. Legacy
 * and random fallback wallets still have their seed in localStorage, so unlock
 * restores it without a prompt.
 */
export function clearFeePayer(): void {
  cached = null
  if (!hasWindow()) return
  dropKey(walletSession)
}

/**
 * Full teardown (logout / wipe): drop every copy of the fee-payer, including the
 * pinned mode and the legacy localStorage seed.
 */
export function resetFeePayer(): void {
  cached = null
  cachedDiagnostics = null
  if (!hasWindow()) return
  dropKey(walletSession)
  walletSession.removeItem(DIAGNOSTICS)
  dropKey(walletLocal)
  localStorage.removeItem(MODE)
}
