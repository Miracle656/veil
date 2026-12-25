import { useReverseName } from '../../hooks/useReverseName';
import type { TxRecord } from '../../lib/activityFeed';
import { saysOf, whenWords, type Names } from '../../lib/activityWords';
import type { VeilNetworkName } from '../../lib/network';
import { Row } from '../kit';

/** One line of Activity: what it was, with whom, when, and the sum. Pressed, it opens. */
export function PaymentRow({ tx, names, network, first, hidden, withDay, of, onPress }: { tx: TxRecord; names: Names; network: VeilNetworkName; first?: boolean; hidden?: boolean; /** No heading says the day: the row does. */ withDay?: boolean; /** The coin whose page this is: its own sum is shown. */ of?: string; onPress: (tx: TxRecord) => void }) {
  const plain = saysOf(tx, names, network, null, of);
  // Veil's directory is asked only about somebody this phone has no name for.
  const { name } = useReverseName(plain.who && (plain.name === 'Sent' || plain.name === 'Received') ? plain.who.address : '');
  const said = name ? saysOf(tx, names, network, name, of) : plain;
  const sign = /^[+−]/.exec(said.sum)?.[0] ?? '';
  return (
    <Row
      first={first}
      arrow={false}
      name={said.name}
      detail={[said.about, whenWords(tx.timestamp, withDay)].filter(Boolean).join(' · ')}
      sum={hidden ? `${sign}••` : said.sum}
      unit={said.unit}
      gain={said.gain}
      label={hidden ? `${said.name}. ${said.about}. Amount hidden` : undefined}
      onPress={() => onPress(tx)}
      testID={`payment-${tx.id}`}
    />
  );
}
