/**
 * The address book: people and their addresses, on this phone only. A tap opens one:
 * send to them, change them, take them out.
 */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Address, Button, Field, Head, Reading, Row, Screen, Shape, Sheet, short, TextLink, useGround, Words } from '../components/kit';
import { useContacts, type Contact } from '../hooks/useContacts';

type Open = null | { is: 'new' } | { is: 'one'; who: Contact } | { is: 'change'; who: Contact } | { is: 'remove'; who: Contact };

export default function ContactsScreen() {
  const router = useRouter();
  const { contacts, isLoaded, addContact, removeContact, updateContact } = useContacts();
  const [open, setOpen] = useState<Open>(null);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [trouble, setTrouble] = useState<{ name?: string; address?: string }>({});

  const type = (who?: Contact) => {
    setName(who?.name ?? '');
    setAddress(who?.address ?? '');
    setTrouble({});
    setOpen(who ? { is: 'change', who } : { is: 'new' });
  };
  const keep = () => {
    if (!name.trim()) {
      setTrouble({ name: 'Give them a name.' });
      return;
    }
    try {
      if (open?.is === 'change') updateContact(open.who.id, { name, address });
      else addContact(name, address);
      setOpen(null);
    } catch {
      setTrouble({ address: 'This is not a Stellar address. It starts with G or C and has 56 characters.' });
    }
  };

  const people = [...contacts].sort((a, b) => a.name.localeCompare(b.name));
  const typing = open?.is === 'new' || open?.is === 'change';
  return (
    <Screen testID="contacts-screen" head={<Head title="Address book" right={null} />} foot={<Button label="Add somebody" onPress={() => type()} testID="contacts-add" />}>
      <View style={styles.page}>
        {!isLoaded ? (
          <View testID="contacts-loading-state">
            <Reading>
              <Shape width={220} height={48} />
              <Shape width={260} height={48} />
            </Reading>
          </View>
        ) : people.length === 0 ? (
          <>
            <Words as="heading" style={styles.none}>
              Nobody yet
            </Words>
            <Words muted>Put in the people you pay often. Then you never have to paste an address again. The list stays on this phone.</Words>
          </>
        ) : (
          people.map((who, i) => (
            <Row key={who.id} first={i === 0} name={who.name} detail={short(who.address)} left={<Letter of={who.name} />} onPress={() => setOpen({ is: 'one', who })} testID={`contact-${who.id}`} />
          ))
        )}
      </View>

      <Sheet visible={open?.is === 'one'} onClose={() => setOpen(null)} title={open?.is === 'one' ? open.who.name : ''}>
        {open?.is === 'one' ? (
          <>
            <Address style={styles.address}>{open.who.address}</Address>
            <Button
              label={`Send to ${open.who.name}`}
              onPress={() => {
                const to = open.who.address;
                setOpen(null);
                router.push(`/send?to=${to}` as never);
              }}
              testID="contact-send"
            />
            <View style={styles.links}>
              <TextLink label="Change" onPress={() => type(open.who)} testID="contact-change" />
              <TextLink label="Take out" onPress={() => setOpen({ is: 'remove', who: open.who })} testID="contact-remove" />
            </View>
          </>
        ) : null}
      </Sheet>

      <Sheet visible={typing} onClose={() => setOpen(null)} title={open?.is === 'change' ? 'Change it' : 'Somebody new'}>
        <Field label="Name" value={name} onChange={setName} placeholder="Name" trouble={trouble.name} input={{ autoCapitalize: 'words', autoFocus: open?.is === 'new' }} style={styles.field} testID="contact-name" />
        <Field label="Address" value={address} onChange={(next) => setAddress(next.trim())} placeholder="Their address" mono trouble={trouble.address} input={{ autoCapitalize: 'characters' }} style={styles.field} testID="contact-address" />
        <Button label="Keep it" onPress={keep} style={styles.button} testID="contact-keep" />
      </Sheet>

      <Sheet visible={open?.is === 'remove'} onClose={() => setOpen(null)} title={open?.is === 'remove' ? `Take ${open.who.name} out?` : ''}>
        <Words style={styles.address}>Only the name and the address on this phone go. What you sent them stays as it is.</Words>
        <Button
          label="Take out"
          onPress={() => {
            if (open?.is === 'remove') removeContact(open.who.id);
            setOpen(null);
          }}
          testID="contact-remove-yes"
        />
        <Button label="Leave it" outline onPress={() => setOpen(null)} style={styles.second} />
      </Sheet>
    </Screen>
  );
}

/** The first letter of a name, where a coin would stand. */
function Letter({ of }: { of: string }) {
  const { pill } = useGround();
  return (
    <View style={[styles.letter, { backgroundColor: pill }]}>
      <Words as="label" maxFontSizeMultiplier={1}>
        {(of.trim()[0] ?? '?').toUpperCase()}
      </Words>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16 },
  none: { marginTop: 8, marginBottom: 8 },
  letter: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  address: { marginTop: 12, marginBottom: 20 },
  links: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 },
  field: { marginTop: 14 },
  button: { marginTop: 18 },
  second: { marginTop: 10 },
});
