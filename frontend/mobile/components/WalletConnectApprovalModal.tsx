import { errorMessage } from '../lib/errorMessage';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet } from 'react-native';

import { useWalletConnect } from '../hooks/useWalletConnect';
import { getNetwork } from '../lib/network';
import { registerPasskeySigner } from '../lib/passkey';
import { describeTransactionXdr, type RequestDetails } from '../lib/transactionRequestDetails';
import {
  approveWalletConnectRequest,
  rejectWalletConnectRequest,
  type WalletConnectRequest,
} from '../lib/walletConnect';
import { extractRequestXdr, isUserRejection } from '../lib/walletConnectHelpers';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import { Asked, useSeen } from './apps/Asked';
import { Button, Note, Sheet, Words } from './kit';

/**
 * Decode enough of the request for the user to judge it — the same decoder the
 * in-app dApp browser's approval sheet uses, so a request the user approves
 * through WalletConnect and through the injected provider are described by one
 * piece of code and read the same way. See `lib/transactionRequestDetails.ts`.
 */
function requestDetails(request: WalletConnectRequest | null): RequestDetails {
  const xdrString = request ? extractRequestXdr(request.params) : null;
  if (!xdrString) return { operationType: 'unknown', undecodable: true };
  return describeTransactionXdr(xdrString, getNetwork().networkPassphrase);
}

/**
 * The safety gate on WalletConnect: nothing a connected dApp asks for is signed
 * without the user seeing it and approving it here.
 *
 * Ported from `frontend/wallet/components/WalletConnectApprovalModal.tsx`.
 * Mount it once, high in the tree — it watches the pending-request queue in
 * `lib/walletConnect` and presents requests one at a time in arrival order.
 */
export function WalletConnectApprovalModal() {
  const { pendingRequests, sessions } = useWalletConnect();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const request = pendingRequests[0] ?? null;
  // The sheet still has its words while it goes down.
  const [last, setLast] = useState(request);
  if (request && request !== last) setLast(request);
  const seen = useSeen(request?.id);

  // The signing pipeline asks for the passkey through an injected signer, so
  // register it for as long as an approval surface is mounted.
  useEffect(() => registerPasskeySigner(), []);

  // A new request must not inherit the previous one's error.
  useEffect(() => {
    setError(null);
  }, [request?.id, request?.topic]);

  const details = useMemo(() => requestDetails(last), [last]);

  const dappMetadata = useMemo(() => {
    if (!last?.topic) return null;
    return sessions.find((session) => session.topic === last.topic)?.peer ?? null;
  }, [last?.topic, sessions]);

  const handleApprove = useCallback(async () => {
    if (!request || !seen()) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await approveWalletConnectRequest(request);
    } catch (approveError: unknown) {
      // A decline is a normal outcome: the dApp has already been told, and the
      // request has left the queue, so there is nothing to report. A passkey
      // ceremony the user closed is that same decline, and it is recognised by
      // its outcome rather than by any timeout wording.
      if (!isUserRejection(approveError) && !isPasskeyCancellation(approveError)) {
        const message =
          errorMessage(approveError);
        setError(message || 'That did not work just now. Nothing was signed.');
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [request, seen]);

  const handleReject = useCallback(async () => {
    if (!request) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await rejectWalletConnectRequest(request);
    } catch (rejectError: unknown) {
      const message = errorMessage(rejectError);
      setError(message || 'The app could not be told just now. Nothing was signed.');
    } finally {
      setIsSubmitting(false);
    }
  }, [request]);

  const more = pendingRequests.length - 1;
  return (
    // Closing it in any way is a no.
    <Sheet visible={!!request} onClose={() => void handleReject()} held={isSubmitting} title="Sign this?" testID="walletconnect-approval">
      {last ? (
        <>
          <Words style={styles.who}>{dappMetadata?.name ? `${dappMetadata.name} asks for your signature. You connected it to Veil.` : 'An app you connected to Veil asks for your signature.'}</Words>
          {/* Its address stands under the name it gives itself. */}
          {dappMetadata?.url ? (
            <Words as="label" style={styles.site}>
              {dappMetadata.url}
            </Words>
          ) : null}
          <Asked details={details} network={getNetwork().displayName} testID="walletconnect-details" />
          <Words as="detail" muted style={styles.note}>
            {`${more > 0 ? `${more} more ${more === 1 ? 'request waits' : 'requests wait'} after this one. ` : ''}After this your phone asks for your passkey.`}
          </Words>
          {error ? (
            <Note tone="bad" style={styles.no}>
              {error}
            </Note>
          ) : null}
          <Button label={isSubmitting ? 'One moment' : 'Approve'} busy={isSubmitting} onPress={() => void handleApprove()} testID="walletconnect-approve" />
          <Button label="No" outline disabled={isSubmitting} onPress={() => void handleReject()} style={styles.second} testID="walletconnect-reject" />
        </>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  who: { marginTop: 10 },
  site: { marginTop: 4, marginBottom: 12 },
  note: { marginTop: 14, marginBottom: 18 },
  no: { marginBottom: 12 },
  second: { marginTop: 10 },
});
