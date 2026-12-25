/**
 * Network: what is stored here for the wallet of this money, whether its passkey still
 * answers, the addresses the app talks to, and on the test network more test money.
 * Which money is used is chosen at the top of Settings, and only there.
 */
import { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';

import { Button, Line, Note, Words } from '../../components/kit';
import { Group, Page, Text } from '../../components/settings/parts';
import { useNetwork } from '../../hooks/useNetwork';
import { explorerAddressUrl, getContractEntries, openExternalUrl } from '../../lib/about';
import { getFeePayerAddress } from '../../lib/activity';
import { fundWithFriendbot } from '../../lib/classicWallet';
import { errorMessage } from '../../lib/errorMessage';
import { describeMissingConfig } from '../../lib/network';
import { requirePasskey } from '../../lib/passkey';
import { redactEndpoint } from '../../lib/redactEndpoint';
import { getPasskeyId, getPasskeyPublicKey, getSignerSecret, getWalletAddress } from '../../lib/walletStore';

type Said = { good: boolean; words: string } | null;
const cut = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

export default function NetworkScreen() {
  const { network, networkName } = useNetwork();
  const missing = describeMissingConfig(network);
  const [address, setAddress] = useState<string | null>(null);
  // Whether each part is there, never what it is.
  const [parts, setParts] = useState<[name: string, there: boolean][] | null>(null);
  const [busy, setBusy] = useState<null | 'passkey' | 'fund'>(null);
  const [said, setSaid] = useState<Said>(null);

  useEffect(() => {
    let gone = false;
    setParts(null);
    void Promise.all([getWalletAddress().catch(() => null), getPasskeyId().catch(() => null), getPasskeyPublicKey().catch(() => null), getSignerSecret().catch(() => null)]).then(
      ([wallet, id, key, signer]) => {
        if (gone) return;
        setAddress(wallet);
        setParts([
          ['Address of the wallet', !!wallet],
          ['Passkey', !!id],
          ['Public key of the passkey', !!key],
          ['Key of the spending account', !!signer],
        ]);
      },
    );
    return () => {
      gone = true;
    };
  }, [networkName]);

  // What is stored cannot say whether the phone still has the passkey. Only asking it can.
  const askPasskey = async () => {
    setBusy('passkey');
    setSaid(null);
    try {
      await requirePasskey();
      setSaid({ good: true, words: 'The passkey answers on this phone.' });
    } catch (e) {
      setSaid({ good: false, words: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  const fund = async () => {
    setBusy('fund');
    setSaid(null);
    // The spending account and the wallet itself, when it is one of each.
    const spending = await getFeePayerAddress().catch(() => null);
    const both = [...new Set([spending, address].filter((a): a is string => !!a))];
    const done = await Promise.all(both.map((one) => fundWithFriendbot(one)));
    setBusy(null);
    setSaid(
      done.some(Boolean)
        ? { good: true, words: 'Test money is on its way. It has no value.' }
        : { good: false, words: 'No test money came just now. The network gives it out slowly. Try again in a few minutes.' },
    );
  };

  const hasPasskey = !!parts?.find(([name]) => name === 'Passkey')?.[1];
  const test = networkName === 'testnet' && !!network.friendbotUrl;
  return (
    <Page
      title="Network"
      testID="network-screen"
      foot={
        !test && !hasPasskey ? undefined : <>
          {said ? (
            <Note tone={said.good ? 'good' : 'bad'} style={styles.said} testID="network-said">
              {said.words}
            </Note>
          ) : null}
          {test ? (
            <Button label={busy === 'fund' ? 'Asking for it' : 'Get test money'} busy={busy === 'fund'} disabled={!address || busy === 'passkey'} onPress={fund} testID="network-fund" />
          ) : hasPasskey ? (
            <Button label={busy === 'passkey' ? 'Waiting for your passkey' : 'Ask my passkey'} busy={busy === 'passkey'} onPress={askPasskey} testID="network-passkey" />
          ) : null}
        </>
      }
    >
      <Text>{networkName === 'mainnet' ? 'This is Stellar with real money.' : 'This is Stellar’s test network. Its money has no value.'} Change it at the top of Settings.</Text>

      <Group>On this phone</Group>
      {parts?.map(([name, there], i) => <Line key={name} first={i === 0} name={name} value={there ? 'There' : 'Missing'} />)}
      {test && hasPasskey ? <Button label={busy === 'passkey' ? 'Waiting for your passkey' : 'Ask my passkey'} outline busy={busy === 'passkey'} disabled={busy === 'fund'} onPress={askPasskey} style={styles.ask} testID="network-passkey" /> : null}

      <Group>Where Veil asks</Group>
      {/* Without what follows the host: such an address can hold a key. */}
      <Line first name="Contracts" value={host(redactEndpoint(network.rpcUrl))} />
      <Line name="Ledger" value={host(network.horizonUrl)} />

      <Group>Contracts</Group>
      {getContractEntries(address, network)
        .filter((entry) => !!entry.address)
        .map((entry, i) => {
          const url = explorerAddressUrl(entry.address, network);
          return <Line key={entry.key} first={i === 0} name={entry.label} value={cut(entry.address as string)} mono onPress={url ? () => void openExternalUrl(url) : undefined} />;
        })}

      {missing.length > 0 ? (
        <Words as="detail" muted style={styles.ask}>
          {`This build has no ${missing.join(' and ')} for ${network.displayName}, so some things fail here.`}
        </Words>
      ) : null}
    </Page>
  );
}

const host = (url: string): string => url.replace(/^https?:\/\//, '').replace(/\/.*$/, '') || 'Not set';

const styles = StyleSheet.create({ said: { marginBottom: 12 }, ask: { marginTop: 14 } });
