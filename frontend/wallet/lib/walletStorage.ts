import { forgetBlendDeposits } from './blendDeposits'
import { forgetDeposits } from './depositsKept'
import { forgetDepositsPaid } from './depositsPaid'
import { forgetHome } from './homeSnapshot'
import { WALLET_KEYS, getNetworkName, namespaceKey, namespacedStorageAdapter } from './network'
import { forgetAllUnfinished } from './unfinishedTransfers'

/**
 * Per-network wallet storage.
 *
 * The wallet contract is deployed per network — each network has its own factory
 * (`CAUK4…` testnet, `CCZ3J…` mainnet), so one passkey resolves to a DIFFERENT
 * `C…` address on each. Storing the wallet identity under single, un-namespaced
 * keys therefore let one network clobber the other: switching to testnet stranded
 * the mainnet address, registering overwrote it, and — worst — a "Reset wallet"
 * on testnet deleted the bare keys and destroyed a REAL-funds mainnet wallet.
 *
 * The fix mirrors the mobile app (`frontend/mobile/lib/walletStore.ts`): each
 * network gets its own slot. Testnet keeps the historical unsuffixed keys so
 * existing installs keep working untouched; mainnet keys carry a `_mainnet`
 * suffix. The key-namespacing primitive and the SDK storage adapter live in
 * `network.ts` (which owns network identity); this module adds the
 * localStorage / sessionStorage wrappers app code uses, plus reset and the
 * one-time legacy migration.
 */

type WebStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function safeStorage(kind: 'local' | 'session'): WebStorage | null {
  try {
    if (kind === 'local') {
      return typeof localStorage === 'undefined' ? null : localStorage
    }
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    // Private mode / blocked storage.
    return null
  }
}

/**
 * A namespacing view over a Web Storage area. Every wallet key is transparently
 * routed to the active network's slot; other keys pass through. Reads and writes
 * are null-safe when storage is unavailable.
 */
function createNamespacedStorage(kind: 'local' | 'session') {
  return {
    getItem(key: string): string | null {
      const store = safeStorage(kind)
      if (!store) return null
      try {
        return store.getItem(namespaceKey(key))
      } catch {
        return null
      }
    },
    setItem(key: string, value: string): void {
      const store = safeStorage(kind)
      if (!store) return
      try {
        store.setItem(namespaceKey(key), value)
      } catch {
        /* quota / blocked — nothing else to do */
      }
    },
    removeItem(key: string): void {
      const store = safeStorage(kind)
      if (!store) return
      try {
        store.removeItem(namespaceKey(key))
      } catch {
        /* blocked — nothing else to do */
      }
    },
  }
}

/**
 * Namespacing wrapper over `localStorage`. Shares the SDK adapter, so app code
 * and the SDK write to the same per-network slots.
 */
export const walletLocal = namespacedStorageAdapter

/** Namespacing wrapper over `sessionStorage`. */
export const walletSession = createNamespacedStorage('session')

/**
 * How the active network's spending key was made, kept next to the key in the
 * same store and gone with it (lib/feePayer.ts). It has the key's own slot as
 * its name, so each network has its own.
 */
export const spendingKeyKindSlot = () => `${namespaceKey('veil_signer_secret')}_mode`

/** What lib/unconfirmed.ts keeps on this network. Its keys are named here again, so that this file stays without the Stellar SDK. */
function forgetSent(): void {
  try {
    const ours = new RegExp(`^veil_(swap|airtime)_sent:${getNetworkName()}:`)
    for (const key of Object.keys(localStorage)) if (ours.test(key)) localStorage.removeItem(key)
  } catch {
    // Blocked storage kept nothing.
  }
}

/** The orders in naira that this browser made (lib/nairaOrders.ts). They are made on mainnet only. */
export const NAIRA_ORDERS_KEY = 'veil_naira_orders'
/** The airtime that it bought (lib/billOrders.ts). On mainnet only too. */
export const BILL_ORDERS_KEY = 'veil_bill_orders'
/** The purchase that Buy with naira shows (lib/ngn.ts). Its coins go to the account that made it. */
export const BUY_ORDER_KEY = 'veil_ngn_active_order'

/**
 * Remove the ACTIVE network's wallet identifiers only — the primitive behind
 * "Reset wallet". Because each key is namespaced, resetting one network cannot
 * touch the other's state. The numbers Home remembered for it go too, and the
 * names on its deposit addresses.
 */
export function clearActiveNetworkWallet(): void {
  forgetHome()
  forgetBlendDeposits()
  forgetDeposits()
  forgetDepositsPaid()
  forgetAllUnfinished()
  forgetSent()
  if (getNetworkName() === 'mainnet') for (const key of [NAIRA_ORDERS_KEY, BILL_ORDERS_KEY, BUY_ORDER_KEY]) walletLocal.removeItem(key)
  for (const key of WALLET_KEYS) {
    walletLocal.removeItem(key)
    walletSession.removeItem(key)
  }
  walletLocal.removeItem(spendingKeyKindSlot())
  walletSession.removeItem(spendingKeyKindSlot())
}

/**
 * The keys that describe the PASSKEY, not a network.
 *
 * A passkey's credential id and public key are the same on testnet and mainnet;
 * only the wallet contract, its address and the fee-payer's ledger account
 * differ. Namespacing these alongside everything else meant switching network
 * made the browser forget it had a passkey at all: the lock page read an empty
 * mainnet slot and told a user with a working passkey to "register again",
 * which would have created a second one.
 */
const PASSKEY_IDENTITY_KEYS = [
  'invisible_wallet_key_id',
  'invisible_wallet_public_key',
  'invisible_wallet_user_id',
  'invisible_wallet_portable_signer',
] as const

/**
 * What stands in the passkey id's place for a wallet recovered from its paper
 * phrase (PHRASE_KEY_ID in lib/feePayer.ts). It is no passkey, so it opens
 * nothing on the other network: the words are saved on one wallet, and that
 * wallet is on one network. Taken across, it made a new address there that no
 * words were ever saved on, and Home then asked for them.
 */
const NO_PASSKEY_ID = 'recovery'

/**
 * Whether the active network has a wallet to unlock in this browser: its own,
 * or one the other network's passkey opens. Changes nothing.
 */
export function hasWalletHere(): boolean {
  if (walletLocal.getItem('invisible_wallet_key_id') !== null || walletLocal.getItem('invisible_wallet_address') !== null) return true
  const keyId = onTheOther('invisible_wallet_key_id')
  return keyId !== null && keyId !== NO_PASSKEY_ID
}

/** The other network's own slot for a key, read as it is. */
const onTheOther = (key: string) =>
  safeStorage('local')?.getItem(namespaceKey(key, getNetworkName() === 'mainnet' ? 'testnet' : 'mainnet')) ?? null

/** Whether the other network has a wallet of its own in this browser. */
export function hasWalletOnOther(): boolean {
  return onTheOther('invisible_wallet_key_id') !== null || onTheOther('invisible_wallet_address') !== null
}

/** Whether the other network's wallet in this browser opens with the passkey of this one. */
export function otherOnThisPasskey(): boolean {
  const keyId = walletLocal.getItem('invisible_wallet_key_id')
  return keyId !== null && keyId !== NO_PASSKEY_ID && keyId === onTheOther('invisible_wallet_key_id')
}

/**
 * Whether opening this network's wallet makes it: there is none of its own
 * yet, and the passkey is the other network's, brought across or still to be.
 */
export function openingMakesWallet(): boolean {
  if (walletLocal.getItem('invisible_wallet_address') !== null) return false
  const keyId = walletLocal.getItem('invisible_wallet_key_id')
  const other = onTheOther('invisible_wallet_key_id')
  return other !== null && other !== NO_PASSKEY_ID && (keyId === null || keyId === other)
}

/**
 * Bring the passkey across from the other network's slot when this one has
 * none. Copies identity only — never an address or a fee-payer secret, which
 * genuinely are per network. Returns whether anything was adopted.
 */
export function adoptPasskeyFromOtherNetwork(): boolean {
  const local = safeStorage('local')
  if (!local) return false
  const active = getNetworkName()
  const other = active === 'mainnet' ? 'testnet' : 'mainnet'
  try {
    if (local.getItem(namespaceKey('invisible_wallet_key_id', active)) !== null) return false
    const otherKeyId = local.getItem(namespaceKey('invisible_wallet_key_id', other))
    if (otherKeyId === null || otherKeyId === NO_PASSKEY_ID) return false
    for (const key of PASSKEY_IDENTITY_KEYS) {
      const value = local.getItem(namespaceKey(key, other))
      if (value !== null && local.getItem(namespaceKey(key, active)) === null) {
        local.setItem(namespaceKey(key, active), value)
      }
    }
    return true
  } catch {
    return false
  }
}

/** Marks that the one-time legacy → per-network migration has run. */
const SCHEMA_KEY = 'veil_storage_schema'
const SCHEMA_VERSION = 'v2-per-network'
const MAINNET_SUFFIX = '_mainnet'

/**
 * One-time migration of a pre-namespacing install.
 *
 * Before this change the wallet lived under bare keys, holding whichever single
 * network the install last used. Testnet already reads those bare keys as its
 * slot, so only a mainnet install needs moving: its bare keys are copied into the
 * `_mainnet` slots. This runs once, at module load, BEFORE the user can switch
 * networks — capturing the install's real network from `veil_network` while it
 * still describes the bare keys. A naive per-read "fall back to the bare key"
 * cannot do this safely: after a later switch, the bare keys (testnet's) would
 * bleed into mainnet reads. The bare keys are left in place — they remain
 * testnet's slot, so a coexisting testnet wallet keeps working.
 */
function migrateLegacyStorageOnce(): void {
  const local = safeStorage('local')
  if (!local) return
  try {
    if (local.getItem(SCHEMA_KEY) === SCHEMA_VERSION) return

    // The network the bare keys belong to == the install's stored choice. Absent
    // one, the historical default is testnet, whose slot IS the bare key — no
    // move needed.
    if (local.getItem('veil_network') === 'mainnet') {
      for (const key of WALLET_KEYS) {
        const namespaced = `${key}${MAINNET_SUFFIX}`
        if (local.getItem(namespaced) === null) {
          const legacy = local.getItem(key)
          if (legacy !== null) local.setItem(namespaced, legacy)
        }
      }
    }

    local.setItem(SCHEMA_KEY, SCHEMA_VERSION)
  } catch {
    /* storage blocked — nothing to migrate */
  }
}

migrateLegacyStorageOnce()

/**
 * The spending account that wallets recovered from their paper phrase all
 * shared until 2026-12-17. Its key came from the word such wallets store as
 * their passkey id, not from the phrase (lib/feePayer.ts), so it is no secret.
 */
const SHARED_PHRASE_ACCOUNT = 'GDEJGVIHAKL2UNEBMQIJT7ZUH3XF6AMVHBDSKV3YP7UMNHKCVBDTS6AA'

/**
 * Forget that account's key wherever it is still stored, before any screen can
 * use it. Recovering with the phrase again brings back the wallet's own key.
 */
function forgetSharedPhraseKey(): void {
  for (const store of [safeStorage('local'), safeStorage('session')]) {
    if (!store) continue
    for (const network of ['testnet', 'mainnet'] as const) {
      const publicKey = namespaceKey('veil_signer_public_key', network)
      try {
        if (store.getItem(publicKey) !== SHARED_PHRASE_ACCOUNT) continue
        store.removeItem(namespaceKey('veil_signer_secret', network))
        store.removeItem(publicKey)
      } catch {
        /* storage blocked: nothing is stored either */
      }
    }
  }
}

forgetSharedPhraseKey()
