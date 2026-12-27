/**
 * Passkeys — the keys that can authorise this wallet on chain, and adding one.
 *
 * Adding a passkey here is NOT register(). The first version of this screen
 * called the SDK's register(), which overwrites the wallet address, credential
 * id and public key this device is bound to — repointing it at a new, empty
 * wallet and a different fee payer — and then failed anyway, because the SDK
 * sent a four-element signature where the contract requires five.
 *
 * Both halves are fixed underneath this screen:
 *
 *  - lib/addPasskeySigner creates the new credential under a fresh user handle,
 *    keeps it in its own store (lib/additionalSigners, guarded so it cannot
 *    write the primary binding), and submits `add_signer` approved by the
 *    existing passkey through the same five-element ceremony every spend uses.
 *  - The new key counts as added only once the wallet's on-chain signer list
 *    shows it. Until then it is listed as "not finished", with a way to finish.
 *
 * The other device then uses "Sign in with wallet address" and its new passkey.
 * The wallet contract stores one WebAuthn origin, so that device must run the
 * Veil app on the same platform as this one; the screen says so up front.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Button, Icon, Line, Note, Pair, Reading, Row, Sheet, SmallButton, Trouble, Words } from '../../components/kit';
import { Go, Group, Page, Text } from '../../components/settings/parts';
import { addPasskeySigner, finishPendingSigner } from '../../lib/addPasskeySigner';
import { forgetPendingSigner, listAdditionalSigners, type AdditionalSigner } from '../../lib/additionalSigners';
import { isWalletDeployed } from '../../lib/contractSpend';
import { isPasskeyCancellation, PasskeyCeremonyError, passkeyFailureMessage } from '../../lib/passkeyOutcome';
import { walletKind } from '../../lib/secretExport';
import { readSigners, type WalletSigner } from '../../lib/signers';
import { getPasskeyPublicKey, getWalletAddress } from '../../lib/walletStore';
import { say } from '../../services/say';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready' }
  /** No contract on chain yet, so there is no signer list to read. */
  | { kind: 'undeployed' }
  | { kind: 'error'; message: string };

type AddState =
  | { kind: 'idle' }
  /** The user has to read what adding does before it happens. */
  | { kind: 'confirm' }
  | { kind: 'working'; label: string }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string };

/** The two ends of a public key, to tell one from another. */
const shortKey = (key: string): string => (key.length > 12 ? `${key.slice(2, 8)}…${key.slice(-6)}` : key);

/** A failure message for the add flow; null when the user simply cancelled. */
function addFailure(error: unknown): string | null {
  // Only of the passkey itself is it known that nothing was sent. A request without an answer may have gone through.
  return error instanceof PasskeyCeremonyError || isPasskeyCancellation(error) ? passkeyFailureMessage(error) : say(error);
}

export default function PasskeysScreen() {
  const router = useRouter();
  const [address, setAddress] = useState<string | null>(null);
  const [signers, setSigners] = useState<WalletSigner[]>([]);
  const [saved, setSaved] = useState<AdditionalSigner[]>([]);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [add, setAdd] = useState<AddState>({ kind: 'idle' });
  const [thisDeviceKey, setThisDeviceKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      setSaved(await listAdditionalSigners().catch(() => []));
      const address = await getWalletAddress();
      setAddress(address);
      if (!address) {
        setState({ kind: 'error', message: 'There is no wallet on this phone yet.' });
        return;
      }
      // A bare key has no contract, and so no list of passkeys to read.
      if (walletKind(address) === 'keypair') {
        setSigners([]);
        setState({ kind: 'ready' });
        return;
      }
      if (!(await isWalletDeployed(address))) {
        setSigners([]);
        setState({ kind: 'undeployed' });
        return;
      }
      setSigners(await readSigners(address));
      setState({ kind: 'ready' });
    } catch (err) {
      setState({ kind: 'error', message: say(err) });
    }
  }, []);

  useEffect(() => {
    void load();
    void getPasskeyPublicKey()
      .then((key) => setThisDeviceKey(key?.toLowerCase() ?? null))
      .catch(() => undefined);
  }, [load]);

  const runAdd = useCallback(async () => {
    setAdd({ kind: 'working', label: 'Waiting for both passkeys' });
    try {
      const { signer } = await addPasskeySigner();
      setAdd(
        signer.status === 'active'
          ? { kind: 'done', message: 'The new passkey opens this wallet now. The address stays the same.' }
          : { kind: 'done', message: 'It is sent, and the wallet does not list it yet. Press “Finish” in a moment.' },
      );
    } catch (err) {
      const message = addFailure(err);
      setAdd(message === null ? { kind: 'idle' } : { kind: 'error', message });
    } finally {
      void load();
    }
  }, [load]);

  const runFinish = useCallback(
    async (credentialId: string) => {
      setAdd({ kind: 'working', label: 'Looking at the wallet' });
      try {
        const { signer } = await finishPendingSigner(credentialId);
        setAdd(
          signer.status === 'active'
            ? { kind: 'done', message: 'The new passkey opens this wallet now.' }
            : { kind: 'done', message: 'The wallet does not list it yet. Try again in a moment.' },
        );
      } catch (err) {
        const message = addFailure(err);
        setAdd(message === null ? { kind: 'idle' } : { kind: 'error', message });
      } finally {
        void load();
      }
    },
    [load],
  );

  const runForget = useCallback(
    async (credentialId: string) => {
      try {
        await forgetPendingSigner(credentialId);
        setAdd({ kind: 'idle' });
      } catch (err) {
        setAdd({ kind: 'error', message: say(err) });
      } finally {
        void load();
      }
    },
    [load],
  );

  const savedByKey = useMemo(() => new Map(saved.map((s) => [s.publicKey, s])), [saved]);
  const pending = saved.filter((s) => s.status === 'pending');
  const busy = add.kind === 'working';

  const kind = walletKind(address);
  return (
    <Page
      title="Passkeys"
      testID="passkeys-screen"
      foot={
        state.kind === 'ready' && kind !== 'keypair' ? (
          <>
            {add.kind === 'error' || add.kind === 'done' ? (
              <Note tone={add.kind === 'error' ? 'bad' : 'good'} style={styles.said} testID="passkeys-said">
                {add.message}
              </Note>
            ) : null}
            <Button label={add.kind === 'working' ? add.label : 'Add a passkey'} busy={busy} onPress={() => setAdd({ kind: 'confirm' })} testID="passkeys-add" />
          </>
        ) : undefined
      }
    >
      {kind === 'keypair' ? null : <Text>Each of these keys opens this wallet and signs for it.</Text>}
      {state.kind === 'loading' ? (
        <Reading />
      ) : state.kind === 'undeployed' ? (
        <>
          <Row first name="This phone" detail="It opens this wallet" left={<Icon name="agent" />} />
          <Text muted style={styles.more}>
            The wallet goes on the ledger with its first payment. After that you can add a second passkey here.
          </Text>
        </>
      ) : state.kind === 'error' ? (
        <Trouble again={() => void load()}>{state.message}</Trouble>
      ) : signers.length === 0 ? (
        <Text>{kind === 'keypair' ? 'This wallet is a bare key and has no passkey. Save its key under “Ways back in”.' : 'The wallet lists no passkey.'}</Text>
      ) : (
        signers.map((signer, i) => {
          const key = signer.publicKey.toLowerCase();
          const here = thisDeviceKey !== null && key === thisDeviceKey;
          return (
            <Row
              key={signer.index}
              first={i === 0}
              name={here ? 'This phone' : savedByKey.has(key) ? `Added from here, number ${signer.index}` : `Passkey number ${signer.index}`}
              detail={shortKey(signer.publicKey)}
              left={<Icon name="agent" />}
            />
          );
        })
      )}

      {pending.length > 0 ? (
        <>
          <Group>Not finished</Group>
          <Text muted>These were made, and the wallet does not list them yet, so they cannot sign. “Finish” looks first and never adds a key twice.</Text>
          {pending.map((signer) => (
            <View key={signer.credentialId} style={styles.waiting}>
              <Words as="address">{shortKey(signer.publicKey)}</Words>
              <Pair>
                <SmallButton label="Forget" outline disabled={busy} onPress={() => void runForget(signer.credentialId)} />
                <SmallButton label="Finish" disabled={busy} onPress={() => void runFinish(signer.credentialId)} />
              </Pair>
            </View>
          ))}
        </>
      ) : null}

      <Group>Beside the passkeys</Group>
      <Go first name="Spending account" detail="It pays the network’s fees and what you send" onPress={() => router.push('/settings/fee-payer')} testID="passkeys-spending" />
      <Go name="Several people approve" detail="Who has to sign, and how many of them" onPress={() => router.push('/multisig')} testID="passkeys-multisig" />

      <Sheet visible={add.kind === 'confirm'} onClose={() => setAdd({ kind: 'idle' })} title="A second passkey">
        <Words style={styles.body}>
          For another phone, a tablet or a security key, so that losing one does not lock you out. The passkey of this phone and the address of this wallet stay as they are.
        </Words>
        <Line first name="First" value="Say where to save it" />
        <Line name="Then" value="Approve with this phone" />
        <Line name="There" value="Sign in by the address" />
        <Words as="detail" muted style={styles.body}>
          The other device needs the Veil app, on the same kind of phone as this one. The website cannot sign for this wallet. A small network fee is paid from your spending account.
        </Words>
        <Button label="Add a passkey" onPress={() => void runAdd()} testID="passkeys-add-yes" />
      </Sheet>
    </Page>
  );
}

const styles = StyleSheet.create({
  said: { marginBottom: 12 },
  more: { marginTop: 10 },
  waiting: { gap: 8, paddingVertical: 10 },
  body: { marginTop: 10, marginBottom: 14 },
});
