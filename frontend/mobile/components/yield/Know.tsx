import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import type { PlaceLabel } from '../../services/yield';
import { Hairline, Press, Sheet, SmallButton, TextLink, Words } from '../kit';

const open = (url: string) => void Linking.openURL(url).catch(() => undefined);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "18 December 2026, 10:02 UTC": the same for whoever repeats the read. */
function utc(ms: number): string {
  const at = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}, ${two(at.getUTCHours())}:${two(at.getUTCMinutes())} UTC`;
}

/** What Veil says of a place, and every read that it rests on, for anybody to repeat. */
export function Know({ label, place, onClose }: { label: PlaceLabel | null; place: string; onClose: () => void }) {
  // Its words stay while it goes down.
  const [last, setLast] = useState(label);
  if (label && label !== last) setLast(label);
  return (
    <Sheet visible={label !== null} onClose={onClose} title={last?.title ?? ''} testID="know">
      {last ? (
        <View style={styles.body}>
          <Words as="detail" muted>{place}</Words>
          <Words>{last.text}</Words>
          <Words as="heading" style={styles.how}>How we know</Words>
          {last.reads.length === 0 ? <Words muted>Nothing was read for it.</Words> : null}
          {last.reads.map((read, i) => (
            <ReadDone key={`${i}${read.command}`} read={read} />
          ))}
          {last.working ? <Words as="detail" muted>{last.working}</Words> : null}
          {last.links.map((link) => (
            <TextLink key={link.url} label={link.title} icon="out" hint="Opens your browser" onPress={() => open(link.url)} />
          ))}
        </View>
      ) : null}
    </Sheet>
  );
}

/** One read: what was run or opened, and what came back. Long answers are cut until they are pressed. */
function ReadDone({ read }: { read: PlaceLabel['reads'][number] }) {
  const [whole, setWhole] = useState(false);
  const [copied, setCopied] = useState(false);
  const page = read.command.startsWith('https://');
  return (
    <View style={styles.read}>
      <Hairline />
      <View style={styles.across}>
        <Words as="label">{page ? 'Opened' : 'Ran'}</Words>
        <SmallButton label={copied ? 'Copied' : 'Copy'} outline spoken={`Copy the ${page ? 'address' : 'command'}`} onPress={() => void Clipboard.setStringAsync(read.command).then(() => setCopied(true), () => undefined)} />
      </View>
      <Words as="address" style={styles.code} lines={whole ? undefined : 4}>{read.command}</Words>
      <View style={styles.across}>
        <Words as="label">Returned</Words>
        <Words as="small" muted>{utc(read.at)}</Words>
      </View>
      <Press label={whole ? 'Show less of it' : 'Show all of it'} onPress={() => setWhole(!whole)} style={styles.answer}>
        <Words as="address" style={styles.code} lines={whole ? undefined : 4}>{read.returned}</Words>
      </Press>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12, paddingTop: 6 },
  how: { marginTop: 10 },
  read: { gap: 6 },
  across: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingTop: 8 },
  answer: { minHeight: 48 },
  code: { fontSize: 14, lineHeight: 20, letterSpacing: 0 },
});
