/**
 * Money by link, for somebody who has no wallet yet: the coins wait on Stellar
 * until whoever has the link takes them, or until they can be taken back. The link
 * itself is the key to them. It is in this phone's secure store from just before it is
 * sent, so that a lost answer or a closed app does not lose it, and gone from there
 * once it was shared.
 */
import { Horizon } from '@stellar/stellar-sdk';

import { networkNow } from '../lib/networkTime';
import { BEARER_LINK_WARNING, CLAIM_LINK_RESERVE_XLM, DEFAULT_LINK_EXPIRY_SECONDS, LINK_EXPIRY_OPTIONS, MAX_CLAIM_LINK_NOTE_LENGTH, ONE_TIME_SHARE_WARNING, RECLAIM_DEVICE_KEY_WARNING, createSenderClaimLink, keepCreatedLink, validateClaimLinkNote, type CreatedSenderClaimLink } from '../lib/sendClaimLink';
import { requireSigner } from '../lib/signer';
import { SecureKey, deleteSecureItem, readSecureItem, setSecureJSON } from '../lib/storage';
import { isHorizonNotFound } from '../shared/lib/horizonError';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import type { PaidAsset } from '../shared/lib/spendingPayment';
import { UnconfirmedTransactionError } from '../shared/lib/txUnconfirmed';
import { formatUnits } from '../shared/lib/yield/units';
import { act, type Ended, type Ticket, type Told } from './act';
import { ready, type VeilNetworkName } from './read';
import { whatBecame } from './unconfirmed';

export { BEARER_LINK_WARNING, CLAIM_LINK_RESERVE_XLM, DEFAULT_LINK_EXPIRY_SECONDS, LINK_EXPIRY_OPTIONS, MAX_CLAIM_LINK_NOTE_LENGTH, ONE_TIME_SHARE_WARNING, RECLAIM_DEVICE_KEY_WARNING, validateClaimLinkNote };
export type MadeLink = CreatedSenderClaimLink;

/** What the network keeps while the link waits, in units of XLM. */
export const LINK_RESERVE = BigInt(Math.round(Number(CLAIM_LINK_RESERVE_XLM) * 1e7));

export interface LinkOrder extends Ticket {
  /** The same for each try of one order, so that it is never made twice. */
  id: string;
  asset: PaidAsset;
  amount: bigint;
  note: string;
  seconds: number;
}

export const newOrderId = (): string => `link_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

// ── The one that was sent last, until it was shared ──────────────────────────────

interface SentLink {
  account: string;
  /** The last moment it can go through, in Unix seconds. */
  until: number;
  /** True once it is known that it went through. */
  landed: boolean;
  made: MadeLink;
}

const ONE_WAITING = 'A link you made a moment ago is not confirmed yet, so no other was made. Wait until Veil knows what became of it.';
const ONE_UNSHARED = 'A link you made before is ready and was not shared yet, so no other was made. Open Money link again to see it.';

const keyOf = (network: VeilNetworkName) => `${SecureKey.sentLink}${network === 'mainnet' ? '_mainnet' : ''}`;

/** Rejects when the phone cannot read its secure store: then it is not known whether there is one. */
async function sentLink(network: VeilNetworkName): Promise<SentLink | null> {
  const text = await readSecureItem(keyOf(network));
  if (!text) return null;
  try {
    const kept = JSON.parse(text) as SentLink;
    return typeof kept.made.claimUrl === 'string' && /^[0-9a-f]{64}$/.test(kept.made.txHash) ? kept : null;
  } catch {
    return null;
  }
}

const forget = (network: VeilNetworkName) => deleteSecureItem(keyOf(network));

export type Waiting =
  | { is: 'nothing' }
  | { is: 'not-yet' }
  | { is: 'did-not' }
  /** It is ready to be shared. */
  | { is: 'made'; made: MadeLink }
  /** Its time is over and the money is still in it: whoever made it can take it back. */
  | { is: 'over'; made: MadeLink };

/** What is with a link that went through: `gone` when there is no money in it any more. */
async function lookAt(made: MadeLink): Promise<'made' | 'over' | 'gone'> {
  const server = new Horizon.Server((await ready()).horizonUrl);
  try {
    await server.claimableBalances().claimableBalance(made.balanceId).call();
  } catch (error) {
    if (!isHorizonNotFound(error)) return Date.now() / 1000 > made.expiresAt ? 'over' : 'made';
    // One that is brand new may not be there yet: it is gone when what made it is there.
    const known = await server.transactions().transaction(made.txHash).call().then(() => true, () => false);
    return known ? 'gone' : 'made';
  }
  return (await networkNow(server)) > made.expiresAt ? 'over' : 'made';
}

async function settle(network: VeilNetworkName): Promise<Waiting> {
  const kept = await sentLink(network);
  if (!kept) return { is: 'nothing' };
  if (!kept.landed) {
    const became = await whatBecame(network, kept.made.txHash, kept.until);
    if (!became) return { is: 'not-yet' };
    if (became === 'did-not') {
      await forget(network);
      return { is: 'did-not' };
    }
    await keepCreatedLink(kept.account, kept.made).catch(() => undefined);
    await setSecureJSON(keyOf(network), { ...kept, landed: true }).catch(() => undefined);
  }
  const now = await lookAt(kept.made);
  if (now !== 'gone') return { is: now, made: kept.made };
  await forget(network);
  return { is: 'nothing' };
}

/** What became of the last link this phone sent, when it was not shared yet. 'not-yet': ask again in a few seconds. Never throws. */
export const waitingLink = async (): Promise<Waiting> => settle((await ready()).name).catch((): Waiting => ({ is: 'not-yet' }));

/** It was shared, copied or left behind on purpose: its key goes from this phone. */
export async function linkWasShown(made: MadeLink): Promise<void> {
  const network = made.network ?? (await ready()).name;
  if ((await sentLink(network).catch(() => null))?.made.txHash === made.txHash) await forget(network).catch(() => undefined);
}

// ── Making one ───────────────────────────────────────────────────────────────────

export function makeLink(order: LinkOrder, told: Told<MadeLink>): Promise<Ended<MadeLink>> {
  const { network, account } = order;
  return act({ network, account }, told, async () => {
    const before = await settle(network);
    if (before.is === 'not-yet') throw new Error(ONE_WAITING);
    if (before.is === 'made') throw new Error(ONE_UNSHARED);
    await requirePasskey();
    try {
      const made = await createSenderClaimLink({
        confirmationId: order.id,
        signer: await requireSigner(),
        amount: formatUnits(order.amount),
        asset: order.asset.issuer ? { code: order.asset.code, issuer: order.asset.issuer } : undefined,
        note: order.note,
        expirySeconds: order.seconds,
        onSending: (link, until) => setSecureJSON(keyOf(network), { account, until, landed: false, made: link } satisfies SentLink),
      });
      await setSecureJSON(keyOf(network), { account, until: 0, landed: true, made } satisfies SentLink).catch(() => undefined);
      return { hash: made.txHash, value: made };
    } catch (error) {
      if (!(error instanceof UnconfirmedTransactionError)) await forget(network).catch(() => undefined);
      throw error;
    }
  });
}
