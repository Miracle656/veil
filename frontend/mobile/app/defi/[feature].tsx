import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Redirect, useLocalSearchParams, useRouter, type Href } from 'expo-router';

import { DefiStatusPill } from '../../components/DefiPanel';
import { FlowHeader } from '../../components/FlowHeader';
import { useTheme } from '../../hooks/useTheme';
import { defiFeature } from '../../lib/defiFeatures';
import type { ThemeColors } from '../../lib/theme';
import { fontFamily } from '../../theme/typography';

/**
 * One DeFi screen. While a feature is being built it says so in words and
 * points at whatever in the app already does part of the job, rather than
 * showing controls that do nothing. Copy matches the web wallet's.
 */
export default function DefiFeatureScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { feature: slug } = useLocalSearchParams<{ feature?: string }>();
  const feature = typeof slug === 'string' ? defiFeature(slug) : undefined;

  // An old or mistyped link: the list of what exists is more use than an error.
  if (!feature) return <Redirect href="/defi" />;

  const meanwhile = feature.meanwhile;

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <FlowHeader title={feature.name} />

        <View style={styles.status}>
          <DefiStatusPill status={feature.status} />
        </View>

        <View style={styles.card}>
          <Text style={styles.summary}>{feature.summary}</Text>
          <Text style={styles.plan}>{feature.plan}</Text>
        </View>

        {feature.status === 'building' ? (
          <Text style={styles.notice}>
            This screen is being built and does nothing yet.
            {meanwhile ? (
              <>
                {' '}Until it is ready,{' '}
                <Text
                  style={styles.inlineLink}
                  accessibilityRole="link"
                  testID="defi-meanwhile-link"
                  onPress={() => router.push(meanwhile.href as Href)}
                >
                  {meanwhile.label}
                </Text>{' '}
                does part of the job.
              </>
            ) : null}
          </Text>
        ) : null}

        <Pressable
          // Back to the list if it is underneath, otherwise in place of this
          // screen: a stack of alternating list and detail screens helps nobody.
          onPress={() => router.dismissTo('/defi')}
          accessibilityRole="button"
          hitSlop={8}
          style={({ pressed }) => [styles.allLink, pressed && styles.pressed]}
        >
          <Text style={styles.allLinkText}>All DeFi screens</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    body: { paddingHorizontal: 24, paddingTop: 16, paddingBottom: 40 },
    status: { marginTop: 16, flexDirection: 'row' },
    card: {
      marginTop: 18,
      padding: 18,
      borderRadius: 16,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    summary: {
      fontFamily: fontFamily.bodySemiBold,
      fontSize: 15,
      lineHeight: 21,
      color: colors.textStrong,
    },
    plan: {
      marginTop: 8,
      fontFamily: fontFamily.body,
      fontSize: 13.5,
      lineHeight: 20,
      color: colors.textSecondary,
    },
    notice: {
      marginTop: 20,
      fontFamily: fontFamily.body,
      fontSize: 13,
      lineHeight: 19,
      color: colors.textMuted,
    },
    inlineLink: { color: colors.accentText, fontFamily: fontFamily.bodySemiBold },
    allLink: { marginTop: 22, alignSelf: 'flex-start' },
    allLinkText: { fontFamily: fontFamily.bodyMedium, fontSize: 14, color: colors.accentText },
    pressed: { opacity: 0.6 },
  });
