// Copied from frontend/wallet/lib/findTransfers.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Finding USDC that an EVM account has sent to a Veil wallet through Circle's
 * CCTP, from anywhere (docs/CCTP_DEPOSIT.md), so that nobody has to look for a
 * transaction hash.
 *
 * Every burn is a DepositForBurn event of Circle's TokenMessengerV2 on the
 * source chain, with the account that sent it as an indexed topic. They are
 * read through the person's own EVM wallet, with eth_getLogs. Nothing here asks
 * the person anything: no signature, no transaction, no change of chain.
 *
 * How many blocks one question may cover is up to the provider behind the
 * wallet, and differs a lot, so the whole time is asked for first and then
 * smaller pieces, newest first. The number of questions is fixed, so on a slow
 * provider it may not get all the way back. It says how far it got.
 *
 * The event names the account that called Circle's contract. A bridge app may
 * send through a contract of its own, and then that is the one named: such a
 * transfer is not found this way, only by its transaction.
 */

import {
  CCTP_STELLAR,
  STELLAR_DOMAIN,
  contractBytes32,
  hexToBytes,
  parseForwardRecipient,
  type CctpNetwork,
  type SourceChain,
} from './cctp'
import { onAnotherChain } from './cctpDeposit'
import { EvmRefused, EvmSilent, Stopped, readEvm, type Eip1193 } from './evmWallets'
import { isEvmHash } from './unfinishedTransfers'

/**
 * TokenMessengerV2's event (circlefin/evm-cctp-contracts, src/v2):
 * DepositForBurn(address indexed burnToken, uint256 amount, address indexed
 * depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32
 * destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32
 * indexed minFinalityThreshold, bytes hookData)
 */
export const BURN_EVENT = '0x0c8c1cbdc5190613ebd485511d4e2812cfa45eecb79d845893331fedad5130a5'

/** How far back to look. */
export const LOOK_BACK_DAYS = 7
/** The most transfers to give: the newest ones. */
export const MOST_FOUND = 5
/**
 * The most times to ask for logs, the refused ones included. On 22 December
 * 2026 Base made five blocks a second, so where 50,000 is the most one question
 * may cover, this gets four and a half days back, in about ten seconds.
 */
export const MAX_QUESTIONS = 40
/** How many blocks to ask about at once, the next one when a piece is refused. */
const PIECES = [Infinity, 50_000, 10_000, 2_000, 500]
/** Over how many blocks the chain's pace is measured. */
const PACE_BLOCKS = 10_000
/** After a refusal, as it may have been for asking too fast. */
const REST_MS = 400
/** How many questions may go without an answer: each takes READ_MS to find out. */
const MOST_SILENT = 2

/** An event as eth_getLogs gives it. */
export type BurnLog = {
  address: string
  topics: string[]
  data: string
  blockNumber: string
  logIndex: string
  transactionHash: string
  /** In seconds. Many nodes leave it out. */
  blockTimestamp?: string
  /** Its block is no longer part of the chain. */
  removed?: boolean
}

export type FoundBurn = {
  /** The transaction on the source chain. */
  hash: string
  /** All it sends to this wallet, in 6-decimal units, before Circle's fee. */
  amount: bigint
  /** In how many transfers. Nearly always one: Veil delivers one of a transaction. */
  parts: number
  /** The Stellar addresses it is for: one, unless its transfers go to several of those asked about. */
  recipients: string[]
  /** When it left, or null if that could not be read. */
  leftAt: Date | null
}

export type Search = {
  /** Newest first. */
  burns: FoundBurn[]
  /** How far back it looked, or null when it was stopped before it had read anything. */
  since: Date | null
  /**
   * `all`      it looked back the whole time
   * `enough`   it found MOST_FOUND, and left out any that are older
   * `short`    it could not look all the way back: the wallet's provider would
   *            not, or MAX_QUESTIONS were asked
   * `stopped`  the person stopped it
   */
  ended: 'all' | 'enough' | 'short' | 'stopped'
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const hex = (n: number) => `0x${n.toString(16)}`
const addressTopic = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`

/**
 * What a burn sends, from the event of it: how much, from which account, and to
 * which Stellar address. Null unless it is a burn of `chain`'s USDC to Stellar
 * `network` through Circle's forwarder there, which is all Veil delivers.
 */
export function readBurn(log: BurnLog, chain: SourceChain, network: CctpNetwork): { amount: bigint; depositor: string; recipient: string } | null {
  try {
    if (log.removed || !isEvmHash(log.transactionHash) || !same(log.address, chain.tokenMessenger)) return null
    const [event, token, depositor] = log.topics
    if (!same(event, BURN_EVENT) || !same(token, addressTopic(chain.usdc))) return null
    const data = hexToBytes(log.data)
    const word = (i: number) => log.data.slice(2 + i * 64, 2 + (i + 1) * 64).toLowerCase()
    const uint = (i: number) => BigInt(`0x${word(i)}`)
    const circle = CCTP_STELLAR[network]
    const forwarder = contractBytes32(circle.forwarder).slice(2)
    const goesToStellar = uint(2) === BigInt(STELLAR_DOMAIN) && word(3) === contractBytes32(circle.minter).slice(2)
    if (!goesToStellar || word(1) !== forwarder || word(4) !== forwarder) return null
    // The hook data: where it starts, then its length, then its bytes.
    const start = Number(uint(6))
    const length = Number(BigInt(`0x${log.data.slice(2 + start * 2, 2 + start * 2 + 64)}`))
    if (start + 32 + length > data.length) return null
    const recipient = parseForwardRecipient(data.slice(start + 32, start + 32 + length))
    return recipient ? { amount: uint(0), depositor: `0x${depositor.slice(-40).toLowerCase()}`, recipient } : null
  } catch {
    // Not laid out as one.
    return null
  }
}

type Block = { number: number; at: number }

type Read = (method: string, params?: unknown) => Promise<unknown>

async function readBlock(read: Read, tag: string): Promise<Block> {
  const block = (await read('eth_getBlockByNumber', [tag, false])) as { number?: string; timestamp?: string } | null
  const [number, seconds] = [Number(block?.number), Number(block?.timestamp)]
  if (!block?.number || !block.timestamp || !Number.isSafeInteger(number) || !Number.isFinite(seconds)) throw new Error('Not a block.')
  return { number, at: seconds * 1000 }
}

/** EIP-1193's words for a wallet that is locked, or that no longer talks to Veil or to the chain. */
const LOCKED = 4100
const LET_GO = [LOCKED, 4900, 4901]
const codeOf = (error: unknown) => (error as { code?: number } | null)?.code ?? 0

/** The error for a wallet that failed to answer, whose own words are its provider's and say nothing the person can do. */
function unread(error: unknown, chain: SourceChain): Error {
  if (error instanceof Stopped || error instanceof EvmSilent) return error
  if (codeOf(error) === LOCKED) return new EvmRefused('', LOCKED, { kind: 'connect', what: 'approve the connection' })
  return new Error(`Your EVM wallet could not read ${chain.name} just now. Try again, or use the transaction below.`)
}

/**
 * The transfers `account` has sent from `chain` to any of `recipients` on
 * Stellar `network`, at most MOST_FOUND of them, from the last LOOK_BACK_DAYS
 * or as much of them as MAX_QUESTIONS get through.
 *
 * The wallet has to be on `chain` and still give `account` after every answer.
 * Otherwise what it said may be about another chain or be shown for the wrong
 * account, and this throws. It throws too when nothing at all could be read:
 * that is not the same as finding nothing. A question about the account, the
 * chain or its newest block that fails is asked once more before it throws.
 */
export async function findTransfers(opts: {
  provider: Eip1193
  chain: SourceChain
  account: string
  recipients: readonly string[]
  network: CctpNetwork
  signal?: AbortSignal
  /** How far back it has looked so far. */
  onBack?: (since: Date) => void
  sleep?: (ms: number) => Promise<void>
}): Promise<Search> {
  const { provider, chain, account, recipients, network, signal, onBack } = opts
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  const read: Read = (method, params) => readEvm(provider, method, params)
  const orAgain = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work()
    } catch (error: unknown) {
      if (error instanceof Stopped || LET_GO.includes(codeOf(error))) throw unread(error, chain)
      await sleep(REST_MS)
      return work().catch((again: unknown) => {
        throw unread(again, chain)
      })
    }
  }

  const stillThere = async () => {
    if (Number(await orAgain(() => read('eth_chainId'))) !== chain.chainId) throw onAnotherChain(chain)
    const [now] = ((await orAgain(() => read('eth_accounts'))) ?? []) as string[]
    // A locked wallet may give none.
    if (now && !same(now, account)) throw new Error('Your EVM wallet changed account while Veil was looking. Look again.')
  }

  await stillThere()
  const head = await orAgain(() => readBlock(read, 'latest'))
  // Chains make a block every quarter of a second, or every twelve: the time is turned into blocks by its own pace.
  const before = head.number > 0 ? await orAgain(() => readBlock(read, hex(Math.max(0, head.number - PACE_BLOCKS)))) : head
  const pace = (head.at - before.at) / (head.number - before.number)
  const perBlock = pace > 0 ? pace : 2_000
  const oldest = Math.max(0, head.number - Math.ceil((LOOK_BACK_DAYS * 24 * 3600_000) / perBlock))
  /** When `block` was, near enough to say while it is still looking. */
  const about = (block: number) => new Date(head.at - (head.number - block) * perBlock)

  /** By transaction. `parts` are the burns in it, by where they stand in their block. */
  const found = new Map<string, { log: BurnLog; to: Set<string>; parts: Map<string, bigint> }>()
  let leftOut = false
  /** The newest block that has not been looked at. */
  let next = head.number
  let size = 0
  let silent = 0
  let questions = 0
  /** Whether the last question was answered. One refused right after may only have come too soon. */
  let answered = false
  while (next >= oldest && found.size < MOST_FOUND && questions < MAX_QUESTIONS && !signal?.aborted) {
    const from = Math.max(oldest, next - PIECES[size] + 1)
    questions += 1
    let logs: unknown
    let refused = false
    try {
      logs = await read('eth_getLogs', [
        {
          address: chain.tokenMessenger,
          fromBlock: hex(from),
          toBlock: hex(next),
          topics: [BURN_EVENT, addressTopic(chain.usdc), addressTopic(account)],
        },
      ])
      refused = !Array.isArray(logs)
    } catch (error: unknown) {
      if (error instanceof Stopped || LET_GO.includes(codeOf(error))) throw unread(error, chain)
      if (error instanceof EvmSilent) silent += 1
      refused = true
    }
    await stillThere()
    if (refused) {
      if (answered && silent < MOST_SILENT) {
        answered = false
        await sleep(REST_MS)
        continue
      }
      const asked = next - from + 1
      const smaller = PIECES.findIndex((piece) => piece < asked)
      if (smaller < 0 || silent >= MOST_SILENT) break
      size = smaller
      await sleep(REST_MS)
      continue
    }
    answered = true
    const mine = (logs as BurnLog[]).flatMap((log) => {
      const burn = readBurn(log, chain, network)
      return burn && same(burn.depositor, account) && recipients.includes(burn.recipient) ? [{ log, ...burn }] : []
    })
    mine.sort((a, b) => Number(b.log.blockNumber) - Number(a.log.blockNumber) || Number(b.log.logIndex) - Number(a.log.logIndex))
    for (const { log, recipient, amount } of mine) {
      const seen = found.get(log.transactionHash)
      if (seen) {
        seen.parts.set(log.logIndex, amount)
        seen.to.add(recipient)
      } else if (found.size < MOST_FOUND) {
        found.set(log.transactionHash, { log, to: new Set([recipient]), parts: new Map([[log.logIndex, amount]]) })
      } else leftOut = true
    }
    next = from - 1
    onBack?.(about(from))
  }

  const looked = next < head.number
  if (!looked && !signal?.aborted) {
    throw new Error(`Your EVM wallet would not let Veil look through its transfers on ${chain.name}. Use the transaction below instead.`)
  }

  const timeOf = async (block: number, said?: string) => {
    if (said && Number(said) > 0) return new Date(Number(said) * 1000)
    return new Date((await readBlock(read, hex(block))).at)
  }
  const burns: FoundBurn[] = []
  for (const [hash, { log, to, parts }] of found) {
    const leftAt = await timeOf(Number(log.blockNumber), log.blockTimestamp).catch(() => null)
    const amount = [...parts.values()].reduce((sum, part) => sum + part, 0n)
    burns.push({ hash, amount, parts: parts.size, recipients: [...to], leftAt })
  }
  const since = looked ? await timeOf(next + 1).catch(() => about(next + 1)) : null
  await stillThere()
  const ended = leftOut ? 'enough' : next < oldest ? 'all' : found.size >= MOST_FOUND ? 'enough' : signal?.aborted ? 'stopped' : 'short'
  return { burns, since, ended }
}
