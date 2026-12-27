/**
 * Taking a Veil name, once, with the USDC of whichever of the two accounts holds enough.
 * All that can stand in its way is looked at before the passkey is asked for. What is sent
 * is written down just before, as for an order in naira (services/orderPay.ts), so that a
 * lost answer or a closed app never offers to pay for a second name while nobody knows
 * what became of the first.
 */
import { isWalletDeployed } from '../lib/contractSpend';
import { deployWalletIfNeeded, type DeployFn } from '../lib/deployWallet';
import { quoteFromChain, refusedWith, registerName, RESERVED, tryRegister, type NameBuyer } from '../lib/names';
import { translateNetworkError } from '../lib/networkErrors';
import { PasskeyCeremonyError } from '../lib/passkeyOutcome';
import { WRONG_PLATFORM_ERROR_MESSAGE, fetchContractOrigin, isFirstSpend, isWebOrigin } from '../lib/platformLimitation';
import { firstToPay, usdcBalance, type Payer } from '../lib/veilIans';
import { getWalletAddress } from '../lib/walletStore';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { FAILED_MESSAGE } from '../shared/lib/txFailed';
import { LOOK_LIMIT_MS, UnconfirmedTransactionError, withTimeLimit } from '../shared/lib/txUnconfirmed';
import { act, type Ended, type Ticket, type Told } from './act';
import { formatUnits, holdsUsdc } from './money';
import { settleOrder } from './orderPay';
import { reading, spendingAccount } from './read';
import { NO_ANSWER, SOMETHING_WRONG, say } from './say';
import { rounded } from './send';
import { forgetTrade, keepTrade } from './unconfirmed';

export const NAME_IN_DOUBT = 'A name you took a moment ago is not confirmed yet, so nothing more was paid. Wait until Veil knows what became of it.';

export interface Buyer extends NameBuyer {
  /** Its USDC, in units. Null when nobody could say. */
  usdc: bigint | null;
  /** A wallet that was never used. This payment makes it, which costs more and ties it to this app. Null when nobody could say. */
  first: boolean | null;
}

export interface NameMoney extends Ticket {
  /** The accounts that can pay from this phone, the wallet before the spending account. */
  buyers: Buyer[];
  /** USDC in a wallet that only the website can move, in units. */
  onWebsite: bigint;
}

/** A name as it was shown when the button was pressed. */
export interface NameOrder extends Ticket {
  buyer: Buyer;
  name: string;
  years: number;
  /** USDC for all the years, in units. */
  price: bigint;
}

const WHERE = { wallet: 'wallet', spending: 'spending account' };

/** The answer, or null when there is none in time. */
const soon = <T>(answer: Promise<T>): Promise<T | null> => withTimeLimit(answer, LOOK_LIMIT_MS).catch(() => null);

/** What there is to pay for a name with. Null when this phone has no spending account, which pays every network fee. */
export function readNameMoney(): Promise<NameMoney | null> {
  return reading(async ({ name: network, rpcUrl }) => {
    const [account, address] = await Promise.all([spendingAccount(), getWalletAddress()]);
    if (!account) return null;
    const contract = address?.startsWith('C') ? address : null;
    const [own, inWallet, unused, origin] = await Promise.all([
      soon(holdsUsdc(account).then(({ usdc }) => usdc ?? 0n)),
      contract ? soon(usdcBalance(contract)) : null,
      soon(isFirstSpend(contract)),
      soon(fetchContractOrigin(rpcUrl, contract)),
    ]);
    const buyers: Buyer[] = [{ payer: 'spending', address: account, usdc: own, first: false }];
    // Only the website can move what is in a wallet that it made.
    const closed = isWebOrigin(origin ?? '');
    // Who did not say what is in the wallet has not said that it was never used either.
    if (contract && !closed) buyers.unshift({ payer: 'wallet', address: contract, usdc: inWallet, first: unused && inWallet === null ? null : unused });
    return { network, account, buyers, onWebsite: closed ? (inWallet ?? 0n) : 0n };
  });
}

/**
 * Who pays: of those that have enough, or that nobody could ask, the wallet first, as for a Veil-ian.
 * One that was never used, or may not have been, comes last: its first payment costs more, and ties it to this app.
 */
export function buyerOf(buyers: Buyer[], price: bigint): Buyer | undefined {
  const able = buyers.filter(({ usdc }) => usdc === null || usdc >= price);
  const inOrder = [...able.filter(({ first }) => first === false), ...able.filter(({ first }) => first !== false)];
  return firstToPay(inOrder, ({ usdc }) => usdc === null);
}

/** That nobody has enough, and how much is where. Null when somebody has, or when that is not known. */
export function tooLittle({ buyers, onWebsite }: NameMoney, price: bigint): string | null {
  let all = 0n;
  const has: string[] = [];
  for (const { payer, usdc } of buyers) {
    if (usdc === null || usdc >= price) return null;
    all += usdc;
    has.push(`${rounded(usdc)} in your ${WHERE[payer]}`);
  }
  const elsewhere = onWebsite ? ` The ${rounded(onWebsite)} USDC in your wallet can only be moved on the website.` : '';
  return `This costs ${rounded(price)} USDC. You have ${has.join(' and ')}${all < price ? '' : ', and one of them has to hold all of it'}.${elsewhere}`;
}

/** What a wallet's look at its passkey adds to the fee, and what making the wallet does: 0.002 and 0.1 XLM, more than each takes. */
const WALLET_APPROVES = 20_000n;
const WALLET_IS_MADE = 1_000_000n;
/** What always stays in an account on Stellar: 1 XLM. */
const STAYS = 10_000_000n;

/** The registry's numbers, in words. */
const REFUSED: Record<string, string> = {
  [RESERVED]: 'Veil keeps this name back, so nobody can take it.',
  9: 'Somebody took this name a moment ago, so you did not pay for it.',
};

/** XLM with two decimals, cut or, for what is needed, rounded up. */
const xlm = (units: bigint) => formatUnits(units - (units % 100_000n));
const atLeast = (units: bigint) => xlm(units + 99_999n);

/** What stands in the way of it now, in a sentence, or null. Nothing is asked for. Rejects when Stellar does not answer. */
async function inTheWay({ account, buyer, name, years, price }: NameOrder): Promise<string | null> {
  const isWallet = buyer.payer === 'wallet';
  const look = Promise.all([
    holdsUsdc(account),
    isWallet ? usdcBalance(buyer.address) : null,
    quoteFromChain(name, years),
    tryRegister(account, buyer, name, years),
    // One that was never used when it was shown can have been made since.
    buyer.first === false || isWalletDeployed(buyer.address),
  ]);
  const [own, inWallet, asks, tried, made] = await withTimeLimit(look, LOOK_LIMIT_MS);
  const has = isWallet ? inWallet : (own.usdc ?? 0n);
  if (has === null || asks === null) return NO_ANSWER;
  if (asks !== price) return 'The price has changed since it was shown, so nothing was paid. Look at it again, then try once more.';
  if (has < price) return `This costs ${rounded(price)} USDC, and your ${WHERE[buyer.payer]} has ${rounded(has)}.`;
  if (!isWallet && has - (own.inOffers ?? 0n) < price) return 'Some of the USDC in your spending account is held by your open offers, and the rest is not enough for this.';
  if ('refused' in tried) return REFUSED[refusedWith(tried.refused)] ?? SOMETHING_WRONG;
  if (!made && buyer.first === null) return 'This is the first payment out of your wallet, and it does more than was shown. Look at it again, then try once more.';
  const needs = tried.fee + (isWallet ? WALLET_APPROVES : 0n) + (made ? 0n : WALLET_IS_MADE);
  if (own.xlm >= needs) return null;
  if (!own.there) return `Your spending account is not on Stellar yet. Send it at least ${atLeast(STAYS + needs)} XLM first: 1 XLM always stays in it, and this needs about ${atLeast(needs)} XLM for the network fee.`;
  return `This needs about ${atLeast(needs)} XLM for the network fee, and your spending account has ${xlm(own.xlm)} XLM to spend. Add some XLM to it first.`;
}

/** What the network, the SDK and the phone's own storage have for themselves. */
const A_CODE = /[0-9a-f]{64}|\w_\w|failed to simulate|rejected: |Caused by/;

/** What is said of anything else that stopped it. The network's codes are not. */
function words(error: unknown, payer: Payer): string {
  const text = error instanceof Error ? error.message : '';
  if (text.startsWith('Transaction failed')) return FAILED_MESSAGE;
  // The app takes the ninth for a wallet's look at its passkey. With the spending account it is the registry's.
  const number = text === WRONG_PLATFORM_ERROR_MESSAGE ? '9' : refusedWith(text);
  if (number && payer === 'spending') return REFUSED[number] ?? SOMETHING_WRONG;
  const known = translateNetworkError(text);
  const said = known === text ? say(error) : known;
  return A_CODE.test(said) ? SOMETHING_WRONG : said;
}

/** Takes the name that was shown, once. `deploy` makes a wallet that was never used. */
export function takeName(order: NameOrder, deploy: DeployFn, told: Told): Promise<Ended> {
  const { network, account, buyer, name, years } = order;
  return act({ network, account }, told, async () => {
    if ((await settleOrder('name')).is === 'not-yet') throw new Error(NAME_IN_DOUBT);
    const why = await inTheWay(order).catch(() => NO_ANSWER);
    if (why) throw new Error(why);
    let sent: string | null = null;
    try {
      if (buyer.payer === 'wallet') {
        // The passkey signs for the wallet itself.
        told({ is: 'passkey' });
        await deployWalletIfNeeded(deploy, buyer.address);
      } else await requirePasskey();
      const hash = await registerName(buyer, name, years, ({ hash: it, until }) => {
        keepTrade(network, account, { hash: it, until, what: name }, 'name');
        sent = it;
        told({ is: 'sending' });
      });
      forgetTrade(network, account, hash, 'name');
      return { hash, value: undefined };
    } catch (error) {
      if (error instanceof UnconfirmedTransactionError || error instanceof PasskeyCeremonyError) throw error;
      if (sent) forgetTrade(network, account, sent, 'name');
      // Somebody can have been quicker, or the money can be gone. That says more than the error does.
      const now = await inTheWay(order).catch(() => null);
      throw now ? new Error(now) : error;
    }
  }, (error) => words(error, buyer.payer));
}
