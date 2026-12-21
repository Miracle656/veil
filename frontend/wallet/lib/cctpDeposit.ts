/**
 * The browser side of a deposit from another chain (docs/CCTP_DEPOSIT.md).
 *
 * The person's own EVM wallet (MetaMask, or any wallet that injects
 * `window.ethereum`) approves and burns USDC on the source chain. Then Veil's
 * server delivers it on Stellar (app/api/cctp/deliver). Veil never holds an
 * EVM key: the EVM wallet signs and sends both transactions.
 */

import {
  depositBurn,
  encodeAllowance,
  encodeApprove,
  encodeBalanceOf,
  encodeDepositForBurnWithHook,
  fastMaxFee,
  type SourceChain,
} from './cctp'
import { forgetUnfinished, keepUnfinished, type Unfinished } from './unfinishedTransfers'

/** The EIP-1193 provider an EVM wallet injects. */
export type Eip1193 = { request(args: { method: string; params?: unknown }): Promise<unknown> }

type Fetch = (input: string, init?: RequestInit) => Promise<Response>
/** Wait `ms`, or until `signal` says not to. */
const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    })
  })

export function injectedEvm(): Eip1193 | null {
  if (typeof window === 'undefined') return null
  const provider = (window as unknown as { ethereum?: Eip1193 }).ethereum
  return provider && typeof provider.request === 'function' ? provider : null
}

/** A plain message for what an EVM wallet threw. */
export function evmErrorMessage(error: unknown): string {
  const e = error as { code?: number; message?: string }
  if (e?.code === 4001) return 'You declined it in your EVM wallet.'
  if (e?.code === -32002) return 'Your EVM wallet is already asking you something. Open it and answer.'
  return e?.message ? e.message : 'Your EVM wallet refused.'
}

const chainHex = (chainId: number) => `0x${chainId.toString(16)}`

/**
 * Switch the EVM wallet to `chain`, adding the chain first if the wallet does
 * not know it. A wallet may add a chain and stay where it was, so it is asked
 * where it is before anything is sent.
 */
export async function switchToChain(provider: Eip1193, chain: SourceChain): Promise<void> {
  const move = () =>
    provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: chainHex(chain.chainId) }] })
  const isThere = async () => Number(await provider.request({ method: 'eth_chainId' })) === chain.chainId
  try {
    await move()
  } catch (error: unknown) {
    if ((error as { code?: number })?.code !== 4902) throw error
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: chainHex(chain.chainId),
          chainName: chain.name,
          nativeCurrency: { ...chain.gas, decimals: 18 },
          rpcUrls: [chain.rpcUrl],
          blockExplorerUrls: [chain.explorer],
        },
      ],
    })
    if (!(await isThere())) await move()
  }
  if (!(await isThere())) throw new Error(`Your EVM wallet is on another chain. Switch it to ${chain.name} and try again.`)
}

export async function connectEvm(provider: Eip1193): Promise<string> {
  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[] | undefined
  if (!accounts?.[0]) throw new Error('Your EVM wallet gave no account.')
  return accounts[0]
}

async function readUint(provider: Eip1193, to: string, data: string): Promise<bigint> {
  const out = (await provider.request({ method: 'eth_call', params: [{ to, data }, 'latest'] })) as string
  return out && out !== '0x' ? BigInt(out) : 0n
}

/** USDC held on the source chain, in 6-decimal units. */
export const usdcOnSource = (provider: Eip1193, chain: SourceChain, owner: string) =>
  readUint(provider, chain.usdc, encodeBalanceOf(owner))

export type DeliveryInfo = {
  relayer: string
  network: 'testnet'
  sources: { name: string; domain: number; fastFeeBps: number | null }[]
}

/** Whether this server delivers deposits, and Circle's current Fast fee; null if it does not. */
export async function fetchDeliveryInfo(fetchImpl: Fetch = fetch): Promise<DeliveryInfo | null> {
  try {
    const res = await fetchImpl('/api/cctp/deliver', { cache: 'no-store' })
    if (!res.ok) return null
    const body = (await res.json()) as DeliveryInfo
    return typeof body?.relayer === 'string' && Array.isArray(body.sources) ? body : null
  } catch {
    return null
  }
}

export type Recipient = { address: string; kind: 'spending' | 'wallet' }

/**
 * Where a deposit lands. The spending account, if it already trusts this USDC,
 * because Send, Swap and Pay spend from there. Otherwise the wallet contract,
 * which needs no trustline: the dashboard shows USDC held there and offers to
 * move it.
 */
export async function depositRecipient(opts: {
  spending: string | null
  wallet: string
  horizonUrl: string
  usdcIssuer: string
  fetchImpl?: Fetch
}): Promise<Recipient> {
  const { spending, wallet, horizonUrl, usdcIssuer, fetchImpl = fetch } = opts
  if (!spending) return { address: wallet, kind: 'wallet' }
  try {
    const res = await fetchImpl(`${horizonUrl.replace(/\/$/, '')}/accounts/${spending}`)
    if (!res.ok) return { address: wallet, kind: 'wallet' }
    const account = (await res.json()) as { balances?: { asset_code?: string; asset_issuer?: string }[] }
    const trusts = account.balances?.some((b) => b.asset_code === 'USDC' && b.asset_issuer === usdcIssuer)
    return trusts ? { address: spending, kind: 'spending' } : { address: wallet, kind: 'wallet' }
  } catch {
    return { address: wallet, kind: 'wallet' }
  }
}

/** A transaction that was mined and failed, so it moved nothing. */
class Reverted extends Error {}

async function confirmed(provider: Eip1193, chain: SourceChain, hash: string, sleep: (ms: number) => Promise<void>) {
  for (let tries = 0; tries < 90; tries += 1) {
    const receipt = (await provider.request({ method: 'eth_getTransactionReceipt', params: [hash] })) as { status?: string } | null
    if (receipt?.status) {
      if (receipt.status !== '0x1') throw new Reverted(`The transaction failed on ${chain.name}.`)
      return
    }
    await sleep(2000)
  }
  throw new Error(`The transaction was not confirmed on ${chain.name} in time.`)
}

export type DepositStep = 'approving' | 'burning'

/**
 * Burn `amount` (6-decimal units) of USDC on `chain` for `recipient` on
 * Stellar: approve Circle's token messenger if needed, then burn. Fast when
 * `feeBps` is given, else Standard. Resolves with the burn's hash once it is
 * confirmed on the source chain. From the moment it is sent until it is
 * delivered it is kept for `wallet` (lib/unfinishedTransfers.ts).
 */
export async function sendDeposit(opts: {
  provider: Eip1193
  chain: SourceChain
  from: string
  wallet: string
  recipient: string
  amount: bigint
  feeBps: number | null
  onStep: (step: DepositStep, hash?: string) => void
  sleep?: (ms: number) => Promise<void>
}): Promise<string> {
  const { provider, chain, from, wallet, recipient, amount, feeBps, onStep, sleep = pause } = opts
  const allowance = await readUint(provider, chain.usdc, encodeAllowance(from, chain.tokenMessenger))
  if (allowance < amount) {
    onStep('approving')
    const approval = (await provider.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: chain.usdc, data: encodeApprove(chain.tokenMessenger, amount) }],
    })) as string
    await confirmed(provider, chain, approval, sleep)
  }
  const burn = depositBurn(chain, recipient, amount, feeBps === null ? null : { maxFee: fastMaxFee(amount, feeBps) })
  const hash = (await provider.request({
    method: 'eth_sendTransaction',
    params: [{ from, to: chain.tokenMessenger, data: encodeDepositForBurnWithHook(burn) }],
  })) as string
  onStep('burning', hash)
  keepUnfinished(wallet, { domain: chain.domain, hash })
  try {
    await confirmed(provider, chain, hash, sleep)
  } catch (error) {
    if (error instanceof Reverted) forgetUnfinished(wallet, hash)
    throw error
  }
  return hash
}

export type Delivered =
  | { status: 'delivered'; hash: string; recipient: string; amount: string; feeXlm: number }
  | { status: 'already-delivered'; recipient: string; amount: string }
export type DeliveryAnswer = { status: 'waiting'; detail: string } | Delivered

/** Ask Veil's server, once, to deliver the burn `transactionHash` on Stellar. */
export async function askDelivery(domain: number, transactionHash: string, fetchImpl: Fetch = fetch): Promise<DeliveryAnswer> {
  const res = await fetchImpl('/api/cctp/deliver', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sourceDomain: domain, transactionHash }),
  })
  const body = (await res.json().catch(() => ({}))) as { status?: string; detail?: string; error?: string }
  if (res.status === 202 && body.status === 'waiting') return { status: 'waiting', detail: body.detail ?? 'Waiting for Circle.' }
  if (res.ok && (body.status === 'delivered' || body.status === 'already-delivered')) return body as unknown as Delivered
  throw new Error(body.error ?? `Veil could not deliver it (HTTP ${res.status}).`)
}

type Waiting = {
  /** Stops asking. A question already asked is still answered, as that may be the delivery. */
  signal?: AbortSignal
  intervalMs?: number
  timeoutMs?: number
  fetchImpl?: Fetch
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
}

/**
 * Ask every `intervalMs` until it is delivered, and then forget it for
 * `wallet`. Null when it is still on its way after `timeoutMs`, or when the
 * wait was stopped: it can be asked for again at any time.
 */
export async function waitForDelivery(
  wallet: string,
  { domain, hash }: Unfinished,
  onWaiting: (detail: string) => void,
  { signal, intervalMs = 5000, timeoutMs = 30 * 60_000, fetchImpl = fetch, sleep = pause, now = Date.now }: Waiting = {},
): Promise<Delivered | null> {
  const until = now() + timeoutMs
  for (;;) {
    const answer = await askDelivery(domain, hash, fetchImpl)
    if (answer.status !== 'waiting') {
      forgetUnfinished(wallet, hash)
      return answer
    }
    onWaiting(answer.detail)
    if (signal?.aborted || now() >= until) return null
    await sleep(intervalMs, signal)
    if (signal?.aborted) return null
  }
}
