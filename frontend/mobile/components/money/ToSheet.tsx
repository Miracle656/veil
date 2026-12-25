import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import type { Contact } from '../../hooks/useContacts';
import { readTo, type Asked, type Recipient, type To } from '../../services/send';
import { Button, Field, Icon, Note, Pair, Reading, Row, Shape, Sheet, TextLink, Words, short, useMeasures } from '../kit';
import { usePhotoCode } from './photo';

/** As many as fit above the buttons; typing finds the rest. */
const SHOWN = 5;

/**
 * Who is it for? Somebody from the contacts, or an address, a name or a pay link that
 * is typed, pasted, scanned or in a photo. What was typed is read as one types, and a
 * name says whose address it is before it is used.
 */
export function ToSheet({ visible, onClose, onReady, onScan, contacts, now, first }: {
  visible: boolean;
  onClose: () => void;
  onReady: (to: Recipient, asked: Asked) => void;
  onScan: () => void;
  contacts: Contact[];
  /** The address that is chosen already. */
  now: string | null;
  /** What to begin with: a link or a code that was refused, with its reason. */
  first?: string;
}) {
  const { narrow, large } = useMeasures();
  const { reader, can, read: readPhoto } = usePhotoCode();
  const [typed, setTyped] = useState('');
  const [read, setRead] = useState<{ of: string; to: To } | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible && !wasVisible.current) {
      setTyped(first ?? '');
      setRead(null);
      setTrouble(null);
    }
    wasVisible.current = visible;
  }, [visible, first]);

  const text = typed.trim();
  useEffect(() => {
    if (!text) return;
    let here = true;
    // A name asks a server, so not at each letter.
    const timer = setTimeout(() => void readTo(text).then((to) => here && setRead({ of: text, to })), text.includes('*') ? 400 : 0);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [text]);

  const it = read?.of === text ? read.to : null;
  const looking = !!text && text.includes('*') && !it;
  const found = contacts.filter(({ name, address }) => !text || name.toLowerCase().includes(text.toLowerCase()) || address.toLowerCase().startsWith(text.toLowerCase())).slice(0, SHOWN);
  const why = it?.is === 'no' ? it.why : it?.is === 'unfinished' && text.length > 12 && !found.length ? 'Enter a whole Stellar address, a pay link or a name*domain.' : null;

  /** From a paste, a code or a photo: used at once when it is right, else it stays in the field with the reason. */
  const take = async (from: string) => {
    setTrouble(null);
    const to = await readTo(from);
    if (to.is === 'ready') return onReady(to.to, to.asked);
    setTyped(from.trim());
  };
  const paste = async () => {
    const from = await Clipboard.getStringAsync().catch(() => '');
    if (from.trim()) await take(from);
    else setTrouble('There is nothing to paste yet. Copy the address first.');
  };
  const photo = async () => {
    setTrouble(null);
    try {
      const from = await readPhoto();
      if (from) await take(from);
    } catch (error) {
      setTrouble(error instanceof Error ? error.message : null);
    }
  };
  const ready = it?.is === 'ready' ? it : null;
  return (
    <Sheet visible={visible} onClose={onClose} title="Who is it for?" testID="to-sheet">
      <Field
        label="Address, pay link or name"
        placeholder="Address, link or name"
        value={typed}
        onChange={(next) => {
          setTrouble(null);
          setTyped(next);
        }}
        trouble={why}
        mono={/^[GCMW][A-Z2-7]{8,}$/.test(text)}
        input={{ returnKeyType: 'done', onSubmitEditing: () => ready && onReady(ready.to, ready.asked) }} testID="send-recipient"
        style={styles.field}
      />
      {looking ? (
        <Reading>
          <Shape width="60%" />
        </Reading>
      ) : null}
      {ready ? (
        <View style={styles.found}>
          <Words as="detail" muted live testID="to-found">
            {saysOf(ready.to)}
          </Words>
          <Button label="Use it" onPress={() => onReady(ready.to, ready.asked)} testID="to-use" />
        </View>
      ) : (
        <>
          {found.map(({ id, name, address }, i) => (
            <Row
              key={id}
              first={!i}
              name={name}
              detail={short(address)}
              arrow={false}
              right={address === now ? <Icon name="check" size={22} weight={2.3} /> : undefined}
              label={`${name}, ${short(address)}${address === now ? '. Chosen' : ''}`}
              onPress={() => void take(address)}
              testID={`contact-${id}`}
            />
          ))}
          {!contacts.length && !text ? (
            <Words as="detail" muted style={styles.none}>
              You have no contacts yet. Paste an address, or scan its code.
            </Words>
          ) : null}
          {trouble ? <Note tone="bad">{trouble}</Note> : null}
          <Pair style={styles.pair}>
            <Button label="Paste" outline onPress={() => void paste()} testID="to-paste" />
            <Button label={narrow && large ? 'Scan' : 'Scan a code'} spoken="Scan a code" onPress={onScan} testID="to-scan" />
          </Pair>
          {can ? <TextLink label="Code from a photo" onPress={() => void photo()} style={styles.photo} testID="to-photo" /> : null}
          {reader}
        </>
      )}
    </Sheet>
  );
}

/** What was read, in a sentence, before it is used. */
function saysOf({ address, kind, name, behind }: Recipient): string {
  if (name) return `${name} is ${short(address)}.`;
  if (kind === 'numbered') return `This address has a number in it, so that they know who paid. It pays ${behind ? short(behind) : 'its wallet'}. You need no memo.`;
  if (kind === 'contract') return 'This is the address of a wallet’s contract. An exchange never gives you one like this.';
  return `This is a Stellar address: ${short(address)}.`;
}

const styles = StyleSheet.create({
  field: { marginTop: 12, marginBottom: 6 },
  found: { gap: 14, paddingTop: 8 },
  none: { paddingVertical: 12 },
  pair: { marginTop: 10 },
  photo: { alignSelf: 'center', marginTop: 4 },
});
