import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useRouter } from 'expo-router';

import { useTheme } from '../hooks/useTheme';
import {
  DEFI_FEATURES,
  DEFI_STATUS_LABEL,
  type DefiFeature,
  type DefiStatus,
} from '../lib/defiFeatures';
import type { ThemeColors } from '../lib/theme';
import { fontFamily } from '../theme/typography';
import {
  CrossChainIcon,
  LayersIcon,
  PerpsIcon,
  StocksIcon,
  YieldIcon,
  type IconProps,
} from './icons';

const ICONS: Record<string, (props: IconProps) => React.JSX.Element> = {
  perps: PerpsIcon,
  stocks: StocksIcon,
  yield: YieldIcon,
  'cross-chain': CrossChainIcon,
};

/** A DeFi feature's icon, falling back to the section's own mark. */
export function DefiIcon({ slug, ...icon }: IconProps & { slug: string }) {
  const Icon = ICONS[slug] ?? LayersIcon;
  return <Icon {...icon} />;
}

/** Where a feature's screen lives. */
export function defiFeatureHref(feature: Pick<DefiFeature, 'slug'>) {
  return { pathname: '/defi/[feature]' as const, params: { feature: feature.slug } };
}

/**
 * "Being built", "Testnet" or "Live". Grey until a feature works, teal after,
 * so the panel never dresses an unfinished screen in the colour of a finished
 * one. Uppercase is styling only: screen readers get the plain words.
 *
 * It hugs the start of a column by default, so it stays pill-sized under a
 * name. In a row, pass `style={{ alignSelf: 'center' }}` to line it up with
 * the name beside it rather than the top of the row.
 */
export function DefiStatusPill({
  status,
  style,
}: {
  status: DefiStatus;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const working = status !== 'building';
  return (
    <View style={[styles.pill, working && styles.pillWorking, style]}>
      <Text style={[styles.pillText, working && styles.pillTextWorking]}>
        {DEFI_STATUS_LABEL[status]}
      </Text>
    </View>
  );
}

/**
 * The DeFi panel on the home screen, shown in DeFi mode only.
 *
 * Names and status, no summaries. Two columns on a 360-point screen leave a
 * tile about 140 points wide, where a one-line summary wraps to three lines
 * and pushes everything under it down. The DeFi page has the room to explain.
 */
export function DefiPanel() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={styles.card} testID="defi-panel">
      <View style={styles.head}>
        <Text style={styles.heading}>DeFi</Text>
        <Pressable
          onPress={() => router.push('/defi')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="See all DeFi screens"
        >
          <Text style={styles.link}>See all →</Text>
        </Pressable>
      </View>

      <View style={styles.grid}>
        {DEFI_FEATURES.map((feature) => (
          <Pressable
            key={feature.slug}
            onPress={() => router.push(defiFeatureHref(feature))}
            accessibilityRole="button"
            accessibilityLabel={`${feature.name}. ${DEFI_STATUS_LABEL[feature.status]}.`}
            testID={`defi-tile-${feature.slug}`}
            style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
          >
            <View style={styles.tileHead}>
              <DefiIcon slug={feature.slug} size={18} color={colors.accent} />
              <Text style={styles.tileName} numberOfLines={1}>
                {feature.name}
              </Text>
            </View>
            <DefiStatusPill status={feature.status} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    // The Pay-for card's frame, so the two panels read as one family.
    card: {
      backgroundColor: colors.surface,
      borderRadius: 20,
      padding: 14,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      paddingHorizontal: 4,
      paddingBottom: 12,
    },
    heading: {
      color: colors.accent,
      fontFamily: fontFamily.bodySemiBold,
      fontSize: 11,
      letterSpacing: 1.4,
      textTransform: 'uppercase',
    },
    link: {
      color: colors.accentText,
      fontFamily: fontFamily.bodyMedium,
      fontSize: 12,
    },
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 10,
    },
    tile: {
      flexBasis: '46%',
      flexGrow: 1,
      gap: 12,
      padding: 12,
      borderRadius: 16,
      backgroundColor: colors.surfaceMd,
      borderWidth: 1,
      borderColor: colors.border,
    },
    tileHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    tileName: {
      flexShrink: 1,
      color: colors.textStrong,
      fontFamily: fontFamily.bodySemiBold,
      fontSize: 14.5,
    },
    pressed: { opacity: 0.6 },
    pill: {
      alignSelf: 'flex-start',
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    pillWorking: {
      backgroundColor: colors.positiveSurface,
      borderColor: colors.positiveSurface,
    },
    pillText: {
      fontFamily: fontFamily.address,
      fontSize: 9.5,
      letterSpacing: 1,
      textTransform: 'uppercase',
      color: colors.textFaint,
    },
    pillTextWorking: { color: colors.positive },
  });
