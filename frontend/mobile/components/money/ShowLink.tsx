import { Share, StyleSheet, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import { linkLines } from '../../lib/moneyLinkRules';
import type { MadeLink } from '../../services/moneyLink';
import { figure } from '../../services/send';
import { BLOCK_SIDE } from '../../theme/measures';
import { useBack } from '../naira/useBack';
import { Block, Button, Code, Figure, Head, Pair, Screen, Words, sayBriefly, useMeasures } from '../kit';

/** What the chat gets: one line for whoever reads it, and the link on a line of its own. */
const messageOf = ({ network, amount, coin, url }: MadeLink) => `${figure(amount)} ${coin}${network === 'testnet' ? ' of test money' : ''} for you. Open the link to take it.\n${url}`;

/** A money link to give away: the code to scan, the link to read, and the two ways to hand it over. */
export function ShowLink({ link, onBack }: { link: MadeLink; onBack: () => void }) {
  const { small } = useMeasures();
  useBack(onBack);
  const amount = figure(link.amount);
  const lines = linkLines(link.url);
  const copy = () => void Clipboard.setStringAsync(link.url).then(() => sayBriefly('The link is copied.'), () => sayBriefly('The link could not be copied. Share it instead.'));
  const share = () => void Share.share({ message: messageOf(link), title: `${amount} ${link.coin} on Veil` }).catch(() => undefined);
  return (
    <Screen testID="send-link-done" head={<Head title="Money link" onBack={onBack} />} footOn="teal" foot={<Pair><Button label="Copy it" icon="copy" outline onPress={copy} testID="send-link-copy" /><Button label="Share it" icon="share" onPress={share} testID="send-link-share" /></Pair>}>
      <Block on="teal">
        <Words as="heading">{'Anyone with this link can take it.'}</Words>
        <Figure size={small ? 80 : 120} unit={link.coin}>
          {amount}
        </Figure>
        {lines ? <Lines>{lines}</Lines> : null}
        {lines && link.note ? <Words as="detail" testID="send-link-with-note">{`With your note: “${link.note}”`}</Words> : null}
        <Code size={small ? 176 : 224} label="QR code of the link" style={styles.code} testID="send-link-qr">
          {link.url}
        </Code>
        <Words testID="send-link-once">Send it to one person only. You find it again under Money links.</Words>
      </Block>
    </Screen>
  );
}

/** The link on two lines, as large as the longer one allows. */
function Lines({ children }: { children: [page: string, code: string] }) {
  const { width, text } = useMeasures();
  const longest = Math.max(...children.map((line) => line.length));
  // Inconsolata: every letter is half as wide as the type is high, and a little air.
  const size = Math.min(22 * text, Math.floor((width - 2 * BLOCK_SIDE) / longest - 0.2) * 2);
  return (
    <View accessible accessibilityLabel="The link. Copy it or share it with the buttons below." style={styles.lines} testID="send-link-text">
      {children.map((line) => (
        <Words key={line} as="address" lines={1} maxFontSizeMultiplier={1} style={{ fontSize: size, lineHeight: size * 1.35 }}>
          {line}
        </Words>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({ code: { marginTop: 14, marginBottom: 16 }, lines: { marginTop: 4, marginBottom: 4 } });
