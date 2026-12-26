/**
 * Deposit addresses, for the screens: an address of one's own for each person or
 * invoice (M…, a number on the spending account), what came in to each, and paying
 * one. In the app an address is always on the spending account: the money can be
 * used at once, whoever set the wallet up.
 */
import { StrKey } from '@stellar/stellar-sdk';

import { getFeePayerInfo } from '../lib/feePayerSource';
import type { PlatformFee } from '../lib/platformFee';
import { getWalletAddress } from '../lib/walletStore';
import {
  DEPOSIT_ASSETS,
  depositAddresses,
  depositListFile,
  makeDepositAddress,
  payLink,
  readDepositListFile,
  renameDepositAddress,
  takeOffDepositAddress,
  type ChangedList,
  type DepositAddress,
  type DepositAsset,
  type Refused,
  type RefusedField,
} from '../shared/lib/depositAddresses';
import { DEPOSIT_NETWORKS, tooMuchAtOnce } from '../shared/lib/depositNetworks';
import { CANNOT_PAY, looksUpPayee, payeeOn } from '../shared/lib/depositPayee';
import { depositsPaidIn, depositsPaidText, inDoubt, settlePaid, type PaidDeposit } from '../shared/lib/depositsPaid';
import { asDepositAsset, behindAddress, readDeposit, readDepositLink, toPay, type DepositRequest } from '../shared/lib/depositToPay';
import {
  allDepositsSeen,
  cameInFor,
  dismissForgotten,
  latestLedger,
  readDeposits,
  sortDeposits,
  updateAllDeposits,
  type AllUpdated,
  type CameIn,
  type MuxedDeposit,
} from '../shared/lib/muxedDeposits';
import { payDepositAddress } from '../shared/lib/muxedPayment';
import { VEIL_SERVER } from '../shared/lib/onPhone';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../shared/lib/passkeySigner';
import { accountToPay, cannotTake, paySpendingAddress, type PaidAsset } from '../shared/lib/spendingPayment';
import { readCanTake, takes, takesNow, type CanTake } from '../shared/lib/spendingReady';
import { formatUnits, parseUnits } from '../shared/lib/yield/units';
import { act, type Ended, type Ticket, type Told } from './act';
import { closed, mustBeOpen } from './open';
import { reading, readingAndKeeping, ready, spendingAccount } from './read';
import { whatBecame } from './unconfirmed';

export { DEPOSIT_ASSETS, depositsPaidIn, formatUnits, toPay };
export type { CameIn, DepositAddress, DepositAsset, MuxedDeposit, PaidAsset, PaidDeposit };

// ── The list ─────────────────────────────────────────────────────────────────────

/**
 * What the list is kept under: the wallet's own address (C…). A test wallet that is
 * only a key has none, so its account's bytes stand in, as a contract address that
 * nothing is ever paid to.
 */
async function listOf(account: string): Promise<string> {
  const wallet = await getWalletAddress();
  if (wallet && StrKey.isValidContract(wallet)) return wallet;
  return StrKey.encodeContract(StrKey.decodeEd25519PublicKey(account));
}

export interface DepositsNow {
  network: Ticket['network'];
  /** The spending account the addresses stand on. */
  account: string;
  /** Newest first, each with what came in. `cameIn.state`: 'waiting', 'part', 'paid' or 'over'. */
  addresses: { address: DepositAddress; link: string; cameIn: CameIn }[];
  /** Payments to a number that is not on the list. */
  unknown: MuxedDeposit[];
  /** 'kept': what this phone knew already. 'all': the network has answered for all of it. 'part' or 'failed': it has not, so what is here may be old. */
  look: 'kept' | 'all' | 'part' | 'failed';
  /** False when the phone could not write something down: it is gone when the app closes. */
  kept: boolean;
}

const nowOf = (network: Ticket['network'], account: string, list: DepositAddress[], seen: Pick<AllUpdated, 'deposits'>, look: DepositsNow['look'], kept: boolean): DepositsNow => {
  const { addresses, unknown } = sortDeposits(list, seen.deposits);
  return { network, account, addresses: addresses.map((one) => ({ ...one, link: payLink(one.address, VEIL_SERVER) })), unknown, look, kept };
};

/** The accounts of `list`, and the one that is here now. The wallet's contract is not looked at: the app makes no address on it. */
const placesOf = (account: string, list: DepositAddress[]) => [...new Set([account, ...list.map((entry) => entry.on)])];

/** The list as this phone knows it: at once, without the network. Null when there is no wallet on this phone for this network. */
export async function keptDeposits(): Promise<DepositsNow | null> {
  const { name } = await ready();
  const account = await spendingAccount();
  if (!account) return null;
  const list = depositAddresses(await listOf(account));
  return nowOf(name, account, list, allDepositsSeen(placesOf(account, list)), 'kept', true);
}

/** Asks the network what came in since the last look, and keeps it. Call it again every `looksEvery()` while the screen is open. */
export function readDepositsNow(stop?: AbortSignal): Promise<DepositsNow | null> {
  return readingAndKeeping(async ({ name }, signal) => {
    const account = await spendingAccount();
    if (!account) return null;
    const list = depositAddresses(await listOf(account));
    const seen = await updateAllDeposits(placesOf(account, list), list, signal);
    return nowOf(name, account, list, seen, seen.end === 'stopped' ? 'part' : seen.end, seen.kept);
  }, stop);
}

/** How long to wait between two looks, in milliseconds. */
export const looksEvery = async (): Promise<number> => DEPOSIT_NETWORKS[(await ready()).name].ownerLooksMs;

export type MadeAddress = { ok: true; made: DepositAddress; link: string; kept: boolean } | { ok: false; why: string; field?: RefusedField };

/** Whether the spending account is on Stellar, and what it can be paid in now, for the form. Throws when the network does not answer. */
export const readPayableIn = (): Promise<{ open: boolean; can: DepositAsset[]; not: DepositAsset[] }> =>
  reading(async ({ name }) => {
    const account = await spendingAccount();
    const can: CanTake = account ? await readCanTake(name, account) : { open: false, room: {} };
    return { open: can.open, ...takesNow(can, name) };
  });

/** Said in place of the form while nobody could pay an address on this account. */
export const notOpenYet = (network: Ticket['network']): string =>
  network === 'mainnet'
    ? 'Money that comes in here lands in your spending account, and Stellar opens that with its first XLM. Send it about 2 XLM. Up to 1.5 of that is locked there once you add USDC: still yours, but you cannot spend it.'
    : 'Money that comes in here lands in your spending account, and Stellar opens that with its first test XLM. Add a little to it first.';

const LEDGER_WAIT_MS = 6_000;
const ACCOUNT_WAIT_MS = 12_000;

/** Makes an address, after looking whether the account can take what is asked for. */
export async function makeAddress(wanted: { name: string; asset?: DepositAsset | null; amount?: string; note?: string }): Promise<MadeAddress> {
  try {
    return await readingAndKeeping(async ({ name }): Promise<MadeAddress> => {
      const shut = closed('deposits', name);
      if (shut) return { ok: false, why: shut };
      const account = await spendingAccount();
      if (!account) return { ok: false, why: 'Open or make a wallet first.' };
      const asset = wanted.asset ?? null;
      const [fromLedger, can] = await Promise.all([
        latestLedger(name, AbortSignal.timeout(LEDGER_WAIT_MS)).catch(() => null),
        readCanTake(name, account, AbortSignal.timeout(ACCOUNT_WAIT_MS)).catch(() => null),
      ]);
      if (!can) return { ok: false, why: 'Stellar did not say whether your spending account can be paid just now. Nothing was made. Try again in a moment.' };
      if (!can.open) return { ok: false, why: `Your spending account is not open yet. ${notOpenYet(name)}` };
      if (!takes(can, asset)) return { ok: false, why: `Your spending account cannot hold ${asset} yet, so Stellar would refuse the payment. Add ${asset} in Coins first.` };
      const made = makeDepositAddress(await listOf(account), { ...wanted, amount: asset ? wanted.amount : '', fromLedger, account });
      return made.ok ? { ok: true, made: made.made, link: payLink(made.made, VEIL_SERVER), kept: made.kept } : { ok: false, why: made.reason, field: made.field };
    });
  } catch (error) {
    return { ok: false, why: error instanceof Error ? error.message : 'That did not work just now. Try again in a moment.' };
  }
}

/**
 * What to say of the spending account's key before an address on it is given away, or
 * null when the passkey finds that very key again on any phone. An account with
 * addresses given out does not move to another key by itself, so it is said before.
 */
export async function keyMayBeLost(): Promise<string | null> {
  const { name } = await ready();
  const source = (await getFeePayerInfo())?.source;
  if (source === 'random') return 'The key of your spending account is on this phone alone, and that is where the money lands. If you lose the phone or remove Veil, the money is lost. Secure it before you give an address away.';
  if (source === 'unknown' && DEPOSIT_NETWORKS[name].realMoney) return 'Veil does not know whether your spending account would survive losing this phone, and that is where the money lands. Check it before you give an address away.';
  return null;
}

/** What to know before an address is given away. The website says the same beside the list. */
export const factsToKnow = (network: Ticket['network']): string[] => {
  const { mostAtOnce: most, realMoney } = DEPOSIT_NETWORKS[network];
  return [
    ...(realMoney ? [`This is new with real money, so begin with a small amount. Veil itself pays a deposit address at most ${most} XLM, USDC or EURC at a time.`] : []),
    'Each address is your own spending address with a number added. The money lands in your spending account, and you can use it at once. Nobody holds it in between.',
    'Some wallets and exchanges may leave the number out. The money still reaches you, but without a name: look for it in Activity.',
    'Anybody can read your spending address from a deposit address, and see on Stellar what came in.',
    'Anybody can pay any amount to any of them. Veil shows what came in, not why.',
    'The names are on this phone and nowhere else. If you lose it, the names are gone, and the money does not depend on them. Save the list to a file to keep them.',
  ];
};

/** For the one who asks for more than Veil pays at a time, or null. */
export function paidInParts(network: Ticket['network'], asset: DepositAsset, typed: string): string | null {
  const units = parseUnits(typed);
  if (units === null || !tooMuchAtOnce(network, asset, units)) return null;
  return `For now Veil’s own Send pays at most ${DEPOSIT_NETWORKS[network].mostAtOnce} ${asset} at a time, so somebody with a Veil wallet pays this in parts. Other wallets can pay it at once.`;
}

const change = <T>(work: (list: string) => T): Promise<T> =>
  readingAndKeeping(async () => {
    const account = await spendingAccount();
    if (!account) throw new Error('Open or make a wallet first.');
    return work(await listOf(account));
  });

/** Gives an address another name. What it asks for never changes. */
export const renameAddress = (id: string, name: string): Promise<({ ok: true } & ChangedList) | Refused> => change((list) => renameDepositAddress(list, id, name));
/** Takes an address off the list. It can still be paid, and the money still arrives. */
export const removeAddress = (id: string): Promise<ChangedList> => change((list) => takeOffDepositAddress(list, id));
/** The list as a file to save, since it is on this phone alone. */
export const listFile = (): Promise<{ name: string; text: string }> => change(depositListFile);
/** Adds what a saved file has and this list does not. */
export const readListFile = (text: string) => change((list) => readDepositListFile(list, text));
/** Puts away the word about payments that the network has forgotten. */
export const dismissMissed = (): Promise<void> => change(dismissForgotten);

// ── Paying one ───────────────────────────────────────────────────────────────────

/** An address to pay, and all that its link says beside it. */
export interface Payable extends DepositRequest {
  /** It came in a pay link, so it is one of Veil's own. A bare M… can be anybody's: an exchange gives them too. */
  byLink?: true;
}

/** Whether it is one of Veil's deposit addresses: every W… is, and an M… that came in a pay link. */
const isDeposit = (request: Payable): boolean => !!request.byLink || behindAddress(request.address)?.kind === 'contract';

/** The most that is paid at a time to one of Veil's deposit addresses, or null when there is no limit. */
export function mostAtOnce(request: Payable): bigint | null {
  const { mostAtOnce: most } = DEPOSIT_NETWORKS[request.network];
  return most === null || !isDeposit(request) ? null : BigInt(most) * 10_000_000n;
}

export type ToPay =
  | { ok: true; request: Payable; /** Whom it pays: G… or C…. */ behind: string; kind: 'account' | 'contract' }
  | { ok: false; why: string };

/** Reads an address (M…, or W… on testnet) or a pay link, typed, pasted or scanned. Null when it is neither. Asks no network. */
export async function readPayable(text: string): Promise<ToPay | null> {
  const { name } = await ready();
  const read = readDeposit(text, name);
  if (!read) return null;
  if (!read.ok) return { ok: false, why: read.reason };
  if (read.network !== name) {
    return { ok: false, why: `This link is for ${read.network === 'mainnet' ? 'mainnet' : 'the test network'}, and the app is on ${name === 'mainnet' ? 'mainnet' : 'the test network'} now.` };
  }
  const behind = behindAddress(read.address);
  const request: Payable = readDepositLink(text) ? { ...read, byLink: true } : read;
  return behind ? { ok: true, request, behind: behind.is, kind: behind.kind } : { ok: false, why: 'This address is not right. Copy the whole of it again.' };
}

/** What came in already for a link that asks for an amount. 'unknown' when the network did not say; null when it asks for no amount. */
export function readAlreadyPaid(request: Payable, stop?: AbortSignal): Promise<CameIn | 'unknown' | null> {
  if (request.amount === null) return Promise.resolve(null);
  const read = reading(async () => {
    const { deposits, end } = await readDeposits({ network: request.network, contract: request.contract, firstLedger: request.fromLedger, signal: stop });
    const is = cameInFor(request, deposits);
    return end === 'all' || is.state !== 'waiting' ? is : 'unknown';
  });
  const { waitToKnowMs } = DEPOSIT_NETWORKS[request.network];
  if (waitToKnowMs === null) return read;
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([read, new Promise<'unknown'>((done) => { timer = setTimeout(() => done('unknown'), waitToKnowMs); })]).finally(() => clearTimeout(timer));
}

export interface PayQuote extends Ticket {
  request: Payable;
  asset: PaidAsset;
  amount: bigint;
  /** Veil's own fee as it is shown, or null. Only for M…. */
  veilFee: PlatformFee | null;
  /** The payments to this address that the person knows of. */
  known: string[];
}

/** Looks whether the address can take this, before the review. Asks the network. */
export function quotePay(args: { request: Payable; asset: PaidAsset; typed: string; veilFee?: PlatformFee | null }): Promise<{ ok: true; quote: PayQuote } | { ok: false; why: string }> {
  const { request, asset, typed, veilFee = null } = args;
  const no = (why: string) => ({ ok: false as const, why });
  return reading(async ({ name }) => {
    if (request.network !== name) return no('This is for the other network, so nothing can be paid here.');
    const shut = isDeposit(request) ? closed('deposits', name) : null;
    if (shut) return no(shut);
    const account = await spendingAccount();
    if (!account) return no('Open or make a wallet first.');
    const amount = parseUnits(typed);
    if (amount === null) return no('Enter an amount, with up to 7 decimals.');
    if ((await settlePayment(request.address)) === 'not-yet') return no('You sent a payment to this address a moment ago, and it is not confirmed yet. Wait until Veil knows what became of it.');
    const behind = behindAddress(request.address);
    if (!behind) return no('This address is not right. Copy the whole of it again.');
    if (isDeposit(request)) {
      const known = asDepositAsset(asset, name);
      if (!known) return no('A deposit address can be paid in XLM, USDC or EURC only.');
      const tooMuch = tooMuchAtOnce(name, known, amount);
      if (tooMuch) return no(tooMuch);
    }
    if (behind.kind === 'account') {
      const why = cannotTake(name, await accountToPay(name, behind.is), asset, amount);
      if (why) return no(why);
    } else {
      const payee = looksUpPayee(name, behind.is) ? await payeeOn(name, behind.is) : 'ready';
      if (payee !== 'ready') return no(CANNOT_PAY[payee]);
    }
    const known = depositsPaidIn(depositsPaidText()).filter((one) => one.address === request.address && one.network === name && one.is === 'landed').map(({ hash }) => hash);
    return { ok: true, quote: { network: name, account, request, asset, amount, veilFee, known } };
  });
}

/** Pays what was quoted, once, from the spending account. */
export function pay(quote: PayQuote, told: Told): Promise<Ended> {
  const { request, asset, amount, network, veilFee, known } = quote;
  return act({ network, account: quote.account }, told, async () => {
    if (isDeposit(request)) mustBeOpen('deposits', network);
    await requirePasskey();
    const key = getFeePayerKeypair();
    const onSending = () => {};
    if (behindAddress(request.address)?.kind === 'account') {
      return { hash: await paySpendingAddress({ network, address: request.address, asset, amount, key, veilFee, known, onSending }), value: undefined };
    }
    const coin = asDepositAsset(asset, network);
    if (!coin) throw new Error('A deposit address can be paid in XLM, USDC or EURC only. Nothing was paid.');
    return { hash: await payDepositAddress({ network, address: request.address, key, asset: coin, amount, known, onSending }), value: undefined };
  });
}

/** Asks what became of a payment to `address` that nobody confirmed. 'not-yet': ask again in a few seconds. */
export async function settlePayment(address: string): Promise<'went-through' | 'did-not' | 'not-yet' | 'nothing'> {
  const { name } = await ready();
  const sent = inDoubt(address, name);
  if (!sent) return 'nothing';
  const became = await whatBecame(name, sent.hash, sent.until);
  if (!became) return 'not-yet';
  settlePaid(sent.hash, became === 'went-through' ? 'landed' : 'gone');
  return became;
}
