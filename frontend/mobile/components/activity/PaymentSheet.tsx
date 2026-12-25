import { StyleSheet, View } from 'react-native';

import { useReverseName } from '../../hooks/useReverseName';
import type { TxRecord } from '../../lib/activityFeed';
import { saysOf, wholeTime, type Names } from '../../lib/activityWords';
import type { VeilNetworkName } from '../../lib/network';
import { linkTo } from '../../services/act';
import { Address, Figure, LedgerLink, Line, Sheet, useMeasures, Words } from '../kit';

/** One payment, opened: the sum, with whom, when, and where anybody can look it up. */
export function PaymentSheet({ tx, visible, onClose, names, network, hidden }: { /** Kept while the sheet goes down. */ tx: TxRecord | null; visible: boolean; onClose: () => void; names: Names; network: VeilNetworkName; hidden?: boolean }) {
  const { small } = useMeasures();
  const plain = tx ? saysOf(tx, names, network) : null;
  const { name } = useReverseName(plain?.who?.address ?? '');
  if (!tx || !plain) return null;
  const said = name ? saysOf(tx, names, network, name) : plain;
  const { who, other } = said;
  return (
    <Sheet visible={visible} onClose={onClose} title={said.name} on={said.gain ? 'teal' : 'paper'} testID="payment">
      <Figure size={small ? 72 : 88} unit={said.unit} style={styles.sum}>
        {hidden ? '••••' : said.sum}
      </Figure>
      {other ? <Line first name={other.name} value={hidden ? '••••' : other.value} /> : null}
      {said.about && !who ? <Line first={!other} name={said.kind === 'DeFi' ? 'Where' : 'What'} value={said.about} /> : null}
      {who && said.about.startsWith('Their own') ? <Line first name="Paid to" value={said.about} /> : null}
      <Line first={!other && !said.about} name="When" value={wholeTime(tx.timestamp)} />
      {tx.memo ? <Line name="Message" value={tx.memo} /> : null}
      {who ? (
        <View style={styles.who}>
          <Words as="label" muted style={styles.label}>
            {who.label}
          </Words>
          <Address label={who.label}>{who.address}</Address>
        </View>
      ) : null}
      <LedgerLink link={linkTo(network, tx.hash ?? null)} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  sum: { marginTop: 6, marginBottom: 10 },
  who: { paddingTop: 12, paddingBottom: 6, gap: 6 },
  label: { fontFamily: 'Inter_400Regular' },
});
