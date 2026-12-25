import { StyleSheet, View } from 'react-native';

import { coinKey } from '../../services/send';
import { Coin, Icon, Press, Row, Sheet, SmallButton, Words, short, useGround } from '../kit';

export interface Choice {
  code: string;
  issuer: string | null;
  name: string;
  /** What there is of it, as it is written, or null when that is not known. */
  has: string | null;
}

/** The coin beside "Amount". With one coin there is nothing to choose, and it is not a button. */
export function CoinButton({ code, onPress, label, testID }: { code: string; onPress?: () => void; label: string; testID?: string }) {
  const ground = useGround();
  if (!onPress) {
    return (
      <View style={styles.button} accessible accessibilityLabel={code}>
        <Coin code={code} size={24} />
        <Words as="smallButton">{code}</Words>
      </View>
    );
  }
  return (
    <Press onPress={onPress} label={`${label}: ${code}`} hint="Choose another coin" style={[styles.button, styles.edge, { borderColor: ground.outline }]} testID={testID}>
      <Coin code={code} size={24} />
      <Words as="smallButton">{code}</Words>
      <Icon name="down" size={18} weight={2} />
    </Press>
  );
}

/** Which coin. The issuer stands beside a coin, because two can have the same name. */
export function CoinSheet({ visible, onClose, title, coins, picked, onPick }: { visible: boolean; onClose: () => void; title: string; coins: Choice[]; picked: string | null; onPick: (key: string) => void }) {
  return (
    <Sheet visible={visible} onClose={onClose} title={title} testID="coin-sheet">
      <View style={styles.list}>
        {coins.map((coin, i) => {
          const key = coinKey(coin);
          return (
            <Row
              key={key}
              first={!i}
              left={<Coin code={coin.code} />}
              name={coin.code}
              detail={coin.issuer ? `${coin.name === coin.code ? 'Issued by' : `${coin.name}, from`} ${short(coin.issuer)}` : coin.name}
              label={`${coin.code}. ${coin.name}${coin.has === null ? '' : `. ${coin.has}`}${key === picked ? '. Chosen' : ''}`}
              right={
                <View style={styles.right}>
                  {coin.has === null ? null : <Words as="name" num>{coin.has}</Words>}
                  <View style={styles.tick}>{key === picked ? <Icon name="check" size={22} weight={2.3} /> : null}</View>
                </View>
              }
              arrow={false}
              onPress={() => onPick(key)}
              testID={`coin-${coin.code}`}
            />
          );
        })}
      </View>
      <SmallButton label="Close" outline onPress={onClose} style={styles.close} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  edge: { borderRadius: 48, borderWidth: 1.5, paddingLeft: 18, paddingRight: 18 },
  list: { marginTop: 4 },
  right: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tick: { width: 22 },
  close: { marginTop: 14 },
});
