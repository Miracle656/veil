import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';

import { DefiIcon, DefiStatusPill, defiFeatureHref } from '../../components/DefiPanel';
import { FlowHeader } from '../../components/FlowHeader';
import { useTheme } from '../../hooks/useTheme';
import { DEFI_FEATURES, DEFI_STATUS_LABEL } from '../../lib/defiFeatures';
import type { ThemeColors } from '../../lib/theme';
import { fontFamily } from '../../theme/typography';

/**
 * Every DeFi screen, with a line on what each is for. Reached from the home
 * panel's "See all". Copy matches the web wallet's DeFi page.
 */
export default function DefiScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <FlowHeader title="DeFi" />

        <Text style={styles.intro}>
          Trading and yield tools for people who already know crypto. They use the same wallet,
          balance and passkey as the rest of Veil, and nothing moves until you approve it.
        </Text>

        <View style={styles.list}>
          {DEFI_FEATURES.map((feature) => (
            <Pressable
              key={feature.slug}
              onPress={() => router.push(defiFeatureHref(feature))}
              accessibilityRole="button"
              accessibilityLabel={`${feature.name}. ${DEFI_STATUS_LABEL[feature.status]}. ${feature.summary}`}
              testID={`defi-row-${feature.slug}`}
              style={({ pressed }) => [styles.card, pressed && styles.pressed]}
            >
              <View style={styles.cardHead}>
                <View style={styles.iconWrap}>
                  <DefiIcon slug={feature.slug} size={20} color={colors.accent} />
                </View>
                <Text style={styles.name} numberOfLines={1}>
                  {feature.name}
                </Text>
                <DefiStatusPill status={feature.status} style={styles.rowPill} />
              </View>
              <Text style={styles.summary}>{feature.summary}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.footnote}>
          Switch back to Basic at the top of the home screen whenever you like. It only hides these
          screens: your money stays where it is.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    body: { paddingHorizontal: 24, paddingTop: 16, paddingBottom: 40 },
    intro: {
      marginTop: 18,
      fontFamily: fontFamily.body,
      fontSize: 14,
      lineHeight: 21,
      color: colors.textSecondary,
    },
    list: { marginTop: 22, gap: 12 },
    card: {
      padding: 16,
      borderRadius: 16,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    pressed: { opacity: 0.6 },
    cardHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    // The pill pins itself to the top of a row by default; centre it on the
    // icon and name it sits beside.
    rowPill: { alignSelf: 'center' },
    iconWrap: {
      width: 38,
      height: 38,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surfaceMd,
      borderWidth: 1,
      borderColor: colors.border,
    },
    name: {
      flex: 1,
      fontFamily: fontFamily.bodySemiBold,
      fontSize: 16,
      color: colors.textStrong,
    },
    summary: {
      marginTop: 10,
      fontFamily: fontFamily.body,
      fontSize: 13.5,
      lineHeight: 19,
      color: colors.textSecondary,
    },
    footnote: {
      marginTop: 24,
      fontFamily: fontFamily.body,
      fontSize: 12.5,
      lineHeight: 18,
      color: colors.textFaint,
    },
  });
