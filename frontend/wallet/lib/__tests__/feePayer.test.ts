/**
 * @jest-environment jsdom
 *
 * Tests for the fee-payer accessor (lib/feePayer.ts) — the single source of
 * truth for the sponsor key (ADR 0003). jsdom gives us localStorage /
 * sessionStorage; we install Node's real WebCrypto so the HKDF derivations run.
 * The PRF ceremony is injected, so no authenticator is needed.
 */

import { webcrypto } from 'crypto'
import { TextEncoder, TextDecoder } from 'util'

Object.defineProperty(globalThis, 'crypto', {
  value: webcrypto,
  configurable: true,
  writable: true,
})
// jsdom does not provide these globals; @stellar/stellar-sdk needs them at import.
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Keypair } from '@stellar/stellar-sdk'
import type { PrfEvaluator } from '@veil/prf'
import {
  PHRASE_KEY_ID,
  adoptPhraseFeePayer,
  ensureFeePayer,
  peekFeePayerSecret,
  getFeePayerMode,
  keepableSpendingAccount,
  spendingKeyOnlyHere,
  needsPasskeyForSpending,
  clearFeePayer,
  resetFeePayer,
  retryPrfFeePayer,
} from '../feePayer'
import { deriveFeePayerKeypair } from '../deriveFeePayer'
import { getNetworkName, namespaceKey } from '../network'
import { oldKeys } from '../oldKeys'

const KEY_ID = 'invisible_wallet_key_id'
const SECRET = 'veil_signer_secret'
const CRED = 'QUJDRA' // base64url, arbitrary but valid credential id

const withPrf: PrfEvaluator = async () => new Uint8Array(32).fill(7)
const noPrf: PrfEvaluator = async () => null

beforeEach(() => {
  resetFeePayer() // clears the module-level cache + storage
  localStorage.clear()
  sessionStorage.clear()
  // Stellar knows none of the accounts, unless a test says otherwise.
  global.fetch = jest.fn(async () => ({ ok: false, status: 404 })) as unknown as typeof fetch
})

describe('fresh wallet with PRF (secure path)', () => {
  it('pins prf mode and keeps the seed in sessionStorage only (C2 + C3)', async () => {
    localStorage.setItem(KEY_ID, CRED)

    const kp = await ensureFeePayer(withPrf)

    expect(kp).not.toBeNull()
    // 'prf-raw' = PRF output used directly, matching the mobile app so the
    // same passkey yields the same fee-payer on both clients.
    expect(getFeePayerMode()).toBe('prf-raw')
    // C3: the seed is NOT in localStorage…
    expect(localStorage.getItem(SECRET)).toBeNull()
    // …only in sessionStorage (cleared on lock / tab close).
    expect(sessionStorage.getItem(SECRET)).toBe(kp!.secret())
    // C2: the address is PRF-derived, NOT the credential-ID derivation.
    const legacy = await deriveFeePayerKeypair(CRED)
    expect(kp!.publicKey()).not.toBe(legacy.publicKey())
  })

  it('re-derives the same address on a cold session (post-lock), no persistence leak', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const kp1 = await ensureFeePayer(withPrf)

    clearFeePayer() // simulate inactivity lock: cache + session cleared, mode pinned
    expect(peekFeePayerSecret()).toBeNull() // nothing recoverable at rest

    const kp2 = await ensureFeePayer(withPrf) // cold session → PRF re-derivation
    expect(kp2!.publicKey()).toBe(kp1!.publicKey()) // deterministic
    expect(sessionStorage.getItem(SECRET)).toBe(kp2!.secret())
  })
})

describe('fallback when PRF is unavailable', () => {
  it('falls back to a random keypair for a fresh wallet (not derived from public credential ID)', async () => {
    localStorage.setItem(KEY_ID, CRED)

    const kp = await ensureFeePayer(noPrf)

    expect(getFeePayerMode()).toBe('random')
    const legacy = await deriveFeePayerKeypair(CRED)
    expect(kp!.publicKey()).not.toBe(legacy.publicKey()) // not derived from public credential ID
    expect(localStorage.getItem(SECRET)).toBe(kp!.secret()) // local persistence so gas wallet works
    expect(sessionStorage.getItem(SECRET)).toBe(kp!.secret())
  })

  it('preserves an existing legacy account if funded on-chain when PRF is unavailable', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const legacy = await deriveFeePayerKeypair(CRED)

    // Mock fetch to simulate that legacy.publicKey() exists on-chain
    const originalFetch = globalThis.fetch
    globalThis.fetch = jest.fn(async (url: RequestInfo | URL) => {
      if (typeof url === 'string' && url.includes(legacy.publicKey())) {
        return { ok: true, status: 200 } as Response
      }
      return { ok: false, status: 404 } as Response
    })

    try {
      const kp = await ensureFeePayer(noPrf)
      expect(getFeePayerMode()).toBe('legacy')
      expect(kp!.publicKey()).toBe(legacy.publicKey())
      expect(localStorage.getItem(SECRET)).toBe(legacy.secret())
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('preserves an existing legacy account if funded on-chain even when PRF is available', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const legacy = await deriveFeePayerKeypair(CRED)

    // Mock fetch: PRF candidates 404, legacy exists on-chain
    const originalFetch = globalThis.fetch
    globalThis.fetch = jest.fn(async (url: RequestInfo | URL) => {
      if (typeof url === 'string' && url.includes(legacy.publicKey())) {
        return { ok: true, status: 200 } as Response
      }
      return { ok: false, status: 404 } as Response
    })

    try {
      const kp = await ensureFeePayer(withPrf)
      expect(getFeePayerMode()).toBe('legacy')
      expect(kp!.publicKey()).toBe(legacy.publicKey())
      expect(localStorage.getItem(SECRET)).toBe(legacy.secret())
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('pre-existing wallet stays legacy (no address move)', () => {
  it('does not run PRF when a secret is already persisted', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const legacy = await deriveFeePayerKeypair(CRED)
    localStorage.setItem(SECRET, legacy.secret()) // pre-upgrade state

    let prfCalled = false
    const spyingPrf: PrfEvaluator = async () => {
      prfCalled = true
      return new Uint8Array(32).fill(9)
    }

    const kp = await ensureFeePayer(spyingPrf)

    expect(prfCalled).toBe(false)
    expect(getFeePayerMode()).toBe('legacy')
    expect(kp!.publicKey()).toBe(legacy.publicKey()) // funded G-address preserved
  })

  it('reuses a pinned legacy secret with no derivation at all', async () => {
    const legacy = Keypair.random()
    localStorage.setItem(KEY_ID, CRED)
    localStorage.setItem(SECRET, legacy.secret())
    localStorage.setItem('veil_feepayer_mode', 'legacy')

    let prfCalled = false
    const kp = await ensureFeePayer(async () => {
      prfCalled = true
      return null
    })

    expect(prfCalled).toBe(false)
    expect(kp!.secret()).toBe(legacy.secret())
  })
})

describe('a key in memory', () => {
  // Breaks: after the idle lock this tab goes on with the wallet before, while deposits are aimed at the one that is open now.
  it('is dropped once another tab has opened another wallet', async () => {
    localStorage.setItem('invisible_wallet_key_id', 'QUJDRA')
    const prf: PrfEvaluator = async () => new Uint8Array(32).fill(7)
    const before = await ensureFeePayer(prf)
    // The idle lock, and then the other tab.
    sessionStorage.clear()
    const other = Keypair.random()
    localStorage.setItem('invisible_wallet_key_id', 'recovery')
    localStorage.setItem('veil_feepayer_mode', 'phrase')
    localStorage.setItem('veil_signer_secret', other.secret())
    localStorage.setItem('veil_signer_public_key', other.publicKey())
    expect(before?.publicKey()).not.toBe(other.publicKey())
    expect((await ensureFeePayer(prf))?.publicKey()).toBe(other.publicKey())
  })
})

describe('clearFeePayer', () => {
  it('leaves a legacy wallet recoverable (unlock without a prompt)', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const legacy = await deriveFeePayerKeypair(CRED)
    localStorage.setItem(SECRET, legacy.secret())
    localStorage.setItem('veil_feepayer_mode', 'legacy')

    await ensureFeePayer(noPrf) // legacy

    clearFeePayer()

    // legacy seed is still in localStorage, so peek restores it
    expect(peekFeePayerSecret()).toBe(legacy.secret())
    expect(peekFeePayerSecret()).not.toBeNull()
  })

  it('leaves a random fallback wallet recoverable (unlock without a prompt)', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const kp = await ensureFeePayer(noPrf) // random
    expect(getFeePayerMode()).toBe('random')

    clearFeePayer()

    expect(peekFeePayerSecret()).toBe(kp!.secret())
    expect(peekFeePayerSecret()).not.toBeNull()
  })
})

describe('cross-platform key agreement (issue #682 acceptance criterion)', () => {
  it('derives the same fee-payer address as the mobile app for the same PRF output', async () => {
    // 'prf-raw' uses the PRF output directly as the Ed25519 seed (no HKDF) —
    // see the comment on FeePayerMode. That means web and mobile MUST produce
    // byte-identical addresses for the same passkey, or a user's fee payer
    // (and the funds/trustlines it needs to pay for) differs per device.
    //
    // This fixture (PRF output = 32 bytes of 0x07) and its expected address are
    // pinned identically in frontend/mobile/lib/__tests__/passkeyWallet.test.ts
    // ("PRF_FIXTURE_PUBLIC_KEY"). If either side's derivation ever changes
    // (e.g. someone "helpfully" adds an HKDF step to match the legacy path),
    // this test and its mobile twin diverge instead of silently drifting.
    const GOLDEN_PRF_OUTPUT = new Uint8Array(32).fill(7)
    const GOLDEN_FEE_PAYER_ADDRESS = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57'

    localStorage.setItem(KEY_ID, CRED)
    const kp = await ensureFeePayer(async () => GOLDEN_PRF_OUTPUT)

    expect(getFeePayerMode()).toBe('prf-raw')
    expect(kp!.publicKey()).toBe(GOLDEN_FEE_PAYER_ADDRESS)
  })
})

/**
 * Getting out of the random fallback.
 *
 * A dismissed passkey sheet lands a wallet on `random`, which `ensureFeePayer`
 * then pins and never revisits - deliberately, because silently re-deriving
 * would move the address out from under a funded account. That left the person
 * who tapped "cancel" once with no way back at all, which is what this path is
 * for. It only ever runs from a tap, because both mobile platforms refuse a
 * WebAuthn ceremony without a user gesture.
 */
describe('recovering from a cancelled PRF ceremony', () => {
  const missing = async () => ({ ok: false, status: 404 }) as unknown as Response

  it('adopts the passkey-derived key when the random account is empty', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const random = await ensureFeePayer(noPrf)
    expect(getFeePayerMode()).toBe('random')
    expect(localStorage.getItem(SECRET)).toBe(random!.secret())

    const originalFetch = globalThis.fetch
    globalThis.fetch = jest.fn(missing)
    try {
      const result = await retryPrfFeePayer(withPrf)
      expect(result.ok).toBe(true)
      expect(getFeePayerMode()).toBe('prf-raw')
      if (result.ok) expect(result.publicKey).not.toBe(random!.publicKey())
      // C3 again: a PRF seed is re-derivable, so the localStorage copy the
      // random key needed must not be left behind.
      expect(localStorage.getItem(SECRET)).toBeNull()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('keeps the key of the address used before, and changes nothing when it cannot', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const random = (await ensureFeePayer(noPrf))!
    const write = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    expect(await retryPrfFeePayer(withPrf)).toMatchObject({ ok: false, reason: 'not-kept' })
    write.mockRestore()
    expect(peekFeePayerSecret()).toBe(random.secret())
    expect(localStorage.getItem(SECRET)).toBe(random.secret())
    expect(oldKeys('mainnet')).toEqual([])

    expect((await retryPrfFeePayer(withPrf)).ok).toBe(true)
    expect(oldKeys(getNetworkName()).map((key) => key.publicKey())).toEqual([random.publicKey()])
    resetFeePayer()
    expect(oldKeys(getNetworkName())).toHaveLength(1)
  })

  it('refuses, and changes nothing, when the random account exists on chain', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const random = await ensureFeePayer(noPrf)

    const originalFetch = globalThis.fetch
    globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200 }) as Response)
    try {
      const result = await retryPrfFeePayer(withPrf)
      expect(result).toMatchObject({ ok: false, reason: 'funded' })
      // The key that can reach the balance is still the one on this device.
      expect(getFeePayerMode()).toBe('random')
      expect(localStorage.getItem(SECRET)).toBe(random!.secret())
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('refuses when the network cannot be reached, rather than assuming empty', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const random = await ensureFeePayer(noPrf)

    const originalFetch = globalThis.fetch
    globalThis.fetch = jest.fn(async () => { throw new Error('offline') })
    try {
      const result = await retryPrfFeePayer(withPrf)
      expect(result).toMatchObject({ ok: false, reason: 'network' })
      expect(localStorage.getItem(SECRET)).toBe(random!.secret())
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('reports a dismissed prompt as a cancellation, not as a missing extension', async () => {
    localStorage.setItem(KEY_ID, CRED)
    await ensureFeePayer(noPrf)

    const cancelled = async () => {
      const err = new Error('The request is not allowed by the user agent or the platform in the current context.')
      err.name = 'NotAllowedError'
      throw err
    }
    const result = await retryPrfFeePayer(cancelled)
    expect(result).toMatchObject({ ok: false, reason: 'cancelled' })
    expect(getFeePayerMode()).toBe('random')
  })

  it('says so when the wallet is already on a passkey-derived fee payer', async () => {
    localStorage.setItem(KEY_ID, CRED)
    await ensureFeePayer(withPrf)
    const result = await retryPrfFeePayer(withPrf)
    expect(result).toMatchObject({ ok: false, reason: 'already-prf' })
  })
})

/**
 * A wallet must never move to a different address because a passkey prompt
 * failed.
 *
 * On 2026-11-19 an iPhone user created a wallet in Safari, funded its spending
 * account, and a few hours later the wallet showed a different, empty address.
 * Nothing had been cleared. Safari blocks any passkey prompt that does not come
 * from a tap, the wallet asks for the key while the page loads, and the code
 * that handled the failure took the first other key it had (the legacy one)
 * and pinned it. The money stayed on the real address.
 */
describe('a blocked passkey prompt never moves the wallet to another address', () => {
  const blocked: PrfEvaluator = async () => {
    throw new DOMException('The request is not allowed by the user agent', 'NotAllowedError')
  }

  it('keeps a passkey-derived wallet on its address and pins nothing new', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const first = await ensureFeePayer(withPrf)
    expect(getFeePayerMode()).toBe('prf-raw')

    // A later visit: the session is cold and the prompt is blocked.
    clearFeePayer()
    const later = await ensureFeePayer(blocked)

    expect(later).toBeNull()
    expect(getFeePayerMode()).toBe('prf-raw')
    expect(localStorage.getItem(SECRET)).toBeNull()
    expect(sessionStorage.getItem(SECRET)).toBeNull()

    // And the tap that follows gets the same address back.
    const afterTap = await ensureFeePayer(withPrf)
    expect(afterTap!.publicKey()).toBe(first!.publicKey())
  })

  it('does not fall back to the legacy key, which is what used to be pinned', async () => {
    localStorage.setItem(KEY_ID, CRED)
    await ensureFeePayer(withPrf)
    clearFeePayer()

    await ensureFeePayer(blocked)

    const legacy = await deriveFeePayerKeypair(CRED)
    expect(peekFeePayerSecret()).toBeNull()
    expect(sessionStorage.getItem('veil_signer_public_key')).not.toBe(legacy.publicKey())
    expect(getFeePayerMode()).not.toBe('legacy')
  })

  it('does not replace a random key that has gone missing with the legacy one', async () => {
    localStorage.setItem(KEY_ID, CRED)
    await ensureFeePayer(noPrf)
    expect(getFeePayerMode()).toBe('random')

    // The stored key is gone but the mode is still pinned.
    clearFeePayer()
    localStorage.removeItem(SECRET)
    localStorage.removeItem('veil_signer_public_key')

    expect(await ensureFeePayer(noPrf)).toBeNull()
    expect(getFeePayerMode()).toBe('random')
  })
})

describe('a page load never gives a new wallet a random key', () => {
  const blocked: PrfEvaluator = async () => {
    throw new DOMException('The request is not allowed by the user agent', 'NotAllowedError')
  }

  it('leaves the spending account unset when the prompt was blocked on page load', async () => {
    localStorage.setItem(KEY_ID, CRED)

    expect(await ensureFeePayer(blocked, { passive: true })).toBeNull()
    expect(getFeePayerMode()).toBeNull()
    expect(localStorage.getItem(SECRET)).toBeNull()
  })

  it('then sets it up from the passkey when the user taps', async () => {
    localStorage.setItem(KEY_ID, CRED)
    await ensureFeePayer(blocked, { passive: true })

    const kp = await ensureFeePayer(withPrf)
    expect(kp).not.toBeNull()
    expect(getFeePayerMode()).toBe('prf-raw')
  })

  it('still finds an account that already exists, even on page load', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const legacy = await deriveFeePayerKeypair(CRED)
    const originalFetch = globalThis.fetch
    globalThis.fetch = jest.fn(async (url: RequestInfo | URL) => {
      const found = String(url).endsWith(`/accounts/${legacy.publicKey()}`)
      return { ok: found, status: found ? 200 : 404 } as Response
    })
    try {
      const kp = await ensureFeePayer(blocked, { passive: true })
      expect(kp!.publicKey()).toBe(legacy.publicKey())
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('gives a wallet that is being made now a random key when the prompt of a tap fails', async () => {
    localStorage.setItem(KEY_ID, CRED)
    expect(await ensureFeePayer(blocked, { newHere: true })).not.toBeNull()
    expect(getFeePayerMode()).toBe('random')
  })

  // Breaks: somebody who closes the prompt once is given an empty account in place of the one the passkey makes.
  it.each(['NotAllowedError', 'AbortError', 'UnknownError', 'OperationError', 'Error'])('gives no other wallet one, and opens its own account at the next tap (%s)', async (name) => {
    localStorage.setItem(KEY_ID, CRED)
    await expect(ensureFeePayer(async () => { throw Object.assign(new Error('failed'), { name }) })).rejects.toThrow('Your passkey was not used, so your spending account is not open yet. Try again and approve it.')
    expect(getFeePayerMode()).toBeNull()
    expect(peekFeePayerSecret()).toBeNull()
    expect((await ensureFeePayer(withPrf))!.publicKey()).toBe(Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey())
  })
})

// Breaks: a wallet that comes back while Stellar is down is given an empty account and stays on it, and its money looks gone.
describe('a wallet that comes back while Stellar cannot be asked which account it had', () => {
  const COULD_NOT = 'Veil could not reach Stellar. Check your connection and try again.'
  /** Stellar as it answers for each account in turn: its status, or no answer at all. */
  const stellar = (answer: (account: string) => number | 'nothing') => {
    global.fetch = jest.fn(async (url: string) => {
      const status = answer(String(url).split('/').pop()!)
      if (status === 'nothing') throw new TypeError('Failed to fetch')
      return { ok: status === 200, status }
    }) as unknown as typeof fetch
  }
  const nothingKept = () => {
    expect(getFeePayerMode()).toBeNull()
    expect(peekFeePayerSecret()).toBeNull()
    expect(localStorage.getItem(SECRET)).toBeNull()
  }
  beforeEach(() => localStorage.setItem(KEY_ID, CRED))

  it.each([['does not answer', 'nothing'], ['is asked too often', 429], ['has a fault', 503]] as const)('is given no key when Stellar %s, and its own once Stellar answers', async (_how, answer) => {
    const own = await deriveFeePayerKeypair(CRED)
    for (const prf of [withPrf, noPrf]) {
      stellar(() => answer)
      await expect(ensureFeePayer(prf)).rejects.toThrow(COULD_NOT)
      nothingKept()
      expect(await ensureFeePayer(prf, { passive: true })).toBeNull()
      nothingKept()
    }
    stellar((account) => (account === own.publicKey() ? 200 : 404))
    expect((await ensureFeePayer(withPrf))!.publicKey()).toBe(own.publicKey())
    expect(getFeePayerMode()).toBe('legacy')
  })

  it('is not put on a later account when an earlier one could not be checked', async () => {
    const own = await deriveFeePayerKeypair(CRED)
    const first = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7))
    stellar((account) => (account === first.publicKey() ? 503 : account === own.publicKey() ? 200 : 404))
    await expect(ensureFeePayer(withPrf)).rejects.toThrow(COULD_NOT)
    nothingKept()
    stellar(() => 200)
    expect((await ensureFeePayer(withPrf))!.publicKey()).toBe(first.publicKey())
  })

  // Breaks: a wallet that was made in this browser cannot send while Stellar is down, though its address is kept here.
  it('has the key of the address that is kept here, and settles on none until Stellar answers', async () => {
    const own = await deriveFeePayerKeypair(CRED)
    const kept = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey()
    localStorage.setItem('veil_signer_public_key', kept)
    stellar(() => 503)
    expect((await ensureFeePayer(withPrf, { passive: true }))!.publicKey()).toBe(kept)
    expect(getFeePayerMode()).toBeNull()
    clearFeePayer()
    stellar((account) => (account === own.publicKey() ? 200 : 404))
    expect((await ensureFeePayer(withPrf))!.publicKey()).toBe(own.publicKey())
  })

  it('has the key its passkey makes when it is being made now, whatever else Stellar has', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const other = (await deriveFeePayerKeypair(CRED)).publicKey()
    global.fetch = jest.fn(async (url: string) => (url.includes(other) ? { ok: true, status: 200 } : { ok: false, status: 404 })) as unknown as typeof fetch
    expect((await ensureFeePayer(withPrf, { newHere: true }))!.publicKey()).toBe(Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey())
    resetFeePayer()
    localStorage.setItem(KEY_ID, CRED)
    localStorage.setItem('veil_feepayer_mode', 'legacy')
    expect((await ensureFeePayer(withPrf, { newHere: true }))!.publicKey()).not.toBe(other)
  })

  it('keeps the account it was made with, next to one of before on the other network', async () => {
    const before = await deriveFeePayerKeypair('T1RIRVI')
    localStorage.setItem('veil_feepayer_mode', 'legacy')
    localStorage.setItem(namespaceKey(SECRET, 'mainnet'), before.secret())
    global.fetch = jest.fn(async () => ({ ok: false, status: 404 })) as unknown as typeof fetch
    const made = (await ensureFeePayer(withPrf, { newHere: true }))!.publicKey()
    localStorage.setItem('veil_signer_public_key', made)
    clearFeePayer()
    expect((await ensureFeePayer(withPrf))!.publicKey()).toBe(made)
    // The one on the other network is as it was.
    expect(getFeePayerMode()).toBe('legacy')
    expect(localStorage.getItem(namespaceKey(SECRET, 'mainnet'))).toBe(before.secret())
  })

  it('has its key at once when it is being made now, as it cannot have had another', async () => {
    stellar(() => 'nothing')
    expect((await ensureFeePayer(withPrf, { newHere: true }))!.publicKey()).toBe(Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey())
    expect(getFeePayerMode()).toBe('prf-raw')
  })
})

describe('finding the spending account a wallet was moved off', () => {
  const prfBytes = new Uint8Array(32).fill(7)
  const rawKey = Keypair.fromRawEd25519Seed(Buffer.from(prfBytes))

  /** Put the wallet in the state the bug left it in: pinned to the legacy key. */
  async function strandOnLegacy() {
    localStorage.setItem(KEY_ID, CRED)
    const legacy = await deriveFeePayerKeypair(CRED)
    localStorage.setItem('veil_feepayer_mode', 'legacy')
    localStorage.setItem(SECRET, legacy.secret())
    return legacy
  }

  /** Horizon, where only the listed accounts exist. */
  function horizonWith(existing: string[]) {
    return jest.fn(async (url: RequestInfo | URL) => {
      const found = existing.some((publicKey) => String(url).endsWith(`/accounts/${publicKey}`))
      return { ok: found, status: found ? 200 : 404 } as Response
    })
  }

  it('goes back to the passkey-made account that exists on chain', async () => {
    const legacy = await strandOnLegacy()
    const originalFetch = globalThis.fetch
    globalThis.fetch = horizonWith([rawKey.publicKey()])
    try {
      const result = await retryPrfFeePayer(withPrf)
      expect(result).toMatchObject({
        ok: true,
        mode: 'prf-raw',
        publicKey: rawKey.publicKey(),
        previousPublicKey: legacy.publicKey(),
        foundOnChain: true,
      })
      expect(getFeePayerMode()).toBe('prf-raw')
      expect(peekFeePayerSecret()).toBe(rawKey.secret())
      expect(localStorage.getItem(SECRET)).toBeNull()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('picks the older derivation when that is the account that exists', async () => {
    await strandOnLegacy()
    const originalFetch = globalThis.fetch
    // Find out which address the older derivation makes, by letting every
    // lookup miss first: the result names both candidates in its diagnostics.
    globalThis.fetch = horizonWith([])
    let hkdfAddress = ''
    try {
      await retryPrfFeePayer(withPrf)
      const recorded = JSON.parse(sessionStorage.getItem('veil_feepayer_diagnostics') ?? '{}')
      hkdfAddress = recorded.candidates.find((c: { mode: string }) => c.mode === 'prf-hkdf').publicKey
    } finally {
      globalThis.fetch = originalFetch
    }
    expect(hkdfAddress).not.toBe(rawKey.publicKey())

    resetFeePayer()
    localStorage.clear()
    sessionStorage.clear()
    await strandOnLegacy()
    globalThis.fetch = horizonWith([hkdfAddress])
    try {
      const result = await retryPrfFeePayer(withPrf)
      expect(result).toMatchObject({ ok: true, mode: 'prf-hkdf', publicKey: hkdfAddress, foundOnChain: true })
      expect(getFeePayerMode()).toBe('prf-hkdf')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('changes nothing when it cannot tell which account exists', async () => {
    const legacy = await strandOnLegacy()
    const originalFetch = globalThis.fetch
    // The current account is confirmed empty; the lookups after it fail.
    let calls = 0
    globalThis.fetch = jest.fn(async () => {
      calls += 1
      if (calls === 1) return { ok: false, status: 404 } as Response
      throw new Error('offline')
    })
    try {
      const result = await retryPrfFeePayer(withPrf)
      expect(result).toMatchObject({ ok: false, reason: 'network' })
      expect(getFeePayerMode()).toBe('legacy')
      expect(localStorage.getItem(SECRET)).toBe(legacy.secret())
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('still refuses when the address the wallet is on now holds something', async () => {
    const legacy = await strandOnLegacy()
    const originalFetch = globalThis.fetch
    globalThis.fetch = horizonWith([legacy.publicKey(), rawKey.publicKey()])
    try {
      const result = await retryPrfFeePayer(withPrf)
      expect(result).toMatchObject({ ok: false, reason: 'funded' })
      expect(getFeePayerMode()).toBe('legacy')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('a wallet recovered from its paper phrase', () => {
  const phraseKey = (fill: number) => Keypair.fromRawEd25519Seed(Buffer.alloc(32, fill))
  const neverAsked = jest.fn<ReturnType<PrfEvaluator>, Parameters<PrfEvaluator>>(async () => null)

  /** What app/recover stores for it. */
  const recover = (key: Keypair) => {
    localStorage.setItem(KEY_ID, PHRASE_KEY_ID)
    adoptPhraseFeePayer(key)
  }

  beforeEach(() => neverAsked.mockClear())

  it.each([
    ['as the page loads', { passive: true }],
    ['from a tap', {}],
  ])('keeps the key made from the phrase after a lock, asked %s', async (_when, options) => {
    const addresses: string[] = []
    for (const key of [phraseKey(1), phraseKey(2)]) {
      recover(key)
      clearFeePayer()
      const used = await ensureFeePayer(neverAsked, options)
      expect(used!.secret()).toBe(key.secret())
      expect(localStorage.getItem(SECRET)).toBe(key.secret())
      expect(getFeePayerMode()).toBe('phrase')
      addresses.push(used!.publicKey())
    }
    // Two phrases, two accounts: never one key for everyone.
    expect(new Set(addresses).size).toBe(2)
    expect(neverAsked).not.toHaveBeenCalled()
  })

  it('has no key, rather than one made from the word it stores, when the phrase’s is missing', async () => {
    const shared = (await deriveFeePayerKeypair(PHRASE_KEY_ID)).secret()
    // Pinned as older versions left it, or not pinned: switching network carries the id across without a key.
    for (const mode of [null, 'legacy', 'random', 'phrase', 'prf-raw']) {
      resetFeePayer()
      localStorage.setItem(KEY_ID, PHRASE_KEY_ID)
      if (mode) localStorage.setItem('veil_feepayer_mode', mode)
      expect(await ensureFeePayer(neverAsked)).toBeNull()
      expect(peekFeePayerSecret()).toBeNull()
      expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(shared)
    }
    expect(neverAsked).not.toHaveBeenCalled()
  })

  it('is never moved onto a passkey, because it has none here', async () => {
    recover(phraseKey(1))
    const result = await retryPrfFeePayer(withPrf)
    expect(result).toMatchObject({ ok: false, reason: 'no-passkey' })
    expect(peekFeePayerSecret()).toBe(phraseKey(1).secret())
    expect(getFeePayerMode()).toBe('phrase')
  })

  it('takes nothing from the wallet this device had before', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const before = await ensureFeePayer(withPrf)
    recover(phraseKey(3))
    const after = await ensureFeePayer(neverAsked, { passive: true })
    expect(after!.publicKey()).toBe(phraseKey(3).publicKey())
    expect(after!.publicKey()).not.toBe(before!.publicKey())
  })
})

describe('the spending account money may be brought in to', () => {
  const PUBKEY = 'veil_signer_public_key'
  const MODE = 'veil_feepayer_mode'
  const ledgerHas = (...there: string[]) => {
    global.fetch = jest.fn(async (url: string) =>
      there.some((account) => String(url).includes(account)) ? { ok: true, status: 200 } : { ok: false, status: 404 },
    ) as unknown as typeof fetch
  }

  it('is the one the passkey makes as the phone app does, once its key is here', async () => {
    localStorage.setItem(KEY_ID, CRED)
    localStorage.setItem(MODE, 'prf-raw')
    expect(keepableSpendingAccount()).toBeNull()
    const key = await ensureFeePayer(withPrf)
    expect(keepableSpendingAccount()).toBe(key!.publicKey())
    // Locked, or a new tab: nothing here can sign for it until the passkey has been used.
    clearFeePayer()
    expect(keepableSpendingAccount()).toBeNull()
    expect(Object.keys(sessionStorage).filter((name) => name.startsWith(SECRET))).toEqual([])
  })

  // Breaks: money goes to an account that another browser, or this one after Recover, does not open again.
  it.each(['prf-hkdf', 'prf'])('is not the one this website used to make from the passkey (%s)', async (mode) => {
    localStorage.setItem(KEY_ID, CRED)
    localStorage.setItem(MODE, mode)
    expect(await ensureFeePayer(withPrf)).not.toBeNull()
    expect(getFeePayerMode()).toBe('prf-hkdf')
    expect(keepableSpendingAccount()).toBeNull()
  })

  it('is the one the recovery phrase makes, also after a lock', () => {
    const key = Keypair.random()
    localStorage.setItem(KEY_ID, PHRASE_KEY_ID)
    adoptPhraseFeePayer(key)
    expect(keepableSpendingAccount()).toBe(key.publicKey())
    clearFeePayer()
    expect(keepableSpendingAccount()).toBe(key.publicKey())
  })

  // Breaks: money goes to an account that the same 12 words, typed plainly on another device, do not open.
  it('is not one made from a phrase as it was typed, with spaces of another kind', () => {
    const key = Keypair.random()
    localStorage.setItem(KEY_ID, PHRASE_KEY_ID)
    adoptPhraseFeePayer(key, { asTyped: true })
    expect(peekFeePayerSecret()).toBe(key.secret())
    expect(getFeePayerMode()).toBe('phrase')
    expect(keepableSpendingAccount()).toBeNull()
  })

  // Breaks: money goes to an account whose only key is in this browser's storage.
  it('is not one whose key is only in this browser, nor one made from the id of the passkey', async () => {
    localStorage.setItem(KEY_ID, CRED)
    ledgerHas()
    expect(await ensureFeePayer(noPrf)).not.toBeNull()
    expect(getFeePayerMode()).toBe('random')
    expect(keepableSpendingAccount()).toBeNull()

    resetFeePayer()
    localStorage.setItem(MODE, 'legacy')
    expect(await ensureFeePayer(noPrf)).not.toBeNull()
    expect(keepableSpendingAccount()).toBeNull()
  })

  // Breaks: another tab moves the wallet to its passkey's key, and this one takes its own random key for that.
  it('goes by how the key here was made, whatever another tab has changed since', async () => {
    localStorage.setItem(KEY_ID, CRED)
    ledgerHas()
    expect(await ensureFeePayer(noPrf)).not.toBeNull()
    localStorage.removeItem(SECRET)
    localStorage.removeItem(PUBKEY)
    localStorage.setItem(MODE, 'prf-raw')
    expect(keepableSpendingAccount()).toBeNull()
  })

  it('is the passkey\u2019s once the wallet has been moved to it', async () => {
    localStorage.setItem(KEY_ID, CRED)
    ledgerHas()
    await ensureFeePayer(noPrf)
    const moved = await retryPrfFeePayer(withPrf)
    expect(moved).toMatchObject({ ok: true, mode: 'prf-raw' })
    expect(keepableSpendingAccount()).toBe(moved.ok ? moved.publicKey : 'not moved')
  })

  it('is kept apart for each network', async () => {
    const on = (network: string) => {
      localStorage.setItem('veil_network', network)
      jest.resetModules()
      return require('../feePayer') as typeof import('../feePayer')
    }
    ledgerHas()
    localStorage.setItem(`${KEY_ID}_mainnet`, CRED)
    localStorage.setItem(KEY_ID, CRED)
    const mainnet = on('mainnet')
    localStorage.setItem(MODE, 'prf-hkdf')
    await mainnet.ensureFeePayer(withPrf)
    // On testnet the same browser has the wallet's other account, and that is the mode kept for both.
    localStorage.setItem(MODE, 'prf-raw')
    const testnet = on('testnet')
    const key = await testnet.ensureFeePayer(withPrf)
    expect(testnet.keepableSpendingAccount()).toBe(key!.publicKey())
    expect(on('mainnet').keepableSpendingAccount()).toBeNull()
  })

  // Breaks: a key nobody can say the making of is taken for one that can be had again.
  it('is none when the key is not said to be of a kind that can be had again', () => {
    const [mine, another] = [Keypair.random(), Keypair.random()]
    const kept = (keyId: string | null, how: string | null, secret = mine.secret()) => {
      resetFeePayer()
      localStorage.clear()
      sessionStorage.clear()
      if (keyId) localStorage.setItem(KEY_ID, keyId)
      localStorage.setItem(MODE, 'prf-raw')
      sessionStorage.setItem(SECRET, secret)
      if (how) sessionStorage.setItem(`${SECRET}_mode`, how)
      return keepableSpendingAccount()
    }
    expect(kept(CRED, `prf-raw ${mine.publicKey()}`)).toBe(mine.publicKey())
    expect(kept(CRED, null)).toBeNull()
    expect(kept(CRED, `prf-raw ${another.publicKey()}`)).toBeNull()
    expect(kept(CRED, `random ${mine.publicKey()}`)).toBeNull()
    expect(kept(CRED, `phrase ${mine.publicKey()}`)).toBeNull()
    expect(kept(PHRASE_KEY_ID, `prf-raw ${mine.publicKey()}`)).toBeNull()
    expect(kept(null, `prf-raw ${mine.publicKey()}`)).toBeNull()
    expect(kept(CRED, `prf-raw ${mine.publicKey()}`, 'not a key')).toBeNull()
    // The address alone signs nothing.
    sessionStorage.clear()
    localStorage.setItem(PUBKEY, mine.publicKey())
    expect(keepableSpendingAccount()).toBeNull()
  })
})

describe('whether the only copy of the spending key is in this browser', () => {
  const MODE = 'veil_feepayer_mode'
  beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 404 })) as unknown as typeof fetch
  })

  // Breaks: a person lends more from an account they can lose with this browser's data, and nothing says so.
  it('is so of a random key, also after a lock', async () => {
    localStorage.setItem(KEY_ID, CRED)
    expect(spendingKeyOnlyHere()).toBe(false)
    expect(await ensureFeePayer(noPrf)).not.toBeNull()
    expect(getFeePayerMode()).toBe('random')
    expect(spendingKeyOnlyHere()).toBe(true)
    clearFeePayer()
    expect(spendingKeyOnlyHere()).toBe(true)
  })

  it('is so of a random key kept before Veil noted how each key was made', () => {
    localStorage.setItem(KEY_ID, CRED)
    localStorage.setItem(MODE, 'random')
    localStorage.setItem(SECRET, Keypair.random().secret())
    expect(spendingKeyOnlyHere()).toBe(true)
  })

  // Breaks: asking the passkey again on testnet pins PRF for both networks, and mainnet's random key is then taken for the passkey's.
  it('is so of a random key kept before that, after PRF was pinned on the other network', () => {
    localStorage.setItem(KEY_ID, CRED)
    localStorage.setItem(MODE, 'prf-raw')
    localStorage.setItem(SECRET, Keypair.random().secret())
    expect(spendingKeyOnlyHere()).toBe(true)
  })

  it('goes by how the key here was made, whatever mode another tab has pinned since', async () => {
    localStorage.setItem(KEY_ID, CRED)
    await ensureFeePayer(noPrf)
    localStorage.setItem(MODE, 'prf-raw')
    expect(spendingKeyOnlyHere()).toBe(true)
  })

  it('is not so of a key the passkey, its id or the recovery phrase makes again', async () => {
    localStorage.setItem(KEY_ID, CRED)
    await ensureFeePayer(withPrf)
    expect(spendingKeyOnlyHere()).toBe(false)
    localStorage.setItem(MODE, 'random')
    expect(spendingKeyOnlyHere()).toBe(false)

    resetFeePayer()
    localStorage.setItem(MODE, 'legacy')
    await ensureFeePayer(noPrf)
    expect(spendingKeyOnlyHere()).toBe(false)

    localStorage.setItem(KEY_ID, PHRASE_KEY_ID)
    adoptPhraseFeePayer(Keypair.random())
    expect(spendingKeyOnlyHere()).toBe(false)
  })
})

describe('whether the passkey has to be used before the spending account is known', () => {
  it('is said of a wallet with a passkey and no key here, and of no other', async () => {
    expect(needsPasskeyForSpending()).toBe(false)
    localStorage.setItem(KEY_ID, CRED)
    expect(needsPasskeyForSpending()).toBe(true)
    await ensureFeePayer(withPrf)
    expect(needsPasskeyForSpending()).toBe(false)
    clearFeePayer()
    expect(needsPasskeyForSpending()).toBe(true)
    // Kept here with its address, as a random key is.
    localStorage.setItem('veil_signer_public_key', Keypair.random().publicKey())
    expect(needsPasskeyForSpending()).toBe(false)
    localStorage.removeItem('veil_signer_public_key')
    localStorage.setItem(KEY_ID, PHRASE_KEY_ID)
    expect(needsPasskeyForSpending()).toBe(false)
  })

  // Breaks: the idle lock empties the session, and after it the spending account is missing from every look for a transfer.
  it('is said after the idle lock too, and the passkey then brings the key back', async () => {
    localStorage.setItem(KEY_ID, CRED)
    const key = await ensureFeePayer(withPrf)
    sessionStorage.clear() // hooks/useInactivityLock.ts
    expect(needsPasskeyForSpending()).toBe(true)
    const asked = jest.fn(withPrf)
    expect((await ensureFeePayer(asked))!.publicKey()).toBe(key!.publicKey())
    expect(asked).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem(SECRET)).toBe(key!.secret())
    expect(keepableSpendingAccount()).toBe(key!.publicKey())
  })

  it('is not said when no passkey would bring the key back', () => {
    localStorage.setItem(KEY_ID, CRED)
    localStorage.setItem('veil_feepayer_mode', 'random')
    expect(needsPasskeyForSpending()).toBe(false)
  })
})
