import { errorMessage } from '../lib/errorMessage';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet } from 'react-native';

import { useWalletConnect } from '../hooks/useWalletConnect';
import { getNetwork } from '../lib/network';
import { registerPasskeySigner } from '../lib/passkey';
import { approveWalletConnectRequest, readWalletConnectRequest, rejectWalletConnectRequest, type RequestReading } from '../lib/walletConnect';
import { isUserRejection } from '../lib/walletConnectHelpers';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import { Asked, useSeen } from './apps/Asked';
import { Button, Note, Reading, Shape, Sheet, Words } from './kit';

/** What is on the sheet: what the request does, as read from the network, or why this wallet does not sign it. */
type AskedOf = { is: 'reading' } | { is: 'refused'; why: string } | RequestReading;
const READING: AskedOf = { is: 'reading' };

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

  // The signing pipeline asks for the passkey through an injected signer, so
  // register it for as long as an approval surface is mounted.
  useEffect(() => registerPasskeySigner(), []);

  // A new request must not inherit the previous one's error.
  useEffect(() => {
    setError(null);
  }, [request?.id, request?.topic]);

  // Read first. The sheet shows what was read, and only then has a yes.
  const [read, setRead] = useState<{ of: unknown; asked: AskedOf }>({ of: null, asked: READING });
  useEffect(() => {
    if (!request) return;
    let here = true;
    readWalletConnectRequest(request)
      .then((asked) => here && setRead({ of: request, asked }))
      .catch((e: unknown) => here && setRead({ of: request, asked: { is: 'refused', why: errorMessage(e) } }));
    return () => {
      here = false;
    };
  }, [request]);
  const asked = read.of === last ? read.asked : READING;
  const seen = useSeen(asked);

  const dappMetadata = useMemo(() => {
    if (!last?.topic) return null;
    return sessions.find((session) => session.topic === last.topic)?.peer ?? null;
  }, [last?.topic, sessions]);

  const handleApprove = useCallback(async () => {
    if (!request || asked.is === 'reading' || asked.is === 'refused' || !seen()) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await approveWalletConnectRequest(request, asked.is === 'call' ? asked.digest : undefined);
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
  }, [request, asked, seen]);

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
  const name = dappMetadata?.name;
  const signs = asked.is !== 'question';
  return (
    // Closing it in any way is a no.
    <Sheet visible={!!request} onClose={() => void handleReject()} held={isSubmitting} title={asked.is === 'refused' ? 'Veil does not sign this' : signs ? 'Sign this?' : 'Show it your address?'} testID="walletconnect-approval">
      {last ? (
        <>
          <Words style={styles.who}>
            {`${name || 'An app you connected to Veil'} asks for ${signs ? 'your signature' : 'your address and the network you are on'}.${name ? ' You connected it to Veil.' : ''}`}
          </Words>
          {/* Its address stands under the name it gives itself. */}
          {dappMetadata?.url ? (
            <Words as="label" style={styles.site}>
              {dappMetadata.url}
            </Words>
          ) : null}
          {asked.is === 'reading' ? (
            <Reading>
              <Shape width="80%" />
              <Shape />
              <Shape width="60%" />
            </Reading>
          ) : asked.is === 'refused' ? (
            <Note tone="bad" testID="walletconnect-refused">
              {asked.why}
            </Note>
          ) : asked.is === 'call' ? (
            <Asked details={asked.details} network={getNetwork().displayName} testID="walletconnect-details" />
          ) : null}
          <Words as="detail" muted style={styles.note}>
            {`${more > 0 ? `${more} more ${more === 1 ? 'request waits' : 'requests wait'} after this one. ` : ''}${asked.is === 'refused' ? 'Nothing was signed.' : signs ? 'After this your phone asks for your passkey.' : 'It can see what is in this wallet, as everybody can who knows the address. It cannot move anything.'}`}
          </Words>
          {error ? (
            <Note tone="bad" style={styles.no}>
              {error}
            </Note>
          ) : null}
          {asked.is === 'refused' ? null : (
            <Button
              label={isSubmitting ? 'One moment' : asked.is === 'reading' ? 'Reading what it asks for' : signs ? 'Approve' : 'Show it'}
              busy={isSubmitting || asked.is === 'reading'}
              onPress={() => void handleApprove()}
              testID="walletconnect-approve"
            />
          )}
          <Button label={asked.is === 'refused' ? 'Tell it no' : 'No'} outline disabled={isSubmitting} onPress={() => void handleReject()} style={styles.second} testID="walletconnect-reject" />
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
