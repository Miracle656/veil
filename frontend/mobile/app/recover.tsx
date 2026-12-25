import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Block, Button, Field, Head, Line, Note, Row, Screen, short, TextLink, Words } from '../components/kit';
import {
  RECOVERY_TIMELOCK_SECONDS,
  createRecoverySigner,
  describeError,
  fetchWalletSigners,
  finalizeSignerRebind,
  getConfiguredRecoveryAddress,
  getPendingRecovery,
  isRecoveryUnlocked,
  isValidRecoveryAddress,
  isValidWalletAddress,
  listRecoveryServerUrls,
  requestSignerRebind,
  resolveRecoveryServers,
  walletHasSigner,
  clearPendingRecovery,
  type PendingRecovery,
  type RecoveryServer,
  type ResolvedRecoveryServers,
} from '../lib/recovery';
import { getNetworkName, setNetwork, type VeilNetworkName } from '../lib/network';
import { hexToUint8Array } from '../lib/webauthn';
import { setPasskeyCredential, setWalletAddress } from '../lib/walletStore';
import { otherNetwork, walletOn } from '../lib/whichWallet';

/**
 * Recovery screen (`/recover`) — the way back in after losing the device that
 * held the wallet's passkey.
 *
 * The wallet has no seed phrase, so nothing on this new device can authorize a
 * signer change on its own. Instead the SEP-30 recovery servers registered while
 * the wallet was healthy co-sign the contract's `request_recovery`, a fresh
 * passkey is created here to be the new signer, and the contract's 7-day timelock
 * runs before `finalize_recovery` installs it. The wait is the safety property,
 * not an inconvenience: it is the window in which an owner who still holds their
 * key can cancel a recovery they did not start.
 *
 * Ported from the web wallet's `app/recover/page.tsx`, which recovers a *known*
 * passkey by matching it against the wallet's on-chain signers. That path needs
 * no servers but also cannot help a user whose passkey is gone with the device,
 * which is what this screen is for.
 */

type Stage = 'wallet' | 'servers' | 'signer' | 'pending' | 'done';

type ServerDraft = { baseUrl: string; authToken: string };

export default function RecoverScreen() {
  const router = useRouter();
  const [stage, setStage] = useState<Stage>('wallet');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [walletInput, setWalletInput] = useState('');
  const [signerCount, setSignerCount] = useState<number | null>(null);

  const [drafts, setDrafts] = useState<ServerDraft[]>([]);
  const [newServerUrl, setNewServerUrl] = useState('');
  const [resolved, setResolved] = useState<ResolvedRecoveryServers | null>(null);
  const [recoveryAddress, setRecoveryAddress] = useState(getConfiguredRecoveryAddress());

  const [pending, setPending] = useState<PendingRecovery | null>(null);
  const [finalizedHash, setFinalizedHash] = useState<string | null>(null);

  // A recovery started on a previous launch outlives the app: pick it back up
  // rather than making the user start again from the address.
  useEffect(() => {
    let active = true;
    (async () => {
      const [stored, urls] = await Promise.all([getPendingRecovery(), listRecoveryServerUrls()]);
      if (!active) return;
      setDrafts(urls.map((baseUrl) => ({ baseUrl, authToken: '' })));
      if (stored) {
        setPending(stored);
        setWalletInput(stored.walletAddress);
        setRecoveryAddress(stored.recoveryAddress);
        setStage('pending');
      }
    })().catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const run = useCallback(async (label: string, task: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    setBusy(label);
    try {
      await task();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  }, []);

  // ── Step 1: the wallet ────────────────────────────────────────────────────

  function handleCheckWallet() {
    const walletAddress = walletInput.trim();
    if (!isValidWalletAddress(walletAddress)) {
      setError('This is not the address of a wallet. It starts with C and has 56 characters.');
      return;
    }

    void run('Looking for it', async () => {
      const signers = await fetchWalletSigners(walletAddress);
      setSignerCount(signers.length);
      setStage('servers');
    });
  }

  // ── Step 2: the recovery servers ──────────────────────────────────────────

  function handleAddServer() {
    const baseUrl = newServerUrl.trim().replace(/\/+$/, '');
    if (!baseUrl.startsWith('https://')) {
      setError('The address of a server starts with https://');
      return;
    }
    if (drafts.some((draft) => draft.baseUrl === baseUrl)) {
      setNewServerUrl('');
      return;
    }
    setError(null);
    setDrafts((current) => [...current, { baseUrl, authToken: '' }]);
    setNewServerUrl('');
  }

  function handleResolveServers() {
    if (drafts.length === 0) {
      setError('Put in one server at least.');
      return;
    }

    void run('Asking them', async () => {
      const result = await resolveRecoveryServers(
        walletInput.trim(),
        drafts.map((draft) => ({
          baseUrl: draft.baseUrl,
          authToken: draft.authToken.trim() || undefined,
        }))
      );
      setResolved(result);

      if (result.servers.length === 0) {
        setError('None of these servers knows this wallet. What each said stands above.');
        return;
      }
      // With one server the wallet's recovery key is that server's own signer;
      // with several it is the account they are all signers on, which the build
      // configures. Either way the user can correct it before anything is signed.
      if (!recoveryAddress) {
        setRecoveryAddress(result.servers[0]!.signerKey);
      }
    });
  }

  function handleContinue() {
    if (!isValidRecoveryAddress(recoveryAddress)) {
      setError('The recovery key is a Stellar address. It starts with G.');
      return;
    }
    setError(null);
    // A recovery already in flight must not start a second one — the contract
    // would reject it, and the passkey created for it would be orphaned.
    setStage(pending ? 'pending' : 'signer');
  }

  // ── Step 3: the new signer ────────────────────────────────────────────────

  function handleRequestRecovery() {
    const servers = resolved?.servers ?? [];
    if (servers.length === 0) {
      setError('No server answered. Go back and ask them again.');
      return;
    }

    void run('Your phone is making it', async () => {
      const signer = await createRecoverySigner(walletInput.trim());
      if (!signer) {
        setNotice('No passkey was made. Nothing was sent.');
        return;
      }

      setBusy('Asking the servers');
      const started = await requestSignerRebind({
        walletAddress: walletInput.trim(),
        recoveryAddress: recoveryAddress.trim(),
        servers,
        signer,
      });
      setPending(started);
      setStage('pending');
    });
  }

  // ── Step 4: finalize ──────────────────────────────────────────────────────

  function handleFinalize() {
    if (!pending) return;

    const servers: RecoveryServer[] = resolved?.servers ?? [];
    if (servers.length === 0) {
      setError(
        'Ask your servers once more, then finish.'
      );
      setStage('servers');
      return;
    }

    void run('Finishing', async () => {
      // It is finished on the money it was asked for.
      if (pending.network) await setNetwork(pending.network);
      const result = await finalizeSignerRebind({ pending, servers });

      // The contract is the authority on whether the rotation took effect, so ask
      // it rather than inferring success from a submitted transaction.
      const bound = await walletHasSigner(
        pending.walletAddress,
        hexToUint8Array(pending.publicKeyHex)
      );
      if (!bound) {
        throw new Error(
          'It went through, but the wallet does not list the new passkey yet. Wait a moment and try again.'
        );
      }

      // Adopt the recovered wallet as this device's wallet. Without this the
      // rebind is real on-chain but invisible to the app: the entry route reads
      // the address and passkey out of the secure store, finds neither, and
      // sends a user who has just recovered back to the welcome screen.
      await setWalletAddress(pending.walletAddress);
      await setPasskeyCredential(pending.credentialId, pending.publicKeyHex);

      setFinalizedHash(result.hash);
      setPending(null);
      setStage('done');
    });
  }

  function handleDiscardPending() {
    void run('Discarding', async () => {
      await clearPendingRecovery();
      setPending(null);
      setSignerCount(null);
      setResolved(null);
      setStage('wallet');
      setNotice('This phone has forgotten it. On the ledger it still runs.');
    });
  }

  // While one waits, the app stays on the money it is for. A wallet for the other money is a press away.
  const [other, setOther] = useState<VeilNetworkName | null>(null);
  useEffect(() => {
    let here = true;
    const next = otherNetwork(getNetworkName());
    void walletOn(getNetworkName())
      .then(async (has) => !has && (await walletOn(next)) && here && setOther(next))
      .catch(() => undefined);
    return () => {
      here = false;
    };
  }, []);
  const goToOther = (to: VeilNetworkName) =>
    void run('One moment', async () => {
      await setNetwork(to);
      router.replace('/');
    });

  const days = Math.round(RECOVERY_TIMELOCK_SECONDS / 86_400);
  const working = busy !== null;
  const answered = resolved !== null && resolved.servers.length > 0;
  const back = () => {
    if (stage === 'signer') setStage('servers');
    else if (stage === 'servers') setStage(pending ? 'pending' : 'wallet');
    else if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const next: Record<Stage, { label: string; disabled: boolean; go: () => void }> = {
    wallet: { label: 'Look for it', disabled: walletInput.length === 0, go: handleCheckWallet },
    servers: answered ? { label: 'Go on', disabled: false, go: handleContinue } : { label: 'Ask them', disabled: drafts.length === 0, go: handleResolveServers },
    signer: { label: 'Make a new passkey', disabled: false, go: handleRequestRecovery },
    pending: pending && isRecoveryUnlocked(pending) ? { label: 'Finish', disabled: false, go: handleFinalize } : { label: 'It has to wait', disabled: true, go: handleFinalize },
    done: { label: 'Open my wallet', disabled: false, go: () => router.replace('/') },
  };
  const { label, disabled, go } = next[stage];

  return (
    <Screen
      testID="recover-screen"
      keyboard
      head={<Head title="Recovery servers" right={null} onBack={back} />}
      footOn="sand"
      foot={
        <>
          {error || notice ? (
            <Note tone={error ? 'bad' : 'quiet'} style={styles.said} testID="recover-said">
              {error ?? notice}
            </Note>
          ) : null}
          <Button label={busy ?? label} busy={working} disabled={disabled} onPress={go} testID="recover-next" />
        </>
      }
    >
      <Words style={styles.lead}>
        {stage === 'done'
          ? 'It is yours again.'
          : `Services you chose while the wallet was well can let a new passkey in. It takes ${days} days, so that you can stop it from a phone that still has access, if it was not you.`}
      </Words>
      <Block>
        {stage === 'wallet' ? (
          <>
            <Words as="heading">Which wallet?</Words>
            <Field
              label="Address of the wallet"
              value={walletInput}
              onChange={(value) => {
                setWalletInput(value.trim());
                setError(null);
              }}
              placeholder="It starts with C"
              mono
              input={{ autoCapitalize: 'characters', editable: !working }}
              style={styles.field}
              testID="recover-wallet"
            />
            <Words as="detail" muted style={styles.under}>
              You find it on another phone where the wallet is open, in Settings under Ways back in, or in a recovery file.
            </Words>
          </>
        ) : null}

        {stage === 'servers' ? (
          <>
            <Line first name="Wallet" value={short(walletInput)} mono />
            {signerCount !== null ? <Line name="Passkeys on it now" value={String(signerCount)} /> : null}
            <Words as="heading" style={styles.more}>
              Your servers
            </Words>
            {drafts.length === 0 ? <Words muted>Put in the address of each server you signed up with.</Words> : null}
            {drafts.map((draft, index) => {
              const ready = resolved?.servers.find((server) => server.baseUrl === draft.baseUrl);
              const failed = resolved?.failures.find((failure) => failure.baseUrl === draft.baseUrl);
              return (
                <View key={draft.baseUrl}>
                  <Row first={index === 0} name={draft.baseUrl.replace(/^https:\/\//, '')} detail={ready ? 'It knows this wallet' : failed ? failed.message : 'Not asked yet'} />
                  <Field
                    label={`Pass from ${draft.baseUrl}`}
                    value={draft.authToken}
                    onChange={(value) => setDrafts((current) => current.map((item, i) => (i === index ? { ...item, authToken: value } : item)))}
                    placeholder="The pass it gave you, if any"
                    input={{ secureTextEntry: true, editable: !working }}
                  />
                </View>
              );
            })}
            <Field
              label="Address of another server"
              value={newServerUrl}
              onChange={setNewServerUrl}
              placeholder="https://"
              input={{ keyboardType: 'url', editable: !working }}
              style={styles.field}
              testID="recover-server"
            />
            <TextLink label="Add this server" onPress={handleAddServer} testID="recover-add" />
            {answered ? (
              <>
                <Field
                  label="Recovery key"
                  value={recoveryAddress}
                  onChange={(value) => {
                    setRecoveryAddress(value.trim());
                    setError(null);
                  }}
                  placeholder="It starts with G"
                  mono
                  input={{ autoCapitalize: 'characters', editable: !working }}
                  style={styles.field}
                  testID="recover-key"
                />
                <Words as="detail" muted style={styles.under}>
                  The address your wallet lets change its passkeys. The servers sign as this account.
                </Words>
              </>
            ) : null}
          </>
        ) : null}

        {stage === 'signer' ? (
          <>
            <Words as="heading">A new passkey</Words>
            <Line name="Now" value="This phone makes it" />
            <Line name="Then" value="Your servers ask for it" />
            <Line name={`After ${days} days`} value="It opens the wallet" />
            <Words as="detail" muted style={styles.under}>
              Until then nothing changes on this phone, and the old passkey still works.
            </Words>
          </>
        ) : null}

        {stage === 'pending' && pending ? (
          <>
            <Words as="heading">It is on its way</Words>
            <Line name="Wallet" value={short(pending.walletAddress)} mono />
            <Line name="Ready on" value={formatUnlock(pending.unlockAt)} />
            <Line name="Transaction" value={short(pending.txHash)} mono />
            {other ? <TextLink label={other === 'testnet' ? 'Use my test money meanwhile' : 'Use my real money meanwhile'} onPress={() => goToOther(other)} testID="recover-other" /> : null}
            <TextLink label="Ask the servers again" onPress={() => setStage('servers')} testID="recover-again" />
            <TextLink label="Forget it on this phone" onPress={handleDiscardPending} testID="recover-forget" />
          </>
        ) : null}

        {stage === 'done' ? (
          <>
            <Words as="heading">Your new passkey opens it</Words>
            <Words style={styles.field}>The phone you had before cannot sign for this wallet any more.</Words>
            {finalizedHash ? <Line name="Transaction" value={short(finalizedHash)} mono /> : null}
          </>
        ) : null}
      </Block>
    </Screen>
  );
}

/** "1 Jan 2027, 14:05", as this phone writes it. */
function formatUnlock(unlockAt: number): string {
  return new Date(unlockAt * 1_000).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 14 },
  said: { marginBottom: 12 },
  field: { marginTop: 14 },
  under: { marginTop: 10 },
  more: { marginTop: 18 },
});
