// Copied from frontend/wallet/lib/yield/units.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Amounts, balances and answers, shared by everything the yield screen
 * (`/yield`) sends, on either network. Every asset it uses has 7 decimals.
 */
import { Address, rpc as SorobanRpc, scValToNative } from '@stellar/stellar-sdk'

import { getNetwork } from '../network'
import { rpcOptions } from '../rpcOptions'
import { simulateRead } from '../sorobanRead'

/** How far below a fresh quote a swap or a vault withdrawal may pay out, in basis points: 1%. */
export const SLIPPAGE_BPS = 100n

/** XLM, Circle's USDC and Blend's test USDC all have 7 decimals. */
const DECIMALS = 7
const UNIT = 10n ** BigInt(DECIMALS)

/** The least to accept when `quoted` was just quoted: `quoted` less `bps` basis points, rounded down. */
export function minimumOut(quoted: bigint, bps: bigint = SLIPPAGE_BPS): bigint {
  if (quoted <= 0n) return 0n
  return (quoted * (10_000n - bps)) / 10_000n
}

/** "21.9686332" for 219686332n: 7 decimals, without trailing zeros. */
export function formatUnits(units: bigint): string {
  const negative = units < 0n
  const abs = negative ? -units : units
  const fraction = (abs % UNIT).toString().padStart(DECIMALS, '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${abs / UNIT}${fraction ? `.${fraction}` : ''}`
}

/** An amount typed by a person ("100", "2.5") in smallest units; null when it is not an amount above zero. */
export function parseUnits(input: string): bigint | null {
  const match = /^(\d{1,12})(?:\.(\d{0,7}))?$/.exec(input.trim())
  if (!match) return null
  const units = BigInt(match[1]) * UNIT + BigInt((match[2] ?? '').padEnd(DECIMALS, '0'))
  return units > 0n ? units : null
}

/**
 * What `account` holds of a token, in its smallest units, read from the
 * token's contract. Null when it cannot be read, which includes a classic
 * asset the account has no trustline for.
 */
export async function tokenBalance(token: string, account: string): Promise<bigint | null> {
  const net = getNetwork()
  const value = await simulateRead(
    new SorobanRpc.Server(net.rpcUrl, rpcOptions(net.rpcUrl)),
    token,
    'balance',
    [new Address(account).toScVal()],
    net.networkPassphrase,
  )
  return typeof value === 'bigint' ? value : null
}

/** The first amount of an answer that lists one amount per asset, or null when it is not one. */
export function firstAmount(value: unknown): bigint | null {
  if (!Array.isArray(value)) return null
  const first: unknown = value[0]
  return typeof first === 'bigint' ? first : null
}

/** What a confirmed transaction returned, as a plain value; null when it cannot be read. */
export async function returnedBy(hash: string): Promise<unknown> {
  try {
    const result = await new SorobanRpc.Server(getNetwork().rpcUrl, rpcOptions(getNetwork().rpcUrl)).getTransaction(hash)
    if (result.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS || !result.returnValue) return null
    return scValToNative(result.returnValue)
  } catch {
    return null
  }
}
