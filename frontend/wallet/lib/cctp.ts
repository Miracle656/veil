/**
 * USDC from another chain into a Veil wallet, through Circle's CCTP V2, on
 * testnet (docs/CCTP_DEPOSIT.md).
 *
 * A deposit is a burn of USDC on the source chain, here Base Sepolia, aimed
 * at Stellar (CCTP domain 27). Circle attests the burn, and on Stellar the
 * attested message is handed to Circle's CctpForwarder, which mints the USDC
 * and passes it on to the address named in the burn's hook data.
 *
 * Anyone may make that last call, and whoever makes it pays its fee. Veil
 * makes it (app/api/cctp/deliver), so the person sending signs only on the
 * source chain and needs no XLM.
 *
 * Both sides are here: what the browser encodes for the burn, and what the
 * server checks in a message before it delivers it.
 */

import { StrKey } from '@stellar/stellar-sdk'

/** CCTP's number for Stellar, on testnet and mainnet. */
export const STELLAR_DOMAIN = 27

/** Circle's CCTP contracts on Stellar testnet. */
export const CCTP_STELLAR_TESTNET = {
  forwarder: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
  messageTransmitter: 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY',
  tokenMessengerMinter: 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
  /** The classic USDC of GBBD47IF…LFLA5, which CCTP mints on testnet. */
  usdc: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
} as const

/** Circle's attestation service for testnets. */
export const IRIS_SANDBOX = 'https://iris-api-sandbox.circle.com'

export type SourceChain = {
  name: string
  /** CCTP's number for the chain. */
  domain: number
  chainId: number
  usdc: string
  tokenMessenger: string
  rpcUrl: string
  explorer: string
}

/** The source chain offered for now. */
export const BASE_SEPOLIA: SourceChain = {
  name: 'Base Sepolia',
  domain: 6,
  chainId: 84532,
  usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
  rpcUrl: 'https://sepolia.base.org',
  explorer: 'https://sepolia.basescan.org',
}

/** Circle attests a Fast transfer within seconds, for a fee; a Standard one after finality, free. */
export const FAST_FINALITY = 1000
export const STANDARD_FINALITY = 2000

/** USDC has 6 decimals in CCTP messages and 7 on Stellar. */
export const STELLAR_UNITS_PER_CCTP_UNIT = 10n

const HEX = /^(0x)?[0-9a-fA-F]*$/

export function hexToBytes(hex: string): Uint8Array {
  if (!HEX.test(hex) || hex.replace(/^0x/, '').length % 2 !== 0) throw new Error('Not hex.')
  const clean = hex.replace(/^0x/, '')
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '0x'
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/** A Stellar contract's raw 32 bytes: how CCTP names it, without the C prefix. */
export function contractBytes32(contractId: string): string {
  return bytesToHex(StrKey.decodeContract(contractId))
}

const isStellarAddress = (address: string) =>
  StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address) || StrKey.isValidMed25519PublicKey(address)

/**
 * The forwarder's hook data: 24 zero bytes, a 4-byte version (0), a 4-byte
 * length, then the recipient's address as text (G, M or C).
 */
export function forwarderHookData(recipient: string): Uint8Array {
  if (!isStellarAddress(recipient)) throw new Error('That is not a Stellar address.')
  const text = new TextEncoder().encode(recipient)
  const out = new Uint8Array(32 + text.length)
  const view = new DataView(out.buffer)
  view.setUint32(24, 0)
  view.setUint32(28, text.length)
  out.set(text, 32)
  return out
}

/** The recipient a forwarder hook names, or null if it is not one. */
export function parseForwardRecipient(hook: Uint8Array): string | null {
  if (hook.length < 32 || hook.subarray(0, 24).some((b) => b !== 0)) return null
  const view = new DataView(hook.buffer, hook.byteOffset, hook.byteLength)
  if (view.getUint32(24) !== 0) return null
  const length = view.getUint32(28)
  if (length === 0 || 32 + length > hook.length) return null
  const recipient = new TextDecoder().decode(hook.subarray(32, 32 + length))
  return isStellarAddress(recipient) ? recipient : null
}

export type BurnMessage = {
  version: number
  burnToken: string
  mintRecipient: string
  /** In CCTP's 6-decimal units. */
  amount: bigint
  messageSender: string
  maxFee: bigint
  feeExecuted: bigint
  /** The destination ledger after which the message must be attested again; 0 for none. */
  expirationBlock: bigint
  hookData: Uint8Array
}

export type CctpMessage = {
  version: number
  sourceDomain: number
  destinationDomain: number
  nonce: string
  sender: string
  recipient: string
  destinationCaller: string
  minFinalityThreshold: number
  finalityThresholdExecuted: number
  burn: BurnMessage
}

const HEADER_BYTES = 148
const BURN_BYTES = 228

/** Read a CCTP V2 message carrying a USDC burn. Throws if it is too short to be one. */
export function parseCctpMessage(message: Uint8Array): CctpMessage {
  if (message.length < HEADER_BYTES + BURN_BYTES) throw new Error('This is not a CCTP V2 burn message.')
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength)
  const word = (offset: number) => bytesToHex(message.subarray(offset, offset + 32))
  const uint = (offset: number) => BigInt(word(offset))
  const body = HEADER_BYTES
  return {
    version: view.getUint32(0),
    sourceDomain: view.getUint32(4),
    destinationDomain: view.getUint32(8),
    nonce: word(12),
    sender: word(44),
    recipient: word(76),
    destinationCaller: word(108),
    minFinalityThreshold: view.getUint32(140),
    finalityThresholdExecuted: view.getUint32(144),
    burn: {
      version: view.getUint32(body),
      burnToken: word(body + 4),
      mintRecipient: word(body + 36),
      amount: uint(body + 68),
      messageSender: word(body + 100),
      maxFee: uint(body + 132),
      feeExecuted: uint(body + 164),
      expirationBlock: uint(body + 196),
      hookData: message.slice(body + BURN_BYTES),
    },
  }
}

export type DepositCheck =
  | { ok: true; recipient: string; units: bigint; nonce: string; expirationLedger: number | null }
  | { ok: false; reason: string }

/**
 * Whether this is a deposit Circle's forwarder delivers to a Stellar address,
 * and how much arrives. Circle's Stellar guide names the forwarder as both
 * the mint recipient and the destination caller; Veil delivers nothing else.
 */
export function checkDeposit(m: CctpMessage): DepositCheck {
  const forwarder = contractBytes32(CCTP_STELLAR_TESTNET.forwarder)
  if (m.destinationDomain !== STELLAR_DOMAIN) return { ok: false, reason: 'This transfer is not going to Stellar.' }
  if (m.recipient !== contractBytes32(CCTP_STELLAR_TESTNET.tokenMessengerMinter)) {
    return { ok: false, reason: 'This message is not a USDC transfer.' }
  }
  if (m.burn.mintRecipient !== forwarder || m.destinationCaller !== forwarder) {
    return { ok: false, reason: "This transfer does not go through Circle's forwarder, so Veil cannot deliver it." }
  }
  const recipient = parseForwardRecipient(m.burn.hookData)
  if (!recipient) return { ok: false, reason: 'This transfer does not name a Stellar address to deliver to.' }
  const units = (m.burn.amount - m.burn.feeExecuted) * STELLAR_UNITS_PER_CCTP_UNIT
  const expirationLedger = m.burn.expirationBlock > 0n ? Number(m.burn.expirationBlock) : null
  return { ok: true, recipient, units, nonce: m.nonce, expirationLedger }
}

// ---- The burn, on the source chain ----

const word = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0')
const uintWord = (value: bigint | number) => {
  const n = BigInt(value)
  if (n < 0n || n >= 1n << 256n) throw new Error('Out of range.')
  return n.toString(16).padStart(64, '0')
}
const addressWord = (address: string) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('Not an EVM address.')
  return word(address)
}

export const SELECTORS = {
  approve: '0x095ea7b3',
  balanceOf: '0x70a08231',
  allowance: '0xdd62ed3e',
  depositForBurnWithHook: '0x779b432d',
} as const

export const encodeBalanceOf = (owner: string) => SELECTORS.balanceOf + addressWord(owner)
export const encodeAllowance = (owner: string, spender: string) =>
  SELECTORS.allowance + addressWord(owner) + addressWord(spender)
export const encodeApprove = (spender: string, amount: bigint) => SELECTORS.approve + addressWord(spender) + uintWord(amount)

export type BurnParams = {
  amount: bigint
  destinationDomain: number
  mintRecipient: string
  burnToken: string
  destinationCaller: string
  maxFee: bigint
  minFinalityThreshold: number
  hookData: Uint8Array
}

/** TokenMessengerV2.depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes). */
export function encodeDepositForBurnWithHook(p: BurnParams): string {
  const hook = bytesToHex(p.hookData).slice(2)
  const padded = hook.padEnd(Math.ceil(hook.length / 64) * 64, '0')
  return (
    SELECTORS.depositForBurnWithHook +
    uintWord(p.amount) +
    uintWord(p.destinationDomain) +
    word(p.mintRecipient) +
    addressWord(p.burnToken) +
    word(p.destinationCaller) +
    uintWord(p.maxFee) +
    uintWord(p.minFinalityThreshold) +
    uintWord(8 * 32) + // where the bytes start: after the eight head words
    uintWord(p.hookData.length) +
    padded
  )
}

/** The burn that sends `amount` (6-decimal units) from `chain` to `recipient` on Stellar. */
export function depositBurn(chain: SourceChain, recipient: string, amount: bigint, fast: { maxFee: bigint } | null): BurnParams {
  const forwarder = contractBytes32(CCTP_STELLAR_TESTNET.forwarder)
  return {
    amount,
    destinationDomain: STELLAR_DOMAIN,
    mintRecipient: forwarder,
    burnToken: chain.usdc,
    destinationCaller: forwarder,
    maxFee: fast ? fast.maxFee : 0n,
    minFinalityThreshold: fast ? FAST_FINALITY : STANDARD_FINALITY,
    hookData: forwarderHookData(recipient),
  }
}

/**
 * The most to allow Circle to take for a Fast transfer: its quoted fee in
 * basis points (it can be fractional, such as 1.3), rounded up, plus a unit.
 */
export function fastMaxFee(amount: bigint, feeBps: number): bigint {
  if (!(feeBps >= 0)) throw new Error('A fee cannot be negative.')
  const hundredthsOfBps = BigInt(Math.ceil(feeBps * 100))
  return (amount * hundredthsOfBps + 999_999n) / 1_000_000n + 1n
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/**
 * Circle's fee for a Fast transfer from `domain` to Stellar, in basis points,
 * or null if it did not say. Asked by the server: the wallet's pages may only
 * reach a fixed list of hosts, and Circle's is not one of them.
 */
export async function fastFeeBps(domain: number, fetchImpl: Fetch = fetch): Promise<number | null> {
  try {
    const res = await fetchImpl(`${IRIS_SANDBOX}/v2/burn/USDC/fees/${domain}/${STELLAR_DOMAIN}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    const rows = (await res.json()) as { finalityThreshold?: number; minimumFee?: number }[]
    const fast = Array.isArray(rows) ? rows.find((row) => row.finalityThreshold === FAST_FINALITY) : undefined
    return typeof fast?.minimumFee === 'number' && fast.minimumFee >= 0 ? fast.minimumFee : null
  } catch {
    return null
  }
}

/** USDC as 6-decimal units, from text such as "2.5". Null if it is not an amount. */
export function parseUsdc(text: string): bigint | null {
  const match = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(text.trim())
  if (!match) return null
  const units = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'))
  return units > 0n ? units : null
}

/** Stellar USDC units (7 decimals) as text. */
export function formatStellarUsdc(units: bigint): string {
  const whole = units / 10_000_000n
  const fraction = (units % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : `${whole}`
}
