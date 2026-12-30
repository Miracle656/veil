/**
 * "Pay per use": the wallet side of an x402 payment, around lib/x402.ts.
 *
 * lib/x402.ts knows how to read a price and sign exactly that. This file
 * decides the limits it is given, where the money comes from, and keeps a
 * record of what was paid.
 *
 * Where the money comes from:
 *
 *   - On testnet, the spending account pays from its own test USDC, or test
 *     EURC if the person chose to pay in euros. The wallet contract the
 *     testnet factory deploys has no allowances.
 *   - On mainnet, each payment is drawn from the assistant's allowance first
 *     (lib/assistantAllowance.ts), so the wallet contract's own cap applies.
 *     That path has not been run with real money yet, so it is switched off
 *     unless NEXT_PUBLIC_X402_MAINNET is "1".
 */
import { Asset, Horizon, Networks, Operation, TransactionBuilder, rpc as SorobanRpc } from '@stellar/stellar-sdk'

import { drawFromAllowance, readAssistantAllowance, unitsToUsdc, usdcTokenId, USDC_UNITS } from './assistantAllowance'
import { EURC_TESTNET_ISSUER } from './assets'
import { EMPTY_TEST_WALLET_MESSAGE, isHorizonNotFound, loadPayingAccount } from './horizonError'
import { getNetwork, getUsdcIssuer } from './network'
import { getFeePayerKeypair } from './passkeySigner'
import {
  X402Refused,
  chooseOffer,
  fetchWithPayment,
  parsePaymentRequired,
  payableUrl,
  HEADER_PAYMENT_REQUIRED,
  type PaymentRequirements,
  type X402FetchResult,
  type X402Policy,
} from './x402'

/** The per-request limits a person can choose from, in USDC. */
export const LIMIT_CHOICES_USDC = ['0.001', '0.01', '0.1'] as const
export const DEFAULT_LIMIT_USDC = '0.01'
const LIMIT_KEY = 'veil_x402_limit_usdc'
const LOG_MAX = 50

export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * The tokens a person can pay in. EURC on testnet only: on mainnet each
 * payment is drawn from the assistant's USDC allowance first.
 */
export const CURRENCIES = ['USDC', 'EURC'] as const
export type PayCurrency = (typeof CURRENCIES)[number]
const CURRENCY_KEY = 'veil_x402_currency'
/** Where test EURC comes from: Circle's own faucet. Testnet has no market selling it. */
export const CIRCLE_FAUCET_URL = 'https://faucet.circle.com'

export function currenciesFor(networkName: string): readonly PayCurrency[] {
  return networkName === 'mainnet' ? ['USDC'] : CURRENCIES
}

export function loadCurrency(store: KeyValueStore, networkName: string): PayCurrency {
  const saved = store.getItem(CURRENCY_KEY)
  return currenciesFor(networkName).find((c) => c === saved) ?? 'USDC'
}

export function saveCurrency(store: KeyValueStore, currency: PayCurrency): void {
  if ((CURRENCIES as readonly string[]).includes(currency)) store.setItem(CURRENCY_KEY, currency)
}

/** Testnet EURC's contract id. */
export function testnetEurcContract(): string {
  return new Asset('EURC', EURC_TESTNET_ISSUER).contractId(Networks.TESTNET)
}

/** A currency as an asset on the active network. EURC only on testnet. */
export function currencyAsset(currency: PayCurrency): Asset {
  if (currency === 'EURC') {
    if (getNetwork().name === 'mainnet') throw new X402Refused('Paying in EURC is only switched on for testnet.', 'not_available')
    return new Asset('EURC', EURC_TESTNET_ISSUER)
  }
  return new Asset('USDC', getUsdcIssuer())
}

/** USDC with up to seven decimals → smallest units. Null when it is not one of the offered limits. */
export function limitUnits(choice: string): bigint | null {
  if (!(LIMIT_CHOICES_USDC as readonly string[]).includes(choice)) return null
  const [whole, frac = ''] = choice.split('.')
  return BigInt(whole) * USDC_UNITS + BigInt(frac.padEnd(7, '0'))
}

export function loadLimit(store: KeyValueStore): string {
  const saved = store.getItem(LIMIT_KEY)
  return saved && limitUnits(saved) !== null ? saved : DEFAULT_LIMIT_USDC
}

export function saveLimit(store: KeyValueStore, choice: string): void {
  if (limitUnits(choice) !== null) store.setItem(LIMIT_KEY, choice)
}

/** True when paying is possible on the active network in this build. */
export function payPerUseAvailable(networkName: string, mainnetFlag: string | undefined): boolean {
  return networkName !== 'mainnet' || mainnetFlag === '1'
}

/** The limit is in the chosen currency: both have seven decimals. */
export function policyFor(limitChoice: string, currency: PayCurrency = 'USDC'): X402Policy {
  const net = getNetwork()
  return {
    network: net.name === 'mainnet' ? 'stellar:pubnet' : 'stellar:testnet',
    asset: currency === 'USDC' ? usdcTokenId() : currencyAsset(currency).contractId(net.networkPassphrase),
    assetName: currency,
    maxAmountUnits: limitUnits(limitChoice) ?? limitUnits(DEFAULT_LIMIT_USDC)!,
  }
}

// ── The record ──────────────────────────────────────────────────────────────

export interface PaidEntry {
  at: number
  /** Host and path only. A query string can carry anything, so it is not kept. */
  where: string
  amountUnits: string
  payTo: string
  /** The settlement transaction, when the server returned a receipt. */
  transaction: string | null
  /** False when the payment was sent but the server did not confirm it settled. */
  confirmed: boolean
  /** What it was paid in. Missing on entries from before EURC, which were all USDC. */
  currency?: PayCurrency
}

const logKey = (wallet: string) => `veil_x402_paid:${wallet}`

export function whereOf(url: string): string {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname}`
  } catch {
    return 'unknown address'
  }
}

export function loadPaid(store: KeyValueStore, wallet: string): PaidEntry[] {
  try {
    const parsed = JSON.parse(store.getItem(logKey(wallet)) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (e): e is PaidEntry =>
        typeof e?.at === 'number' &&
        typeof e?.where === 'string' &&
        typeof e?.amountUnits === 'string' &&
        /^\d+$/.test(e.amountUnits) &&
        typeof e?.payTo === 'string' &&
        (e.transaction === null || typeof e.transaction === 'string') &&
        typeof e?.confirmed === 'boolean' &&
        (e.currency === undefined || (CURRENCIES as readonly string[]).includes(e.currency)),
    )
  } catch {
    return []
  }
}

/** Newest first, capped. Returns the new list. */
export function recordPaid(store: KeyValueStore, wallet: string, entry: PaidEntry): PaidEntry[] {
  const next = [entry, ...loadPaid(store, wallet)].slice(0, LOG_MAX)
  try {
    store.setItem(logKey(wallet), JSON.stringify(next))
  } catch {
    /* a full store must not turn a made payment into an error */
  }
  return next
}

export function entryFor(url: string, result: X402FetchResult, now: number): PaidEntry | null {
  if (!result.paid) return null
  const s = result.paid.settlement
  return {
    at: now,
    where: whereOf(url),
    amountUnits: result.paid.offer.amount,
    payTo: result.paid.offer.payTo,
    transaction: s?.transaction ?? null,
    confirmed: s?.success === true && !!result.response && result.response.status >= 200 && result.response.status < 300,
    currency: result.paid.offer.asset === testnetEurcContract() ? 'EURC' : 'USDC',
  }
}

// ── Asking the price, and paying ────────────────────────────────────────────

export type PriceCheck =
  | { kind: 'free'; status: number }
  | { kind: 'priced'; offer: PaymentRequirements; description: string | null }
  | { kind: 'refused'; message: string }

/** Ask an address what it costs in the chosen currency, without paying. */
export async function checkPrice(
  url: string,
  limitChoice: string,
  currency: PayCurrency = 'USDC',
  fetchImpl: typeof fetch = fetch,
): Promise<PriceCheck> {
  const target = payableUrl(url)
  const res = await fetchImpl(target.toString(), { credentials: 'omit', redirect: 'error' })
  if (res.status !== 402) return { kind: 'free', status: res.status }
  try {
    const required = parsePaymentRequired(res.headers.get(HEADER_PAYMENT_REQUIRED))
    return { kind: 'priced', offer: chooseOffer(required, policyFor(limitChoice, currency)), description: required.resource?.description ?? null }
  } catch (e) {
    if (e instanceof X402Refused) return { kind: 'refused', message: e.message }
    throw e
  }
}

/** The spending account's address: where test money for paying is sent. */
export function spendingAccountAddress(): string {
  return getFeePayerKeypair().publicKey()
}

/**
 * The spending account's balance in a currency, in smallest units, or null when it has no trustline for it,
 * which an account that is not on the network yet has not either.
 * `address` reads it by the account's address, so no signing key is needed.
 */
export async function spendingUnits(currency: PayCurrency = 'USDC', address?: string): Promise<bigint | null> {
  const net = getNetwork()
  const asset = currencyAsset(currency)
  const account = await new Horizon.Server(net.horizonUrl).loadAccount(address ?? getFeePayerKeypair().publicKey()).catch((err: unknown) => {
    if (isHorizonNotFound(err)) return null
    throw err
  })
  const line = account?.balances.find(
    (b) => 'asset_code' in b && b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer(),
  )
  if (!line) return null
  const [whole, frac = ''] = line.balance.split('.')
  return BigInt(whole) * USDC_UNITS + BigInt(frac.padEnd(7, '0').slice(0, 7))
}

/** The spending account's USDC, in smallest units, or null when it has no USDC trustline. */
export function spendingUsdcUnits(): Promise<bigint | null> {
  return spendingUnits('USDC')
}

/**
 * Pay for an address and return what it sent back. `wallet` is the C… wallet
 * the allowance belongs to. `shownUnits` is the price the person agreed to: an
 * address can name another one by the time it is paid, and a higher one is not
 * paid. Throws with a sentence a person can act on.
 */
export async function payAndFetch(
  wallet: string,
  url: string,
  limitChoice: string,
  currency: PayCurrency,
  shownUnits: bigint,
): Promise<X402FetchResult> {
  const net = getNetwork()
  if (!payPerUseAvailable(net.name, process.env.NEXT_PUBLIC_X402_MAINNET)) {
    throw new X402Refused('Paying per use is not switched on for mainnet yet.', 'not_available')
  }
  if (!currenciesFor(net.name).includes(currency)) {
    throw new X402Refused(`Paying in ${currency} is only switched on for testnet.`, 'not_available')
  }
  const server = new SorobanRpc.Server(net.rpcUrl)
  const payer = getFeePayerKeypair()
  const allowed = policyFor(limitChoice, currency)
  const policy = shownUnits < allowed.maxAmountUnits ? { ...allowed, maxAmountUnits: shownUnits } : allowed

  return fetchWithPayment({
    url,
    policy,
    payer,
    networkPassphrase: net.networkPassphrase,
    server,
    latestLedger: async () => (await server.getLatestLedger()).sequence,
    beforePaying: async (offer) => {
      const units = BigInt(offer.amount)
      if (net.name === 'mainnet') {
        // The wallet contract's cap is what holds the line here.
        const allowance = await readAssistantAllowance(wallet)
        if (!allowance) throw new X402Refused('The assistant has no allowance yet. Give it one first.', 'no_allowance')
        if (allowance.status === 'expired') throw new X402Refused('The assistant’s allowance has ended. Give it a new one.', 'no_allowance')
        if (allowance.remaining < units) {
          throw new X402Refused(
            `This costs ${unitsToUsdc(units)} USDC and the allowance has ${unitsToUsdc(allowance.remaining)} USDC left.`,
            'no_allowance',
          )
        }
        const held = await spendingUsdcUnits()
        if (held === null) {
          throw new X402Refused('Your spending account cannot hold USDC yet. Buy airtime with USDC once, or add USDC to it, then try again.', 'no_trustline')
        }
        await drawFromAllowance(wallet, units)
        return
      }
      const held = await spendingUnits(currency)
      if (held === null || held < units) {
        throw new X402Refused(`Your spending account needs ${unitsToUsdc(units)} test ${currency}. Get some first.`, 'no_funds')
      }
    },
  }).catch((e: unknown) => {
    if (e instanceof X402Refused && e.code === 'over_limit') {
      throw new X402Refused('Its price has gone up since you saw it, so nothing was paid. Check the price again.', 'price_went_up')
    }
    throw e
  })
}

/**
 * Testnet only: give the spending account a USDC trustline and buy a little
 * test USDC on the testnet exchange with its test XLM. Returns the
 * transaction hash.
 */
export async function getTestUsdc(amount = '0.05'): Promise<string> {
  const net = getNetwork()
  if (net.name === 'mainnet') throw new X402Refused('Test USDC only exists on testnet.', 'not_available')
  const horizon = new Horizon.Server(net.horizonUrl)
  const payer = getFeePayerKeypair()
  const usdc = new Asset('USDC', getUsdcIssuer())
  const account = await loadPayingAccount(() => horizon.loadAccount(payer.publicKey()), EMPTY_TEST_WALLET_MESSAGE)
  const hasLine = account.balances.some((b) => 'asset_code' in b && b.asset_code === 'USDC' && b.asset_issuer === usdc.getIssuer())
  const builder = new TransactionBuilder(account, { fee: '1000', networkPassphrase: net.networkPassphrase })
  if (!hasLine) builder.addOperation(Operation.changeTrust({ asset: usdc }))
  builder.addOperation(
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      // Never more than 50 test XLM for this.
      sendMax: '50',
      destination: payer.publicKey(),
      destAsset: usdc,
      destAmount: amount,
      path: [],
    }),
  )
  const tx = builder.setTimeout(60).build()
  tx.sign(payer)
  try {
    return (await horizon.submitTransaction(tx)).hash
  } catch {
    throw new X402Refused('Could not buy test USDC just now. The testnet exchange may have none on offer; try again later.', 'no_test_usdc')
  }
}

/**
 * Testnet only: let the spending account hold EURC, by adding a trustline.
 * Returns the transaction hash, or null when it already can. The EURC itself
 * comes from Circle's faucet (CIRCLE_FAUCET_URL).
 */
export async function allowTestEurc(): Promise<string | null> {
  const net = getNetwork()
  if (net.name === 'mainnet') throw new X402Refused('Test EURC only exists on testnet.', 'not_available')
  const horizon = new Horizon.Server(net.horizonUrl)
  const payer = getFeePayerKeypair()
  const eurc = currencyAsset('EURC')
  const account = await loadPayingAccount(() => horizon.loadAccount(payer.publicKey()), EMPTY_TEST_WALLET_MESSAGE)
  const hasLine = account.balances.some((b) => 'asset_code' in b && b.asset_code === 'EURC' && b.asset_issuer === eurc.getIssuer())
  if (hasLine) return null
  const tx = new TransactionBuilder(account, { fee: '1000', networkPassphrase: net.networkPassphrase })
    .addOperation(Operation.changeTrust({ asset: eurc }))
    .setTimeout(60)
    .build()
  tx.sign(payer)
  try {
    return (await horizon.submitTransaction(tx)).hash
  } catch {
    throw new X402Refused('Could not let the spending account hold EURC just now. Try again in a moment.', 'no_trustline')
  }
}
