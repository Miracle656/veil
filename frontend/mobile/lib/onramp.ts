/**
 * Buying XLM or USDC with naira, and paying bills out of the wallet.
 *
 * Every call goes through wraith, never to Linq directly: the Linq API key is
 * the ability to create orders that move real naira, and anything shipped in an
 * APK is extractable. See `wraith/docs/ngn-rails.md`.
 *
 * ## This is mainnet, always, and the header says so
 *
 * Linq has no sandbox — every call moves real money. A Stellar `G…` address is
 * valid on both networks, so an order placed from a testnet session would take
 * real naira out of someone's bank and deliver real crypto to an address their
 * testnet wallet never displays. wraith refuses that, but only if it knows which
 * network we mean: with no `x-network` header it falls back to *its own*
 * default, which may be testnet, and the whole surface would answer 400 for a
 * reason that has nothing to do with the user. So the header is sent explicitly
 * on every call.
 *
 * ## No signing happens here
 *
 * The onramp never asks the wallet to sign anything. The user is given a
 * Nigerian account number, transfers naira from their own bank app, and Linq
 * delivers the crypto to their classic address. Bills are the opposite — the
 * deposit is crypto leaving this wallet — and that payment is made with
 * `spendAsset`, not by anything in this file.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import { getWalletAddress } from './walletStore';
import { OfframpTimeout, OfframpUnavailable, withoutProviderName } from './offramp';
import { wraithBase, wraithDirectUrl, wraithReady } from './wraithBase';
import { isOrderRetentionActive, type OnrampTerminalStep } from './onrampOrderState';

// Direct, or through the web wallet when the backend's host cannot be reached: see wraithBase.ts.
const BASE_URL = wraithDirectUrl();

/** Matches wraith's own per-operation ceiling, retries included. */
const TIMEOUT_MS = 40_000;

/** Thrown when this deployment has no naira rails configured (wraith answers 503). */
export class NairaUnavailable extends OfframpUnavailable {}

/** Thrown when wraith did not answer in time. */
export class NairaTimeout extends OfframpTimeout {}

async function call<T>(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  if (!BASE_URL) throw new NairaUnavailable('No backend configured for naira rails.');

  // Which way to go is settled before the request and before its clock
  // starts, never by sending it twice.
  await wraithReady();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? TIMEOUT_MS);
  try {
    const res = await fetch(`${wraithBase()}${path}`, {
      method: init.method ?? 'GET',
      signal: controller.signal,
      headers: {
        // Never omitted — see this module's header.
        'x-network': 'mainnet',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });

    const text = await res.text();
    const data = text ? JSON.parse(text) : {};

    if (res.status === 503) {
      throw new NairaUnavailable(withoutProviderName(data?.error ?? 'Naira rails unavailable'));
    }
    if (!res.ok) {
      // `code` is the stable half of the answer — `nin_already_used` and the
      // like. Dropping it left callers matching on the prose, which is both
      // scrubbed of the provider's name here and liable to be reworded by the
      // provider, so a real user gets sent down the wrong branch the first time
      // either changes. It is provider-neutral, so it needs no scrubbing.
      throw Object.assign(
        new Error(withoutProviderName(data?.error ?? `Request failed (${res.status})`)),
        typeof data?.code === 'string' && data.code ? { code: data.code as string } : {},
      );
    }
    return data as T;
  } catch (err) {
    if (err instanceof NairaUnavailable) throw err;
    if ((err as Error)?.name === 'AbortError') {
      throw new NairaTimeout('The service did not respond in time.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}


// ─── Who we are to Linq ──────────────────────────────────────────────────────

const CUSTOMER_REF_KEY = 'veil_ngn_customer_ref';

/** Where the buy screen kept `{ customerRef, verified }` before this accessor. */
const LEGACY_CUSTOMER_KEY = 'veil_ngn_customer';

/**
 * This wallet's Linq `customerRef`, stable for the life of the install.
 *
 * **Linq enforces one verified customer per NIN** (confirmed with them
 * 2026-10-03). That makes this value far more load-bearing than it looks: a
 * `customerRef` that changes is not a new reference to the same person, it is a
 * second person Linq has never heard of — and the NIN that would verify them is
 * already spent, with no self-service way to get it back.
 *
 * So it is **persisted, not derived on each read**. It is seeded from the
 * wallet address the first time only, which keeps a passkey-recovered wallet on
 * the same reference it had before. After that the stored value wins even if
 * the wallet address changes.
 *
 * The gap this does not close: a user who creates a genuinely new wallet, or
 * reinstalls without a backup, gets a new reference and hits "NIN already
 * used". Closing that needs Linq to expose a way to resolve the existing
 * customer for a NIN — see `docs/NGN_RAILS.md`. Until then, do not add any code
 * path that regenerates this value.
 */
export async function getCustomerRef(): Promise<string | null> {
  const stored = await AsyncStorage.getItem(CUSTOMER_REF_KEY).catch(() => null);
  if (stored) return stored;

  // Adopt the reference the buy screen stored before this accessor existed.
  //
  // Skipping this is how a verified user gets told "this NIN has already been
  // used": their verified reference is sitting under the old key, this function
  // ignores it, derives a fresh one from the current wallet, and Linq sees a
  // customer it has never met holding a NIN that is already spent. Switching
  // network makes it certain, because the wallet address — and so the derived
  // reference — differs per network while the NIN does not.
  const legacy = await AsyncStorage.getItem(LEGACY_CUSTOMER_KEY).catch(() => null);
  if (legacy) {
    try {
      const parsed = JSON.parse(legacy) as { customerRef?: unknown };
      if (typeof parsed.customerRef === 'string' && parsed.customerRef) {
        await AsyncStorage.setItem(CUSTOMER_REF_KEY, parsed.customerRef).catch(() => undefined);
        return parsed.customerRef;
      }
    } catch {
      // Unparseable legacy blob: fall through and derive.
    }
  }

  const wallet = await getWalletAddress().catch(() => null);
  if (!wallet) return null;

  const ref = `veil_${wallet.slice(-12).toLowerCase()}`;
  await AsyncStorage.setItem(CUSTOMER_REF_KEY, ref).catch(() => undefined);
  return ref;
}

/**
 * The contact details from the first verification screen, kept so a second
 * attempt does not start from an empty form.
 *
 * A rejected NIN is the common case — Linq matches it against the name, so a
 * middle name or a different spelling fails a number that is perfectly correct.
 * Making someone retype their name, email and phone to try again is how a
 * fixable mistake turns into an abandoned signup.
 *
 * The NIN itself is NEVER here. It is personal data under the NDPA, it is sent
 * once and kept by nobody, and a stored copy would outlive the reason it was
 * collected. These four fields are already held by Linq against this customer.
 */
const VERIFY_DETAILS_KEY = 'veil_ngn_details';

export interface VerifyDetails {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

export async function saveVerifyDetails(details: VerifyDetails): Promise<void> {
  // The four fields by name, never the object it was handed.
  //
  // `JSON.stringify(details)` writes whatever the caller passed, so the only
  // thing keeping a NIN out of storage would be the type — and a type is a
  // compile-time promise about a runtime value that arrives from a form. For
  // this one field that is not enough: it is personal data under the NDPA, and
  // a stored copy would outlive the reason it was collected.
  const safe: VerifyDetails = {
    firstName: details.firstName,
    lastName: details.lastName,
    email: details.email,
    phone: details.phone,
  };
  await AsyncStorage.setItem(VERIFY_DETAILS_KEY, JSON.stringify(safe)).catch(() => undefined);
}

export async function loadVerifyDetails(): Promise<VerifyDetails | null> {
  const raw = await AsyncStorage.getItem(VERIFY_DETAILS_KEY).catch(() => null);
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<VerifyDetails>;
    return {
      firstName: typeof d.firstName === 'string' ? d.firstName : '',
      lastName: typeof d.lastName === 'string' ? d.lastName : '',
      email: typeof d.email === 'string' ? d.email : '',
      phone: typeof d.phone === 'string' ? d.phone : '',
    };
  } catch {
    return null;
  }
}

/** Whether this device has completed the one-time NIN check. */
const VERIFIED_KEY = 'veil_ngn_verified';

/**
 * Has this person verified yet?
 *
 * One answer for every naira flow. Buying and paying a bill are the same
 * person under the same Nigerian rule, so they cannot each keep their own idea
 * of whether that rule has been met — airtime did not check at all, and a
 * person who had never verified could reach Linq's "has not completed KYC"
 * error by paying a bill, which is a worse way to find out.
 *
 * Reads the legacy `{ customerRef, verified }` blob too, so someone who
 * verified through the buy screen before this key existed is not asked again.
 * Being asked twice is not merely annoying here: Linq allows one verified
 * customer per NIN forever, so a second attempt is refused outright.
 */
export async function isNairaVerified(): Promise<boolean> {
  const flag = await AsyncStorage.getItem(VERIFIED_KEY).catch(() => null);
  if (flag === 'true') return true;

  const legacy = await AsyncStorage.getItem(LEGACY_CUSTOMER_KEY).catch(() => null);
  if (legacy) {
    try {
      const parsed = JSON.parse(legacy) as { verified?: unknown };
      if (parsed.verified === true) {
        await AsyncStorage.setItem(VERIFIED_KEY, 'true').catch(() => undefined);
        return true;
      }
    } catch {
      // Unparseable: treat as unverified rather than guessing.
    }
  }
  return false;
}

/**
 * Record the result of the one-time check.
 *
 * Only ever called with the answer Linq gave. Never set optimistically: a
 * device that believes it is verified when Linq disagrees cannot recover, since
 * the one NIN that would verify it has already been spent.
 */
export async function setNairaVerified(verified: boolean): Promise<void> {
  await AsyncStorage.setItem(VERIFIED_KEY, verified ? 'true' : 'false').catch(() => undefined);
}

/**
 * Linq says this reference has not completed KYC, after the device believed it
 * had. Terminal on purpose.
 *
 * This is the state where the "already used" shortcut turns out to have been
 * wrong: verification waved the person through on the assumption that the
 * reference it held was the verified one, and order creation proves it was not.
 *
 * It cannot be fixed by verifying again, and it must not be recorded by simply
 * clearing the verified flag. That would send them back to `/verify`, where the
 * NIN is refused as already used, which marks them verified, which fails here
 * again — a loop that teaches nothing and costs a NIN attempt each time. So it
 * is its own flag, and the screen that reads it explains rather than retries.
 */
const KYC_MISMATCH_KEY = 'veil_ngn_kyc_mismatch';

export async function setNairaKycMismatch(mismatch: boolean): Promise<void> {
  await AsyncStorage.setItem(KYC_MISMATCH_KEY, mismatch ? 'true' : 'false').catch(() => undefined);
}

export async function isNairaKycMismatch(): Promise<boolean> {
  return (await AsyncStorage.getItem(KYC_MISMATCH_KEY).catch(() => null)) === 'true';
}

/**
 * Let a stranded person ask Linq again, once support has re-bound the NIN.
 *
 * The mismatch above is terminal by design, and that is right while nothing has
 * changed: re-entering a NIN that Linq has already spent only walks the loop
 * again. But it is *not* right afterwards. Support re-binding the reference
 * happens entirely on Linq's side, nothing tells the app, and there is no
 * `GET /customers/:ref` to ask with — so without this the device stays stuck on
 * an explanation that has stopped being true, forever.
 *
 * Clears exactly the two verdicts and nothing else:
 *
 *   - `customerRef` is **preserved**, which is the whole point. A new reference
 *     is a new person to Linq and the NIN that would verify them is spent, so
 *     regenerating it here would turn a recoverable state into the permanent
 *     one this function exists to escape.
 *   - The contact details stay too, so the form is not retyped.
 *
 * Verified is cleared as well as the mismatch, deliberately. Clearing only the
 * mismatch would retry *order creation* against a reference Linq still has no
 * KYC for; what support re-bound is the NIN, so the NIN has to be submitted
 * again for the binding to land on this reference.
 */
export async function resetNairaVerification(): Promise<void> {
  // Migrate the reference out of the legacy blob before that blob is written,
  // because losing it is the one outcome here with no way back.
  await getCustomerRef().catch(() => null);

  // `isNairaVerified` falls back to this blob, so leaving its flag set would
  // re-assert verified on the very next read and quietly undo the reset.
  const legacy = await AsyncStorage.getItem(LEGACY_CUSTOMER_KEY).catch(() => null);
  if (legacy) {
    try {
      const parsed = JSON.parse(legacy) as Record<string, unknown>;
      if (parsed['verified'] === true) {
        await AsyncStorage.setItem(
          LEGACY_CUSTOMER_KEY,
          JSON.stringify({ ...parsed, verified: false }),
        ).catch(() => undefined);
      }
    } catch {
      // Unparseable: `isNairaVerified` already reads that as unverified.
    }
  }

  await AsyncStorage.multiRemove([VERIFIED_KEY, KYC_MISMATCH_KEY]).catch(() => undefined);
}

// ─── Customer ────────────────────────────────────────────────────────────────

export interface NairaCustomer {
  customerRef: string;
  verified: boolean;
  /** False when the customer already existed — provisioning is idempotent. */
  created: boolean;
}

/**
 * One-time per person, not per order. Safe to call again after a dropped
 * response: Linq returns the existing customer with `created: false`, so a
 * retry cannot create two customers for one person.
 */
export function provisionCustomer(params: {
  customerRef: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}): Promise<NairaCustomer> {
  return call<NairaCustomer>('/ngn/customers', { method: 'POST', body: params });
}

export interface KycResult {
  customerRef: string;
  verified: boolean;
  status: string;
}

/**
 * Verify by NIN. **One time, ever** — not per order.
 *
 * The NIN is sent and never kept: not by this app, and not by wraith, which has
 * no field for it on any stored shape. Do not log it, do not put it in state
 * that outlives the screen, and do not write it to storage. It is personal data
 * under the NDPA.
 */
export function submitKyc(customerRef: string, nin: string): Promise<KycResult> {
  return call<KycResult>('/ngn/customers/kyc', {
    method: 'POST',
    body: { customerRef, nin },
  });
}

// ─── Onramp ──────────────────────────────────────────────────────────────────

export type NairaCoin = 'xlm' | 'usdc';

/**
 * NGN per unit of the asset.
 *
 * Deliberately uncached, unlike the offramp's indicative rate: this is the
 * number that gets locked into the order, and XLM floats. Fetch it immediately
 * before creating an order, never from a value held across screens for minutes.
 */
export async function getOnrampRate(coin: NairaCoin): Promise<number> {
  // The coin is not optional, here or on the wire.
  //
  // This used to take none and return naira per *dollar*, which both screens
  // then divided naira by and called an amount of coin. Right for USDC by
  // coincidence, wrong for XLM by the price of XLM — ₦1,000 bought 0.6 XLM
  // instead of 3.6. wraith now answers per coin and refuses a request without
  // one, so the mistake cannot be made silently again.
  const { rate } = await call<{ rate: number }>(
    `/ngn/onramp/rate?coin=${encodeURIComponent(coin)}`,
  );
  if (!(rate > 0)) throw new Error('The service returned an unusable rate.');
  return rate;
}

export interface OnrampOrder {
  orderId: string;
  customerRef: string;
  /** The Nigerian account the user transfers naira into. */
  accountNumber: string;
  bankName: string;
  /** Shown before the bank app does, so "Linq Onramp Payment" is not a surprise. */
  accountName: string;
  amountNgn: number;
  amountStableCoin: number;
  fee: number;
  /** ISO-8601. After this the order is dead and the money must not be sent. */
  expiresAt: string;
  status: string;
  /**
   * Set locally when the user taps "I've sent the transfer". Stored alongside
   * the order so an app restart keeps checking for a bounded grace window past
   * `expiresAt` and preserves the order reference if the order later fails or
   * goes unconfirmed.
   */
  paidClaimed?: boolean;
  /**
   * Persisted terminal state for a paid-claimed order (`failed` or
   * `unconfirmed`) so closing and reopening the app still shows the order
   * reference and guidance until the user explicitly starts a new order.
   */
  terminalStep?: OnrampTerminalStep;
}

/**
 * Create an order and get the account to pay.
 *
 * `walletAddress` must be the **classic `G…` account**, never the `C…` smart
 * wallet: Linq pays by classic operation, which cannot name a contract as a
 * destination. wraith refuses a `C…` before it reaches Linq, and the receive
 * screen made exactly this mistake once.
 */
export function createOnrampOrder(params: {
  customerRef: string;
  amountStableCoin: number;
  walletAddress: string;
  rate: number;
  coin: NairaCoin;
}): Promise<OnrampOrder> {
  return call<OnrampOrder>('/ngn/onramp/orders', { method: 'POST', body: params });
}

const ACTIVE_ORDER_KEY = 'veil_ngn_active_order';

/**
 * The order this device is in the middle of.
 *
 * An order has a short deposit window and names a Nigerian account to pay, and
 * the normal way to pay it is to leave for a banking app. Android is free to
 * kill this process while that happens. Keeping the order in component state
 * alone meant coming back to the amount field, having been told to transfer
 * money to an account that is no longer on screen and with no way to find out
 * whether it arrived — and the obvious recovery, creating another order, leaves
 * two live accounts and one payment.
 *
 * The whole order is kept rather than just its id, because `expiresAt` is not
 * in the status response and a restored screen with no countdown cannot say the
 * one thing that matters: whether this account still accepts the payment.
 */
export async function rememberOnrampOrder(order: OnrampOrder): Promise<void> {
  await AsyncStorage.setItem(ACTIVE_ORDER_KEY, JSON.stringify(order)).catch(() => undefined);
}

/**
 * The stored order, or null when there is none, it is unreadable, or its
 * retention window has closed.
 *
 * An unpaid order is cleared as soon as `expiresAt` passes: restoring a closed
 * account number risks sending money to an account that stopped accepting it.
 * When the user already tapped "I've sent the transfer" (`paidClaimed`), the
 * order is retained for a bounded grace period past `expiresAt` so status
 * polling can resume across a restart.
 */
export async function loadOnrampOrder(): Promise<OnrampOrder | null> {
  const raw = await AsyncStorage.getItem(ACTIVE_ORDER_KEY).catch(() => null);
  if (!raw) return null;
  try {
    const order = JSON.parse(raw) as OnrampOrder;
    if (!order?.orderId || !order?.expiresAt) return null;
    if (
      !isOrderRetentionActive(
        order.expiresAt,
        Boolean(order.paidClaimed),
        Date.now(),
        order.terminalStep,
      )
    ) {
      await forgetOnrampOrder();
      return null;
    }
    return order;
  } catch {
    return null;
  }
}

export async function forgetOnrampOrder(): Promise<void> {
  await AsyncStorage.removeItem(ACTIVE_ORDER_KEY).catch(() => undefined);
}

export interface OnrampStatus {
  orderId: string;
  customerRef: string;
  status: string;
  amount: number;
  amountNgn: number;
  bankName: string;
  accountNumber: string;
  accountName: string;
  /** Present only when wraith answered from its own record because Linq was down. */
  stale?: boolean;
}

/** Both identifiers are required — an orderId alone is not enough, by design. */
export function getOnrampStatus(customerRef: string, orderId: string): Promise<OnrampStatus> {
  return call<OnrampStatus>(
    `/ngn/onramp/orders/${encodeURIComponent(orderId)}?customerRef=${encodeURIComponent(customerRef)}`,
  );
}

// ─── Bills ───────────────────────────────────────────────────────────────────

export type BillCategory = 'airtime' | 'data' | 'electricity' | 'cabletv' | 'betting';

/**
 * A data bundle product returned by wraith for a given operator.
 *
 * The `id` is opaque — pass it straight to `payBill` as `bundleId`, never as
 * `customerId`, which stays the subscriber's phone number.
 * `sizeMb` and `validityDays` are the two things a user actually needs to see:
 * a list of naira prices alone tells them nothing about what they are buying.
 */
export interface DataBundle {
  id: string;
  /** Human-readable label, e.g. "1 GB" or "500 MB". */
  label: string;
  /** Size in megabytes. Use this to sort and to render "1 GB / 500 MB". */
  sizeMb: number;
  /** How many days the bundle lasts once activated. */
  validityDays: number;
  /** Cost in naira, as returned by the provider. */
  amountNgn: number;
}

/**
 * Fetch the available data bundles for a given mobile operator.
 *
 * Returns an empty array — **not** an error — when the operator has no bundles
 * configured on wraith's side. The screen must surface this state gracefully
 * rather than treating it as a failure: the user has already chosen an operator
 * and done nothing wrong.
 *
 * This is mainnet-gated at the router level (same as `/ngn/bills`), so it will
 * always return an empty array on testnet unless the backend strips that gate.
 */
export async function fetchDataBundles(operator: string): Promise<DataBundle[]> {
  // The backend names two fields differently: `code` for the id and `megabytes`.
  const { bundles } = await call<{
    bundles: {
      code: string;
      label: string;
      megabytes: number;
      validityDays: number;
      amountNgn: number;
    }[];
  }>(`/ngn/bills/data-bundles?provider=${encodeURIComponent(operator)}`);
  return (Array.isArray(bundles) ? bundles : []).map((b) => ({
    id: b.code,
    label: b.label,
    sizeMb: b.megabytes,
    validityDays: b.validityDays,
    amountNgn: b.amountNgn,
  }));
}

export interface BillOrder {
  id: string;
  customerRef: string;
  /** Where the wallet sends the crypto. Nothing is vended until it arrives. */
  wallet: string;
  status: string;
}

/**
 * Reserve a bill and lock the rate.
 *
 * `refundAddress` is where the deposit goes if the biller rejects the top-up
 * **after** the user has paid — a biller failing does not un-spend their XLM.
 * It must be the classic `G…` account of a wallet the user controls.
 */
export function payBill(params: {
  customerRef: string;
  billCategory: BillCategory;
  provider: string;
  /** The phone number for airtime, the meter number for electricity. */
  customerId: string;
  /**
   * The provider's opaque product id for a data purchase. Travelling next to
   * `customerId` rather than replacing it is the whole point: the phone number
   * says who, the bundle id says what. Mirrors wraith#305's purchase field.
   */
  bundleId?: string;
  amountNgn: number;
  amountStableCoin: number;
  rate: number;
  coin: NairaCoin;
  refundAddress: string;
}): Promise<BillOrder> {
  return call<BillOrder>('/ngn/bills', { method: 'POST', body: params });
}

export interface BillStatus {
  orderId: string;
  customerRef: string;
  status: string;
  billCategory: string;
  amountNgn: number;
  amountStableCoin: number;
  wallet: string;
  description: string;
  stale?: boolean;
  token?: string;
  prepaidToken?: string;
  units?: string;
}

export function getBillStatus(customerRef: string, orderId: string): Promise<BillStatus> {
  return call<BillStatus>(
    `/ngn/bills/${encodeURIComponent(orderId)}?customerRef=${encodeURIComponent(customerRef)}`,
  );
}

export type BillTerminalOutcome = 'done' | 'failed' | 'pending';

/**
 * Classifies a bill order status into terminal or in-flight states.
 *
 * Success: 'complete', 'completed', 'success', 'delivered', 'settled',
 * 'disbursed'. Failure: 'failed', 'refunded', 'reversed', 'cancelled',
 * 'expired', 'timeout'. Anything still moving, and anything unrecognised,
 * stays 'pending' so requerying can settle it rather than assuming a false
 * failure.
 *
 * `settled` and `disbursed` are in the success list because they are the words
 * Linq actually ends a vend with. Without them a delivered, paid-for top-up
 * classified as `pending` and the screen waited for it forever. wraith now
 * appends "(completed)" for installed apps that predate this
 * (`billStatusForClients`), but a client that can read the provider's own word
 * should not need the translation.
 */
export function classifyBillStatus(status: string): BillTerminalOutcome {
  const s = status.trim().toLowerCase();
  // Checked before the success test: "settlement_pending" and "refund_pending"
  // both contain a terminal word and are not terminal.
  if (/pending|processing|awaiting|queued|initiated|progress/.test(s)) return 'pending';
  if (/complete|success|delivered|settled|disbursed/.test(s)) return 'done';
  if (/fail|refund|revers|cancel|expire|timeout/.test(s)) return 'failed';
  return 'pending';
}

export interface MeterVerification {
  valid: boolean;
  customerName?: string;
  accountHolderName?: string;
  address?: string;
  meterNumber?: string;
  disco?: string;
  meterType?: 'prepaid' | 'postpaid';
  minimumAmount?: number;
  error?: string;
}

/**
 * Look up and verify an electricity meter before taking money.
 *
 * Electricity is the category where a typo costs the most: paying the wrong
 * meter credits a stranger's electricity and there is no reversal.
 * This verifies the meter with the distribution company (disco) and returns
 * the customer name so the user can confirm it is theirs before any spend.
 */
export async function verifyMeter(params: {
  disco: string;
  meterNumber: string;
  meterType?: 'prepaid' | 'postpaid';
  customerRef?: string;
}): Promise<MeterVerification> {
  return call<MeterVerification>('/ngn/bills/electricity/verify', {
    method: 'POST',
    body: params,
  });
}

export interface BillCustomerLookup {
  valid: boolean;
  customerName?: string;
  accountHolderName?: string;
  currentPackage?: string;
  dueDate?: string;
  address?: string;
  meterNumber?: string;
  meterType?: 'prepaid' | 'postpaid';
  minimumAmount?: number;
  error?: string;
}

/**
 * Look up a bill customer / account holder before taking money.
 *
 * For categories that support provider lookup (electricity, cable TV, betting),
 * returns the verified account holder's name so the user can confirm it is theirs
 * before confirming the payment.
 */
export function lookupBillCustomer(params: {
  billCategory: BillCategory | string;
  provider: string;
  customerId: string;
  customerRef?: string;
  meterType?: string;
}): Promise<BillCustomerLookup> {
  return call<BillCustomerLookup>('/ngn/bills/lookup', {
    method: 'POST',
    body: params,
  });
}

// ─── Bill Lookups ───────────────────────────────────────────────────────────

export interface CableTvLookup {
  customerName: string;
  currentPackage: string;
  dueDate: string;
  availablePackages: Array<{
    id: string;
    name: string;
    price: number;
  }>;
}

export interface BettingLookup {
  accountName: string;
  accountStatus: string;
  balance?: number;
}

/**
 * Look up a cable TV smartcard before purchase.
 *
 * Returns customer name, current package, due date, and available packages.
 * This allows the user to confirm details before spending.
 */
export function lookupCableTv(params: {
  provider: string;
  smartcardNumber: string;
}): Promise<CableTvLookup> {
  return call<CableTvLookup>('/ngn/bills/lookup/cabletv', { method: 'POST', body: params });
}

/**
 * Look up a betting account ID before purchase.
 *
 * Returns account name and status. Supported only where the provider
 * offers account ID verification.
 */
export function lookupBetting(params: {
  provider: string;
  accountId: string;
}): Promise<BettingLookup> {
  return call<BettingLookup>('/ngn/bills/lookup/betting', { method: 'POST', body: params });
}

/**
 * Check if a specific bill category is available.
 *
 * Returns false if the provider is unreachable (outage), true otherwise.
 * This allows us to show an outage message instead of hiding the category.
 */
export async function isBillCategoryAvailable(category: BillCategory): Promise<boolean> {
  try {
    // Try a lightweight operation to check availability
    // For now, we check the main naira availability as a proxy
    // In the future, this could be more category-specific
    await getOnrampRate('usdc');
    return true;
  } catch {
    return false;
  }
}

// ─── Availability ────────────────────────────────────────────────────────────

/**
 * Whether the naira rails can be offered at all.
 *
 * Gates the entry point. wraith answers 503 when it holds no Linq key, and 400
 * on any network but mainnet — both mean "do not show the user an amount field
 * they cannot act on".
 */
export async function isNairaAvailable(): Promise<boolean> {
  try {
    // USDC on purpose. The question is whether the rails are open at all, and
    // the XLM rate additionally depends on a live order book — so asking for
    // it would hide the whole naira entry point whenever pricing XLM failed.
    await getOnrampRate('usdc');
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the rate still holds, as whole seconds.
 *
 * Returns 0 once it does not. The countdown is not decoration: after it the
 * account stops accepting the payment, and a user who left for their bank app
 * with the screen still showing the number is exactly who this protects.
 */
export function secondsUntil(expiresAt: string): number {
  const ms = new Date(expiresAt).getTime() - Date.now();
  return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
}
