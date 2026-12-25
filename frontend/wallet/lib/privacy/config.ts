/**
 * The privacy feature flag, per-network Stellar Private Payments (SPP)
 * config (V131), and association-set policy configuration (V132).
 *
 * SPP is an unaudited developer preview that runs on testnet only — "not yet
 * approved for mainnet". Every later issue in the privacy batch reads from
 * this module:
 *
 *   - {@link isPrivacyEnabled} — the single switch that hides the feature;
 *   - {@link getSppConfig} — the pool, verifier, ASP and registry contract
 *     IDs for the active network;
 *   - {@link getAssociationSetPolicy} / {@link getAssociationSetContract} —
 *     the active ASP policy and corresponding contract address;
 *   - {@link formatPrivacyError} / {@link isPolicyRejectionError} — error
 *     classification distinguishing policy rejections from proving failures.
 *
 * The network is resolved per call rather than captured at import time, so the
 * runtime network switch (`setActiveNetwork` in `lib/network.ts`) takes effect
 * without module-level state going stale.
 */

import { getNetworkName, type VeilNetworkName } from '../network'

/**
 * Build-time switch for the privacy feature, off unless a build opts in with
 * `NEXT_PUBLIC_PRIVACY_FEATURE_FLAG=1` (or `true`). `NEXT_PUBLIC_` is spelled
 * out literally for the same reason `lib/multisigConfig.ts` spells its
 * variables out: Next.js inlines `NEXT_PUBLIC_*` into the client bundle by
 * matching the literal member expression, and a computed key is not
 * substituted.
 */
function privacyFlagOn(): boolean {
  return (
    process.env.NEXT_PUBLIC_PRIVACY_FEATURE_FLAG === '1' ||
    process.env.NEXT_PUBLIC_PRIVACY_FEATURE_FLAG === 'true'
  )
}

/**
 * Whether the privacy feature is available for `network`, defaulting to the
 * active network.
 *
 * Off by default, and unconditionally off on mainnet. SPP is a testnet-only
 * preview, so an enabled build flag must never become a path to private
 * payments on mainnet — even a mainnet build that sets it gets `false`.
 */
export function isPrivacyEnabled(network: VeilNetworkName = getNetworkName()): boolean {
  if (network === 'mainnet') return false
  return privacyFlagOn()
}

/**
 * Environment variable that enables experimental ed25519 stealth sending and
 * receiving in the web wallet. Off by default on every network until the
 * CryptoNote-style ed25519 scheme (0x0101) and raw-scalar signing complete
 * independent cryptographic review and the lifting criteria in
 * `docs/PRIVACY_THREAT_MODEL.md` §11 are met.
 */
export const STEALTH_FEATURE_FLAG = 'NEXT_PUBLIC_STEALTH_FEATURE_FLAG' as const

/**
 * Build-time switch for ed25519 stealth sending and receiving, off unless a
 * build explicitly opts in with `NEXT_PUBLIC_STEALTH_FEATURE_FLAG=1` (or `true`).
 * Spelled out literally so Next.js inlines `NEXT_PUBLIC_*` into client bundles.
 *
 * Unconditionally off on mainnet, like {@link isPrivacyEnabled}: this scheme
 * derives spending keys and has not had independent review, so a build flag
 * must never be able to turn it on where real money is.
 */
export function isStealthEnabled(network: VeilNetworkName = getNetworkName()): boolean {
  if (network === 'mainnet') return false
  return (
    process.env.NEXT_PUBLIC_STEALTH_FEATURE_FLAG === '1' ||
    process.env.NEXT_PUBLIC_STEALTH_FEATURE_FLAG === 'true'
  )
}

/** Thrown when a stealth send or receive path is invoked while the flag is off. */
export class StealthFeatureDisabledError extends Error {
  readonly flag = STEALTH_FEATURE_FLAG

  constructor(operation: string) {
    super(
      `Stealth ${operation} is disabled by default (${STEALTH_FEATURE_FLAG} is not enabled). ` +
        'The ed25519 stealth scheme (0x0101) is not yet audited; see docs/PRIVACY_THREAT_MODEL.md.'
    )
    this.name = 'StealthFeatureDisabledError'
  }
}

/**
 * Enforces the default-off stealth feature gate at send and receive boundaries.
 */
export function assertStealthEnabled(operation: string): void {
  if (!isStealthEnabled()) {
    throw new StealthFeatureDisabledError(operation)
  }
}

/** Supported association-set compliance policies (V132). */
export type AssociationSetPolicy = 'blocklist' | 'allowlist'

/**
 * Default association-set policy for Veil: 'blocklist' using `asp_non_membership`.
 * Rationale: A blocklist policy maximizes the anonymity set size by including
 * all non-sanctioned deposits by default, unlike allowlist which restricts the set
 * strictly to pre-screened members.
 */
export const DEFAULT_ASSOCIATION_SET_POLICY: AssociationSetPolicy = 'blocklist'

/**
 * Resolves the active Association Set Policy.
 * Changing the policy is a configuration change (via `NEXT_PUBLIC_PRIVACY_ASP_POLICY`),
 * not a code change.
 */
export function getAssociationSetPolicy(): AssociationSetPolicy {
  const envPolicy = process.env.NEXT_PUBLIC_PRIVACY_ASP_POLICY
  if (envPolicy === 'allowlist' || envPolicy === 'blocklist') {
    return envPolicy
  }
  return DEFAULT_ASSOCIATION_SET_POLICY
}

/** Metadata defining user-facing policy details and honest anonymity-set descriptions. */
export interface PolicyMetadata {
  /** The policy identifier. */
  policy: AssociationSetPolicy
  /** User-friendly name. */
  name: string
  /**
   * Honest description of the anonymity set size and bounds.
   * Clarifies that the set is all non-excluded deposits in this pool under this policy,
   * not the entire blockchain.
   */
  anonymitySetDescription: string
  /** Explanation of exclusion consequences. */
  exclusionExplanation: string
}

export const POLICY_METADATA: Record<AssociationSetPolicy, PolicyMetadata> = {
  blocklist: {
    policy: 'blocklist',
    name: 'Blocklist Policy',
    anonymitySetDescription:
      'Anonymity set consists of all non-excluded depositors in this pool under the active blocklist policy.',
    exclusionExplanation:
      'Deposits flagged or added to the ASP blocklist cannot construct valid non-membership proofs and cannot be spent or unshielded in this pool.',
  },
  allowlist: {
    policy: 'allowlist',
    name: 'Allowlist Policy',
    anonymitySetDescription:
      'Anonymity set is restricted strictly to pre-approved members on the ASP allowlist in this pool.',
    exclusionExplanation:
      'Only addresses verified and included on the ASP allowlist are permitted to construct valid membership proofs.',
  },
}

/**
 * Returns metadata and honest descriptions for `policy`, defaulting to the active policy.
 */
export function getPolicyMetadata(
  policy: AssociationSetPolicy = getAssociationSetPolicy()
): PolicyMetadata {
  return POLICY_METADATA[policy] ?? POLICY_METADATA.blocklist
}

/** One entry of SPP's `pools` array in `deployments/testnet/deployments.json`. */
export type SppPool = {
  /** `poolContractId` — the pool's own contract. */
  id: string
  /** Ledger at which this pool was deployed. */
  deploymentLedger: number
  /** `tokenContractId` — the token contract the pool moves. */
  tokenContractId: string
  /** `policyFlags` — the compliance policy the pool was deployed with. */
  policyFlags: readonly string[]
  /** `asset.kind` — native XLM, a classic asset, or a token contract. */
  assetKind: 'native' | 'classic' | 'contract'
  /** `asset.code` and `asset.issuer`, for a classic asset. */
  assetCode?: string
  assetIssuer?: string
  /**
   * `gvkMode`, present only when the pool carries a global view key:
   * 'traceable' (authority can trace) or 'viewOnly' (authority can view).
   */
  gvkMode?: 'traceable' | 'viewOnly'
  /** `gvkAuthorityPubKey` — the view key's public half, present with `gvkMode`. */
  gvkAuthorityPubKey?: { x: string; y: string }
}

/** The SPP deployment the wallet should talk to on one network, if any. */
export type SppNetworkConfig = {
  /**
   * `kdf_domain` — part of the message SPP signs to derive privacy keys. A
   * different value derives different keys, so notes would not be found.
   */
  kdfDomain: string
  /** Stellar account that deployed the SPP contracts. */
  deployer: string
  /** Stellar account that administers the SPP contracts. */
  admin: string
  /** `asp_membership` — ASP contract holding the approved-key Merkle tree. */
  aspMembership: string
  /** `asp_non_membership` — ASP contract holding the blocked-key tree. */
  aspNonMembership: string
  /** `verifiers` — the on-chain Groth16 verifier contracts. */
  verifiers: {
    /** `verifiers.B` — block-list / allow-list pools without a global view key. */
    standard: string
    /** `verifiers.B_gvk_T` — traceable global-view-key pools. */
    traceable: string
    /** `verifiers.B_gvk_V` — view-only global-view-key pools. */
    viewOnly: string
  }
  /** `public_key_registry` — Stellar address → SPP public keys. */
  publicKeyRegistry: string
  /** Nethermind's hosted events archive for sync past the 7-day RPC window. */
  bootnodeUrl: string
  /** `pools` — the canonical pools for this network. */
  pools: readonly SppPool[]
}

const NETHERMIND_TESTNET_BOOTNODE = 'https://bootnode.dev-nethermind.xyz'

/**
 * Veil's own bootnode, or null when unset. This is the probe *primary*:
 * `resolveBootnodeWithFallback(null)` skips the probe instead of
 * health-checking Nethermind's archive and "falling back" to itself.
 */
export function getConfiguredBootnodeUrl(): string | null {
  return process.env.NEXT_PUBLIC_SPP_BOOTNODE_URL?.trim() || null
}

/** Select Veil's archive when configured, otherwise use Nethermind's archive. */
export function getSppBootnodeUrl(configuredUrl?: string): string {
  return configuredUrl?.trim() || NETHERMIND_TESTNET_BOOTNODE
}

/**
 * SPP contract addresses, copied from SPP's
 * `deployments/testnet/deployments.json` at upstream commit
 * `95f1e459` (NethermindEth/stellar-private-payments, 2026-12-01 — the
 * trusted-ceremony redeployment, released on npm as
 * `stellar-private-payments@0.5.0`).
 *
 * The addresses and the npm package are one unit: a proof made with one
 * release's proving keys verifies only against the contracts deployed with the
 * matching verifying keys. When SPP redeploys, move both together —
 * this entry, `SPP_SDK_VERSION` in `sdkVersion.ts` and the exact version in package.json.
 * The drift check compares the installed circuits with upstream's too.
 *
 * Every address here changes on an SPP redeploy, and that happens often. A
 * redeploy regenerates the circuit keys, which invalidates every note in the
 * old pools, so there is nothing to migrate and no reason to keep the previous
 * ids around.
 *
 * Mainnet has no entry on purpose: SPP is not approved for mainnet, so there is
 * nothing to point at, and {@link getSppConfig} returning `null` there is how a
 * screen knows not to offer any of it.
 */
export const SPP_NETWORKS: Partial<Record<VeilNetworkName, SppNetworkConfig>> = {
  testnet: {
    kdfDomain: 'Nethermind',
    deployer: 'GDX6X7DZQGIAGP6MWUK24BRQFDNQCP6E4FCJ4M6K3OCTNQM3EMWLQGPH',
    admin: 'GDF4BXPQY5N4BEO24UIHM4NVB62MW7HDWH7SVHKLVZAMLP5IIHCFQORC',
    aspMembership: 'CC26UWXBC4R4BY6ZYVR4AEMO7B3GFFNACTP4INEFBYY6VBLHC6C5Z2IB',
    aspNonMembership: 'CBXH44FMBAFG2BDW45PPGNSHDROBB3TBXHIP76VJRM6EOS5RMGPCBERJ',
    verifiers: {
      // Upstream calls these `B`, `B_gvk_T` and `B_gvk_V`.
      standard: 'CAVJXXERGEV7NB2YHCY4JOGMS4XRLTCHMTS4AZ2FRKYGYRDFMPDDK3QN',
      traceable: 'CAD62LCTZTK7ASWO3EIP6QPWUDOMZ257UCHCJUTILGWJGEIUW4PJPGVA',
      viewOnly: 'CCPJXGH6QF2BN4J6HJ5NIEFWLIFTXHVR6NEAD3SQLC2HD54MXDMT7WDW',
    },
    publicKeyRegistry: 'CCBS7EWK4FVHAZ6FFYDHCPCWCWQCXANQFCACVI4R5357KY6NQNWR4EXS',
    bootnodeUrl: getSppBootnodeUrl(process.env.NEXT_PUBLIC_SPP_BOOTNODE_URL),
    pools: [
      {
        // XLM pool with a block-list policy. The one the wallet uses.
        id: 'CCVQ542UHTVJ7IMRH4A4X5IPPY5FTOHONQLFXBKRAOTSQBIIBW7RR3ZI',
        deploymentLedger: 6008353,
        tokenContractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
        policyFlags: ['blocklist'],
        assetKind: 'native',
      },
      {
        // XLM pool with a block-list policy and a global view key (traceable).
        id: 'CAVKVIEFOC4B3AZA5MSU4MJH2V7ULR2BDUJSVKHK7V34YSAOTWH7TOOE',
        deploymentLedger: 6008354,
        tokenContractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
        policyFlags: ['blocklist'],
        assetKind: 'native',
        gvkMode: 'traceable',
        gvkAuthorityPubKey: {
          x: '0x1d4bec5dd168994372d7ff9443c23c8ac3fda4deaf5397799ab2b22fb14d69bf',
          y: '0x1227c96e8d46d17a581035707fa89b0f695ff6f3d451ec57b3c223395996913f',
        },
      },
      {
        // XLM pool with a block-list policy and a view-only global view key.
        id: 'CA4S52TVEJPR22FQ7YOMFJGPSHDZA45CI5A6RFODWZZFGQM7MXATP6VP',
        deploymentLedger: 6008355,
        tokenContractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
        policyFlags: ['blocklist'],
        assetKind: 'native',
        gvkMode: 'viewOnly',
        gvkAuthorityPubKey: {
          x: '0x1d4bec5dd168994372d7ff9443c23c8ac3fda4deaf5397799ab2b22fb14d69bf',
          y: '0x1227c96e8d46d17a581035707fa89b0f695ff6f3d451ec57b3c223395996913f',
        },
      },
      {
        // EURC pool with a block-list policy. Pinned, but no screen offers it.
        id: 'CC3ON5MXB3BC6GIOUG55XKGZWOI6J7D62FROSO7ELUNPP6R2AQMJHLXZ',
        deploymentLedger: 6008356,
        tokenContractId: 'CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ',
        policyFlags: ['blocklist'],
        assetKind: 'classic',
        assetCode: 'EURC',
        assetIssuer: 'GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO',
      },
    ],
  },
  // mainnet: no entry — see the comment above.
}

/**
 * The SPP config for `network`, or `null` when that network has no deployment
 * (mainnet). Resolved per call so it tracks the runtime network switch.
 */
export function getSppConfig(network: VeilNetworkName = getNetworkName()): SppNetworkConfig | null {
  return SPP_NETWORKS[network] ?? null
}

/**
 * Returns the contract ID of the Association Set Provider contract matching `policy`
 * for `network`. Returns `null` on networks with no SPP deployment (mainnet).
 */
export function getAssociationSetContract(
  network: VeilNetworkName = getNetworkName(),
  policy: AssociationSetPolicy = getAssociationSetPolicy()
): string | null {
  const config = getSppConfig(network)
  if (!config) return null
  return policy === 'allowlist' ? config.aspMembership : config.aspNonMembership
}

/** Categorized privacy error codes. */
export type PrivacyErrorCode =
  | 'POLICY_REJECTED'
  | 'PROVING_FAILED'
  | 'INVALID_NOTE'
  | 'NETWORK_ERROR'
  | 'UNKNOWN'

/** Formatted, UI-friendly privacy error structure. */
export interface FormattedPrivacyError {
  /** High-level error classification. */
  code: PrivacyErrorCode
  /** Whether the failure was caused by association set / compliance policy rejection. */
  isPolicyRejection: boolean
  /** The raw or normalized technical error message. */
  message: string
  /** Human-friendly user-facing message. */
  userFacingMessage: string
}

/**
 * Distinguishes whether an error is due to an Association Set Policy rejection
 * rather than a generic proving or computation failure.
 */
export function isPolicyRejectionError(error: unknown): boolean {
  if (!error) return false
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
      ? error.message
      : typeof (error as Record<string, unknown>)?.message === 'string'
      ? String((error as Record<string, unknown>).message)
      : String(error)

  const lower = message.toLowerCase()
  return (
    lower.includes('policy_rejected') ||
    lower.includes('asp rejection') ||
    lower.includes('non-membership proof rejected') ||
    lower.includes('membership proof rejected') ||
    lower.includes('blocked deposit') ||
    lower.includes('blocklisted') ||
    lower.includes('excluded by association set') ||
    lower.includes('not in allowlist') ||
    lower.includes('association set verification failed')
  )
}

/**
 * Formats a privacy or proving error into a structured object for UI display,
 * clearly distinguishing compliance/policy rejections from generic proving errors.
 */
export function formatPrivacyError(error: unknown): FormattedPrivacyError {
  const rawMessage =
    typeof error === 'string'
      ? error
      : error instanceof Error
      ? error.message
      : typeof (error as Record<string, unknown>)?.message === 'string'
      ? String((error as Record<string, unknown>).message)
      : 'Unknown privacy error'

  if (isPolicyRejectionError(error)) {
    return {
      code: 'POLICY_REJECTED',
      isPolicyRejection: true,
      message: rawMessage,
      userFacingMessage:
        'Transaction rejected by compliance policy: deposit is excluded from the active association set.',
    }
  }

  return {
    code: 'PROVING_FAILED',
    isPolicyRejection: false,
    message: rawMessage,
    userFacingMessage:
      'Failed to generate or verify zero-knowledge proof. Please try again.',
  }
}
