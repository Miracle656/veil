import { StyleSheet, View } from 'react-native';

import { ink } from '../../theme/grounds';
import { BLOCK_SIDE, SIDE, UNDER_BUTTON } from '../../theme/measures';
import { Button, On, Silver, useMeasures, useRolesOf, Words } from '../kit';
import { silverHigh, TopRow, UNDER_TOP_ROW } from './TopRow';

export const HOW = 'Your face, finger or phone’s PIN.';

/** The silver card with the money covered: four dots where the figure would be. */
export function SilverCover({ high }: { high: number }) {
  return (
    <Silver style={{ height: high }}>
      <View style={styles.line}>
        <Words as="label">Your money is covered</Words>
      </View>
      <View style={[styles.dots, { top: 56 + (high - 176) / 2 + 55 - 19 }]}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={[styles.dot, { left: i * 42.2 }]} />
        ))}
      </View>
    </Silver>
  );
}

/** The whole cover as it stands, without movement: what Android shows of an app that was left. */
export function CoverPicture() {
  const measures = useMeasures();
  const page = useRolesOf('page');
  const { bottom } = measures;
  return (
    <On on="page">
      <View style={[StyleSheet.absoluteFill, { backgroundColor: page.bg }]} importantForAccessibility="no-hide-descendants">
        <TopRow right={<Words as="tag">Locked</Words>} />
        <View style={[styles.card, { marginTop: UNDER_TOP_ROW - 60 }]}>
          <SilverCover high={silverHigh(measures)} />
        </View>
        <View style={[styles.foot, { paddingBottom: bottom + UNDER_BUTTON }]}>
          <Words muted align="center" style={styles.how}>
            {HOW}
          </Words>
          <Button label="Unlock" />
        </View>
      </View>
    </On>
  );
}

const styles = StyleSheet.create({
  line: { position: 'absolute', left: 20, right: 20, top: 10, height: 48, justifyContent: 'center' },
  dots: { position: 'absolute', left: 21, height: 38 },
  dot: { position: 'absolute', top: 0, width: 37, height: 38, borderRadius: 19, backgroundColor: ink },
  card: { marginHorizontal: SIDE },
  foot: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: BLOCK_SIDE },
  how: { marginBottom: 18 },
});
