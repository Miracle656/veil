/**
 * A payment that the Agent tab prepared, and that the person approves. What it does
 * was read from the transaction itself (lib/agentMessages.ts), never from the
 * assistant's words. The passkey is asked over the transaction's own hash, so an
 * approval holds for what was on the screen and for nothing else.
 */
import { Horizon, TransactionBuilder } from '@stellar/stellar-sdk';

import { isProposalForFeePayer, reviewProposedTransaction, type ProposalReview } from '../lib/agentMessages';
import { signPayloadWithPasskey } from '../lib/passkey';
import { PASSKEY_CANCELLED_MESSAGE, PasskeyCeremonyError } from '../lib/passkeyOutcome';
import { getPasskeyId } from '../lib/walletStore';
import { getNetwork } from '../shared/lib/network';
import { tellPasskey } from '../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../shared/lib/passkeySigner';
import { submitClassic } from '../shared/lib/submitClassic';
import { act, type Ended, type Ticket, type Told } from './act';

/** Whom each part of it pays, as whole addresses to compare. Nothing for a part that pays the wallet itself. */
export function paysTo(xdr: string, passphrase: string, account: string): string[] {
  const tx = TransactionBuilder.fromXDR(xdr, passphrase);
  const operations = 'innerTransaction' in tx ? tx.innerTransaction.operations : tx.operations;
  const all = operations.flatMap((one) => ('destination' in one && typeof one.destination === 'string' ? [one.destination] : []));
  return [...new Set(all)].filter((address) => address !== account);
}

/** Why a proposal cannot be approved here, or null when it can. */
export function whyNot(review: ProposalReview | null, account: string | null): string | null {
  if (!review) return 'This could not be read on this phone, so it cannot be approved here. Nothing was sent.';
  if (!isProposalForFeePayer(review, account)) return 'This is not from your spending account, so it cannot be approved here. Nothing was sent.';
  if (review.hasUnknownOperation) return 'There is something in it that the app cannot show you, so it cannot be approved here. Nothing was sent.';
  if (review.unknownAssets.length > 0) return `It uses a coin that Veil does not know: ${review.unknownAssets.join(', ')}. Anybody can give a coin a known name, so it cannot be approved here. Nothing was sent.`;
  return null;
}

/** One prompt, then it is signed with the spending account's key and sent. */
export const approve = (ticket: Ticket, xdr: string, told: Told): Promise<Ended> =>
  act(ticket, told, async () => {
    const { networkPassphrase, horizonUrl } = getNetwork();
    const refusal = whyNot(reviewProposedTransaction(xdr, networkPassphrase), ticket.account);
    if (refusal) throw new Error(refusal);
    const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
    // Only a transaction that is shown whole can be approved, so not one inside another.
    if ('innerTransaction' in tx) throw new Error('There is something in it that the app cannot show you, so it cannot be approved here. Nothing was sent.');
    // A plain account has no passkey to ask.
    if (await getPasskeyId()) {
      tellPasskey('asked');
      if (!(await signPayloadWithPasskey(new Uint8Array(tx.hash())))) throw new PasskeyCeremonyError('cancelled', PASSKEY_CANCELLED_MESSAGE);
    }
    tellPasskey('approved');
    tx.sign(getFeePayerKeypair());
    return { hash: await submitClassic(new Horizon.Server(horizonUrl), tx), value: undefined };
  });
