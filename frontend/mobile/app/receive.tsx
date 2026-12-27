import { useCallback, useEffect, useRef, useState } from 'react';
import { Share, StyleSheet, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { LargeCode } from '../components/money/LargeCode';
import { WHO_PAID, WhoPaid } from '../components/money/WhoPaid';
import { count } from '../components/money/people';
import { useDeposits } from '../components/money/useDeposits';
import { Address, Block, Button, Code, Deck, Head, Note, Reading, Screen, Shape, TextLink, Trouble, Words, sayBriefly, useDeckLink, useMeasures, type DeckHandle, LAYER, useLowest, useInFront } from '../components/kit';
import { enableUsdc } from '../lib/enableUsdc';
import { getFeePayerInfo } from '../lib/feePayerSource';
import { checkReceiveReadiness, type ReceiveReadiness } from '../lib/receiveReadiness';
import { resolveRequestedAsset } from '../lib/requestedAsset';
import { buildSep7PayUri } from '../lib/sep7';
import { spendingAccountWarning, type SpendingAccountWarning } from '../lib/spendingAccountWarning';
import { getWalletAddress } from '../lib/walletStore';
import { OnNetwork } from '../services/OnNetwork';
import { closed } from '../services/open';
import { whereImPaid } from '../services/read';
import { say } from '../services/say';
import { parseUnits } from '../services/send';
import { useRead } from '../services/useRead';
import { NETWORKS } from '../shared/lib/network';

const one = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] : value) ?? '';

export default function ReceiveRoute() {
  return <OnNetwork waiting={<Body address={null} network="testnet" code={null} asks={null} />}>{(network) => <Receive network={network} />}</OnNetwork>;
}

/** Your own code and address, and under it the card "Who paid?". */
function Receive({ network }: { network: 'mainnet' | 'testnet' }) {
  const { height, bottom, small } = useMeasures();
  const params = useLocalSearchParams<{ amount?: string; asset?: string; issuer?: string }>();
  const deck = useRef<DeckHandle>(null);
  useDeckLink(deck, 'card');
  const mine = useRead(whereImPaid);
  const paid = mine.is === 'ready' && mine.value.is !== 'none' ? mine.value : null;
  const address = paid?.address ?? null;
  /** A wallet whose spending account has no key on this phone: its own address is all there is to give. */
  const bare = paid?.is === 'wallet';
  // Both stand on the spending account.
  const open = !closed('deposits', network) && !bare;
  const deposits = useDeposits(open);

  // A link can ask for a set sum: then the code asks for it too, with the issuer of the coin.
  const code = one(params.asset);
  const known = code || one(params.issuer) ? resolveRequestedAsset(code, one(params.issuer) || undefined, network) : { ok: true as const, asset: null };
  const amount = parseUnits(one(params.amount)) === null ? '' : one(params.amount);
  const asks = known.ok && (amount || known.asset) ? `${amount ? `${amount} ` : ''}${known.asset?.code ?? 'XLM'}` : null;
  const uri = address && !bare && asks && known.ok ? buildSep7PayUri({ destination: address, ...(amount && { amount }), ...(known.asset && { assetCode: known.asset.code, assetIssuer: known.asset.issuer }), ...(network === 'testnet' && { networkPassphrase: NETWORKS.testnet.networkPassphrase }) }) : address;

  const body = <Body address={address} network={network} code={uri} asks={asks} trouble={mine.is === 'failed' ? mine : undefined} none={mine.is === 'ready' && !paid} bare={bare} card={open} />;
  if (!open) return body;
  return (
    <Deck
      ref={deck}
      top={height - bottom - (small ? 88 : 112)}
      cards={[
        {
          id: 'who',
          name: WHO_PAID,
          on: 'ink',
          line: 'Give each person their own address',
          fact: count(deposits.now?.addresses ?? []),
          screen: () => <WhoPaid now={deposits.now} refresh={deposits.refresh} />,
        },
      ]}
    >
      {body}
    </Deck>
  );
}

function Body({ address, network, code, asks, trouble, none, bare, card }: { address: string | null; network: 'mainnet' | 'testnet'; code: string | null; asks: string | null; trouble?: { message: string; again: () => void }; none?: boolean; bare?: boolean; card?: boolean }) {
  const { small, narrow, large: big } = useMeasures();
  const [large, setLarge] = useState(false);
  const front = useInFront();
  // The strip of "Who paid?" stands at the edge.
  useLowest(card && front ? 'ink' : null, LAYER.strips);
  const copy = async () => {
    if (!address) return;
    await Clipboard.setStringAsync(address);
    sayBriefly('Your address is copied.');
  };
  const share = () => address && void Share.share({ message: asks && code ? code : address }).catch(() => undefined);
  const buttons = (
    <View style={[styles.pair, narrow && styles.closer]}>
      <Button label={narrow && big ? 'Copy' : 'Copy address'} spoken="Copy address" icon="copy" disabled={!address} onPress={() => void copy()} style={[styles.copy, narrow && styles.slim]} testID="receive-copy" />
      <Button label="Share" icon="share" outline disabled={!address} onPress={share} style={[styles.share, narrow && styles.slim]} testID="receive-share" />
    </View>
  );
  return (
    <Screen testID="receive-screen" head={<Head title="Receive" />} clear={card ? (small ? 88 : 112) : undefined} footOn="sand" foot={card ? undefined : buttons}>
      <Block on="sand" style={card && styles.under}>
        {trouble ? (
          <Trouble again={trouble.again}>{trouble.message}</Trouble>
        ) : none ? (
          <Words>There is no wallet on this phone for this network yet. Open or make one first.</Words>
        ) : address && code ? (
          <>
            {bare ? null : <OnlyHere />}
            <Code onPress={() => setLarge(true)} testID="receive-qr">
              {code}
            </Code>
            <Address size={19} label="Your address" style={styles.address} testID="receive-address">
              {address}
            </Address>
            {bare ? <NoSpendingKey /> : null}
            <Words as="detail" muted>
              {`For ${network === 'mainnet' ? 'mainnet' : 'the test network'} only.${asks && !bare ? ` The code asks for ${asks}.` : ''}`}
            </Words>
            {bare ? null : <CanTake address={address} />}
          </>
        ) : (
          <Reading>
            <View style={styles.middle}>
              <Shape width={small ? 256 : 324} height={small ? 256 : 324} round={28} />
            </View>
            <Shape height={48} />
          </Reading>
        )}
        <View style={styles.grow} />
        {card ? buttons : null}
      </Block>
      <LargeCode visible={large} onClose={() => setLarge(false)} title="Your address" code={code ?? ''} />
    </Screen>
  );
}

/** Straight above the address that is given out: that it would be lost with this phone. It looks again each time the page comes to the front. */
function OnlyHere() {
  const router = useRouter();
  const [warning, setWarning] = useState<SpendingAccountWarning | null>(null);
  useFocusEffect(
    useCallback(() => {
      let here = true;
      Promise.all([getWalletAddress(), getFeePayerInfo()])
        .then(([wallet, info]) => here && setWarning(spendingAccountWarning(wallet, info?.source ?? null)))
        // What cannot be read says neither that it is safe nor that it is not.
        .catch(() => undefined);
      return () => {
        here = false;
      };
    }, []),
  );
  return warning ? <TextLink label={warning.level === 'danger' ? 'This address is not backed up. Secure it' : warning.title} onPress={() => router.push('/settings/recovery')} testID="receive-only-here" /> : null;
}

/** Said under the wallet's own address, which stands here only when there is no other. */
function NoSpendingKey() {
  const router = useRouter();
  return (
    <View testID="receive-no-key">
      <Words as="detail">This is the address of the wallet itself. Most apps and exchanges cannot pay it. This phone has no key for its spending account yet: sign in with your passkey to get one.</Words>
      <TextLink label="Sign in with my passkey" onPress={() => router.push('/login')} testID="receive-sign-in" />
    </View>
  );
}

/** Only when somebody would be refused: the account is not open yet, or was not told to hold USDC. Not known is not said. */
function CanTake({ address }: { address: string }) {
  const [ready, setReady] = useState<ReceiveReadiness | null>(null);
  const [doing, setDoing] = useState(false);
  const [no, setNo] = useState<string | null>(null);
  const look = useCallback(() => checkReceiveReadiness(address).then(setReady, () => undefined), [address]);
  useEffect(() => void look(), [look]);
  const turnOn = async () => {
    setDoing(true);
    setNo(null);
    try {
      await enableUsdc();
      sayBriefly('USDC can come in now.');
      await look();
    } catch (error) {
      setNo(say(error));
    } finally {
      setDoing(false);
    }
  };
  if (ready?.state === 'needs-account') return <Words as="detail">Nothing has come in yet. The first payment opens it, and has to be at least 1 XLM.</Words>;
  if (ready?.state !== 'needs-trustline') return null;
  return (
    <>
      <TextLink label={doing ? 'Turning USDC on' : 'It cannot take USDC yet. Turn it on'} hint="Keeps 0.5 XLM aside while it is on" onPress={doing ? undefined : () => void turnOn()} testID="receive-usdc" />
      {no ? <Note tone="bad" testID="receive-no">{no}</Note> : null}
    </>
  );
}

const styles = StyleSheet.create({
  // The sand goes on under the round corners of the card; the buttons end 20 above it.
  under: { marginBottom: -56, paddingBottom: 60 },
  address: { marginTop: 18, marginBottom: 8 },
  middle: { alignItems: 'center' },
  grow: { flexGrow: 1, minHeight: 12 },
  pair: { flexDirection: 'row', gap: 10 },
  closer: { gap: 8 },
  copy: { flex: 1.45 },
  share: { flex: 1 },
  slim: { paddingHorizontal: 8 },
});
