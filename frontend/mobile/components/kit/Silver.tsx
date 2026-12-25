import type { ReactNode } from 'react';
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { CORNER } from '../../theme/measures';
import { On, useRolesOf } from './ground';
import { useMeasures } from './useMeasures';

/** As the picture is drawn. It keeps this size while the card around it gets smaller. */
const WIDE = 380;
const HIGH = 336;

/**
 * Brushed silver, only for the money itself: the balance, its cover, "Yours". The
 * picture lies still inside, so the card can change its height without it stretching.
 */
export function Silver({ children, round = CORNER.silver, style, testID }: { children?: ReactNode; round?: number; style?: StyleProp<ViewStyle>; testID?: string }) {
  const { width } = useMeasures();
  const { bg } = useRolesOf('silver');
  const wide = Math.max(WIDE, width - 32);
  return (
    <On on="silver">
      <View testID={testID} style={[styles.card, { backgroundColor: bg, borderRadius: round }, style]}>
        <Image
          source={require('../../assets/images/silver.jpg')}
          style={[styles.picture, { width: wide, height: (wide * HIGH) / WIDE }]}
          resizeMode="stretch"
          fadeDuration={0}
          importantForAccessibility="no"
        />
        {children}
      </View>
    </On>
  );
}

const styles = StyleSheet.create({
  card: { overflow: 'hidden' },
  picture: { position: 'absolute', left: 0, top: 0 },
});
