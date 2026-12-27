/**
 * Money links, for the one who sends: making one, the ones that were made, showing a
 * link again and taking the money back. A link is an account of its own (docs/MONEY_LINKS.md).
 *
 * Its key is made from the spending key and is kept nowhere. This phone keeps a list
 * without any key: what was put in, the note, and what became of it. The links that are
 * still open are read from the ledger, so they are there on another phone too.
 */
import { Asset, Operation, StrKey, TransactionBuilder, Account, type Transaction } from '@stellar/stellar-sdk';

import { FeePayerShort, inXlm } from '../lib/feePayerCheck';
import { HIGHEST_BID, LEAST_IN_LINK, MOST_IN_LINK, MOST_NOTE, OLD_LINK_START, keptFor, keyInLink, nextSequence, noteProblem, startOf, stepsToMake } from '../lib/moneyLinkRules';
import { countAsTold } from '../lib/notifiedMovements';
import { linkCode, linkKey } from '../lib/signer';
import { SecureKey, deleteSecureItem, readSecureItem } from '../lib/storage';
import { amountUnits, contentOf, linkKey as linkKeyOf, linkUrl, makeTx, sequenceOf, signLink, takeTx, type LinkAccount } from '../shared/lib/moneyLink';
import { localStorage } from '../shared/lib/onPhone';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../shared/lib/passkeySigner';
import { UnconfirmedTransactionError } from '../shared/lib/txUnconfirmed';
import { freeXlm, type HorizonAccount } from '../shared/lib/yield/spending';
import { formatUnits } from '../shared/lib/yield/units';
import { act, type Ended, type Ticket, type Told } from './act';
import { accountNow, askList, baseReserve, bidOn, knownCoin, passphraseOf, sendLink, usdcOn, whoHasIt } from './linkLedger';
import { readingAndKeeping, spendingAccount, type VeilNetworkName } from './read';
import { whatBecame } from './unconfirmed';

export { MOST_NOTE, noteProblem };

export type LinkCoin = 'XLM' | 'USDC';
/** What goes into a link. */
export interface LinkOrder extends Ticket {
  coin: LinkCoin;
  amount: bigint;
  note: string;
  /** For somebody who may have no wallet yet: then the XLM that opens an account goes with it. */
  forNew: boolean;
}

// ── What it takes ────────────────────────────────────────────────────────────────

const RESERVE = 5_000_000n;
export interface LinkCost {
  /** Goes with the money, and whoever takes the link keeps it. */
  start: bigint;
  /** Kept while the link waits, and comes back to the sender's account. */
  kept: bigint;
  /** The network fee, at most. */
  fee: bigint;
}
export function costOf(coin: LinkCoin, forNew: boolean, network: VeilNetworkName, base = RESERVE): LinkCost {
  const native = coin === 'XLM';
  return { start: startOf(native, forNew), kept: keptFor(native, forNew, base), fee: BigInt(bidOn(network)) * BigInt(stepsToMake(native, forNew)) };
}
const besides = ({ start, kept, fee }: LinkCost) => start + kept + fee;
const grouped = (units: bigint) => formatUnits(units).replace(/^\d+/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ','));

/** Why `amount` cannot go into a link, short enough for a button, or null. `free`: what the spending account can spend of XLM. */
export function linkProblem({ coin, amount, forNew, free, network }: { coin: LinkCoin; amount: bigint; forNew: boolean; free: bigint; network: VeilNetworkName }): string | null {
  if (amount < LEAST_IN_LINK[coin]) return `At least ${grouped(LEAST_IN_LINK[coin])} ${coin}`;
  if (amount > MOST_IN_LINK[coin]) return `At most ${grouped(MOST_IN_LINK[coin])} ${coin}`;
  const needs = besides(costOf(coin, forNew, network));
  if (coin === 'USDC') return free < needs ? `It needs ${grouped(needs)} XLM too` : null;
  return free < amount + needs ? `It needs ${grouped(needs)} XLM more` : null;
}
/** The most of `coin` that a link can hold, of what there is. */
export function mostInLink(coin: LinkCoin, has: bigint, forNew: boolean, network: VeilNetworkName): bigint {
  const left = coin === 'XLM' ? has - besides(costOf(coin, forNew, network)) : has;
  return left < 0n ? 0n : left;
}

// ── This phone's list ────────────────────────────────────────────────────────────

/** `sent`: not confirmed yet. `going-back`: taking it back was sent. */
export type LinkState = 'sent' | 'did-not' | 'open' | 'going-back' | 'back' | 'taken';

/** One link, without its key. Amounts are in units, as text. */
interface Kept {
  number: string;
  address: string;
  coin: LinkCoin;
  amount: string;
  /** XLM beside the money. */
  start: string;
  note: string;
  /** When it was made, in Unix milliseconds. */
  at: number;
  is: LinkState;
  hash: string;
  until: number;
  /** Taking it back was sent, and could go through until then. */
  back?: { hash: string; until: number };
}

const keyOf = (network: VeilNetworkName, account: string) => `veil_money_links:${network}:${account}`;
const takenKey = (network: VeilNetworkName, account: string) => `veil_money_links_taken:${network}:${account}`;
const KEEP_MOST = 100;

function keptLinks(network: VeilNetworkName, account: string): Kept[] {
  try {
    const all = JSON.parse(localStorage.getItem(keyOf(network, account)) ?? '[]') as Kept[];
    return Array.isArray(all) ? all.filter((one) => typeof one?.address === 'string' && typeof one.amount === 'string' && typeof one.number === 'string') : [];
  } catch {
    return [];
  }
}
/** Throws when the phone does not keep it. */
function keep(network: VeilNetworkName, account: string, link: Kept): void {
  const others = keptLinks(network, account).filter(({ address }) => address !== link.address);
  localStorage.setItem(keyOf(network, account), JSON.stringify([link, ...others].sort((a, b) => b.at - a.at).slice(0, KEEP_MOST)));
}
function change(network: VeilNetworkName, account: string, address: string, to: Partial<Kept>): void {
  const link = keptLinks(network, account).find((one) => one.address === address);
  try {
    if (link) keep(network, account, { ...link, ...to });
  } catch {
    // The list only says what the ledger knows better.
  }
}

/** The accounts of the links this phone made and took, for the words of Activity. */
export function knownLinks(network: VeilNetworkName, account: string | null): { made: ReadonlySet<string>; taken: ReadonlySet<string> } {
  if (!account) return { made: new Set(), taken: new Set() };
  let taken: unknown = [];
  try {
    taken = JSON.parse(localStorage.getItem(takenKey(network, account)) ?? '[]');
  } catch {
    // Then its rows say who paid, and not what with.
  }
  return { made: new Set(keptLinks(network, account).map(({ address }) => address)), taken: new Set(Array.isArray(taken) ? (taken as string[]) : []) };
}
export function rememberTaken(network: VeilNetworkName, account: string, link: string): void {
  try {
    const { taken } = knownLinks(network, account);
    localStorage.setItem(takenKey(network, account), JSON.stringify([link, ...[...taken].filter((one) => one !== link)].slice(0, KEEP_MOST)));
  } catch {
    // Only a name is lost.
  }
}

// ── Making one ───────────────────────────────────────────────────────────────────

export interface MadeLink {
  network: VeilNetworkName;
  /** The whole link, with its code. It is never written down. */
  url: string;
  /** What the link says to whoever opens it, or ''. */
  note: string;
  address: string;
  coin: LinkCoin;
  amount: bigint;
}

export const ONE_WAITING = 'A link you made a moment ago is not confirmed yet, so no other was made. Wait until Veil knows what became of it.';
const assetOf = (coin: LinkCoin, network: VeilNetworkName) => (coin === 'XLM' ? Asset.native() : new Asset('USDC', usdcOn(network)));

/** What became of one that was sent and not confirmed. The state it has from now on. */
async function settled(network: VeilNetworkName, account: string, link: Kept): Promise<LinkState> {
  if (link.is !== 'sent') return link.is;
  const became = await whatBecame(network, link.hash, link.until);
  if (!became) return 'sent';
  const is = became === 'did-not' ? 'did-not' : 'open';
  change(network, account, link.address, { is });
  return is;
}

export function makeLink(order: LinkOrder, told: Told<MadeLink>): Promise<Ended<MadeLink>> {
  const { network, account, coin, amount, forNew } = order;
  return act({ network, account }, told, async () => {
    const wrong = noteProblem(order.note);
    if (wrong) throw new Error(wrong);
    for (const link of keptLinks(network, account)) if ((await settled(network, account, link)) === 'sent') throw new Error(ONE_WAITING);
    const [mine, base] = await Promise.all([accountNow(network, account), baseReserve(network)]);
    if (!mine) throw new Error('Your spending account is not open yet. Put some XLM into it first.');
    const problem = linkProblem({ coin, amount, forNew, network, free: freeXlm(mine as unknown as HorizonAccount) });
    if (problem) throw new Error(`${problem}. Nothing was sent.`);
    const cost = costOf(coin, forNew, network, base);
    if (freeXlm(mine as unknown as HorizonAccount) < besides(cost) + (coin === 'XLM' ? amount : 0n)) throw new Error('There is too little XLM for this link. Nothing was sent.');
    await requirePasskey();
    // Read once more: the number of this transaction is what the link's key is made from.
    const now = await accountNow(network, account);
    if (!now) throw new Error('Stellar did not answer just now. Nothing was sent. Try again in a moment.');
    const spending = getFeePayerKeypair();
    const note = order.note.trim();
    const make = (fee: string, until: number) => makeTx({ account: now, spending, network, passphrase: passphraseOf(network), asset: assetOf(coin, network), amount, forNew, fee, until });
    // The number is the same whatever the fee, and so are the code and the address.
    const { code, link } = make(bidOn(network), 0);
    const address = link.publicKey();
    try {
      // With real money it costs no more than the screen said. Test money has no price.
      const hash = await sendLink(network, (fee, until) => make(fee, until).tx, (tx, until) =>
        keep(network, account, { number: nextSequence(now.sequence), address, coin, amount: String(amount), start: String(cost.start), note, at: Date.now(), is: 'sent', hash: tx.hash().toString('hex'), until }), network === 'mainnet' ? Number(bidOn(network)) : HIGHEST_BID);
      change(network, account, address, { is: 'open' });
      return { hash, value: { network, url: linkUrl(code, network, note), note, address, coin, amount } };
    } catch (error) {
      if (!(error instanceof UnconfirmedTransactionError)) change(network, account, address, { is: 'did-not' });
      throw error;
    }
  });
}

// ── The ones that were made ──────────────────────────────────────────────────────

export interface LinkRow {
  address: string;
  /** The number its key is made from. */
  number: string;
  coin: LinkCoin;
  amount: bigint;
  /** XLM beside the money. */
  start: bigint;
  /** Null when only the ledger knows of it. */
  note: string | null;
  at: number | null;
  is: LinkState;
}
/** An older link (docs/MONEY_LINKS.md): money that waits for the link's key, or for its sender once its time is over. */
export interface OldLinkRow {
  id: string;
  coin: LinkCoin;
  amount: bigint;
  /** Whose key is in the link. */
  claimant: string;
  /** From when the sender can take it back, in Unix seconds. */
  until: number;
  /** `waiting`: somebody with a wallet can take it. `ready`: anybody can. `over`: it can come back. */
  is: 'waiting' | 'ready' | 'over';
  /** XLM that was put in to get it ready. It is on the account of the link's key, so only the link itself moves it. */
  xlm: bigint;
  /** The link itself waits on this phone, because it was never shared. */
  unshared: boolean;
}
export interface LinksNow extends Ticket {
  links: LinkRow[];
  old: OldLinkRow[];
}

/** The links of `account` that are open. Any account that names it as a signer is looked at, and only one whose key this wallet makes is a link. */
async function openLinks(network: VeilNetworkName, account: string): Promise<{ number: string; record: LinkAccount }[]> {
  const found: { number: string; record: LinkAccount }[] = [];
  let from = '';
  for (;;) {
    const page = await askList<LinkAccount & { paging_token?: string }>(network, `/accounts?signer=${account}&limit=200${from && `&cursor=${from}`}`);
    for (const record of page) {
      const number = record.account_id === account ? null : sequenceOf(record.home_domain);
      if (number && (await linkKey(network, number))?.publicKey() === record.account_id) found.push({ number, record });
    }
    from = page[page.length - 1]?.paging_token ?? '';
    if (page.length < 200 || !from) return found;
  }
}

type Predicate = { unconditional?: boolean; abs_before_epoch?: string; abs_before?: string; not?: Predicate; and?: Predicate[]; or?: Predicate[] };
const momentIn = (predicate: Predicate | undefined): number | null => {
  if (!predicate) return null;
  if (predicate.abs_before_epoch) return Number(predicate.abs_before_epoch);
  if (predicate.abs_before) return Math.floor(Date.parse(predicate.abs_before) / 1000);
  for (const one of [predicate.not, ...(predicate.and ?? []), ...(predicate.or ?? [])]) {
    const at = momentIn(one);
    if (at) return at;
  }
  return null;
};
export interface OldRecord {
  id: string;
  asset: string;
  amount: string;
  claimants: { destination: string; predicate?: Predicate }[];
}
const assetIn = (text: string): Asset => (text === 'native' ? Asset.native() : new Asset(...(text.split(':') as [string, string])));
/** What an older link holds, for whom, and until when. Null for a balance that is not one. `keyUntil`: how long the link's key can claim it, or null for ever. */
export function oldLinkIn(record: OldRecord, sender?: string): { asset: Asset; amount: bigint; claimant: string; sender: string; until: number; keyUntil: number | null } | null {
  if (record.claimants?.length !== 2) return null;
  const back = record.claimants.find(({ destination, predicate }) => !!predicate?.not && (!sender || destination === sender));
  const other = record.claimants.find((one) => one !== back);
  const until = momentIn(back?.predicate);
  if (!back || !other || !until || other.predicate?.not || !StrKey.isValidEd25519PublicKey(other.destination)) return null;
  return { asset: assetIn(record.asset), amount: amountUnits(record.amount), claimant: other.destination, sender: back.destination, until, keyUntil: momentIn(other.predicate) };
}

const unsharedKey = (network: VeilNetworkName) => `${SecureKey.sentLink}${network === 'mainnet' ? '_mainnet' : ''}`;
/** A link of the older kind that this phone made and never shared: its key is in the secure store. */
async function unsharedLink(network: VeilNetworkName): Promise<{ id: string; url: string } | null> {
  try {
    const { made } = JSON.parse((await readSecureItem(unsharedKey(network))) ?? 'null') as { made: { balanceId: string; claimUrl: string } };
    return { id: made.balanceId, url: made.claimUrl };
  } catch {
    return null;
  }
}
/** The same link as taking one needs it, with its key. In memory only. */
export async function unsharedRef(network: VeilNetworkName, id: string): Promise<{ network: VeilNetworkName; secret: string; balanceId: string } | null> {
  const link = await unsharedLink(network);
  const secret = link?.id === id ? secretIn(link.url) : null;
  return secret ? { network, secret, balanceId: id } : null;
}
const secretIn = (url: string): string | null => /[#&]s=(S[A-Z2-7]{55})(?:&|$)/.exec(url)?.[1] ?? null;
/** The key of a link whose money is gone is thrown away, unless XLM is still on its account: nothing else moves that. */
async function forgetUnshared(network: VeilNetworkName, url: string): Promise<void> {
  const key = keyInLink(secretIn(url));
  if (!key || !(await accountNow(network, key.publicKey()))) await deleteSecureItem(unsharedKey(network));
}

async function oldLinks(network: VeilNetworkName, account: string): Promise<OldLinkRow[]> {
  const [all, unshared] = await Promise.all([askList<OldRecord>(network, `/claimable_balances?sponsor=${account}&limit=200`), unsharedLink(network)]);
  const rows = await Promise.all(all.map(async (record): Promise<OldLinkRow | null> => {
    const link = oldLinkIn(record, account);
    if (!link || !knownCoin(link.asset, network)) return null;
    const over = Date.now() / 1000 >= link.until;
    const open = await accountNow(network, link.claimant);
    return { id: record.id, coin: link.asset.isNative() ? 'XLM' : 'USDC', amount: link.amount, claimant: link.claimant, until: link.until, is: over ? 'over' : open ? 'ready' : 'waiting', xlm: open ? contentOf(open).xlm : 0n, unshared: unshared?.id === record.id };
  }));
  if (unshared && !all.some(({ id }) => id === unshared.id)) void forgetUnshared(network, unshared.url).catch(() => undefined);
  return rows.filter((row) => row !== null);
}

/** Whether money waits in a link that only `account` can take back. */
export async function linksWait(network: VeilNetworkName, account: string): Promise<boolean> {
  const [open, old] = await Promise.all([openLinks(network, account), askList<OldRecord>(network, `/claimable_balances?sponsor=${account}&limit=200`)]);
  return open.length > 0 || old.some((record) => oldLinkIn(record, account) !== null);
}

/** Every link of this wallet: the open ones from the ledger, the others from this phone's list. Null without a wallet. */
export function readLinks(): Promise<LinksNow | null> {
  return readingAndKeeping(async ({ name: network }) => {
    const account = await spendingAccount();
    if (!account) return null;
    const [open, old] = await Promise.all([openLinks(network, account), oldLinks(network, account)]);
    const kept = keptLinks(network, account);
    const now = Date.now() / 1000;
    const links: LinkRow[] = [];
    for (const { number, record } of open) {
      const mine = kept.find(({ address }) => address === record.account_id);
      const inIt = contentOf(record);
      if (inIt.coins > 1 || (inIt.coin && !knownCoin(inIt.coin.asset, network))) continue;
      const native = !inIt.coin;
      // Without this phone's note, all the XLM of a link of XLM is its money.
      const start = mine ? BigInt(mine.start) : native ? 0n : inIt.xlm;
      const is = mine?.back && now < mine.back.until ? 'going-back' : 'open';
      if (mine && mine.is !== is) change(network, account, record.account_id, { is });
      links.push({ address: record.account_id, number, coin: native ? 'XLM' : 'USDC', amount: native ? inIt.xlm - start : inIt.coin!.amount, start, note: mine?.note ?? null, at: mine?.at ?? null, is });
    }
    for (const mine of kept) {
      if (links.some(({ address }) => address === mine.address)) continue;
      let is = await settled(network, account, mine);
      if (is === 'open' || is === 'going-back') {
        const gone = await whoHasIt(network, mine.address, null);
        if (gone.is !== 'nothing') {
          is = gone.is === 'taken-back' ? 'back' : 'taken';
          change(network, account, mine.address, { is });
        }
      }
      links.push({ address: mine.address, number: mine.number, coin: mine.coin, amount: BigInt(mine.amount), start: BigInt(mine.start), note: mine.note, at: mine.at, is });
    }
    return { network, account, links: links.sort((a, b) => (b.at ?? Infinity) - (a.at ?? Infinity) || 0), old };
  });
}

/** The link once more, made again from the spending key. */
export function showLink(ticket: Ticket, row: Pick<LinkRow, 'number' | 'address' | 'note' | 'coin' | 'amount'>, told: Told<MadeLink>): Promise<Ended<MadeLink>> {
  const { network } = ticket;
  return act({ network, account: ticket.account }, told, async () => {
    await requirePasskey();
    const [key, code] = await Promise.all([linkKey(network, row.number), linkCode(network, row.number)]);
    if (!code || key?.publicKey() !== row.address) throw new Error('This wallet did not make this link, so it cannot show it.');
    const note = row.note ?? '';
    return { hash: null, value: { network, url: linkUrl(code, network, note), note, address: row.address, coin: row.coin, amount: row.amount } };
  });
}

/** An older link that was never shared, from this phone's secure store. */
export function showOld(ticket: Ticket, row: Pick<OldLinkRow, 'id' | 'coin' | 'amount' | 'claimant'>, told: Told<MadeLink>): Promise<Ended<MadeLink>> {
  const { network } = ticket;
  return act({ network, account: ticket.account }, told, async () => {
    const kept = await unsharedLink(network);
    if (kept?.id !== row.id) throw new Error('This phone does not have this link any more.');
    await requirePasskey();
    return { hash: null, value: { network, url: kept.url, note: '', address: row.claimant, coin: row.coin, amount: row.amount } };
  });
}

// ── Taking the money back ────────────────────────────────────────────────────────

/** What came back. */
export interface CameBack {
  coin: LinkCoin;
  /** All of that coin. */
  amount: bigint;
  /** XLM beside USDC. */
  xlm: bigint;
  /** XLM that stays in an older link, because only the link itself moves it. */
  left?: bigint;
}
export const TAKEN_FIRST = 'Somebody took it just before you.';
/** Hears of a transaction that brings the person's own money back, just before it is sent: the phone does not tell of it as a payment. */
export const ownComesBack = (tx: Transaction): void => void countAsTold(tx.hash().toString('hex'));

/** Empties an open link into the spending account that made it, with the spending key alone. */
export function takeBack(ticket: Ticket, row: Pick<LinkRow, 'address' | 'number'>, told: Told<CameBack>): Promise<Ended<CameBack>> {
  const { network, account } = ticket;
  return act({ network, account }, told, async () => {
    const [link, mine, base] = await Promise.all([accountNow(network, row.address), accountNow(network, account), baseReserve(network)]);
    if (!link) throw new Error(await whyGone(network, account, row.address));
    const spending = getFeePayerKeypair();
    if (linkKeyOf(spending, network, row.number).publicKey() !== row.address) throw new Error('This wallet did not make this link, so nothing was taken out of it.');
    const inIt = contentOf(link);
    if (inIt.coins > 1 || (inIt.coin && !knownCoin(inIt.coin.asset, network))) throw new Error('Veil does not know what is in this link, so it was left alone.');
    const build = (fee: string, until: number) => takeTx({ link, taker: mine, to: account, base, feeEach: fee, passphrase: passphraseOf(network), until });
    build(bidOn(network), 0);
    await requirePasskey();
    try {
      const hash = await sendLink(network, (fee, until) => signLink(build(fee, until), null, spending), (tx, until) => {
        change(network, account, row.address, { is: 'going-back', back: { hash: tx.hash().toString('hex'), until } });
        ownComesBack(tx);
      });
      change(network, account, row.address, { is: 'back' });
      return { hash, value: { coin: inIt.coin ? 'USDC' : 'XLM', amount: inIt.coin?.amount ?? inIt.xlm, xlm: inIt.coin ? inIt.xlm : 0n } };
    } catch (error) {
      if (error instanceof UnconfirmedTransactionError) throw error;
      change(network, account, row.address, { is: 'open', back: undefined });
      if (!(await accountNow(network, row.address))) throw new Error(await whyGone(network, account, row.address));
      throw error;
    }
  });
}
async function whyGone(network: VeilNetworkName, account: string, address: string): Promise<string> {
  const gone = await whoHasIt(network, address, account);
  if (gone.is === 'taken-back') {
    change(network, account, address, { is: 'back' });
    return 'You took it back already.';
  }
  if (gone.is === 'nothing') return 'There is no money in this link.';
  change(network, account, address, { is: 'taken' });
  return TAKEN_FIRST;
}

// ── The older kind ───────────────────────────────────────────────────────────────

const balanceNow = async (network: VeilNetworkName, account: string, id: string) => {
  const record = (await askList<OldRecord>(network, `/claimable_balances?sponsor=${account}&limit=200`)).find((one) => one.id === id);
  const link = record ? oldLinkIn(record, account) : null;
  if (!link) throw new Error('This link is empty now. Somebody took it, or you took it back.');
  return link;
};
/** One transaction of the spending account itself. `needs`: the XLM that goes out or is kept aside with it, besides the fee. */
async function sendOwn(ticket: Ticket, planOf: (mine: LinkAccount) => { needs: bigint; ops: ReturnType<typeof Operation.payment>[] }, onSending?: (tx: Transaction) => void): Promise<string> {
  const { network, account } = ticket;
  const mine = await accountNow(network, account);
  if (!mine) throw new Error('Your spending account is not open yet. Put some XLM into it first.');
  const { needs, ops } = planOf(mine);
  const all = needs + BigInt(bidOn(network)) * BigInt(ops.length);
  const free = freeXlm(mine as unknown as HorizonAccount);
  if (free < all) throw new FeePayerShort(account, inXlm(free), inXlm(all));
  await requirePasskey();
  return sendLink(network, (fee, until) => {
    const builder = new TransactionBuilder(new Account(account, mine.sequence), { fee, networkPassphrase: passphraseOf(network) });
    for (const op of ops) builder.addOperation(op);
    const tx = builder.setTimebounds(0, until).build();
    tx.sign(getFeePayerKeypair());
    return tx;
  }, onSending);
}

/** Opens the account of an older link's key with 3.5 XLM, so that somebody without a wallet can take it too. */
export function getReady(ticket: Ticket, row: Pick<OldLinkRow, 'id'>, told: Told): Promise<Ended> {
  return act({ network: ticket.network, account: ticket.account }, told, async () => {
    const { claimant } = await balanceNow(ticket.network, ticket.account, row.id);
    if (await accountNow(ticket.network, claimant)) throw new Error('This link is ready already.');
    const hash = await sendOwn(ticket, () => ({ needs: OLD_LINK_START.new, ops: [Operation.createAccount({ destination: claimant, startingBalance: formatUnits(OLD_LINK_START.new) })] }));
    return { hash, value: undefined };
  });
}

/** Claims the money of an older link back, once its time is over, with the spending key alone. XLM that is in the link stays there. */
export function claimOldBack(ticket: Ticket, row: Pick<OldLinkRow, 'id' | 'xlm'>, told: Told<CameBack>): Promise<Ended<CameBack>> {
  return act({ network: ticket.network, account: ticket.account }, told, async () => {
    const { asset, amount } = await balanceNow(ticket.network, ticket.account, row.id);
    const has = (mine: LinkAccount) => asset.isNative() || mine.balances.some((line) => line.asset_code === asset.getCode() && line.asset_issuer === asset.getIssuer());
    const claim = Operation.claimClaimableBalance({ balanceId: row.id });
    const hash = await sendOwn(ticket, (mine) => (has(mine) ? { needs: 0n, ops: [claim] } : { needs: RESERVE, ops: [Operation.changeTrust({ asset }), claim] }), ownComesBack);
    return { hash, value: { coin: asset.isNative() ? 'XLM' : 'USDC', amount, xlm: 0n, left: row.xlm } };
  });
}
