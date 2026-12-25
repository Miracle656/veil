import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { DEPOSIT_ASSETS, keyOnlyHere, makeAddress, readPayableIn, type DepositAsset, type MadeAddress } from '../../services/deposits';
import { Button, Field, Note, Pill, Sheet, Words } from '../kit';
import { ListRows } from './MoreAbout';

/** Who is it for, and how much, if one wants to ask for a sum. It needs no passkey: an address is only written down. */
export function NewAddress({ visible, onClose, first, onRead, onMade }: { visible: boolean; onClose: () => void; /** The list is empty. */ first: boolean; /** A saved list was read. */ onRead: () => void; onMade: (made: Extract<MadeAddress, { ok: true }>) => void }) {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [asset, setAsset] = useState<DepositAsset>('XLM');
  const [can, setCan] = useState<DepositAsset[] | null>(null);
  const [onlyHere, setOnlyHere] = useState(false);
  const [making, setMaking] = useState(false);
  const [no, setNo] = useState<Extract<MadeAddress, { ok: false }> | null>(null);
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible && !wasVisible.current) {
      setName('');
      setAmount('');
      setAsset('XLM');
      setNo(null);
      void readPayableIn().then((now) => setCan(now.can)).catch(() => setCan(null));
      if (first) void keyOnlyHere().then(setOnlyHere).catch(() => undefined);
    }
    wasVisible.current = visible;
  }, [visible, first]);
  const make = async () => {
    setMaking(true);
    setNo(null);
    const made = await makeAddress({ name, asset: amount.trim() ? asset : null, amount: amount.trim() });
    setMaking(false);
    if (made.ok) onMade(made);
    else setNo(made);
  };
  const assets = can ? DEPOSIT_ASSETS.filter((code) => can.includes(code)) : [asset];
  return (
    <Sheet visible={visible} onClose={onClose} held={making} title="Who is it for?" testID="new-address">
      {first && onlyHere ? (
        <Note style={styles.note}>The key of your spending account is on this phone alone, and that is where the money lands. Save a copy of it in Settings.</Note>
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
  make: { marginTop: 14 },
  list: { marginTop: 10 },
});
