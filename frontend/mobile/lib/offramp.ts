/**
 * Offramp client — USDC on Stellar to a Nigerian bank account, via Linq.
 *
 * Every call goes through wraith, never to Linq directly. Linq's API key
 * creates orders that pay real naira to real bank accounts, so it cannot be in
 * this bundle: anything shipped in an app is extractable, and that key is not
 * read access, it is the ability to spend.
 *
 * A 503 from any of these means the backend has no offramp configured — which
 * is also what a sleeping instance looks like from here. Callers treat it as
 * "not available right now" and disable the entry point rather than failing
 * mid-flow.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

const BASE_URL = process.env['EXPO_PUBLIC_WRAITH_URL']?.replace(/\/+$/, '') ?? '';
/** Remembers whether the offramp answered last time, to avoid a layout jump. */
const AVAILABILITY_KEY = 'veil_offramp_available';
const TIMEOUT_MS = 20_000;

/**
 * Creating an order is the slowest call here: the provider mints a deposit
 * wallet, and may rate-limit us into a retry on the way. wraith bounds one
 * order creation to 35s, so this sits above that — the server should always
 * be the one to give up, never this client.
 *
 * A client that quits first does not stop the work. It produced the bug this
 * replaces: the order was created, the app said cash out was unavailable, and
 * the user only ever saw it by tapping again.
 */
const CREATE_ORDER_TIMEOUT_MS = 60_000;

/** The deployment has no offramp configured, or none is reachable. */
export class OfframpUnavailable extends Error {}

/**
 * We stopped waiting. Deliberately NOT an OfframpUnavailable: on a write,
 * a timeout says nothing about whether the work happened, and telling
 * someone their cash-out failed when it is being created is the worse of
 * the two wrong answers.
 */
export class OfframpTimeout extends Error {}

/**
 * The assets the cash-out rails price.
 *
 * `coin` is required by the backend now, so it is part of this client's API
 * rather than something the server guesses. It is still read back off every
 * response — see `getOfframpRate`.
 */
export type OfframpCoin = 'xlm' | 'usdc';

export interface OfframpRate {
  rate: number;
  /**
   * Which asset `rate` is naira-per-one-unit-of.
   *
   * A string rather than `OfframpCoin`: an older backend passed Linq's own
   * `USDC` straight through, and an installed APK has to keep working against
   * one. What protects the money is the runtime check in `getOfframpRate`, not
   * this type.
   */
  coin: string;
  /** Always true: the binding rate is the one locked into an order. */
  indicative: boolean;
}

export interface VerifiedBank {
  accountName: string;
  bankName: string;
  accountNumber: string;
  bankCode: string;
}

export interface OfframpOrder {
  id: string;
  /** Where the user must send USDC. Created with a trustline already in place. */
  walletAddress: string;
  coinType: string;
  chain: string;
  coin: string;
  amountStableCoin: number;
  amountNGN: number;
  rate: number;
  status: string;
  replayed?: boolean;
}

export interface OfframpStatus {
  id: string;
  status: string;
  /**
   * Once an order settles these are what actually happened, which is not always
   * what was quoted: the payout follows the deposit that arrived, at the rate at
   * settlement. A receipt must show these, not the estimate.
   */
  amountStableCoin: number;
  amountNGN: number;
  depositAddress?: string;
  /** From our own row: the rate locked at creation, and when that was. */
  rate?: number;
  createdAt?: string;
  /** The provider's own status word, before it was reworded for older apps. */
  providerStatus?: string;
  /** 'cache' means the backend could not reach Linq and served its own row. */
  source?: 'linq' | 'cache';
}

/**
 * The payout provider is not named to users. The backend already strips it;
 * this covers an older backend deploy, since an installed APK outlives it.
 */
export function withoutProviderName(message: string): string {
  if (/rate.?limit|too many requests/i.test(message)) {
    return "The payout service is busy right now. Try again in a few seconds.";
  }
  if (/wallet generation failed/i.test(message)) {
    return "The payout service couldn't set up this order. Try again in a minute.";
  }
  if (/LINQ_API_KEY/i.test(message)) return 'Cash-out is not available right now';
  const replaced = message.replace(/linq(?:'s)?/gi, 'the payout service');
  return replaced.charAt(0).toUpperCase() + replaced.slice(1);
}

async function call<T>(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  if (!BASE_URL) throw new OfframpUnavailable('No backend configured for offramp.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: init.method ?? 'GET',
      signal: controller.signal,
      headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (res.status === 503) throw new OfframpUnavailable(withoutProviderName(data?.error ?? 'Offramp unavailable'));
    if (!res.ok) throw new Error(withoutProviderName(data?.error ?? `Request failed (${res.status})`));
    return data as T;
  } catch (err) {
    if (err instanceof OfframpUnavailable) throw err;
    if ((err as Error)?.name === 'AbortError') {
      throw new OfframpTimeout('The offramp service did not respond in time.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the offramp can be offered at all.
 *
 * Used to gate the entry point: the backend holds the key, so if it is asleep
 * or unconfigured there is no order to create and the CTA should say so before
 * the user types an amount.
 *
 * This used to call `/offramp/rate`, which made a pricing endpoint the health
 * check for the feature: once the backend started requiring `coin`, a 400 read
 * as "cash-out is down" and the tile disappeared for every build that had not
 * been updated. `/offramp/availability` answers the question actually being
 * asked, makes no provider call, and so spends none of the rate allowance every
 * user shares.
 */
export async function isOfframpAvailable(): Promise<boolean> {
  try {
    const answer = await call<{ available?: boolean }>('/offramp/availability');
    // A 200 whose body cannot be read is not an answer. `call` resolves whatever
    // parsed, and treating that as available would offer a flow that fails on
    // the first tap.
    if (answer?.available !== true) throw new Error('Unrecognised availability answer');
    void AsyncStorage.setItem(AVAILABILITY_KEY, '1');
    return true;
  } catch {
    void AsyncStorage.setItem(AVAILABILITY_KEY, '0');
    return false;
  }
}

/**
 * The last answer, for rendering before the probe returns.
 *
 * Starting from `false` every launch meant the Cash out tile was absent on
 * first paint and appeared a moment later — and since it is the only live
 * service, the whole "Pay for" card popped in and pushed the layout down.
 * Remembering the previous answer makes the common case (it worked last time)
 * render correctly straight away, and the live probe still corrects it.
 *
 * Optimism is bounded: this only ever repeats an answer we actually got, so a
 * first run still shows nothing rather than offering a flow that may not work.
 */
export async function lastKnownAvailability(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(AVAILABILITY_KEY)) === '1';
  } catch {
    return false;
  }
}

/**
 * The naira-per-coin quote for the asset being cashed out.
 *
 * `coin` is sent, not assumed. The backend used to answer with naira per
 * **dollar** whatever was asked, so a USDC-only screen divided by it correctly
 * by coincidence and any other asset by a factor of that asset's price.
 *
 * The answer is then checked against the question. The server names the coin it
 * priced for, and cash-out divides naira by that number to work out how much
 * asset the user has to send — so a response for anything other than what was
 * asked must not be used, however plausible it looks. Compared
 * case-insensitively because an older backend returned Linq's `USDC`.
 */
export async function getOfframpRate(coin: OfframpCoin): Promise<OfframpRate> {
  const answer = await call<OfframpRate>(`/offramp/rate?coin=${encodeURIComponent(coin)}`);
  if (String(answer?.coin).toLowerCase() !== coin) {
    throw new Error('The service priced a different asset than the one asked for.');
  }
  if (!(answer.rate > 0)) throw new Error('The service returned an unusable rate.');
  return answer;
}

export function verifyBankAccount(bankCode: string, accountNumber: string): Promise<VerifiedBank> {
  return call<VerifiedBank>('/offramp/verify-bank', {
    method: 'POST',
    body: { bankCode, accountNumber },
  });
}

export function checkRefundAddress(address: string): Promise<{ valid: boolean; trustsUSDC: boolean }> {
  return call(`/offramp/trustline?address=${encodeURIComponent(address)}`);
}

export interface CreateOrderParams {
  amountNGN: number;
  bankAccount: string;
  bankCode: string;
  bankName: string;
  accountName: string;
  /** Classic G-address. A contract address is rejected — it cannot be refunded to. */
  refundAddress: string;
  walletAddress: string;
  idempotencyKey: string;
}

export async function createOrder(params: CreateOrderParams): Promise<OfframpOrder> {
  const post = () =>
    call<OfframpOrder>('/offramp/orders', {
      method: 'POST',
      body: params,
      timeoutMs: CREATE_ORDER_TIMEOUT_MS,
    });

  try {
    return await post();
  } catch (err) {
    if (!(err instanceof OfframpTimeout)) throw err;
    // The order may exist: we stopped listening, the backend did not stop
    // working. Repeating the identical request is safe and is what the user
    // used to have to do by hand — wraith keys orders on the idempotency key
    // and returns the one it already made rather than making a second.
    return await post();
  }
}

export function getOrderStatus(orderId: string): Promise<OfframpStatus> {
  return call<OfframpStatus>(`/offramp/orders/${encodeURIComponent(orderId)}`);
}

/**
 * The order currently in flight, so leaving the screen does not lose it.
 *
 * Sending the deposit means leaving this screen — the send flow is elsewhere —
 * and the order lived only in component state, so coming back produced a blank
 * form while real money was already on its way to Linq. The order id is enough
 * to recover everything: the backend holds the rest.
 */
/** AsyncStorage key holding the in-flight cash-out order. Wallet-derived: cleared on reset. */
export const OFFRAMP_ACTIVE_ORDER_KEY = 'veil_offramp_active_order';

/** The pointer to an order in flight: its id, and the deposit hash once paid. */
export interface ActiveOrder {
  id: string;
  /**
   * The hash of the deposit transaction once the user has paid from this
   * wallet. Its presence means the deposit was sent, so the screen must not
   * offer Pay again, and must not call the cash-out failed.
   */
  payHash?: string;
}

/**
 * Remember the order, and the deposit hash once the user has paid it.
 *
 * The hash is what tells a returning screen that the money has already left:
 * it disabled Pay on a live screen, but that was component state alone, so
 * leaving the screen offered the same payment a second time.
 */
export async function rememberActiveOrder(orderId: string, payHash?: string): Promise<void> {
  try {
    const record: ActiveOrder = { id: orderId, ...(payHash ? { payHash } : {}) };
    await AsyncStorage.setItem(OFFRAMP_ACTIVE_ORDER_KEY, JSON.stringify(record));
  } catch {
    // Losing the pointer is survivable — the order still settles server-side —
    // so this must never take the creation flow down with it.
  }
}

/**
 * The order in flight, or null.
 *
 * Reads both stored shapes: the bare id string written before this record held
 * a deposit hash, and the JSON record written since. A stored value that is
 * valid JSON but not our record is still treated as an id, because a bare
 * numeric id is what the very first version wrote.
 */
export async function activeOrder(): Promise<ActiveOrder | null> {
  try {
    const raw = await AsyncStorage.getItem(OFFRAMP_ACTIVE_ORDER_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && typeof (parsed as ActiveOrder).id === 'string') {
        const { id, payHash } = parsed as ActiveOrder;
        return {
          id,
          ...(typeof payHash === 'string' && payHash ? { payHash } : {}),
        };
      }
      return { id: raw };
    } catch {
      return { id: raw };
    }
  } catch {
    return null;
  }
}

/** The id of the order in flight, for callers that need nothing else. */
export async function activeOrderId(): Promise<string | null> {
  const order = await activeOrder();
  return order ? order.id : null;
}

export async function forgetActiveOrder(): Promise<void> {
  try {
    await AsyncStorage.removeItem(OFFRAMP_ACTIVE_ORDER_KEY);
  } catch {
    // ignore
  }
}

/**
 * Deposit addresses we have sent to, so the activity feed can name them.
 *
 * An offramp leaves the chain looking like any other USDC transfer to a
 * stranger's G-address — the naira leg happens entirely off-chain, so nothing
 * on Stellar records that this particular send became a bank payout. Without
 * this the one transfer type with a real-world counterpart is the least
 * legible thing in the feed.
 *
 * Addresses only, no amounts or bank details: enough to label a row, and
 * nothing that would turn the device into a record of who was paid.
 */
/** AsyncStorage key holding deposit addresses sent to. Wallet-derived: cleared on reset. */
export const OFFRAMP_DEPOSIT_ADDRESSES_KEY = 'veil_offramp_deposit_addresses';

export async function rememberDepositAddress(address: string): Promise<void> {
  try {
    const known = await knownDepositAddresses();
    if (known.includes(address)) return;
    // Bounded: a wallet that offramps often should not grow this forever, and
    // the oldest entries are the least likely to still be on screen.
    const next = [address, ...known].slice(0, 50);
    await AsyncStorage.setItem(OFFRAMP_DEPOSIT_ADDRESSES_KEY, JSON.stringify(next));
  } catch {
    // Labelling is a nicety; never let it fail an order.
  }
}

export async function knownDepositAddresses(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(OFFRAMP_DEPOSIT_ADDRESSES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((a): a is string => typeof a === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Endings that did not pay out. "refunded" was missing, so a refunded order was
 * restored as still awaiting payment — Pay button and all, against a deposit
 * address the provider had already closed. The backend now also rewords these
 * for older builds (wraith statusForClients); this is the proper fix.
 */
const FAILED_ENDINGS = ['failed', 'timeout', 'expire', 'refund', 'cancel', 'revers'];

/** Terminal states, from Linq's own vocabulary. Anything else is still moving. */
export function isTerminal(status: string): boolean {
  const s = status.toLowerCase();
  return s.includes('settled') || s.includes('disbursed') || FAILED_ENDINGS.some((w) => s.includes(w));
}

export function isFailure(status: string): boolean {
  const s = status.toLowerCase();
  return FAILED_ENDINGS.some((w) => s.includes(w));
}
