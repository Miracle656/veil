// Copied from frontend/wallet/lib/cctpDeposit.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from './onPhone'
/**
 * The browser side of a deposit from another chain (docs/CCTP_DEPOSIT.md).
 *
 * The person's own EVM wallet (MetaMask, or any other lib/evmWallets.ts finds)
 * approves and burns USDC on the source chain. Then Veil's server delivers it
 * on Stellar (app/api/cctp/deliver). Veil never holds an EVM key: the EVM
 * wallet signs and sends both transactions.
 *
 * Every function that talks to Veil's server takes the Stellar network,
 * testnet unless said. On mainnet Veil delivers only to a Veil wallet it can
 * sign for, or to the spending account of one: those functions also take
 * `walletKey`, the wallet's passkey public key as hex, and send it in the body,
 * so the server can tell the wallet is the passkey's own, and set it up first if
 * it is not there yet (setUpWallet).
 */

import {
  MOST_ONE_BRINGS,
  burnRefusal,
  depositBurn,
  encodeAllowance,
  encodeApprove,
  encodeBalanceOf,
  encodeDepositForBurnWithHook,
  fastMaxFee,
  isAccountNeed,
  type AccountNeed,
  type CctpNetwork,
  sourceChains,
  type RecipientCheck,
  type SourceChain,
} from './cctp'
import { EvmRefused, EvmSilent, READ_MS, askPerson, readEvm, type Ask, type Attention, type Eip1193 } from './evmWallets'
import { forgetUnfinished, keepUnfinished, type Unfinished } from './unfinishedTransfers'

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** Veil's delivery route for `network`. Testnet's keeps the address it always had. */
const deliveryRoute = (network: CctpNetwork) =>
  network === 'mainnet' ? '/api/cctp/deliver?network=mainnet' : '/api/cctp/deliver'
/** Ask it something, as JSON. What is undefined is left out. */
const asked = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** Wait `ms`, or until `signal` says not to. */
export const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done)
  })

const chainHex = (chainId: number) => `0x${chainId.toString(16)}`

/** Whether the EVM wallet is on `chain` now. */
const isOnChain = async (provider: Eip1193, chain: SourceChain) => Number(await readEvm(provider, 'eth_chainId')) === chain.chainId

/** The error when it is not. */
export const onAnotherChain = (chain: SourceChain) =>
  new Error(`Your EVM wallet is on another chain. Switch it to ${chain.name} and try again.`)

/** Throws when it is not. */
async function mustBeOn(provider: Eip1193, chain: SourceChain): Promise<void> {
  if (!(await isOnChain(provider, chain))) throw onAnotherChain(chain)
}

/** Throws when `now`, the account the EVM wallet gives, is not `account`, the one the person was shown. */
export function mustBeAccount(now: string, account: string): void {
  if (now.toLowerCase() !== account.toLowerCase()) throw new Error('Your EVM wallet changed account. Check it again.')
}

/**
 * Switch the EVM wallet to `chain`, adding the chain first if the wallet does
 * not know it. A wallet may add a chain and stay where it was, so it is asked
 * where it is before anything is sent.
 */
export async function switchToChain(provider: Eip1193, chain: SourceChain, attention?: Attention): Promise<void> {
  const move = () =>
    askPerson(
      provider,
      { kind: 'switch', what: `approve the switch to ${chain.name}` },
      { method: 'wallet_switchEthereumChain', params: [{ chainId: chainHex(chain.chainId) }] },
      attention,
    )
  const isThere = () => isOnChain(provider, chain)
  try {
    await move()
  } catch (error: unknown) {
    if (!(error instanceof EvmRefused) || error.code !== 4902) throw error
    const added = {
      chainId: chainHex(chain.chainId),
      chainName: chain.name,
      nativeCurrency: { ...chain.gas, decimals: 18 },
      rpcUrls: [chain.rpcUrl],
      blockExplorerUrls: [chain.explorer],
    }
    await askPerson(
      provider,
      { kind: 'switch', what: `let it add ${chain.name}` },
      { method: 'wallet_addEthereumChain', params: [added] },
      attention,
    )
    if (!(await isThere())) await move()
  }
  await mustBeOn(provider, chain)
}

/** The account the person lets Veil see, asking them unless they have said so before. */
export async function connectEvm(provider: Eip1193, attention?: Attention): Promise<string> {
  const ask: Ask = { kind: 'connect', what: 'approve the connection' }
  const accounts = (await askPerson(provider, ask, { method: 'eth_requestAccounts' }, attention)) as string[] | undefined
  // Some wallets, while locked, answer that there is none. 4100 is EIP-1193's word for it.
  if (!accounts?.[0]) throw new EvmRefused('Your EVM wallet gave no account.', 4100, ask)
  return accounts[0]
}

/**
 * Have the person pick which of their accounts Veil may see. Without this a
 * wallet goes on giving the one it gave before, whichever is open in it.
 */
export async function pickAccount(provider: Eip1193, attention?: Attention): Promise<void> {
  const ask: Ask = { kind: 'connect', what: 'pick the account that sent it' }
  try {
    await askPerson(provider, ask, { method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] }, attention)
  } catch (error: unknown) {
    // Answers that only the person, or a wallet that is open, can give (EIP-1193, EIP-1474).
    if (!(error instanceof EvmRefused) || [4001, 4100, -32002].includes(error.code ?? 0)) throw error
    throw new Error('Your EVM wallet does not let Veil ask for another account. Connect that account to Veil in the wallet itself, then look again.')
  }
}

async function readUint(provider: Eip1193, to: string, data: string): Promise<bigint> {
  const out = (await readEvm(provider, 'eth_call', [{ to, data }, 'latest'])) as string
  return out && out !== '0x' ? BigInt(out) : 0n
}

/** USDC held on the source chain, in 6-decimal units. */
export const usdcOnSource = (provider: Eip1193, chain: SourceChain, owner: string) =>
  readUint(provider, chain.usdc, encodeBalanceOf(owner))

/** The same, to show: null when it cannot be read, and 'elsewhere' while the wallet is on another chain. */
export async function usdcToShow(provider: Eip1193, chain: SourceChain, owner: string): Promise<bigint | null | 'elsewhere'> {
  try {
    return (await isOnChain(provider, chain)) ? await usdcOnSource(provider, chain, owner) : 'elsewhere'
  } catch {
    return null
  }
}

export type DeliveryInfo = {
  relayer: string
  network: CctpNetwork
  sources: { name: string; domain: number; fastFeeBps: number | null }[]
}

/** Veil's server gave no answer, so whether it delivers is not known. Ask again later. */
export class DeliveryUnreachable extends Error {
  constructor() {
    super('Veil could not reach its server. Check your connection and try again.')
  }
}

/**
 * Whether this server delivers deposits to `network`, the chains it takes them
 * from, and Circle's current Fast fee. Null when it does not deliver there.
 * On mainnet that is only when the server says so: any other failure throws
 * DeliveryUnreachable, so a dropped connection is not taken for closed. On
 * testnet every failure is null.
 */
export async function fetchDeliveryInfo(network: CctpNetwork = 'testnet', fetchImpl: Fetch = fetch): Promise<DeliveryInfo | null> {
  let answered: { ok: boolean; body: (Partial<DeliveryInfo> & { code?: string }) | null } | null = null
  try {
    const res = await fetchImpl(deliveryRoute(network), { cache: 'no-store' })
    answered = { ok: res.ok, body: await res.json() }
  } catch {
    // Out of reach, or an answer that is not Veil's.
  }
  const body = answered?.body
  if (answered?.ok && typeof body?.relayer === 'string' && Array.isArray(body.sources)) {
    // A server that answers for another network does not deliver on this one.
    return body.network === network ? (body as DeliveryInfo) : null
  }
  if (network !== 'mainnet' || body?.code === 'closed') return null
  throw new DeliveryUnreachable()
}

/** The source chains `info` says are open, in Veil's order. */
export const offeredChains = (info: DeliveryInfo): readonly SourceChain[] =>
  sourceChains(info.network).filter((chain) => info.sources.some((source) => source.domain === chain.domain))

/**
 * Whether Veil will deliver a deposit to `recipient` on `network`: on mainnet
 * a yes only for a Veil wallet made for the web, or for a spending account that
 * can take USDC now (checkRecipient in lib/cctp.ts), asked of Veil's server with
 * the wallet's passkey `walletKey`, the chain it would come from and, for a
 * spending account, the `wallet` it goes with. `setup` on a refusal means the wallet is not there yet
 * and setUpWallet can put it there, and `code` that the address is not why.
 * Yes on testnet, without asking. Throws when the server cannot say, a
 * DeliveryRefused when it answered.
 */
export async function checkDeliveryRecipient(
  recipient: string,
  network: CctpNetwork = 'testnet',
  fetchImpl: Fetch = fetch,
  walletKey?: string | null,
  sourceDomain?: number,
  wallet?: string,
): Promise<RecipientCheck> {
  if (network !== 'mainnet') return { ok: true }
  let res: Response
  try {
    const goesWith = recipient.startsWith('G') ? wallet : undefined
    const question = { action: 'check-recipient', recipient, wallet: goesWith, walletKey: walletKey || undefined, sourceDomain }
    res = await fetchImpl(deliveryRoute(network), asked(question))
  } catch {
    throw new Error('Veil could not check where it delivers. Check your connection and try again.')
  }
  const body = (await res.json().catch(() => ({}))) as Refusal & {
    network?: string
    recipient?: { address?: string; ok?: boolean; reason?: string; setup?: boolean; code?: string; android?: boolean }
  }
  if (!res.ok) throw refusedWith(res, body, 'Veil could not check where it delivers')
  const answer = body.recipient
  if (body.network === network && answer && answer.address === recipient) {
    if (answer.ok === true) return answer.android === true ? { ok: true, android: true } : { ok: true }
    if (answer.ok === false && typeof answer.reason === 'string') {
      const reason = answer.reason
      const code = answer.code
      if (code === 'android-wallet' || code === 'no-passkey' || code === 'chain-closed' || isAccountNeed(code)) {
        return { ok: false, reason, code }
      }
      return answer.setup === true ? { ok: false, reason, setup: true } : { ok: false, reason }
    }
  }
  throw new Error('Veil could not check where it delivers.')
}

/** A wallet that is there and that Veil can sign for. `hash` and `feeXlm` when Veil has just set it up, at its own cost. */
export type WalletReady = { address: string; created: boolean; hash?: string; feeXlm?: number }

/**
 * Have Veil's server set up the mainnet wallet `wallet` of the passkey
 * `walletKey`, before any money is sent to it. Resolves once the server has
 * read the wallet back, or found it there already. It can take half a minute.
 * Asking again is safe. Throws DeliveryRefused when the server did not do it.
 */
export async function setUpWallet(wallet: string, walletKey: string, fetchImpl: Fetch = fetch): Promise<WalletReady> {
  let res: Response
  try {
    res = await fetchImpl(deliveryRoute('mainnet'), asked({ action: 'set-up-wallet', walletKey }))
  } catch {
    throw new Error('Veil could not set your wallet up. Check your connection and try again.')
  }
  const body = (await res.json().catch(() => ({}))) as Refusal & { status?: string } & Partial<WalletReady>
  if (!res.ok) throw refusedWith(res, body, 'Veil could not set your wallet up')
  const { status, address, created, hash, feeXlm } = body
  if (status !== 'ready' || address !== wallet) throw new Error('Veil could not set your wallet up.')
  return { address, created: created === true, hash, feeXlm }
}

/**
 * Where a deposit lands. `needs`: on mainnet, what the spending account needs
 * before it can be the place, when it is the wallet address instead.
 */
export type Recipient = { address: string; kind: 'spending' | 'wallet'; needs?: AccountNeed }

/** An amount as Horizon writes it, in 7-decimal units. Throws when it is not one. */
const horizonUnits = (text: unknown): bigint => {
  const [, whole, fraction = ''] = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(text)) ?? []
  return BigInt(whole ?? 'none') * 10_000_000n + BigInt(fraction.padEnd(7, '0'))
}

type HorizonLine = {
  asset_code?: string
  asset_issuer?: string
  balance?: string
  limit?: string
  buying_liabilities?: string
  is_authorized?: boolean
}

/**
 * Where a deposit lands. The spending account, if it already trusts this USDC,
 * because Send, Swap and Pay spend from there. Otherwise the wallet contract,
 * which needs no trustline: the dashboard shows USDC held there and offers to
 * move it.
 *
 * On mainnet the trustline also has to be fully authorised and have room for
 * the most one transfer may bring, and `spending` is an account whose key can
 * be had again (keepableSpendingAccount in lib/feePayer.ts). This is to show:
 * Veil's server reads the account again before anything is sent to it.
 */
export async function depositRecipient(opts: {
  spending: string | null
  wallet: string
  horizonUrl: string
  usdcIssuer: string
  fetchImpl?: Fetch
  network?: CctpNetwork
}): Promise<Recipient> {
  const { spending, wallet, horizonUrl, usdcIssuer, fetchImpl = fetch, network = 'testnet' } = opts
  const onMainnet = network === 'mainnet'
  if (!spending) return { address: wallet, kind: 'wallet' }
  const needing = (needs: AccountNeed): Recipient => ({ address: wallet, kind: 'wallet', needs })
  try {
    const res = await fetchImpl(`${horizonUrl.replace(/\/$/, '')}/accounts/${spending}`)
    if (onMainnet && res.status === 404) return needing('no-account')
    if (!res.ok) return { address: wallet, kind: 'wallet' }
    const account = (await res.json()) as { balances?: HorizonLine[] }
    const line = account.balances?.find((b) => b.asset_code === 'USDC' && b.asset_issuer === usdcIssuer)
    if (!line) return onMainnet ? needing('usdc-off') : { address: wallet, kind: 'wallet' }
    if (onMainnet) {
      if (line.is_authorized !== true) return needing('usdc-blocked')
      const room = horizonUnits(line.limit) - horizonUnits(line.balance) - horizonUnits(line.buying_liabilities ?? '0')
      if (room < MOST_ONE_BRINGS) return needing('usdc-full')
    }
    return { address: spending, kind: 'spending' }
  } catch {
    return { address: wallet, kind: 'wallet' }
  }
}

/** A transaction that was mined and failed, so it moved nothing. */
class Reverted extends Error {}

/** How long a transaction has to be mined, and how long to wait between two looks. */
const MINED_MS = 180_000
const LOOK_MS = 2_000

async function confirmed(provider: Eip1193, chain: SourceChain, hash: string, sleep: (ms: number) => Promise<void>) {
  for (let waited = 0; waited < MINED_MS; waited += LOOK_MS) {
    try {
      const receipt = (await readEvm(provider, 'eth_getTransactionReceipt', [hash])) as { status?: string } | null
      if (receipt?.status) {
        if (receipt.status !== '0x1') throw new Reverted(`The transaction failed on ${chain.name}.`)
        return
      }
    } catch (error: unknown) {
      // One look without an answer says nothing of the transaction. Its time counts.
      if (!(error instanceof EvmSilent)) throw error
      waited += READ_MS
    }
    await sleep(LOOK_MS)
  }
  throw new Error(`The transaction was not confirmed on ${chain.name} in time.`)
}

export type DepositStep = 'approving' | 'burning'

/**
 * Burn `amount` (6-decimal units) of USDC on `chain` for `recipient` on
 * Stellar `network`: approve Circle's token messenger if needed, then burn.
 * Fast when `feeBps` is given, else Standard. Resolves with the burn's hash
 * once it is confirmed on the source chain. From the moment it is sent until
 * it is delivered it is kept for `wallet` (lib/unfinishedTransfers.ts).
 *
 * Before the EVM wallet is asked anything, the burn is read back and checked
 * against the network's own contracts and chains (burnRefusal in lib/cctp.ts),
 * and on mainnet Veil's server is asked whether it will deliver to
 * `recipient` from `chain`, with `walletKey`. A refusal throws, and nothing is
 * sent: a wallet that is not there yet is refused too, so set it up first, and
 * so is a spending account that cannot take USDC now. As an approval waits for
 * the person as long as they like, the server is asked once more after one, just
 * before the burn. The server cannot tell whose spending account it is, so
 * `stillMine` is called first each time, and throws when `recipient` is no
 * longer the account of the wallet that is open.
 *
 * One refusal the person can answer for. A wallet made in the Android app is
 * spent from there, so it goes on when `opensInApp` is this very `recipient`:
 * they were asked, and said they can open that wallet in the app. The server
 * still has to say it is such a wallet, and that it answers to `walletKey`. If
 * it says anything else by then, even yes, what they agreed to has changed, and
 * nothing is sent.
 *
 * Just before each of the two transactions is asked for, the EVM wallet has to
 * be on `chain` and still give the account `from`. Otherwise it throws, and
 * that transaction is not asked for: a chain change left in the wallet from
 * before may be approved at any time.
 *
 * `attention` can stop it while the EVM wallet waits for the person, which
 * throws Stopped. The wallet still has the request, and the person may answer
 * it there: `onLeft` hears it when they do, with the hash of what they sent or
 * null when they refused. A burn sent that late is kept too. After an approval
 * that was left, nothing more is asked.
 */
export async function sendDeposit(opts: {
  provider: Eip1193
  chain: SourceChain
  from: string
  wallet: string
  recipient: string
  amount: bigint
  feeBps: number | null
  onStep: (step: DepositStep) => void
  /** The burn was sent, in the transaction `hash`. */
  onSent?: (hash: string) => void
  attention?: Attention
  onLeft?: (step: DepositStep, hash: string | null) => void
  sleep?: (ms: number) => Promise<void>
  network?: CctpNetwork
  /** The wallet's passkey public key as hex, for the mainnet check of `recipient`. */
  walletKey?: string | null
  /** The address of the wallet the person has just said they can open in the Android app, on mainnet. */
  opensInApp?: string | null
  /** Throws when `recipient` is no longer an address of the wallet that is open here. */
  stillMine?: () => void
  /** How Veil's server is asked about the recipient, on mainnet. */
  fetchImpl?: Fetch
}): Promise<string> {
  const { provider, chain, from, wallet, recipient, amount, feeBps, onStep, sleep = pause, network = 'testnet' } = opts
  const { attention, onSent, onLeft, walletKey, opensInApp, stillMine } = opts
  const fast = feeBps === null ? null : { maxFee: fastMaxFee(amount, feeBps) }
  const data = encodeDepositForBurnWithHook(depositBurn(chain, recipient, amount, fast, network))
  const refusal = burnRefusal(data, { chain, recipient, amount, network })
  if (refusal) throw new Error(refusal)
  /** Throws unless a burn for `recipient` may be sent, by what Veil's server says now. */
  const checkAgain = async () => {
    stillMine?.()
    const answer = await checkDeliveryRecipient(recipient, network, opts.fetchImpl ?? fetch, walletKey, chain.domain, wallet)
    if (answer.ok) {
      if (opensInApp) throw new Error('What Veil found about this wallet has changed, so no USDC was sent. Press Send to check it again.')
      return
    }
    if (answer.code === 'android-wallet' && walletKey && opensInApp === recipient) return
    if (answer.code === 'android-wallet' || isAccountNeed(answer.code)) {
      throw new DeliveryRefused(`${answer.reason} No USDC was sent. Press Send to check it again.`, 422, answer.code)
    }
    throw new DeliveryRefused(answer.reason, 422, answer.code ?? (answer.setup ? undefined : 'recipient-refused'))
  }
  if (network === 'mainnet') await checkAgain()

  const stillThere = async () => {
    await mustBeOn(provider, chain)
    const [now] = ((await readEvm(provider, 'eth_accounts')) ?? []) as string[]
    // A locked wallet may give none. It asks the person to unlock it, and is told which account pays.
    if (now) mustBeAccount(now, from)
  }
  await stillThere()
  const allowance = await readUint(provider, chain.usdc, encodeAllowance(from, chain.tokenMessenger))
  if (allowance < amount) {
    onStep('approving')
    const approval = (await askPerson(
      provider,
      { kind: 'approve', what: 'allow Circle to take the USDC' },
      {
        method: 'eth_sendTransaction',
        params: [{ from, to: chain.usdc, data: encodeApprove(chain.tokenMessenger, amount) }],
      },
      attention,
      (answer) => answer.then((late) => onLeft?.('approving', late as string), () => onLeft?.('approving', null)),
    )) as string
    await confirmed(provider, chain, approval, sleep)
    if (network === 'mainnet') await checkAgain()
  }
  onStep('burning')
  /** Wait for the burn to be mined. One that failed moved nothing, so it is not kept. */
  const mined = async (hash: string) => {
    try {
      await confirmed(provider, chain, hash, sleep)
    } catch (error) {
      if (error instanceof Reverted) forgetUnfinished(wallet, hash)
      throw error
    }
  }
  await stillThere()
  const hash = (await askPerson(
    provider,
    { kind: 'send', what: 'confirm the transfer' },
    { method: 'eth_sendTransaction', params: [{ from, to: chain.tokenMessenger, data }] },
    attention,
    (answer) =>
      answer.then(
        (sent) => {
          const late = sent as string
          keepUnfinished(wallet, { domain: chain.domain, hash: late })
          onLeft?.('burning', late)
          // Said again if it failed, as it is no longer kept.
          mined(late).catch(() => onLeft?.('burning', late))
        },
        () => onLeft?.('burning', null),
      ),
  )) as string
  keepUnfinished(wallet, { domain: chain.domain, hash })
  onSent?.(hash)
  await mined(hash)
  return hash
}

/** `android`: it went to a wallet made in the Android app, which spends it from there. */
export type Delivered =
  | { status: 'delivered'; hash: string; recipient: string; amount: string; feeXlm: number; android?: true }
  | { status: 'already-delivered'; recipient: string; amount: string; android?: true }
export type DeliveryAnswer = { status: 'waiting'; detail: string } | Delivered

/** What Veil's server says when it refuses. */
type Refusal = { error?: string; code?: string; retryAt?: string; setup?: boolean; recipient?: unknown }

/**
 * Veil's server did not do what it was asked. `code` names a mainnet refusal
 * the page may act on:
 *   'below-minimum'
 *   'recipient-refused'      with `recipient`, who the transfer is for, and
 *                            `setup` when setUpWallet can put that wallet there
 *   'delivery-failed'        tried and failed on Stellar: ask again at `retryAt`
 *   'delivery-failed-twice'  Veil will not try it again by itself
 *   'chain-closed'           Veil is not delivering from that chain now
 *   'android-wallet'         the wallet was made in the Android app, and the
 *                            person has not said they can open it there
 *   'no-passkey'             this browser has no passkey for the wallet
 *   'wrong-site'             this page is not at the web wallet's own address
 *   'busy'                   ask again in a few seconds
 *   'closed'                 Veil is not delivering to mainnet now
 *   'setup-closed'           Veil is not setting wallets up now, and still delivers
 *   'setup-failed'           the wallet was not set up: try again in a few minutes
 *   an AccountNeed           the spending account it is for cannot take USDC now.
 *                            It can be asked for again once that has changed, or
 *                            at `retryAt` when a delivery has failed over it
 */
export class DeliveryRefused extends Error {
  /** When Veil will try the transfer again. */
  readonly retryAt?: Date
  readonly recipient?: string
  readonly setup: boolean

  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    more: { retryAt?: string; recipient?: string; setup?: boolean } = {},
  ) {
    super(message)
    const at = more.retryAt ? new Date(more.retryAt) : null
    this.retryAt = at && !Number.isNaN(at.getTime()) ? at : undefined
    this.recipient = more.recipient
    this.setup = more.setup === true
  }
}

const refusedWith = (res: Response, body: Refusal, otherwise: string) =>
  new DeliveryRefused(body.error ?? `${otherwise} (HTTP ${res.status}).`, res.status, body.code, {
    retryAt: body.retryAt,
    setup: body.setup,
    recipient: typeof body.recipient === 'string' ? body.recipient : undefined,
  })

/**
 * Ask Veil's server, once, to deliver the burn `transactionHash` on Stellar
 * `network`. On mainnet `walletKey` goes with it, when the transfer is for the
 * wallet of that passkey: Veil then refuses a wallet that does not answer to it.
 * One to a spending account is delivered only with the `wallet` it goes with and
 * that wallet's `walletKey`.
 */
export async function askDelivery(
  domain: number,
  transactionHash: string,
  network: CctpNetwork = 'testnet',
  fetchImpl: Fetch = fetch,
  walletKey?: string | null,
  wallet?: string,
): Promise<DeliveryAnswer> {
  const own = network === 'mainnet' && walletKey ? { wallet, walletKey } : {}
  const question = { sourceDomain: domain, transactionHash, ...own }
  const res = await fetchImpl(deliveryRoute(network), asked(question))
  const body = (await res.json().catch(() => ({}))) as Refusal & { status?: string; detail?: string }
  if (res.status === 202 && body.status === 'waiting') return { status: 'waiting', detail: body.detail ?? 'Waiting for Circle.' }
  if (res.ok && (body.status === 'delivered' || body.status === 'already-delivered')) return body as unknown as Delivered
  throw refusedWith(res, body, 'Veil could not deliver it')
}

type Waiting = {
  /** Stops asking. A question already asked is still answered, as that may be the delivery. */
  signal?: AbortSignal
  intervalMs?: number
  timeoutMs?: number
  network?: CctpNetwork
  /** The wallet's passkey public key as hex, sent with each mainnet question. */
  walletKey?: string | null
  fetchImpl?: Fetch
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
}

/** How long to wait after Veil's server could not answer: longer each time in a row, then 30 seconds. */
export const BACKOFF_MS = [5_000, 10_000, 20_000, 30_000]
/** How long to wait for a transfer before it is left for later. */
export const WAIT_MS = 30 * 60_000
/** Answers that pass: too many questions, the network out of reach, Veil busy or closed for now, or no answer in time. */
export const PASSING = [429, 502, 503, 504]

/**
 * Ask every `intervalMs` until it is delivered, and then forget it for
 * `wallet`. Null when it is still on its way after `timeoutMs`, or when the
 * wait was stopped: it can be asked for again at any time. On mainnet an
 * answer that passes (PASSING) is asked again later, after BACKOFF_MS, and on
 * testnet only 'busy' is; any other refusal throws at once.
 */
export async function waitForDelivery(
  wallet: string,
  { domain, hash }: Unfinished,
  onWaiting: (detail: string) => void,
  {
    signal,
    intervalMs = 5000,
    timeoutMs = WAIT_MS,
    network = 'testnet',
    walletKey,
    fetchImpl = fetch,
    sleep = pause,
    now = Date.now,
  }: Waiting = {},
): Promise<Delivered | null> {
  const until = now() + timeoutMs
  let missed = 0
  for (;;) {
    let answer: DeliveryAnswer
    try {
      answer = await askDelivery(domain, hash, network, fetchImpl, walletKey, wallet)
    } catch (error: unknown) {
      if (!(error instanceof DeliveryRefused)) throw error
      const passing = error.code === 'busy' || (network === 'mainnet' && PASSING.includes(error.status))
      if (!passing) throw error
      if (signal?.aborted || now() >= until) return null
      const ms = BACKOFF_MS[Math.min(missed, BACKOFF_MS.length - 1)]
      missed += 1
      // A chain that is closed is said to be: the transfer is not lost.
      const why = error.code === 'chain-closed' ? error.message : 'Veil could not get an answer just now.'
      onWaiting(`${why} It will ask again in ${ms / 1000} seconds.`)
      await sleep(ms, signal)
      if (signal?.aborted) return null
      continue
    }
    missed = 0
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
