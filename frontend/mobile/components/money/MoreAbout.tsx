import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import * as Linking from 'expo-linking';

import { linkTo } from '../../services/act';
import { removeAddress, renameAddress, type DepositsNow } from '../../services/deposits';
import { Button, Field, Note, Pair, Row, Sheet, SmallButton, Words, sayBriefly, short } from '../kit';
import { Facts, GOOD_TO_KNOW } from './GoodToKnow';
import { readList, saveList } from './listFile';
import type { One } from './people';
import { sum, when } from './words';

const SHOWN = 5;

/** The rest of one person: what came in, another name, off the list; and the whole list as a file. */
export function MoreAbout({ one, network, onClose, onChanged }: { one: One | null; network: DepositsNow['network']; onClose: () => void; onChanged: () => void }) {
  const [last, setLast] = useState(one);
  // The words stay while the sheet goes down.
  if (one && one !== last) setLast(one);
  const [name, setName] = useState('');
  const [trouble, setTrouble] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [facts, setFacts] = useState(false);
  const of = useRef<string | null>(null);
  const id = one?.address.id ?? null;
  useEffect(() => {
    if (id && of.current !== id) {
      setName(one!.address.name);
      setTrouble(null);
      setSure(false);
      setFacts(false);
    }
    of.current = id;
  }, [id, one]);
  if (!last) return null;
  const { address, cameIn } = last;
  const came = [...cameIn.deposits, ...cameIn.others].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const rename = async () => {
    const done = await renameAddress(address.id, name).catch(() => null);
    if (!done?.ok) return setTrouble(done?.reason ?? 'That did not work just now. Try again in a moment.');
    onChanged();
    onClose();
  };
  const remove = async () => {
    await removeAddress(address.id).catch(() => undefined);
    onChanged();
    onClose();
    sayBriefly(`${address.name} is off your list.`);
  };
  return (
    <Sheet visible={!!one} onClose={onClose} title={facts ? GOOD_TO_KNOW : sure ? `Take ${address.name} off your list?` : address.name} testID="more-about">
      {facts ? (
        <Facts network={network} />
      ) : sure ? (
        <>
          <Words style={styles.words}>The address can still be paid, and the money still comes to your spending account. Veil no longer shows it under this name.</Words>
          <Pair>
            <Button label="Keep it" outline onPress={() => setSure(false)} testID="remove-keep" />
            <Button label="Take it off" onPress={() => void remove()} testID="remove-yes" />
          </Pair>
        </>
      ) : (
        <>
          {came.slice(0, SHOWN).map((deposit, i) => {
            const link = linkTo(network, deposit.txHash);
            return (
              <Row
                key={deposit.eventId}
                first={!i}
                name={`+${sum(deposit.amount, deposit.asset)}`}
                detail={`From ${short(deposit.from)}. ${when(Date.parse(deposit.at))}`}
                onPress={link ? () => void Linking.openURL(link).catch(() => undefined) : undefined}
              />
            );
          })}
          <Field
            label="Its name"
            value={name}
            onChange={(next) => {
              setTrouble(null);
              setName(next);
            }}
            trouble={trouble}
            input={{ autoCapitalize: 'words', maxLength: 60 }} testID="rename-field"
            after={name.trim() && name.trim() !== address.name ? <SmallButton label="Save" onPress={() => void rename()} testID="rename-save" /> : null}
            style={styles.field}
          />
          <Row first name="Take it off the list" detail="It can still be paid" onPress={() => setSure(true)} testID="remove" />
          <ListRows onChanged={onChanged} />
          <Row name={GOOD_TO_KNOW} detail="Who sees what, and money without a name" onPress={() => setFacts(true)} testID="more-facts" />
        </>
      )}
    </Sheet>
  );
}

/** The list as a file: saving it and reading one back. */
export function ListRows({ onChanged, only }: { onChanged: () => void; /** There is nothing to save yet. */ only?: 'read' }) {
  const [said, setSaid] = useState<{ ok: boolean; words: string } | null>(null);
  const save = async () => {
    setSaid(null);
    await saveList().catch((error: unknown) => setSaid({ ok: false, words: error instanceof Error ? error.message : 'That did not work just now.' }));
  };
  const read = async () => {
    setSaid(null);
    const done = await readList().catch(() => ({ ok: false, words: 'This file could not be read.' }));
    if (!done) return;
    setSaid(done);
    if (done.ok) onChanged();
  };
  return (
    <View>
      {only ? null : <Row name="Save the list to a file" detail="The names are on this phone and nowhere else" onPress={() => void save()} testID="list-save" />}
      <Row name="Read a saved list" detail={only ? 'The names are back here at once. The money does not depend on them' : 'What is missing here is added'} onPress={() => void read()} testID="list-read" />
      {said ? <Note tone={said.ok ? 'good' : 'bad'} style={styles.said} testID="list-said">{said.words}</Note> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  words: { marginTop: 8, marginBottom: 18 },
  field: { marginTop: 12, marginBottom: 6 },
  said: { marginTop: 10 },
});
