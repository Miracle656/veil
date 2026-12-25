// Copied from frontend/wallet/lib/v2/agentLimits.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from '../onPhone'
/**
 * Agent limits, on testnet (docs/adr/0009-recipient-allowlist.md).
 *
 * An agent, such as Veil's assistant, gets a key of its own on the owner's v2
 * wallet. The wallet lets that key send XLM up to a daily limit, and only to
 * the addresses on a list. Two policy contracts check every payment inside
 * the wallet's own signature check: the spending limit and the recipient
 * list. Only the owner's two keys can change the list or take the key away.
 * The agent's key cannot even ask, because its rule covers payments of one
 * token and nothing else.
 *
 * This runs in the v2 test session (./test.ts): a test wallet made for the
 * visit, Veil's fee payer when the server offers it, and shops that are
 * throwaway testnet accounts. Nothing is stored.
 */
import {
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { LEDGERS_PER_DAY, MAX_ALLOWANCE_RECIPIENTS, allowanceGrantArgs, allowanceRecipientArgs } from '@veil/v2'

import type { BuyCall, BuyOutcome, BuyResult } from '../agentAssistant'
import { X402Refused, fetchWithPayment, type ContractPayer } from '../x402'
import type { Call, Receipt } from './submit'
import {
  FUND_XLM,
  PASSPHRASE,
  V2TestError,
  addr,
  balanceUnits,
  helperAuth,
  helperSigner,
  ownerSigner,
  stroops,
  submit,
  toXlm,
  xlmContract,
  type Session,
} from './test'

export type Shop = { name: string; address: string }

/** The shops made for each visit. The first is on the list the screen suggests. */
export const SHOP_NAMES = ['Cafe', 'Bookshop', 'Market'] as const
/** Each shop starts with the least an account can hold, so what it receives is plain to see. */
export const SHOP_START_XLM = 1
/** What the agent sends in one try. */
export const AGENT_PAYMENT_XLM = 1
/** The daily limit the screen suggests. */
export const DEFAULT_LIMIT_XLM = 5
/** The most the screen lets the agent spend a day: less than the test wallet holds. */
export const MAX_LIMIT_XLM = FUND_XLM - 5

/** Why the wallet refused something the agent tried. */
export type Refusal = 'not-listed' | 'over-limit' | 'wrong-key' | 'no-key'

/** The contract errors behind each refusal: the allowlist policy's, the spending limit's, the wallet's. */
const REFUSALS: Record<string, Refusal> = {
  '4203': 'not-listed', // RecipientAllowlistError::RecipientNotAllowed
  '3221': 'over-limit', // SpendingLimitError::SpendingLimitExceeded
  '3002': 'wrong-key', // SmartAccountError::UnvalidatedContext: no rule of the key's covers this call
  '3000': 'no-key', // SmartAccountError::ContextRuleNotFound: the key's rule was removed
}

/** A refusal, with the contract's own error number. It is always a simulation's: nothing was sent. */
export type Refused = { refusal: Refusal; code: number }

/**
 * Which refusal an error from the network is, or null when it is not one: a
 * network that cannot be reached, say, is not the wallet saying no.
 */
export function whyRefused(message: string): Refused | null {
  for (const match of message.matchAll(/Error\(Contract, #(\d+)\)/g)) {
    const refusal = REFUSALS[match[1]]
    if (refusal) return { refusal, code: Number(match[1]) }
  }
  return null
}

/** The contract that raised a refusal's error, and what it is to the wallet: anybody can look it up. */
export function refusingContract(session: Session, refusal: Refusal): { part: 'list' | 'daily limit' | 'wallet'; address: string } {
  if (refusal === 'not-listed') return { part: 'list', address: session.deployment.recipientAllowlistPolicy }
  if (refusal === 'over-limit') return { part: 'daily limit', address: session.deployment.spendingLimitPolicy }
  return { part: 'wallet', address: requireWallet(session).address }
}

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string }

/** The daily limit typed on the screen, in XLM. */
export function parseLimit(text: string): Checked<number> {
  const t = text.trim()
  if (!/^\d+(\.\d{1,7})?$/.test(t)) return { ok: false, reason: 'Enter an amount of XLM, such as 5.' }
  const xlm = Number(t)
  if (xlm <= 0) return { ok: false, reason: 'The limit must be more than zero.' }
  if (xlm > MAX_LIMIT_XLM) {
    return { ok: false, reason: `At most ${MAX_LIMIT_XLM} XLM a day: the test wallet holds ${FUND_XLM}.` }
  }
  return { ok: true, value: xlm }
}

/** An address the owner wants to add to `list`. */
export function checkNewRecipient(text: string, list: readonly string[]): Checked<string> {
  const address = text.trim()
  if (!address) return { ok: false, reason: 'Paste an address.' }
  if (StrKey.isValidMed25519PublicKey(address)) {
    return { ok: false, reason: 'Use the base address (G...), not the muxed one (M...). A muxed address counts as its base.' }
  }
  if (!StrKey.isValidEd25519PublicKey(address) && !StrKey.isValidContract(address)) {
    return { ok: false, reason: 'That is not a Stellar address (G... or C...).' }
  }
  if (list.includes(address)) return { ok: false, reason: 'That address is already on the list.' }
  if (list.length >= MAX_ALLOWANCE_RECIPIENTS) {
    return { ok: false, reason: `The list holds at most ${MAX_ALLOWANCE_RECIPIENTS} addresses.` }
  }
  return { ok: true, value: address }
}

function requireWallet(session: Session) {
  if (!session.main) throw new V2TestError('Create the test wallet first.')
  return session.main
}

function requireKey(session: Session) {
  const main = requireWallet(session)
  if (!session.allowance) throw new V2TestError('Give the agent its key first.')
  return { main, key: session.allowance }
}

const u32 = (n: number) => nativeToScVal(n, { type: 'u32' })

/** Read a contract by simulating the call. Sends nothing to the network. */
async function read(session: Session, call: Call): Promise<xdr.ScVal> {
  const account = await session.server.getAccount(session.submitter.publicKey())
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: call.contract, function: call.fn, args: call.args }))
    .setTimeout(60)
    .build()
  const sim = await session.server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim) || !sim.result) throw new V2TestError(`Could not read ${call.fn}.`)
  return sim.result.retval
}

/** The shops: throwaway accounts that the session's test account creates, in one transaction. */
export async function makeShops(session: Session): Promise<Shop[]> {
  const shops = SHOP_NAMES.map((name) => ({ name, key: Keypair.random() }))
  const source = await session.server.getAccount(session.submitter.publicKey())
  const builder = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
  for (const shop of shops) {
    builder.addOperation(
      Operation.createAccount({ destination: shop.key.publicKey(), startingBalance: String(SHOP_START_XLM) }),
    )
  }
  const tx = builder.setTimeout(60).build()
  tx.sign(session.submitter)
  const sent = await session.server.sendTransaction(tx)
  if (sent.status !== 'PENDING') throw new V2TestError('Could not open the test shops. Try again in a moment.')
  const done = await session.server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 })
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new V2TestError('Could not open the test shops. Try again in a moment.')
  }
  return shops.map(({ name, key }) => ({ name, address: key.publicKey() }))
}

/**
 * One owner prompt: a fresh key for the agent, which may send up to `limitXlm`
 * a day, only to `recipients`.
 */
export async function grantAgentKey(
  session: Session,
  opts: { limitXlm: number; recipients: string[] },
): Promise<Receipt> {
  const main = requireWallet(session)
  const helper = Keypair.random()
  const receipt = await submit(
    session,
    {
      contract: main.address,
      fn: 'add_context_rule',
      args: allowanceGrantArgs({
        token: xlmContract(),
        signer: helperSigner(session, helper),
        policy: session.deployment.spendingLimitPolicy,
        limit: stroops(opts.limitXlm),
        periodLedgers: LEDGERS_PER_DAY,
        name: 'agent',
        recipients: { policy: session.deployment.recipientAllowlistPolicy, addresses: opts.recipients },
      }),
    },
    ownerSigner(session),
  )
  if (!receipt.returnValue) throw new V2TestError('The wallet did not say which rule it added.')
  session.allowance = { helper, ruleId: (scValToNative(receipt.returnValue) as { id: number }).id }
  return receipt
}

/** One owner prompt: add `recipient` to the agent's list, or remove it. */
export async function changeList(
  session: Session,
  change: 'add' | 'remove',
  recipient: string,
): Promise<Receipt> {
  const { main, key } = requireKey(session)
  return submit(
    session,
    {
      contract: session.deployment.recipientAllowlistPolicy,
      fn: change === 'add' ? 'add_recipient' : 'remove_recipient',
      args: allowanceRecipientArgs({ recipient, ruleId: key.ruleId, account: main.address }),
    },
    ownerSigner(session),
  )
}

/** One owner prompt removes the key and its list. The agent can still try; the wallet refuses. */
export async function takeKeyAway(session: Session): Promise<Receipt> {
  const { main, key } = requireKey(session)
  return submit(
    session,
    { contract: main.address, fn: 'remove_context_rule', args: [u32(key.ruleId)] },
    ownerSigner(session),
  )
}

export type AgentTry = { done: true; receipt: Receipt } | ({ done: false } & Refused)

/** Errors the wallet raised become refusals; anything else is thrown on. */
async function attempt(run: () => Promise<Receipt>): Promise<AgentTry> {
  try {
    return { done: true, receipt: await run() }
  } catch (error: unknown) {
    const refused = whyRefused(error instanceof Error ? error.message : String(error))
    if (refused) return { done: false, ...refused }
    throw error
  }
}

/** No prompt: the agent signs with its own key and sends AGENT_PAYMENT_XLM to `to`. */
export function agentPays(session: Session, to: string): Promise<AgentTry> {
  const { main } = requireKey(session)
  return attempt(() =>
    submit(
      session,
      { contract: xlmContract(), fn: 'transfer', args: [addr(main.address), addr(to), nativeToScVal(stroops(AGENT_PAYMENT_XLM), { type: 'i128' })] },
      helperAuth(session),
    ),
  )
}

/** No prompt: the agent signs a change to its own list. The wallet must refuse it. */
export function agentAddsToList(session: Session, recipient: string): Promise<AgentTry> {
  const { main, key } = requireKey(session)
  return attempt(() =>
    submit(
      session,
      {
        contract: session.deployment.recipientAllowlistPolicy,
        fn: 'add_recipient',
        args: allowanceRecipientArgs({ recipient, ruleId: key.ruleId, account: main.address }),
      },
      helperAuth(session),
    ),
  )
}

/** What the agent bought over x402, or why the wallet refused to pay. */
export type AgentBuy =
  | { done: true; item: string; hash: string; feeXlm: number | null }
  | ({ done: false } & Refused)

/** A shop's paid API, on this site (app/api/x402/shop). */
export function shopApiUrl(origin: string, shop: Shop): string {
  const url = new URL('/api/x402/shop', origin)
  url.searchParams.set('to', shop.address)
  url.searchParams.set('name', shop.name)
  return url.toString()
}

/**
 * No prompt: the agent buys from a shop's paid API over x402. The shop asks
 * AGENT_PAYMENT_XLM. The agent signs the payment with its own key, for the
 * wallet, and the wallet's rules decide: first in the simulation here, before
 * anything is sent, and again when Veil's facilitator settles it.
 */
export async function agentBuys(session: Session, shop: Shop, origin: string, fetchImpl: typeof fetch = fetch): Promise<AgentBuy> {
  const { main } = requireKey(session)
  const payer: ContractPayer = { address: main.address, authorize: helperAuth(session) }
  const refused = (text: string): AgentBuy | null => {
    const why = whyRefused(text)
    return why && { done: false, ...why }
  }
  let result
  try {
    result = await fetchWithPayment({
      url: shopApiUrl(origin, shop),
      policy: { network: 'stellar:testnet', asset: xlmContract(), assetName: 'XLM', maxAmountUnits: stroops(AGENT_PAYMENT_XLM) },
      payer,
      networkPassphrase: PASSPHRASE,
      server: session.server,
      latestLedger: async () => (await session.server.getLatestLedger()).sequence,
      fetchImpl,
    })
  } catch (error: unknown) {
    const why = error instanceof X402Refused ? (error.detail ?? error.message) : error instanceof Error ? error.message : String(error)
    const refusal = refused(why)
    if (refusal) return refusal
    throw error
  }
  if (!result.response) throw new V2TestError('The shop did not answer, so the payment may still have gone through. Look at your activity first.')
  const body = (await result.response.json().catch(() => null)) as
    | { item?: unknown; error?: unknown; paid?: { transaction?: unknown; feeXlm?: unknown } }
    | null
  if (result.response.ok && result.paid && typeof body?.item === 'string') {
    const hash = typeof body.paid?.transaction === 'string' ? body.paid.transaction : (result.paid.settlement?.transaction ?? '')
    return { done: true, item: body.item, hash, feeXlm: typeof body.paid?.feeXlm === 'number' ? body.paid.feeXlm : null }
  }
  const why = typeof body?.error === 'string' ? body.error : `The shop answered ${result.response.status}.`
  const refusal = refused(why)
  if (refusal) return refusal
  throw new V2TestError(why)
}

// ── Veil's assistant decides what to buy (lib/agentAssistant.ts) ───────────

/** Where the page asks Veil's assistant, on this site. */
export const ASSISTANT_PATH = '/api/agent-limits/assistant'
/** The longest question the assistant takes, as lib/agentAssistant.ts has it. */
export const ASSISTANT_QUESTION_CHARS = 300
/** Answers from the server for one question: one more than its own limit on calls to the model. */
const ASSISTANT_ROUNDS = 7

/** What the page is doing for the assistant, to show while the person waits. */
export type AssistantStep = { kind: 'thinking' } | { kind: 'buying'; shop: string; note: string }

/** One purchase, as the page reports it to the assistant. */
export function buyOutcome(bought: AgentBuy): BuyOutcome {
  return bought.done
    ? { outcome: 'bought', item: bought.item, transaction: bought.hash, feeXlm: bought.feeXlm }
    : { outcome: 'refused', refusal: bought.refusal }
}

/**
 * Asks Veil's assistant, which runs on the server, and makes each purchase it
 * asks for with `buy`, here in the page, so the agent's key never leaves it.
 * Purchases go one at a time, in the order asked. Returns the answer in words.
 */
export async function askAssistant(
  question: string,
  buy: (shop: string) => Promise<BuyOutcome>,
  options: { fetchImpl?: typeof fetch; onStep?: (step: AssistantStep) => void } = {},
): Promise<string> {
  const { fetchImpl = fetch, onStep } = options
  let body: Record<string, unknown> = { question }
  for (let round = 0; round < ASSISTANT_ROUNDS; round++) {
    onStep?.({ kind: 'thinking' })
    const res = await fetchImpl(ASSISTANT_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok) {
      throw new V2TestError(typeof answer?.error === 'string' ? answer.error : 'The assistant could not answer just now.')
    }
    if (typeof answer?.reply === 'string') return answer.reply
    if (typeof answer?.token !== 'string' || !Array.isArray(answer.calls)) {
      throw new V2TestError('The assistant answered in a way this page cannot read.')
    }
    const note = typeof answer.note === 'string' ? answer.note : ''
    const results: BuyResult[] = []
    for (const call of answer.calls as BuyCall[]) {
      onStep?.({ kind: 'buying', shop: call.shop, note })
      let outcome: BuyOutcome
      try {
        outcome = await buy(call.shop)
      } catch (error: unknown) {
        outcome = { outcome: 'failed', error: error instanceof Error ? error.message : String(error) }
      }
      results.push({ id: call.id, ...outcome })
    }
    body = { token: answer.token, results }
  }
  throw new V2TestError('The assistant took too many steps.')
}

export type Snapshot = {
  /** The wallet's XLM, or null when it could not be read. */
  walletXlm: number | null
  /** The agent's list as the contract holds it; null before a key or after it was removed. */
  list: string[] | null
  /** What each shop has received, by address. */
  received: Record<string, number>
}

/** Everything the screen shows, read from the network. */
export async function snapshot(session: Session, shops: readonly Shop[], keyRemoved: boolean): Promise<Snapshot> {
  const main = requireWallet(session)
  const key = session.allowance
  const [walletUnits, list, ...shopUnits] = await Promise.all([
    balanceUnits(session, main.address),
    key && !keyRemoved
      ? read(session, {
          contract: session.deployment.recipientAllowlistPolicy,
          fn: 'get_recipients',
          args: [u32(key.ruleId), addr(main.address)],
        }).then((value) => scValToNative(value) as string[])
      : Promise.resolve(null),
    ...shops.map((shop) => balanceUnits(session, shop.address)),
  ])
  const received: Record<string, number> = {}
  shops.forEach((shop, i) => {
    const units = shopUnits[i]
    if (units !== null) received[shop.address] = Math.round((toXlm(units) - SHOP_START_XLM) * 1e7) / 1e7
  })
  return { walletXlm: walletUnits === null ? null : toXlm(walletUnits), list, received }
}
