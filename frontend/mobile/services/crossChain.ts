/**
 * Dollars from another chain, for the screens. The phone has no EVM wallet, so the
 * transfer is started elsewhere (Veil in a computer's browser, or Circle's own app),
 * and brought in here by its transaction. Testnet only.
 */
import { getWalletAddress } from '../lib/walletStore';
import { fastMaxFee, formatStellarUsdc, type SourceChain } from '../shared/lib/cctp';
import { sourceChains } from '../shared/lib/cctpChains';
import { DeliveryRefused, askDelivery, depositRecipient, fetchDeliveryInfo, waitForDelivery, type Delivered, type Recipient } from '../shared/lib/cctpDeposit';
import { getUsdcIssuer } from '../shared/lib/network';
import { forgetUnfinished, isEvmHash, keepUnfinished, unfinishedTransfers, type Unfinished } from '../shared/lib/unfinishedTransfers';
import { enableUsdc } from '../lib/enableUsdc';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { act, linkTo, type Ended, type Told } from './act';
import { closed, mustBeOpen } from './open';
import { reading, readingAndKeeping, ready, spendingAccount, type VeilNetwork } from './read';
import { NO_ANSWER, say } from './say';

export type { Recipient, SourceChain, Unfinished };
export { formatStellarUsdc, isEvmHash };

export interface Route {
  chain: SourceChain;
  /** Circle's fee for a fast transfer, in hundredths of a percent. Null: slow only, or not known. */
  fastFeeBps: number | null;
}

export interface Routes {
  /** The chains Veil takes transfers from now. Empty when `why` says that it takes none. */
  routes: Route[];
  why: string | null;
  /**
   * Where money that comes in lands. Null with no wallet. `needs` is what stands in the
   * way of the spending account: have USDC turned on first, or it lands in the
   * wallet's contract, and for a test wallet that is only a key it cannot land.
   */
  lands: Recipient | null;
  /** Transfers this phone knows of that have not arrived. */
  unfinished: Unfinished[];
}

/** The spending account once it can hold USDC, else the wallet's own contract. A test wallet that is only a key has no contract. */
async function whereItLands(network: VeilNetwork, spending: string | null, wallet: string | null): Promise<Recipient | null> {
  const contract = wallet?.startsWith('C') ? wallet : null;
  const fallback = contract ?? spending;
  if (!fallback) return null;
  const lands = await depositRecipient({ spending, wallet: fallback, horizonUrl: network.horizonUrl, usdcIssuer: getUsdcIssuer(), network: network.name });
  if (lands.kind === 'spending') return lands;
  return { address: fallback, kind: contract ? 'wallet' : 'spending', needs: lands.needs ?? 'usdc-off' };
}

/** The chains, and where the money lands. */
export function readRoutes(): Promise<Routes> {
  return reading(async (network) => {
    const shut = closed('other-chain', network.name);
    if (shut) return { routes: [], why: shut, lands: null, unfinished: [] };
    const [info, spending, wallet] = await Promise.all([fetchDeliveryInfo(network.name), spendingAccount(), getWalletAddress()]);
    const lands = await whereItLands(network, spending, wallet);
    const routes = info
      ? sourceChains(network.name).flatMap((chain) => {
          const source = info.sources.find(({ domain }) => domain === chain.domain);
          return source ? [{ chain, fastFeeBps: source.fastFeeBps }] : [];
        })
      : [];
    return {
      routes,
      why: routes.length > 0 ? null : 'Veil is not bringing transfers in just now. Try again later: a transfer already sent is not lost.',
      lands,
      unfinished: wallet ? unfinishedTransfers(wallet) : [],
    };
  });
}

/** Circle takes USDC with 6 decimals, Stellar has 7. */
const ONE = 1_000_000n;

/** The most that Circle takes of 1 USDC sent fast, from whichever chain takes most, and what is left. Null when no fee is known. */
export function ofOneUsdc(routes: Route[]): { fee: string; get: string } | null {
  const fees = routes.flatMap(({ fastFeeBps }) => (fastFeeBps === null ? [] : [fastMaxFee(ONE, fastFeeBps)]));
  if (fees.length === 0) return null;
  const most = fees.reduce((a, b) => (a > b ? a : b));
  return { fee: formatStellarUsdc(most * 10n), get: formatStellarUsdc((ONE - most) * 10n) };
}

/** The transaction in what was pasted: by itself, or in a link of a chain's explorer, which says the chain too. */
export function transactionIn(text: string, routes: Route[]): { hash: string; domain: number | null } | null {
  const hash = /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/.exec(text)?.[0];
  if (!hash) return null;
  const route = routes.find(({ chain }) => text.toLowerCase().includes(`${chain.explorer.toLowerCase()}/`));
  return { hash, domain: route?.chain.domain ?? null };
}

/** Lets the spending account hold USDC, so that what comes in can land there. It locks 0.5 XLM. */
export async function turnUsdcOn(told: Told): Promise<Ended> {
  const { name } = await ready();
  const account = await spendingAccount();
  return act({ network: name, account: account ?? '' }, told, async () => {
    await requirePasskey();
    return { hash: await enableUsdc(), value: undefined };
  });
}

/** How bringing one in stands. */
export type Bringing =
  | { is: 'asking' }
  /** On its way, in Veil's words. It can take from half a minute to some twenty minutes, by chain. */
  | { is: 'waiting'; detail: string }
  /** `now` is false when it had arrived before. */
  | { is: 'arrived'; now: boolean; /** "4.99" USDC. */ usdc: string; to: string; mine: boolean; hash: string | null; link: string | null }
  /** Left for later: still on its way after a long wait, or the person stopped it. It is kept, and can be asked for again. */
  | { is: 'left' }
  /** Veil gave no answer, so it is not known whether it has arrived. */
  | { is: 'unknown'; message: string }
  /** Veil will not bring it in. `again`: when to ask once more, if there is such a time. */
  | { is: 'refused'; message: string; again: Date | null };

async function arrived(answer: Delivered): Promise<Bringing> {
  const { name } = await ready();
  const hash = answer.status === 'delivered' ? answer.hash : null;
  const mine = [await getWalletAddress(), await spendingAccount()].includes(answer.recipient);
  return { is: 'arrived', now: answer.status === 'delivered', usdc: answer.amount, to: answer.recipient, mine, hash, link: linkTo(name, hash) };
}

/**
 * Brings in a transfer that was sent already: asks Veil's server until it has been
 * delivered on Stellar. Never throws. `stop` leaves it for later.
 */
export async function bringIn(transfer: Unfinished, told: (how: Bringing) => void, stop?: AbortSignal): Promise<Bringing> {
  const end = (how: Bringing) => {
    told(how);
    return how;
  };
  if (!isEvmHash(transfer.hash)) return end({ is: 'refused', message: 'That is not a transaction. It starts with 0x and has 64 letters and digits after it.', again: null });
  told({ is: 'asking' });
  try {
    return end(
      await readingAndKeeping(async ({ name }, signal) => {
        mustBeOpen('other-chain', name);
        const wallet = await getWalletAddress();
        // Asked once first: only what Veil says is on its way is kept.
        const first = await askDelivery(transfer.domain, transfer.hash, name);
        if (first.status !== 'waiting') {
          if (wallet) forgetUnfinished(wallet, transfer.hash);
          return arrived(first);
        }
        if (wallet) keepUnfinished(wallet, transfer);
        told({ is: 'waiting', detail: first.detail });
        const answer = await waitForDelivery(wallet ?? '', transfer, (detail) => told({ is: 'waiting', detail }), { signal, network: name });
        return answer ? arrived(answer) : ({ is: 'left' } as const);
      }, stop),
    );
  } catch (error) {
    if (error instanceof DeliveryRefused) {
      return end([429, 502, 503, 504].includes(error.status) ? { is: 'unknown', message: say(error) } : { is: 'refused', message: say(error), again: error.retryAt ?? null });
    }
    const words = say(error);
    return end(words === NO_ANSWER ? { is: 'unknown', message: 'Veil could not reach its server, so it is not known whether this has arrived. Try again in a moment.' } : { is: 'refused', message: words, again: null });
  }
}

/** Takes a transfer off this phone's list. It can still be brought in by its transaction. */
export const forgetTransfer = (hash: string): Promise<void> =>
  readingAndKeeping(async () => {
    const wallet = await getWalletAddress();
    if (wallet) forgetUnfinished(wallet, hash);
  });
