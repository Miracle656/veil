/**
 * Money links, for the one who opens them: what is in a link, and taking it. The link's
 * own account sends the taking and pays its fee, so somebody with no XLM at all can take
 * one, and of two people only the first does (docs/MONEY_LINKS.md).
 *
 * What a link holds is read from the ledger, before anything is asked of anybody. An
 * older link holds a balance that its key may claim; it is claimed inside the taking.
 */
import { Account, Asset, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

import { OLD_LINK_START, keyInLink, type Gone } from '../lib/moneyLinkRules';
import { askHorizon } from '../shared/lib/horizonAsk';
import { CannotTake, contentOf, signLink, takeTx, type LinkAccount, type OldBalance } from '../shared/lib/moneyLink';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../shared/lib/passkeySigner';
import { UnconfirmedTransactionError } from '../shared/lib/txUnconfirmed';
import { freeXlm, type HorizonAccount } from '../shared/lib/yield/spending';
import { formatUnits } from '../shared/lib/yield/units';
import { act, type Ended, type Ticket, type Told } from './act';
import { accountNow, askList, baseReserve, bidOn, knownCoin, passphraseOf, sendLink, whoHasIt } from './linkLedger';
import { claimOldBack, oldLinkIn, ownComesBack, rememberTaken, unsharedRef, type CameBack, type LinkCoin, type OldLinkRow, type OldRecord } from './moneyLink';
import type { VeilNetworkName } from './read';

/** What stands in a link. The key is held in memory only (lib/deepLinks.ts). */
export interface LinkRef {
  network: VeilNetworkName;
  secret: string;
  /** Only in an older link: the balance that waits for its key. */
  balanceId?: string | null;
}

export type Look =
  | {
      is: 'ready';
      coin: LinkCoin;
      /** All of the money. For XLM that is every XLM in the link. */
      amount: bigint;
      /** XLM that comes with USDC. */
      beside: bigint;
      /** Somebody with no account can take it. */
      forNew: boolean;
      /** For an older link: XLM of the taker's own that it needs for a few seconds. */
      lend: bigint;
      /** Made by this wallet. */
      own: boolean;
    }
  | Gone
  | { is: 'time-over' }
  | { is: 'other-coin' }
  | { is: 'closed-to-you' };

/** A person who is not there yet, to reckon with. */
const somebody = () => Keypair.random().publicKey();

interface Found {
  link: Keypair;
  account: LinkAccount | null;
  old: (OldBalance & { sender: string; until: number; keyUntil: number | null }) | null;
  /** The older link's balance is not there any more. */
  claimed: boolean;
}

async function find({ network, secret, balanceId }: LinkRef): Promise<Found> {
  const link = keyInLink(secret);
  if (!link) throw new Error('This link is not right. Ask for it again.');
  const [account, balance] = await Promise.all([
    accountNow(network, link.publicKey()),
    balanceId ? askHorizon(network, `/claimable_balances/${encodeURIComponent(balanceId)}`) : null,
  ]);
  const record = balance?.body as OldRecord | null | undefined;
  const it = record ? oldLinkIn(record) : null;
  if (record && it?.claimant !== link.publicKey()) throw new Error('This link is not right. Ask for it again.');
  return { link, account, old: it && balanceId ? { id: balanceId, asset: it.asset, amount: it.amount, sender: it.sender, until: it.until, keyUntil: it.keyUntil } : null, claimed: !!balanceId && !record };
}
/** An older link whose time is over is for its sender alone. With the link they have all of it back at once, also the XLM that got it ready. */
function isOver({ old }: Found, me: string | null): boolean {
  const now = Date.now() / 1000;
  return !!old && now >= old.until && (old.sender !== me || (old.keyUntil !== null && now >= old.keyUntil));
}

/** Whether the wallet of `me` made the link. */
const isOwn = ({ account, old }: Found, me: string | null): boolean => me !== null && (old?.sender === me || !!account?.signers.some(({ key }) => key === me && key !== account.account_id));

/** What became of an older link whose balance is gone and whose account is not open. */
async function oldGone(network: VeilNetworkName, balanceId: string, link: string, me: string | null): Promise<Gone> {
  const [claim] = await askList<{ type: string; source_account?: string; transaction_hash?: string }>(network, `/claimable_balances/${encodeURIComponent(balanceId)}/operations?order=desc&limit=1`);
  if (claim?.type !== 'claim_claimable_balance') return { is: 'nothing' };
  const hash = claim.transaction_hash ?? null;
  if (claim.source_account !== link) return { is: 'taken-back', hash, ...(claim.source_account === me && { byMe: true }) };
  const gone = await whoHasIt(network, link, me);
  return gone.is === 'mine' ? gone : { is: 'taken', hash };
}

/** Whether an account that is not there yet can take what `found` has. */
function takes(found: Found, network: VeilNetworkName, taker: LinkAccount | null, to: string, base: bigint): 'yes' | 'too-little' | 'closed-to-you' {
  if (!found.account) return 'too-little';
  try {
    takeTx({ link: found.account, taker, to, base, feeEach: bidOn(network), passphrase: passphraseOf(network), until: 0, old: found.old });
    return 'yes';
  } catch (error) {
    if (error instanceof CannotTake) return error.code;
    throw error;
  }
}

/** What is in the link now, for the spending account `me`, or for somebody who has none. Reads only, and asks for no passkey. */
export async function lookAtLink(ref: LinkRef, me: string | null): Promise<Look> {
  const { network } = ref;
  const found = await find(ref);
  const { link, account, old, claimed } = found;
  if (!account && !old) return claimed ? oldGone(network, ref.balanceId!, link.publicKey(), me) : whoHasIt(network, link.publicKey(), me);
  const inIt = account ? contentOf(account) : { xlm: 0n, coin: null, coins: 0 };
  const asset = old?.asset ?? inIt.coin?.asset ?? Asset.native();
  if (inIt.coins > 1 || !knownCoin(asset, network)) return { is: 'other-coin' };
  if (isOver(found, me)) return { is: 'time-over' };

  const [base, mine] = await Promise.all([baseReserve(network), me ? accountNow(network, me) : null]);
  const native = asset.isNative();
  const forNew = takes(found, network, null, somebody(), base) === 'yes';
  const forMe = me && account ? takes(found, network, mine, me, base) : null;
  if (forMe === 'closed-to-you') return { is: 'closed-to-you' };
  return {
    is: 'ready',
    coin: native ? 'XLM' : 'USDC',
    amount: native ? inIt.xlm + (old?.amount ?? 0n) : (old?.amount ?? 0n) + (inIt.coin?.amount ?? 0n),
    beside: native ? 0n : inIt.xlm,
    forNew,
    lend: old && !account ? (native ? OLD_LINK_START.xlm : OLD_LINK_START.coin) : 0n,
    own: isOwn(found, me),
  };
}

export interface Took {
  coin: LinkCoin;
  amount: bigint;
  /** XLM that came with USDC. */
  xlm: bigint;
}

export const TAKEN_BY_ANOTHER = 'The link was opened before, and the money went to somebody else.';
export const TAKEN_BACK = 'Whoever sent it took the money back. Ask them.';
const NOTHING = 'There is no money in this link. It was taken, taken back, or never made.';
export const TOO_LITTLE = 'There is too little XLM in this link for a new account. Ask whoever sent it to make another.';
const STILL_THERE = 'It did not go through. Nothing was taken, and the money is still in the link.';

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Takes all that is in the link into the spending account of `ticket`, and closes the
 * link. `justMade`: the passkey made this wallet a moment ago, so it is not asked again.
 */
export function takeLink(ref: LinkRef, ticket: Ticket, told: Told<Took>, { justMade = false }: { justMade?: boolean } = {}): Promise<Ended<Took>> {
  const { network, account: me } = ticket;
  return act({ network: ref.network, account: me }, told, async () => {
    let [found, mine, base] = await Promise.all([find(ref), accountNow(network, me), baseReserve(network)]);
    const { link } = found;
    const at = link.publicKey();
    if (!found.account && !found.old) return already(ref, at, me);
    if (isOver(found, me)) throw new Error('The time of this link is over, so it goes back to whoever sent it.');
    const asset = found.old?.asset ?? (found.account && contentOf(found.account).coin?.asset) ?? Asset.native();
    if (!knownCoin(asset, network) || (found.account && contentOf(found.account).coins > 1)) throw new Error('Veil does not know this coin, so it does not take it.');
    const native = asset.isNative();
    const lend = found.account ? 0n : native ? OLD_LINK_START.xlm : OLD_LINK_START.coin;
    if (found.account) mayTake(takes(found, network, mine, me, base));
    else {
      const has = mine ? freeXlm(mine as unknown as HorizonAccount) : 0n;
      if (has < lend + BigInt(bidOn(network))) throw new Error(`This is an older link, and Veil needs ${formatUnits(lend)} XLM of yours for a few seconds. You have ${formatUnits(has)} XLM to spare.`);
    }
    if (!justMade) await requirePasskey();
    const spending = getFeePayerKeypair();

    if (!found.account) {
      // The older link's key has no account yet: the taker opens it, and gets it all back in the next ledger.
      await sendLink(network, (fee, until) => {
        const tx = new TransactionBuilder(new Account(me, mine!.sequence), { fee, networkPassphrase: passphraseOf(network) })
          .addOperation(Operation.createAccount({ destination: at, startingBalance: formatUnits(lend) }))
          .setTimebounds(0, until)
          .build();
        tx.sign(spending);
        return tx;
      });
      for (let tries = 0; tries < 6 && !found.account; tries++) {
        if (tries) await pause(1_500);
        [found, mine] = await Promise.all([find(ref), accountNow(network, me)]);
      }
      if (!found.account) throw new Error('Stellar has not answered yet. The money waits in the link. Try again in a moment.');
      mayTake(takes(found, network, mine, me, base));
    }

    const from = found.account;
    const inIt = contentOf(from);
    const value: Took = native
      ? { coin: 'XLM', amount: (lend ? 0n : inIt.xlm) + (found.old?.amount ?? 0n), xlm: 0n }
      : { coin: 'USDC', amount: (found.old?.amount ?? 0n) + (inIt.coin?.amount ?? 0n), xlm: lend ? 0n : inIt.xlm };
    rememberTaken(network, me, at);
    try {
      const hash = await sendLink(network, (fee, until) => signLink(takeTx({ link: from, taker: mine, to: me, base, feeEach: fee, passphrase: passphraseOf(network), until, old: found.old }), link, spending), isOwn(found, me) ? ownComesBack : undefined);
      return { hash, value };
    } catch (error) {
      // Of two who send at once one is refused, and may get no answer that says so. The ledger knows.
      const gone = await whereNow(ref, at, me).catch(() => null);
      if (gone?.is === 'mine' || gone?.byMe) return { hash: gone.hash, value };
      if (gone) return already(ref, at, me);
      // What Stellar refused, in words that say where the money is.
      const refused = !(error instanceof UnconfirmedTransactionError) && !!(error as { response?: unknown }).response;
      throw refused ? new Error(STILL_THERE) : error;
    }
  });
}

/** Takes an older link back, once its time is over. XLM in it comes too when this phone has the link itself, and otherwise stays in the link. */
export async function takeOldBack(ticket: Ticket, row: Pick<OldLinkRow, 'id' | 'xlm' | 'unshared'>, told: Told<CameBack>): Promise<Ended<CameBack>> {
  const ref = row.unshared && row.xlm > 0n ? await unsharedRef(ticket.network, row.id) : null;
  return ref ? takeLink(ref, ticket, told) : claimOldBack(ticket, row, told);
}

/** Who has it now. Null while it is still there, or when the ledger does not say. */
async function whereNow(ref: LinkRef, at: string, me: string): Promise<Exclude<Gone, { is: 'nothing' }> | null> {
  const { account, old, claimed } = await find(ref);
  if (account || old) return null;
  const gone = claimed ? await oldGone(ref.network, ref.balanceId!, at, me) : await whoHasIt(ref.network, at, me);
  return gone.is === 'nothing' ? null : gone;
}
async function already(ref: LinkRef, at: string, me: string): Promise<never> {
  const gone = await whereNow(ref, at, me);
  throw new Error(!gone ? NOTHING : gone.is === 'mine' ? 'You have it already. It came to your wallet with this link.' : gone.byMe ? 'You took it back. The money is in your account.' : gone.is === 'taken-back' ? TAKEN_BACK : TAKEN_BY_ANOTHER);
}
function mayTake(answer: ReturnType<typeof takes>): void {
  if (answer === 'too-little') throw new Error(TOO_LITTLE);
  if (answer === 'closed-to-you') throw new Error('The issuer of USDC has closed it for your account. The money waits.');
}
