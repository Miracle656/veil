import { memo } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import { ink, paper } from '../../theme/grounds';
import { TokenIcon } from '../TokenIcon';
import { useGround } from './ground';

/** Line icons on 24 x 24. A path is a string; the few with circles or boxes say so. */
const PATHS = {
  back: 'M19 12H5M11 6l-6 6 6 6',
  close: 'M6 6l12 12M18 6L6 18',
  go: 'M9 6l6 6-6 6',
  out: 'M7 17L17 7M8 7h9v9',
  down: 'M6 9l6 6 6-6',
  up: 'M12 19V5M6 11l6-6 6 6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  warning: 'M12 4l9 16H3zM12 10v4M12 17v.1',
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  services: 'M4 7h16M4 12h16M4 17h10',
  activity: 'M7 4v15M3.5 15.5L7 19l3.5-3.5M17 20V5M13.5 8.5L17 5l3.5 3.5',
  agent: 'M3.8 12a4.2 4.2 0 1 0 8.4 0 4.2 4.2 0 1 0-8.4 0M12.2 12H21M17 12v3.4M20.4 12v2.4',
  settings: 'M4 7h8.8M17.2 7h2.8M4 17h2.8M11.2 17h8.8M12.8 7a2.2 2.2 0 1 0 4.4 0 2.2 2.2 0 1 0-4.4 0M6.8 17a2.2 2.2 0 1 0 4.4 0 2.2 2.2 0 1 0-4.4 0',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM9.2 12a2.8 2.8 0 1 0 5.6 0 2.8 2.8 0 1 0-5.6 0',
  eyeOff: 'M4 4l16 16M9.5 6a9 9 0 0 1 2.5-.4c6 0 9.5 6.4 9.5 6.4a16 16 0 0 1-2.7 3.4M6.3 7.8A16 16 0 0 0 2.5 12S6 18.4 12 18.4c1.5 0 2.8-.3 4-.9',
  copy: 'M11.5 9h6a2.5 2.5 0 0 1 2.5 2.5v6a2.5 2.5 0 0 1-2.5 2.5h-6A2.5 2.5 0 0 1 9 17.5v-6A2.5 2.5 0 0 1 11.5 9zM5 15h-.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5',
  share: 'M12 15V4M8 7.5L12 3.5l4 4M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7',
  erase: 'M9 5h11a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9l-6-7zM12 9.5l5 5M17 9.5l-5 5',
  cup: 'M5 9h12v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM17 10h1.5a2.5 2.5 0 0 1 0 5H17M8 3v2.5M11 3v2.5M14 3v2.5',
  book: 'M12 6.5C10 5 7 4.5 3.5 4.5v13.5c3.5 0 6.5.5 8.5 2 2-1.5 5-2 8.5-2V4.5C17 4.5 14 5 12 6.5zM12 6.5V20',
  basket: 'M4 10h16l-1.5 9h-13zM8 10l3-6M16 10l-3-6M10 13.5v2.5M14 13.5v2.5',
  swap: 'M7 20V5M3.5 8.5L7 5l3.5 3.5M17 4v15M13.5 15.5L17 19l3.5-3.5',
  phone: 'M9.5 3h5A2.5 2.5 0 0 1 17 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 18.5v-13A2.5 2.5 0 0 1 9.5 3zM11 18h2',
  computer: 'M5.5 5h13A1.5 1.5 0 0 1 20 6.5V14a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 14V6.5A1.5 1.5 0 0 1 5.5 5zM2 19h20',
  bank: 'M4 10l8-6 8 6zM6 10v7M10 10v7M14 10v7M18 10v7M4 20h16',
  buy: 'M3 7h18v10H3zM9.5 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  apps: 'M5.5 4H9a1.5 1.5 0 0 1 1.5 1.5V9A1.5 1.5 0 0 1 9 10.5H5.5A1.5 1.5 0 0 1 4 9V5.5A1.5 1.5 0 0 1 5.5 4zM15 4h3.5A1.5 1.5 0 0 1 20 5.5V9a1.5 1.5 0 0 1-1.5 1.5H15A1.5 1.5 0 0 1 13.5 9V5.5A1.5 1.5 0 0 1 15 4zM5.5 13.5H9a1.5 1.5 0 0 1 1.5 1.5v3.5A1.5 1.5 0 0 1 9 20H5.5A1.5 1.5 0 0 1 4 18.5V15a1.5 1.5 0 0 1 1.5-1.5zM15 13.5h3.5A1.5 1.5 0 0 1 20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15a1.5 1.5 0 0 1-1.5-1.5V15a1.5 1.5 0 0 1 1.5-1.5z',
  person: 'M8 7.5a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4.5 20.5a7.5 7.5 0 0 1 15 0',
  search: 'M4.5 10.5a6 6 0 1 0 12 0 6 6 0 1 0-12 0M15 15l5 5',
  name: 'M4 8V5a1 1 0 0 1 1-1h7l8 8-8 8-8-8zM7.3 8.5a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0',
} as const;

export type IconName = keyof typeof PATHS;

/** An icon of the set, in the colour of the words around it. It is never read out: name the button. */
export const Icon = memo(function Icon({ name, size = 24, weight = 1.8, color }: { name: IconName; size?: number; weight?: number; color?: string }) {
  const ground = useGround();
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" importantForAccessibility="no-hide-descendants">
      <Path d={PATHS[name]} stroke={color ?? ground.text} strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
});

/** Veil's mark: gold on ink, ink on everything light. */
export const Mark = memo(function Mark({ size = 26, color }: { size?: number; color?: string }) {
  const ground = useGround();
  const fill = color ?? ground.dot;
  return (
    <Svg width={size} height={size} viewBox="0 0 96 96" importantForAccessibility="no-hide-descendants">
      <Rect x={22} y={26} width={52} height={12} rx={6} fill={fill} />
      <Rect x={28} y={44} width={40} height={12} rx={6} fill={fill} opacity={0.55} />
      <Rect x={34} y={62} width={28} height={12} rx={6} fill={fill} opacity={0.28} />
    </Svg>
  );
});

const XLM = require('../../assets/tokens/xlm.png');

/** A coin: 40 in a row, 24 in a button. */
export const Coin = memo(function Coin({ code, size = 40 }: { code: string; size?: number }) {
  const ground = useGround();
  if (code !== 'XLM') return <TokenIcon code={code} size={size} />;
  const image = Math.round(size * 0.7);
  return (
    <View style={[styles.coin, { width: size, height: size, borderRadius: size / 2, backgroundColor: ground.dark ? ground.pill : ink }]}>
      <Image source={XLM} style={{ width: image, height: image, tintColor: paper }} resizeMode="contain" />
    </View>
  );
});

/** The coins of a pool, the second over the first. */
export function Coins({ codes, size = 40 }: { codes: string[]; size?: number }) {
  return (
    <View style={styles.coins} importantForAccessibility="no-hide-descendants">
      {codes.map((code, i) => (
        <View key={`${code}${i}`} style={i > 0 && { marginLeft: -size * 0.3 }}>
          <Coin code={code} size={size} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  coin: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  coins: { flexDirection: 'row' },
});
