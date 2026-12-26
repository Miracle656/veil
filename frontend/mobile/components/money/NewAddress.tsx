import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';

import { DEPOSIT_ASSETS, keyMayBeLost, makeAddress, notOpenYet, paidInParts, readPayableIn, type DepositAsset, type DepositsNow, type MadeAddress } from '../../services/deposits';
import { Address, Button, Field, Note, Pair, Pill, Sheet, TextLink, Words, sayBriefly } from '../kit';
import { ListRows } from './MoreAbout';

/** Who is it for, and how much, if one wants to ask for a sum. It needs no passkey: an address is only written down. */
export function NewAddress({ visible, onClose, first, network, account, onRead, onMade }: { visible: boolean; onClose: () => void; network: DepositsNow['network']; /** The spending account, where the money lands. */ account: string | null; /** The list is empty. */ first: boolean; /** A saved list was read. */ onRead: () => void; onMade: (made: Extract<MadeAddress, { ok: true }>) => void }) {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [asset, setAsset] = useState<DepositAsset>('XLM');
  /** What the spending account takes now. Null while that is not known. */
  const [takes, setTakes] = useState<Awaited<ReturnType<typeof readPayableIn>> | null>(null);
  const [looking, setLooking] = useState(false);
  const [mayBeLost, setMayBeLost] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [no, setNo] = useState<Extract<MadeAddress, { ok: false }> | null>(null);
  const wasVisible = useRef(false);
  const router = useRouter();
  const look = useCallback(async () => {
    setLooking(true);
    setTakes(await readPayableIn().catch(() => null));
    setLooking(false);
  }, []);
  /** Another page, instead of this sheet: it would lie over it. */
  const go = (to: '/settings/recovery' | '/assets') => {
    onClose();
    router.push(to);
  };
  useEffect(() => {
    if (visible && !wasVisible.current) {
      setName('');
      setAmount('');
      setAsset('XLM');
      setNo(null);
      void look();
      void keyMayBeLost().then(setMayBeLost).catch(() => undefined);
    }
    wasVisible.current = visible;
  }, [visible, look]);
  const make = async () => {
    setMaking(true);
    setNo(null);
    const made = await makeAddress({ name, asset: amount.trim() ? asset : null, amount: amount.trim() });
    setMaking(false);
    if (made.ok) onMade(made);
    else setNo(made);
  };
  const assets = takes ? DEPOSIT_ASSETS.filter((code) => takes.can.includes(code)) : [asset];
  if (takes && !takes.open) {
    return (
      <Sheet visible={visible} onClose={onClose} title="Your spending account is not open yet" testID="new-address">
        <Words style={styles.note}>{notOpenYet(network)}</Words>
        {account ? <Address label="Your spending address" style={styles.address}>{account}</Address> : null}
        <Pair style={styles.make}>
          <Button label={looking ? 'Looking' : 'Look again'} busy={looking} outline onPress={() => void look()} testID="new-look" />
          <Button label="Copy it" spoken="Copy your spending address" disabled={!account} onPress={() => account && void Clipboard.setStringAsync(account).then(() => sayBriefly('Your address is copied.'))} testID="new-copy" />
        </Pair>
      </Sheet>
    );
  }
  const parts = amount ? paidInParts(network, asset, amount) : null;
  return (
    <Sheet visible={visible} onClose={onClose} held={making} title="Who is it for?" testID="new-address">
      {mayBeLost ? (
        <Note style={styles.note} below={<TextLink label="Secure it in Settings" onPress={() => go('/settings/recovery')} testID="new-secure" />} testID="new-key">{mayBeLost}</Note>
      ) : null}
      <Field label="Name. Only you see it" placeholder="A name, or an invoice" value={name} onChange={setName} trouble={no?.field === 'name' ? no.why : null} input={{ autoCapitalize: 'words', maxLength: 60, returnKeyType: 'next' }} testID="new-name" style={styles.first} />
      <Field
        label={`A sum in ${asset}, if you like`}
        placeholder={`Sum in ${asset}, if you like`}
        value={amount}
        onChange={(next) => setAmount(next.replace(',', '.'))}
        trouble={no?.field === 'amount' ? no.why : null}
        after={amount ? <Words as="name" style={styles.unit}>{asset}</Words> : null}
        input={{ keyboardType: 'decimal-pad' }} testID="new-amount"
        style={styles.second}
      />
      {assets.length > 1 ? <Pill options={assets} value={asset} onChange={setAsset} label="Paid in" style={styles.assets} /> : null}
      {parts ? <Words as="detail" style={styles.assets} live testID="new-parts">{parts}</Words> : null}
      {takes?.not.includes('USDC') ? (
        <View style={styles.assets} testID="new-missing">
          <Words as="detail">{`Your spending account takes XLM now. A payment in ${takes.not.join(' or ')} would be refused until you add it in Coins.`}</Words>
          <TextLink label="Add USDC in Coins" onPress={() => go('/assets')} testID="new-add-usdc" />
        </View>
      ) : null}
      {no && !no.field ? <Note tone="bad" style={styles.note}>{no.why}</Note> : null}
      <Button label={making ? 'Making it' : 'Make it'} busy={making} disabled={!name.trim()} onPress={() => void make()} style={styles.make} testID="new-make" />
      {/* For somebody who has saved a list. Only while there is no address here. */}
      {first ? (
        <View style={styles.list}>
          <ListRows only="read" onChanged={onRead} />
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  first: { marginTop: 12 },
  second: { marginTop: 10 },
  unit: { paddingRight: 10 },
  assets: { marginTop: 12, alignSelf: 'flex-start' },
  note: { marginTop: 12 },
  address: { marginTop: 14 },
  make: { marginTop: 14 },
  list: { marginTop: 10 },
});
