'use client'

import { TransactionBuilder, hash, type Keypair } from '@stellar/stellar-sdk'
import circuitLock from 'stellar-private-payments/circuits/circuits.json'
import type { ContractConfigInput, WalletSigner } from 'stellar-private-payments'
import { ensureFeePayer } from '@/lib/feePayer'
import { getNetwork } from '@/lib/network'
import { getConfiguredBootnodeUrl, getSppConfig } from './config'
import { resolveBootnodeWithFallback } from './bootnode'
import { SEP53_MESSAGE_PREFIX } from './keys'
import { SPP_SDK_VERSION } from './sdkVersion'
import { openPrivacyStorage } from './storage'

export type PrivacyStatus = 'idle' | 'syncing' | 'ready' | 'error'

export interface PrivacyProgressEvent {
  flow: string
  stage: string
  message: string
  current?: number
  total?: number
}

export interface PrivacyClient {
  sync: () => Promise<void>
  privateBalance: () => Promise<bigint>
  shield: (amount: bigint | number | string) => Promise<string>
  privateSend: (recipient: string, amount: bigint | number | string) => Promise<string>
  unshield: (amount: bigint | number | string, recipient?: string) => Promise<string>
  recipientLookup: (address: string) => Promise<RecipientRegistration>
  stop: () => void
}

/**
 * What the SPP public-key registry says about one address (V137).
 *
 * `registered` is true only when the registry contract holds an entry for the
 * address. `registryFullySynced` reports whether the local registry index has
 * caught up to the network tip — a `registered: false` answer while the index
 * is still syncing means "not seen yet", not "definitely absent".
 */
export interface RecipientRegistration {
  registered: boolean
  /** The recipient's `noteKey` from the registry entry, when registered. */
  noteKey?: string
  /** The recipient's `encryptionKey` from the registry entry, when registered. */
  encryptionKey?: string
  /** Ledger the registry entry was last modified on, when registered. */
  ledger?: number
  /** Whether the local registry index is caught up to the network tip. */
  registryFullySynced: boolean
}

/**
 * The transaction hash of a completed pool execution, or throws.
 *
 * The SPP SDK resolves `deposit` / `transfer` / `withdraw` to a
 * `PoolExecuteResult` (`{ status, hashes, message, ... }`), not to a hash
 * string — `String(result)` would render `[object Object]`. The hash is the
 * first entry of `hashes`. When it failed with some of them set, they are on
 * the error as `hashes`: those transactions were sent.
 */
function poolExecuteHash(result: { status: string; hashes: string[]; message?: string }): string {
  if (result.status !== 'ok' || !result.hashes.length) {
    const message = result.message || 'The private transaction was not accepted by the pool.'
    throw Object.assign(new Error(message), { hashes: result.hashes })
  }
  return result.hashes[0]
}

function toBigInt(value: bigint | number | string): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') return BigInt(Math.trunc(value))
  return BigInt(value)
}

async function getSpendingKey(): Promise<Keypair> {
  const keypair = await ensureFeePayer()
  if (!keypair) {
    throw new Error('No spending account is available for privacy operations. Fund your fee-payer first.')
  }

  return keypair
}

function signerFor(keypair: Keypair, onSignTransaction: () => void): WalletSigner {
  return {
    async getPublicKey() {
      return keypair.publicKey()
    },
    async signMessage(message: string) {
      // SEP-53, which the SDK checks the signature against before using it.
      const digest = hash(Buffer.from(SEP53_MESSAGE_PREFIX + message, 'utf8'))
      return { signedMessage: keypair.sign(digest).toString('base64'), signerAddress: keypair.publicKey() }
    },
    async signTransaction(xdr: string, options?: { networkPassphrase?: string }) {
      const transaction = TransactionBuilder.fromXDR(
        xdr,
        options?.networkPassphrase ?? getNetwork().networkPassphrase,
      )
      onSignTransaction()
      transaction.sign(keypair)
      return { signedTxXdr: transaction.toXDR(), signerAddress: keypair.publicKey() }
    },
    async signAuthEntry(entry: string) {
      const signature = keypair.sign(hash(Buffer.from(entry, 'base64')))
      return { signedAuthEntry: signature.toString('base64'), signerAddress: keypair.publicKey() }
    },
  }
}

function getContractConfig(config: NonNullable<ReturnType<typeof getSppConfig>>): ContractConfigInput {
  const network = getNetwork()
  return {
    network: network.name,
    networkPassphrase: network.networkPassphrase,
    kdf_domain: config.kdfDomain,
    deployer: config.deployer,
    admin: config.admin,
    asp_membership: config.aspMembership,
    asp_non_membership: config.aspNonMembership,
    verifiers: {
      B: config.verifiers.standard,
      B_gvk_T: config.verifiers.traceable,
      B_gvk_V: config.verifiers.viewOnly,
    },
    public_key_registry: config.publicKeyRegistry,
    pools: config.pools.map((pool) => ({
      poolContractId: pool.id,
      tokenContractId: pool.tokenContractId,
      deploymentLedger: pool.deploymentLedger,
      enabled: true,
      policyFlags: [...pool.policyFlags],
      ...(pool.gvkMode ? { gvkMode: pool.gvkMode, gvkAuthorityPubKey: pool.gvkAuthorityPubKey } : {}),
      asset: {
        kind: pool.assetKind,
        ...(pool.assetCode ? { code: pool.assetCode, issuer: pool.assetIssuer } : {}),
      },
    })),
  }
}

/** The SDK gave up waiting for one of its workers. */
function isTimeout(error: unknown): boolean {
  return /operation timed out/.test(error instanceof Error ? error.message : String(error))
}

/** The circuit of the pool the wallet uses: block-list policy, no view key. */
const POOL_CIRCUIT = 'policy_tx_2_2_B'

const PREPARE_ATTEMPTS = 4

/**
 * Decompress the pool's proving key into the browser's circuit cache.
 *
 * The SDK gives a proof 30 seconds, and the first one on a device would have to
 * do this as well, which a slow device cannot. Done on a worker of its own it
 * gets 60, and later visits find the key in the cache.
 *
 * Past 60 seconds the SDK stops waiting but the worker does not stop working, so
 * the same worker is asked again: it answers once the key is cached. Freeing it
 * at the first timeout would throw the work away, on every visit.
 */
async function prepareProvingKey(sdk: typeof import('stellar-private-payments'), sdkBaseUrl: string) {
  const worker = sdk.ProverBridge.spawn(`${sdkBaseUrl}/workers/prover-worker.js`)
  try {
    await worker.configureCircuitsBase(`${sdkBaseUrl}/circuits/`, JSON.stringify(circuitLock))
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await worker.prepareCircuits([POOL_CIRCUIT])
      } catch (error) {
        if (attempt === PREPARE_ATTEMPTS || !isTimeout(error)) throw error
      }
    }
  } finally {
    worker.free()
  }
}

let clientPromise: Promise<PrivacyClient> | null = null

async function initClient(): Promise<PrivacyClient> {
  if (typeof window === 'undefined') {
    throw new Error('Privacy is only available in the browser.')
  }

  const sppConfig = getSppConfig()
  if (!sppConfig) {
    throw new Error('SPP pool is not configured for this network yet.')
  }

  // Before the SDK loads, so a wallet with no spending key stops here.
  const keypair = await getSpendingKey()
  const module = await import('stellar-private-payments')
  await module.default()

  const sdkBaseUrl = `${window.location.origin}/spp/${SPP_SDK_VERSION}`
  const storage = await openPrivacyStorage(
    module,
    keypair,
    sppConfig.publicKeyRegistry,
    `${sdkBaseUrl}/workers/storage-worker.js`,
  )
  const network = getNetwork()
  const client = await module.Client.new({
    rpcUrl: network.rpcUrl,
    storage,
    contractConfig: getContractConfig(sppConfig),
    // Bundled with the app, so the circuits the server sends are checked
    // against hashes it cannot change.
    circuitLock,
    circuitsBaseUrl: `${sdkBaseUrl}/circuits/`,
    proverWorkerUrl: `${sdkBaseUrl}/workers/prover-worker.js`,
    // Probe Veil's own archive and fall back to Nethermind's when it is
    // unreachable (#719). Resolving here rather than trusting the static
    // config is what makes the BootnodeBanner's claim true: the banner
    // reports the outcome of this same cached probe, so without it the
    // UI could say "using Nethermind" while the client used a dead URL.
    bootnodeUrl: await resolveBootnodeWithFallback(getConfiguredBootnodeUrl()),
  })

  // `userAddress` is deliberately omitted: SPP resolves it from
  // `signer.getPublicKey()` and defaults `signerAddress` to it. Passing the
  // wallet's `C…` contract address here while signing with the `G…` spending
  // account would pair an address with a key that cannot authorise for it.
  let transactionsSigned = 0
  const signer = signerFor(keypair, () => { transactionsSigned += 1 })
  const account = await client.account({ networkPassphrase: network.networkPassphrase }, signer)
  // Kept in the encrypted database, so this signs only the first time.
  await account.derivePrivacyKeys()

  const pool = await account.pool({ poolContract: sppConfig.pools[0].id })

  // Started now, so it is usually done by the time the user confirms. If it
  // fails, the proof still runs and does this work itself.
  const provingKeyReady = prepareProvingKey(module, sdkBaseUrl).catch((error) => {
    console.warn('[privacy] could not prepare the proving key ahead of time', error)
  })

  /**
   * Run a payment, once more if its proof ran out of time.
   *
   * The first proof on a page also loads the proving key, and a slow device can
   * overrun the SDK's limit doing both. The worker keeps the loaded key, so the
   * second proof is quicker. Repeating is safe only because nothing was signed:
   * a payment that got as far as a signature may be on chain, and is never
   * repeated.
   */
  const pay = async (operation: () => ReturnType<typeof pool.deposit>): Promise<string> => {
    await provingKeyReady
    const signedBefore = transactionsSigned
    try {
      return poolExecuteHash(await operation())
    } catch (error) {
      if (!isTimeout(error) || transactionsSigned !== signedBefore) throw error
      return poolExecuteHash(await operation())
    }
  }

  return {
    async sync() {
      await client.sync()
    },
    async privateBalance() {
      // The balance counts the notes synced so far, so read it after a sync.
      await client.sync()
      return BigInt((await pool.balance()) ?? 0)
    },
    async shield(amount) {
      const value = toBigInt(amount)
      if (value <= 0n) throw new Error('Shield amount must be greater than zero.')
      return pay(() => pool.deposit(value))
    },
    async privateSend(recipient, amount) {
      const value = toBigInt(amount)
      if (value <= 0n) throw new Error('Private send amount must be greater than zero.')
      return pay(() => pool.transfer(recipient, value))
    },
    async unshield(amount, recipient) {
      const value = toBigInt(amount)
      if (value <= 0n) throw new Error('Unshield amount must be greater than zero.')
      return pay(() => pool.withdraw(value, recipient ?? undefined))
    },
    async recipientLookup(address) {
      const lookup = await client.recipientLookup(address)
      const entry = lookup.entry
      return {
        registered: entry !== undefined && entry !== null,
        noteKey: entry?.noteKey,
        encryptionKey: entry?.encryptionKey,
        ledger: entry?.ledger,
        registryFullySynced: lookup.registryFullySynced,
      }
    },
    stop() {
      client.stopBackgroundSync()
    },
  }
}

export async function getPrivacyClient(): Promise<PrivacyClient> {
  // Cache the successful client only. A rejected promise left in place would
  // make every later retry re-throw the first failure (an unfunded fee payer,
  // say) until the page is reloaded.
  clientPromise ??= initClient().catch((error) => {
    clientPromise = null
    throw error
  })
  return clientPromise
}

export function toUserFacingPrivacyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const cleaned = message.replace(/^Error:\s*/, '').trim()
  if (!cleaned) return 'Privacy operation failed. Please try again.'

  if (cleaned.includes('SPP pool is not configured')) return 'Privacy is not enabled on this network yet.'
  if (cleaned.includes('No spending account is available')) return 'Your spending account is not ready yet. Fund it and try again.'
  if (cleaned.includes('RPC')) return 'Privacy could not reach the network. Please try again in a moment.'

  return cleaned
}

export function attachPrivacyProgress(handler: (event: PrivacyProgressEvent) => void) {
  const eventName = 'stellar-private-payments:tx-progress'
  const listener = ((event: Event) => {
    const detail = (event as CustomEvent<PrivacyProgressEvent>).detail
    if (detail) handler(detail)
  }) as EventListener

  window.addEventListener(eventName, listener)
  return () => window.removeEventListener(eventName, listener)
}
