/**
 * What an app that is open inside Veil asks for, and the answer.
 *
 * Three things it never does:
 *
 * - It never shows only what the page calls itself. A page can call itself anything,
 *   so its address is always beside the name.
 * - It never calls something harmless that it could not read (components/apps/Asked.tsx).
 * - It never says that approving is the signature. It lets Veil ask the phone to sign;
 *   the passkey is a second step.
 */
import { useState } from 'react';
import { StyleSheet } from 'react-native';

import type { PermissionRequest } from '../lib/dappBridge';
import { Asked, useSeen } from './apps/Asked';
import { Button, Sheet, Words } from './kit';

export type DappApprovalModalProps = {
  /** The request being approved, or null for none. */
  request: PermissionRequest | null;
  /** The network it would be signed for, shown so that the wrong one is seen. */
  networkName: string;
  /** The answer. The caller gives it to the page. */
  onDecision: (approved: boolean) => void;
};

export function DappApprovalModal({ request, networkName, onDecision }: DappApprovalModalProps) {
  // The sheet still has its words while it goes down.
  const [last, setLast] = useState(request);
  if (request && request !== last) setLast(request);
  const seen = useSeen(request);
  const [answered, setAnswered] = useState<PermissionRequest | null>(null);
  const answer = (yes: boolean) => {
    // One answer for each request, and a yes only to one that was there to be read.
    if (!request || answered === request || (yes && !seen())) return;
    setAnswered(request);
    onDecision(yes);
  };

  const signs = last?.scope === 'transaction_signing';
  const site = last?.origin.replace(/^https:\/\//, '') ?? '';
  return (
    // Closing it in any way is a no, never a request that stays open.
    <Sheet visible={!!request} onClose={() => answer(false)} title={signs ? 'Sign this?' : 'Show it your address?'} testID="dapp-approval-modal">
      {last ? (
        <>
          <Words style={styles.who}>{signs ? `${last.name || site} asks for your signature.` : `${last.name || site} asks for your address and the network you are on.`}</Words>
          <Words as="label" style={styles.site} testID="dapp-approval-origin">
            {last.origin}
          </Words>
          {signs ? <Asked details={last.details} network={networkName} testID="dapp-approval-details" /> : null}
          <Words as="detail" muted style={styles.note}>
            {signs
              ? `${last.grantedAt !== null ? 'You let this site ask, and you still see every request. ' : ''}After this your phone asks for your passkey.`
              : 'It can see what is in this wallet, as everybody can who knows the address. It cannot move anything.'}
          </Words>
          <Button label={signs ? 'Approve' : 'Show it'} onPress={() => answer(true)} testID="dapp-approval-approve" />
          <Button label="No" outline onPress={() => answer(false)} style={styles.second} testID="dapp-approval-reject" />
        </>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  who: { marginTop: 10 },
  site: { marginTop: 4, marginBottom: 12 },
  note: { marginTop: 14, marginBottom: 18 },
  second: { marginTop: 10 },
});
