/**
 * Send, for the screen: what there is to send and where it is, reading whom it goes
 * to, checking a payment before it is put before the person, and paying it once.
 *
 * A Veil wallet can hold the same coin in two places: the wallet's own contract
 * (C…) and the spending account (G…). One payment leaves one of them. The contract
 * pays with the passkey itself, and only for a wallet that was set up by the app.
 * An address with a number in it (M…), a memo, and an account that is not open yet
 * are paid from the spending account alone, because a payment by a contract has no
 * place for any of them.
 */
import { Asset, Contract, Horizon, Keypair, Operation, StrKey, TransactionBuilder, nativeToScVal, rpc as SorobanRpc } from '@stellar/stellar-sdk';

import { isFederatedAddress } from '../lib/address';
import { assetCodeForContractId, verifiedAsset } from '../lib/assets';
import { isWalletDeployed, sendAssetFromContract } from '../lib/contractSpend';
import { deployWalletIfNeeded, type DeployFn } from '../lib/deployWallet';
import { XLM_FOR, assertFeePayerCanCoverFee } from '../lib/feePayerCheck';
import { feeSaid } from '../lib/feeSaid';
import { lookupName } from '../lib/nameLookup';
import { buildInTime } from '../lib/networkTime';
import { countAsTold } from '../lib/notifiedMovements';
import { FIRST_SPEND_LIMITATION_MESSAGE, WRONG_PLATFORM_ERROR_MESSAGE, fetchContractOrigin, isFirstSpend, isWebOrigin, markFirstSpendCompleted } from '../lib/platformLimitation';
import { resolveRequestedAsset } from '../lib/requestedAsset';
import { buildStellarMemo, parseSep7Uri, validateMemo } from '../lib/sep7';
import { getPasskeyId, getWalletAddress } from '../lib/walletStore';
import { DEPOSIT_NETWORKS } from '../shared/lib/depositNetworks';
import { depositsPaidIn, depositsPaidText, inDoubt, rememberPaid, settlePaid, type PaidDeposit } from '../shared/lib/depositsPaid';
import { asDepositAsset, issuerOf } from '../shared/lib/depositToPay';
import { checkFee, freeForCall, inclusionFee } from '../shared/lib/fees';
import { isHorizonNotFound, loadPayingAccount } from '../shared/lib/horizonError';
import { NETWORKS } from '../shared/lib/network';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../shared/lib/passkeySigner';
import { signAndSubmitSorobanXdr } from '../shared/lib/sorobanTx';
import { cannotTake, type PaidAsset } from '../shared/lib/spendingPayment';
import { MEMO_CHECK_FAILED_MESSAGE, NEEDS_MEMO_MESSAGE, submitClassic } from '../shared/lib/submitClassic';
import { LOOK_LIMIT_MS, UnconfirmedTransactionError, withTimeLimit } from '../shared/lib/txUnconfirmed';
import { TX_VALID_SECONDS, applyTxDeadline } from '../shared/lib/txValidity';
import { balanceUnits, freeXlm, type HorizonAccount } from '../shared/lib/yield/spending';
import { formatUnits, parseUnits } from '../shared/lib/yield/units';
import { act, type Ended, type Ticket, type Told } from './act';
import { pay, quotePay, readPayable, settlePayment, toPay, type Payable, type PayQuote } from './deposits';
import { readPrices } from './home';
import { reading, ready, spendingAccount } from './read';
import { NO_ANSWER, SOMETHING_WRONG, say } from './say';
import { whatBecame, type Became } from './unconfirmed';

export { formatUnits, parseUnits };
export type { PaidAsset };

const UNIT = 10_000_000n;
export const LEAST_TO_OPEN = UNIT;
/**
 * In XLM. A payment out of an account to a contract that never held the coin asked for 0.0443
 * on Stellar's mainnet on 26 December 2026. This is that, the 0.01 Veil offers for a place in
 * a ledger, and about a third more. On testnet it was 0.0007 to 0.0163.
 */
const LEAST_CALL_ROOM = 0.075;

/** "1,250.5": every digit there is, in groups of three. */
export function figure(units: bigint): string {
  const [whole, after] = formatUnits(units).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${after ? `.${after}` : ''}`;
}
/** The same for a balance beside other words: four decimals from 1 up, cut and never rounded up. */
export const rounded = (units: bigint): string => figure(units >= UNIT ? units - (units % 1_000n) : units);

// ── What there is ────────────────────────────────────────────────────────────────

export interface Held extends PaidAsset {
  name: string;
  /** In the spending account, all of it. */
  account: bigint;
  /** What the spending account can send of it now: without what the network locks, open offers hold, and the fee. */
  spending: bigint;
  /** In the wallet's own contract. */
  wallet: bigint;
  /** What one is worth in dollars, or null without a price. */
  usd: number | null;
}

export interface SendNow extends Ticket {
  /** XLM first. */
  coins: Held[];
  /** The coins that are turned on for the spending account, by `coinKey`, also those with nothing in them. */
  lines: string[];
  /** The wallet's contract (C…), or null for a wallet that is only an account. */
  wallet: string | null;
  /** Why the app cannot move what is in the contract, or null when it can. */
  walletShut: string | null;
  /** False when the contract did not answer: what is in it is then not known. */
  walletRead: boolean;
  /** The fee for one payment, in units of XLM. */
  fee: bigint;
  /** What has to stay free in XLM while a contract is called. What is not used comes back at once. */
  callRoom: bigint;
  /** Moving something out of the wallet is its first use, which makes its contract. Also when the network did not say. */
  unmade?: boolean;
  /** The spending account is not on Stellar yet: the first payment opens it, and `LEAST_TO_OPEN` of that stays in it. */
  unopened?: boolean;
}

export const coinKey = ({ code, issuer }: PaidAsset): string => (issuer ? `${code}:${issuer}` : code);

type Line = { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string; selling_liabilities?: string };

/** Everything that can be sent, and where it is. Null when there is no wallet on this phone for this network. */
export function readSend(): Promise<SendNow | null> {
  return reading(async (network) => {
    const account = await spendingAccount();
    if (!account) return null;
    const stored = await getWalletAddress();
    const wallet = stored && StrKey.isValidContract(stored) ? stored : null;
    const found = await new Horizon.Server(network.horizonUrl).loadAccount(account).catch((error: unknown) => {
      if (isHorizonNotFound(error)) return null;
      throw error;
    });
    const fee = BigInt(inclusionFee());
    const lines = (found?.balances ?? []) as unknown as Line[];
    const free = found ? freeXlm(found as unknown as HorizonAccount) : 0n;
    const coins: Omit<Held, 'usd' | 'name' | 'wallet'>[] = [
      { code: 'XLM', issuer: null, account: balanceUnits(lines.find((one) => one.asset_type === 'native')?.balance), spending: free > fee ? free - fee : 0n },
      ...lines.flatMap((one) => {
        if (!one.asset_code || !one.asset_issuer) return [];
        const all = balanceUnits(one.balance);
        const free = all - balanceUnits(one.selling_liabilities);
        return [{ code: one.asset_code, issuer: one.asset_issuer, account: all, spending: free > 0n ? free : 0n }];
      }),
    ];
    const turnedOn = coins.slice(1).map(coinKey);
    // The contract can hold dollars that the account was never told to hold.
    const usdc = issuerOf('USDC', network.name);
    if (wallet && usdc && !coins.some(({ issuer }) => issuer === usdc)) coins.push({ code: 'USDC', issuer: usdc, account: 0n, spending: 0n });

    let walletRead = true;
    const server = new SorobanRpc.Server(network.rpcUrl);
    const inWallet = await Promise.all(
      coins.map(async ({ code, issuer }) => {
        if (!wallet) return 0n;
        try {
          const { balanceEntry } = await server.getSACBalance(wallet, issuer ? new Asset(code, issuer) : Asset.native(), network.networkPassphrase);
          return BigInt(balanceEntry?.amount ?? 0);
        } catch {
          walletRead = false;
          return null;
        }
      }),
    );
    const some = inWallet.some((units) => units);
    const origin = some ? await fetchContractOrigin(network.rpcUrl, wallet) : null;
    // Without an answer it counts as not made: what is moved too much is still there.
    const unmade = some && (await isFirstSpend(wallet).catch(() => true));
    // The same prices as on Home. A dollar of Circle's is a dollar, also when it is a test one; nothing else of the test network has a price.
    const prices = await readPrices(network.name, coins.map(({ code, issuer }) => ({ code, issuer, units: 0n })));
    const worth = (coin: PaidAsset) => prices[coinKey(coin)] ?? (network.name === 'testnet' && usdc && coin.issuer === usdc ? 1 : null);
    return {
      network: network.name,
      account,
      wallet,
      walletShut: origin && isWebOrigin(origin) ? WRONG_PLATFORM_ERROR_MESSAGE : null,
      walletRead,
      unmade,
      unopened: !found,
      fee,
      callRoom: BigInt(Math.ceil(Math.max(freeForCall(), LEAST_CALL_ROOM) * 1e7)),
      lines: turnedOn,
      coins: coins
        .map((coin, i) => ({ ...coin, name: coin.issuer ? (verifiedAsset(coin.code, coin.issuer, network.name)?.name ?? coin.code) : 'Stellar Lumens', wallet: inWallet[i] ?? 0n, usd: worth(coin) }))
        // Without those that are nowhere. What was not read is not known to be nowhere.
        .filter((coin, i) => i === 0 || coin.account > 0n || inWallet[i] !== 0n),
    };
  });
}

/** What there is of a coin, for a list of them. Null for one that only the wallet's contract may hold, when that was not read. */
export const allOf = ({ walletRead }: Pick<SendNow, 'walletRead'>, { account, wallet }: Held): string | null => (walletRead || account + wallet > 0n ? rounded(account + wallet) : null);

/** Where a payment leaves from. */
export type Source =
  | { from: 'wallet' | 'spending' }
  /** There is enough in all, in two places: this much has to come from the wallet to the spending account first. */
  | { move: bigint }
  | { most: bigint };

/** `alone`: only the spending account can pay it. */
export function sourceOf(now: Pick<SendNow, 'walletShut' | 'unmade'>, coin: Held, amount: bigint, alone: boolean): Source {
  const wallet = now.walletShut ? 0n : coin.wallet;
  if (!alone && wallet > 0n && wallet >= amount) return { from: 'wallet' };
  if (coin.spending >= amount) return { from: 'spending' };
  if (coin.spending + canCome(now, coin) >= amount) return { move: amount - coin.spending };
  return { most: mostOf(now, coin, alone) };
}

/** The XLM that is held back when the spending account pays `to` by a call, or 0n for a plain payment. */
const callRoomFor = ({ network, callRoom }: Pick<SendNow, 'network' | 'callRoom'>, to: Recipient | null): bigint =>
  to?.address.startsWith('W') ? BigInt(Math.ceil(DEPOSIT_NETWORKS[network].room * 1e7)) : to?.kind === 'contract' ? callRoom : 0n;

/** Whether `to` is the person's own wallet (C…). */
const isOwnWallet = ({ wallet }: Pick<SendNow, 'wallet'>, to: Recipient | null): boolean => !!wallet && (to?.address === wallet || to?.behind === wallet);

/**
 * What of `coin` can go to `to`. A contract is paid by a call, whose fee needs more room in the spending account.
 * And the person's own wallet is paid from there alone: from the wallet to itself nothing would move.
 */
export function heldFor(now: Pick<SendNow, 'network' | 'callRoom' | 'wallet'>, coin: Held, to: Recipient | null): Held {
  const room = coin.issuer ? 0n : callRoomFor(now, to);
  return { ...coin, spending: coin.spending > room ? coin.spending - room : 0n, wallet: isOwnWallet(now, to) ? 0n : coin.wallet };
}

/** What can be sent at once, without moving anything first. */
export const mostOf = (now: Pick<SendNow, 'walletShut'>, coin: Held, alone: boolean): bigint =>
  !alone && !now.walletShut && coin.wallet > coin.spending ? coin.wallet : coin.spending;

/** The XLM that "Max" leaves in the spending account in all, so that the next step still has its fee. */
const MAX_LEAVES = 1_000_000n;

/** What "Max" and its parts are taken from. A sum that is typed can be all of `mostOf`. */
export function offered(now: Pick<SendNow, 'network' | 'callRoom' | 'wallet' | 'walletShut' | 'fee'>, coin: Held, to: Recipient | null, alone: boolean): bigint {
  const held = heldFor(now, coin, to);
  const rest = coin.spending + now.fee - MAX_LEAVES;
  if (!coin.issuer && rest < held.spending) held.spending = rest > 0n ? rest : 0n;
  return mostOf(now, held, alone);
}

/** What a move takes of the XLM that is moved: the spending account pays for it. */
const moveTakes = (code: string, unmade?: boolean): bigint => (code === 'XLM' ? XLM_FOR.moving + (unmade ? XLM_FOR.making : 0n) : 0n);

/** How much more of `coin` the spending account can have when all of it is moved out of the wallet. */
export function canCome({ walletShut, unmade }: Pick<SendNow, 'walletShut' | 'unmade'>, coin: Held): bigint {
  const takes = moveTakes(coin.code, unmade);
  return !walletShut && canMove(coin) && coin.wallet > takes ? coin.wallet - takes : 0n;
}

/** What to move from the wallet when `missing` more is needed: XLM with what the move takes, as far as there is more. */
export function toMove({ coins: [xlm], unmade }: Pick<SendNow, 'coins' | 'unmade'>, code: string, missing: bigint): bigint {
  const all = missing + moveTakes(code, unmade);
  return code === 'XLM' && all > xlm.wallet ? xlm.wallet : all;
}

/** Moving from the wallet to the spending account knows these two (services/money.ts). */
export const canMove = (coin: PaidAsset): coin is { code: 'XLM' | 'USDC'; issuer: string | null } => coin.code === 'XLM' ? !coin.issuer : coin.code === 'USDC';

// ── To whom ──────────────────────────────────────────────────────────────────────

export interface Recipient {
  /** What is paid: G…, C…, M… or W…. */
  address: string;
  kind: 'account' | 'contract' | 'numbered';
  /** name*domain, when that was typed. */
  name: string | null;
  /** For one with a number in it: all that its link says. */
  request: Payable | null;
  /** The account or wallet that such an address pays. */
  behind: string | null;
}

/** What came with an address in a link or a code, or from the server of a name. */
export interface Asked {
  amount: string | null;
  /** Null: the request names none. */
  asset: PaidAsset | null;
  memo: Memo | null;
}
export interface Memo {
  text: string;
  /** text, id, hash or return. */
  type: string;
}

export type To = { is: 'ready'; to: Recipient; asked: Asked } | { is: 'no'; why: string } | { is: 'unfinished' };

const NOT_RIGHT = 'This address is not right. Copy the whole of it again.';
export const NO_MEMO_FOR_M = 'An address that starts with M has a number in it that says who paid, so it takes no memo.';
export const NO_MEMO_FOR_W = 'A payment to a deposit address (W…) cannot carry a memo. The address itself says who paid.';
export const NO_MEMO_FOR_C = 'A payment to a contract address (C…) cannot carry a memo.';

const nothingAsked: Asked = { amount: null, asset: null, memo: null };

/** Reads what was typed, pasted, scanned or opened: an address, a name, a pay link, a payment request. Only a name asks the network. */
export async function readTo(text: string): Promise<To> {
  const typed = text.trim();
  if (!typed) return { is: 'unfinished' };
  try {
    const payable = await readPayable(typed);
    if (payable) {
      if (!payable.ok) return { is: 'no', why: payable.why };
      const { request, behind } = payable;
      const units = toPay(request);
      return {
        is: 'ready',
        to: { address: request.address, kind: 'numbered', name: null, request, behind },
        asked: {
          amount: units === null ? null : formatUnits(units),
          asset: request.asset ? { code: request.asset, issuer: issuerOf(request.asset, request.network) } : null,
          memo: null,
        },
      };
    }
    if (/^web\+stellar:/i.test(typed)) return await readRequest(typed);
    const kind = StrKey.isValidEd25519PublicKey(typed) ? 'account' : StrKey.isValidContract(typed) ? 'contract' : null;
    const coin = kind === 'contract' ? assetCodeForContractId(typed, (await ready()).name) : null;
    if (coin) return { is: 'no', why: `This is the address of the coin ${coin} itself, not of a wallet. What is sent there is lost.` };
    if (kind) return { is: 'ready', to: { address: typed, kind, name: null, request: null, behind: null }, asked: nothingAsked };
    if (isFederatedAddress(typed)) {
      const found = await lookupName(typed);
      if (found.status === 'not-found') return { is: 'no', why: `No wallet is registered for ${typed}.` };
      if (found.status !== 'resolved') return { is: 'no', why: `Could not look up ${typed} just now. The name server did not answer.` };
      const behind = await readTo(found.accountId);
      if (behind.is !== 'ready') return { is: 'no', why: `${typed} does not point to an address that can be paid.` };
      const memo = found.memo ? { ...found.memo, type: typeOf(found.memo.type) } : null;
      if (memoTrouble(memo, behind.to)) return { is: 'no', why: `${typed} asks for a memo that Veil cannot send with a payment. Ask for another address.` };
      return { ...behind, to: { ...behind.to, name: typed }, asked: { ...behind.asked, memo } };
    }
  } catch (error) {
    return { is: 'no', why: say(error) };
  }
  if (typed.startsWith('S') && StrKey.isValidEd25519SecretSeed(typed)) return { is: 'no', why: 'This is a secret key, not an address. Never give it to anybody.' };
  return typed.length >= 56 || /\s/.test(typed) ? { is: 'no', why: NOT_RIGHT } : { is: 'unfinished' };
}

const ON = { mainnet: 'mainnet', testnet: 'the test network' };

/** Why a request for the network with this passphrase, or of this name, cannot be paid on `network`, or null when it is for this one. The website says it in the same words. */
function meantFor(named: string, { name, networkPassphrase }: { name: 'mainnet' | 'testnet'; networkPassphrase: string }): string | null {
  const said = named.trim();
  if (said === networkPassphrase) return null;
  const word = said.toLowerCase();
  if ((word === 'public' ? 'mainnet' : word) === name) return null;
  const other = name === 'mainnet' ? 'testnet' : 'mainnet';
  const meant = said === NETWORKS[other].networkPassphrase || word === other || (word === 'public' && other === 'mainnet') ? ON[other] : 'another network';
  return `This request is for ${meant}, and your wallet is on ${ON[name]} now.`;
}

/** The same for the network that the wallet is on now. */
export const forOtherNetwork = async (named: string): Promise<string | null> => meantFor(named, await ready());

/** A payment request of SEP-7: web+stellar:pay?destination=…. All of it is taken, or none. */
async function readRequest(uri: string): Promise<To> {
  const said = parseSep7Uri(uri);
  if (!said?.destination) return { is: 'no', why: 'This code is not a payment request that Veil can read.' };
  const named = /[?&]network_passphrase=([^&]*)/.exec(uri)?.[1];
  const elsewhere = named ? await forOtherNetwork(decodeURIComponent(named.replace(/\+/g, ' '))) : null;
  if (elsewhere) return { is: 'no', why: elsewhere };
  const read = await readTo(said.destination);
  if (read.is !== 'ready') return read.is === 'no' ? read : { is: 'no', why: NOT_RIGHT };
  return withAsked(read, { amount: said.amount, code: said.assetCode, issuer: said.assetIssuer, memo: said.memo, memoType: said.memoType });
}

/** `to` with what a link says beside it, or why the whole of it is refused. An asset is known by its code and its issuer, never by its code alone. */
export async function withAsked(read: Extract<To, { is: 'ready' }>, said: { amount?: string; code?: string; issuer?: string; memo?: string; memoType?: string }): Promise<To> {
  const { name } = await ready();
  const amount = said.amount?.trim() || null;
  if (amount !== null && parseUnits(amount) === null) return { is: 'no', why: 'The amount in this request is not right. Ask for it again.' };
  let asset: PaidAsset | null = null;
  if (said.code || said.issuer) {
    const known = resolveRequestedAsset(said.code, said.issuer, name);
    if (!known.ok) return { is: 'no', why: `Payment request refused. ${known.reason}` };
    asset = known.asset ?? { code: 'XLM', issuer: null };
  }
  const memo = said.memo?.trim() ? { text: said.memo.trim(), type: typeOf(said.memoType) } : null;
  if (memo) {
    const no = memoTrouble(memo, read.to);
    if (no) return { is: 'no', why: no };
  }
  return { ...read, asked: { amount: amount ?? read.asked.amount, asset: asset ?? read.asked.asset, memo: memo ?? read.asked.memo } };
}

const typeOf = (type: string | undefined) => (type?.trim().toLowerCase().replace(/^memo_/, '') || 'text');

/** Why a payment to `to` cannot carry `memo`, or null when it can. */
export function memoTrouble(memo: Memo | null, to: Recipient | null): string | null {
  if (!memo?.text.trim()) return null;
  if (to?.kind === 'numbered') return `${to.address.startsWith('W') ? NO_MEMO_FOR_W : NO_MEMO_FOR_M} If you were told to use this memo, ask for the address again.`;
  if (to?.kind === 'contract') return NO_MEMO_FOR_C;
  return validateMemo(memo.text, memo.type);
}

// ── The check ────────────────────────────────────────────────────────────────────

export interface SendQuote extends Ticket {
  to: Recipient;
  asset: PaidAsset;
  amount: bigint;
  memo: Memo | null;
  from: 'wallet' | 'spending';
  /** The network's fee, as it is said. */
  fee: string;
  /** What stays of this coin, in both places. */
  keeps: bigint;
  /** This payment opens the account it goes to. */
  opens: boolean;
  /** Something to know before it is signed, or null. */
  note: string | null;
  /** For an address with a number in it. */
  numbered: PayQuote | null;
  wallet: string | null;
  /** Whether a passkey is asked for. A test wallet can have none, and is signed for by its key alone. */
  passkey: boolean;
}

export type Quoted = { ok: true; quote: SendQuote } | { ok: false; why: string; /** This much of the coin has to be moved from the wallet first. */ move?: bigint; /** It cannot be paid without a memo. */ memo?: true };

const together = (...notes: (string | null)[]): string | null => notes.filter(Boolean).join(' ') || null;

/** The newest payment from this phone to `address`, when it went through in the last 15 minutes. What is written down of one is its last moment, not when it was sent. */
const paidJustNow = (address: string, network: SendNow['network']): PaidDeposit | undefined =>
  depositsPaidIn(depositsPaidText()).find((one) => one.address === address && one.network === network && one.is === 'landed' && one.until - TX_VALID_SECONDS > Date.now() / 1000 - 15 * 60);

/** The XLM that has to be free for a payment out of the wallet, which its first one makes. Without an answer whether it is that one, what any payment needs: at the press it is looked for again. */
function xlmOutOfWallet(first: boolean | null, toContract: boolean): bigint {
  const steps = (first ? XLM_FOR.making : 0n) + (toContract ? XLM_FOR.movingToContract : XLM_FOR.moving);
  const onTestnet = BigInt(Math.ceil(freeForCall() * 1e7));
  return steps > onTestnet ? steps : onTestnet;
}

/** Looks whether it can be paid, before the person is asked. Asks the network about the address. */
export function quoteSend({ now, coin, typed, to, memo }: { now: SendNow; coin: Held; typed: string; to: Recipient; memo: Memo | null }): Promise<Quoted> {
  const no = (why: string, more: { move?: bigint; memo?: true } = {}): Quoted => ({ ok: false, why, ...more });
  return reading(async (network): Promise<Quoted> => {
    if (network.name !== now.network) return no('The app is on another network than this was for. Go back and look at it again.');
    const amount = parseUnits(typed);
    if (amount === null) return no('Write the amount in numbers, like 12.5, with at most 7 decimals.');
    const wrong = memoTrouble(memo, to);
    if (wrong) return no(wrong);
    const asset = { code: coin.code, issuer: coin.issuer };
    // One that nobody confirmed may be settled by now, also when the app was closed since.
    const before = inDoubt(to.address, network.name);
    const became = before ? await settlePayment(to.address) : 'nothing';
    if (became === 'not-yet') return no('You sent a payment to this address a moment ago, and it is not confirmed yet. Wait until Veil knows what became of it.');

    let opens = false;
    if (to.kind === 'account' && to.address !== now.account) {
      const server = new Horizon.Server(network.horizonUrl);
      const there = await withTimeLimit(server.loadAccount(to.address), LOOK_LIMIT_MS).catch((error: unknown) => (isHorizonNotFound(error) ? ('missing' as const) : null));
      // Whether it needs a memo is not known then.
      if (!there) return no(MEMO_CHECK_FAILED_MESSAGE);
      if (there === 'missing') {
        if (asset.issuer) return no('This account is not on Stellar yet, so it has to receive XLM first before it can hold anything else.');
        if (amount < LEAST_TO_OPEN) return no('This account is not on Stellar yet. The first payment to it opens it, and has to be at least 1 XLM.');
        opens = true;
      } else {
        const why = cannotTake(network.name, { is: 'there', account: to.address, balances: there.balances }, asset, amount);
        if (why) return no(why.replace('The account behind this address', 'This account'));
        const wants = (there as unknown as { data_attr?: Record<string, string> }).data_attr?.['config.memo_required'];
        if (wants === 'MQ==' && !memo?.text.trim()) return no(NEEDS_MEMO_MESSAGE.replace(' Add it, then try again.', ' Whoever gave you the address has given you one too.'), { memo: true });
      }
    }

    const alone = to.kind === 'numbered' || !!memo?.text.trim() || opens;
    const source = sourceOf(now, heldFor(now, coin, to), amount, alone);
    if ('move' in source) return no(`${rounded(source.move)} ${coin.code} of this is still in your wallet. Move it first, then send.`, { move: source.move });
    if ('most' in source) return no('That is more than you can send.');
    // The spending account pays every fee, also when the money itself comes from the contract.
    const toContract = to.kind === 'contract';
    const first = source.from === 'wallet' ? await isFirstSpend(now.wallet).catch(() => null) : false;
    if (source.from === 'wallet' || coin.issuer) {
      const needs = source.from === 'wallet' ? xlmOutOfWallet(first, toContract) : callRoomFor(now, to) || now.fee;
      const short = await assertFeePayerCanCoverFee(now.account, needs).then(() => null, (error: Error) => error.message);
      if (short) return no(short);
    }

    const all = coin.account + coin.wallet;
    const own = isOwnWallet(now, to);
    const mine = own || to.address === now.account || to.behind === now.account;
    // Said and not refused, because a new wallet is not there before its first use either.
    const nobody = toContract && !mine && (await withTimeLimit(isWalletDeployed(to.address), LOOK_LIMIT_MS).catch(() => null)) === false;
    const last = before && became === 'went-through' ? before : mine ? undefined : paidJustNow(to.address, network.name);
    const earlier = last ? `Your payment of ${figure(last.amount)} ${last.asset} to this address a moment ago went through. This is another one.` : null;
    const about = own ? 'This is your own wallet. The money moves there from your spending account, and only the network fee is spent.'
      : mine ? 'This address is your own. The money goes out and comes straight back, so only the network fee is spent.'
      : opens ? 'This account is not on Stellar yet. Your payment opens it.'
      : nobody ? `Nobody has set up a wallet at this address on Stellar yet. If it was made for ${network.name === 'mainnet' ? 'test' : 'real'} money, what you send is lost. Ask whoever gave it to you first.`
      : null;
    const links = first ? 'This first payment links your wallet to this app for good. The website can then no longer move what is in the wallet.' : first === null ? FIRST_SPEND_LIMITATION_MESSAGE : null;
    const quote: SendQuote = {
      network: network.name,
      account: now.account,
      wallet: now.wallet,
      to,
      asset,
      amount,
      memo: memo?.text.trim() ? { ...memo, text: memo.text.trim() } : null,
      from: source.from,
      fee: to.address.startsWith('W') ? DEPOSIT_NETWORKS[network.name].feeSaid : source.from === 'wallet' || toContract ? feeSaid({ first, toContract }) : `At most ${formatUnits(now.fee)} XLM`,
      keeps: all - (mine ? 0n : amount),
      opens,
      note: together(earlier, about, links),
      numbered: null,
      // When it cannot be read, the button promises the question rather than none.
      passkey: (await getPasskeyId().catch(() => 'unread')) !== null,
    };
    if (to.kind === 'numbered') {
      const numbered = await quotePay({ request: to.request!, asset, typed });
      if (!numbered.ok) return no(numbered.why);
      return { ok: true, quote: { ...quote, numbered: numbered.quote } };
    }
    return { ok: true, quote };
  });
}

// ── The payment ──────────────────────────────────────────────────────────────────

/** Pays what was checked, once. */
export function send(quote: SendQuote, deploy: DeployFn, told: Told): Promise<Ended> {
  if (quote.numbered) return pay(quote.numbered, told);
  const ticket = { network: quote.network, account: quote.account };
  return act(ticket, told, async () => ({ hash: quote.from === 'wallet' ? await fromWallet(quote, deploy, told) : await fromSpending(quote), value: undefined }));
}

const assetOf = ({ code, issuer }: PaidAsset): Asset => (issuer ? new Asset(code, issuer) : Asset.native());

/** Keeps the payment on this phone until it is known what became of it, so that it is not made twice. */
function keeping({ network, wallet, to, asset, amount }: SendQuote) {
  let sent: string | null = null;
  return {
    sending(hash: string, until: number | null) {
      rememberPaid({ network, address: to.address, asset: asset.code, amount, hash, until: until ?? Math.floor(Date.now() / 1000) + TX_VALID_SECONDS });
      // Money that comes to one's own wallet from one's own account: nobody paid it.
      if (isOwnWallet({ wallet }, to)) void countAsTold(hash);
      sent = hash;
    },
    landed: (hash: string) => settlePaid(hash, 'landed'),
    failed(error: unknown) {
      if (sent && !(error instanceof UnconfirmedTransactionError)) settlePaid(sent, 'gone');
    },
    hash: () => sent,
  };
}

async function fromSpending(quote: SendQuote): Promise<string> {
  const { to, asset, amount, memo, opens } = quote;
  await requirePasskey();
  const key: Keypair = getFeePayerKeypair();
  const network = await ready();
  const keep = keeping(quote);
  try {
    let hash: string;
    if (to.kind === 'account') {
      const server = new Horizon.Server(network.horizonUrl);
      const payer = await loadPayingAccount(() => server.loadAccount(key.publicKey()));
      const builder = new TransactionBuilder(payer, { fee: inclusionFee(), networkPassphrase: network.networkPassphrase }).addOperation(
        opens
          ? Operation.createAccount({ destination: to.address, startingBalance: formatUnits(amount) })
          : Operation.payment({ destination: to.address, asset: assetOf(asset), amount: formatUnits(amount) }),
      );
      const written = memo ? buildStellarMemo(memo.text, memo.type) : null;
      if (written) builder.addMemo(written);
      await applyTxDeadline(builder, server);
      const tx = builder.build();
      tx.sign(key);
      hash = await submitClassic(server, tx, (its) => keep.sending(its, Number(tx.timeBounds!.maxTime)));
    } else {
      const rpc = new SorobanRpc.Server(network.rpcUrl);
      const payer = await loadPayingAccount(() => rpc.getAccount(key.publicKey()));
      const builder = new TransactionBuilder(payer, { fee: inclusionFee(), networkPassphrase: network.networkPassphrase }).addOperation(
          new Contract(assetOf(asset).contractId(network.networkPassphrase)).call(
            'transfer',
            nativeToScVal(key.publicKey(), { type: 'address' }),
            nativeToScVal(to.address, { type: 'address' }),
            nativeToScVal(amount, { type: 'i128' }),
          ),
        );
      const tx = await buildInTime(builder, new Horizon.Server(network.horizonUrl));
      hash = await signAndSubmitSorobanXdr({
        xdr: tx.toXDR(),
        signerSecret: key.secret(),
        rpcUrl: network.rpcUrl,
        networkPassphrase: network.networkPassphrase,
        check: (its) => checkFee(its.fee, network.networkPassphrase),
        onSending: (it) => keep.sending(it.hash, it.validUntil),
      });
    }
    keep.landed(hash);
    return hash;
  } catch (error) {
    keep.failed(error);
    throw error;
  }
}

/** Out of the wallet's own contract: the passkey signs for the wallet itself, and the spending account pays the fee. */
async function fromWallet(quote: SendQuote, deploy: DeployFn, told: Told): Promise<string> {
  const { wallet, to, asset, amount } = quote;
  if (!wallet) throw new Error('All of this wallet’s money is in its spending account.');
  const keep = keeping(quote);
  told({ is: 'passkey' });
  let until: number | null = null;
  try {
    await deployWalletIfNeeded(deploy, wallet, to.kind === 'contract' ? XLM_FOR.movingToContract : XLM_FOR.moving);
    const hash = await sendAssetFromContract(wallet, to.address, formatUnits(amount), asset.issuer ? { code: asset.code, issuer: asset.issuer } : undefined, (sent) => {
      until = sent.until;
      keep.sending(sent.hash, sent.until);
      told({ is: 'sending' });
    });
    keep.landed(hash);
    void markFirstSpendCompleted(wallet);
    return hash;
  } catch (error) {
    const hash = keep.hash();
    // Once it is out, only an answer of the network's own is a no.
    const lost = [NO_ANSWER, SOMETHING_WRONG].includes(say(error)) || /timed out/i.test(error instanceof Error ? error.message : '');
    if (hash && lost) throw new UnconfirmedTransactionError('', hash, until);
    keep.failed(error);
    throw error;
  }
}

/** What became of a payment that nobody confirmed. Null while that cannot be said: ask again in a few seconds. */
export async function settleSend(quote: Pick<SendQuote, 'network'>, hash: string, until: number | null): Promise<Became | null> {
  const became = await whatBecame(quote.network, hash, until ?? Math.floor(Date.now() / 1000) + TX_VALID_SECONDS);
  if (became) settlePaid(hash, became === 'went-through' ? 'landed' : 'gone');
  return became;
}

/** Whether a deposit address is paid in `asset` at all. */
export const takesDeposits = (asset: PaidAsset): boolean => asDepositAsset(asset) !== null;
