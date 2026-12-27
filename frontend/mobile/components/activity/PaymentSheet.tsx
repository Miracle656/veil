import { StyleSheet, View } from 'react-native';

import { useReverseName } from '../../hooks/useReverseName';
import type { TxRecord } from '../../lib/activityFeed';
import { amountWords, saysOf, wholeTime, type Names } from '../../lib/activityWords';
import { feeWords, orderFacts } from '../../lib/nairaWords';
import type { VeilNetworkName } from '../../lib/network';
import { isVeilFee } from '../../lib/platformFee';
import { linkTo } from '../../services/act';
import { Reference } from '../naira/parts';
import { Address, Figure, LedgerLink, Line, Sheet, useMeasures, Words } from '../kit';
import { useOrder } from './useOrder';

/** One payment, opened: the sum, with whom, when, and where anybody can look it up. */
export function PaymentSheet({ tx, visible, onClose, names, network, hidden }: { /** Kept while the sheet goes down. */ tx: TxRecord | null; visible: boolean; onClose: () => void; names: Names; network: VeilNetworkName; hidden?: boolean }) {
  const { small } = useMeasures();
  const plain = tx ? saysOf(tx, names, network) : null;
  const { name } = useReverseName(plain?.who?.address ?? '');
  const kept = useOrder(tx, names, visible);
  if (!tx || !plain) return null;
  const said = name ? saysOf(tx, names, network, name) : plain;
  const { who, other } = said;
  // The fee has the order of what it was for. Its own receipt says only that.
  const order = isVeilFee(tx) ? undefined : kept;
  // The ledger has it when the feed does; else the order kept what was signed.
  const fee = tx.veilFee ? `${amountWords(tx.veilFee.amount, tx.veilFee.asset)} ${tx.veilFee.asset}` : order && 'veilFee' in order && order.veilFee ? feeWords(order.veilFee, order.asset) : null;
  const { exchangeFee } = tx;
  const cover = (words: string) => (hidden ? '••••' : words);
  const lines: { name: string; value: string; testID?: string }[] = [
    ...(other ? [{ name: other.name, value: cover(other.value) }] : []),
    ...(order ? orderFacts(order).map(({ name, value, sum }) => ({ name, value: sum ? cover(value) : value, testID: `payment-${name}` })) : []),
    ...(said.about && !who && !order ? [{ name: said.kind === 'DeFi' ? 'Where' : 'What', value: said.about }] : []),
    ...(who && said.about.startsWith('Their own') ? [{ name: 'Paid to', value: said.about }] : []),
    ...(exchangeFee ? [{ name: 'Exchange fee', value: cover(`${amountWords(exchangeFee.amount, exchangeFee.asset)} ${exchangeFee.asset}, in what you gave`), testID: 'payment-exchange-fee' }] : []),
    ...(fee ? [{ name: 'Veil’s fee', value: cover(fee), testID: 'payment-fee' }] : []),
    { name: 'When', value: wholeTime(tx.timestamp) },
  ];
  return (
    <Sheet visible={visible} onClose={onClose} title={said.name} on={said.gain ? 'teal' : 'paper'} testID="payment">
      <Figure size={small ? 72 : 88} unit={said.unit} style={styles.sum}>
        {cover(said.sum)}
      </Figure>
      {lines.map((line, i) => <Line key={line.name} first={!i} {...line} />)}
      {order ? <Reference of={order.orderId} testID="payment-order" /> : null}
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
