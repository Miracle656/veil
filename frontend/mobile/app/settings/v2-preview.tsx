/**
 * Quantum-ready wallet (preview) — an internal test, on testnet.
 *
 * It runs the v2 wallet end to end with the passkey that is really on this
 * phone: create the wallet, pay from it, create a private account, pay from
 * that. Each step shows what happened and how long the phone took, which is
 * what has to be known before v2 goes anywhere near mainnet.
 *
 * Shown only in development builds or with EXPO_PUBLIC_V2_PREVIEW=1, and it
 * always uses testnet: lib/v2/config.ts has no mainnet entry.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { FlowHeader } from '../../components/FlowHeader';
import { useTheme } from '../../hooks/useTheme';
import { errorMessage } from '../../lib/errorMessage';
import type { ThemeColors } from '../../lib/theme';
import { isV2PreviewUsable } from '../../lib/v2/config';
import {
  checkPasskey,
  createMainAccount,
  createPrivateAccount,
  payFromMain,
  payFromPrivate,
  shareNothing,
  startSession,
  type Session,
} from '../../lib/v2/preview';
import { fontFamily, typography } from '../../theme/typography';

type StepKey = 'check' | 'main' | 'payMain' | 'private' | 'payPrivate';
type Line = { label: string; value: string };
type StepState = { status: 'idle' | 'running' | 'done' | 'failed'; lines: Line[]; error?: string };

const STEPS: { key: StepKey; title: string; body: string; needs?: StepKey }[] = [
  {
    key: 'check',
    title: '1. Check this passkey',
    body: 'One passkey prompt. Checks that your passkey can derive the extra keys the wallet needs. Sends nothing.',
  },
  {
    key: 'main',
    title: '2. Create the main account',
    body: 'Your passkey plus a quantum-safe key. Both must sign every payment.',
    needs: 'check',
  },
  {
    key: 'payMain',
    title: '3. Pay from the main account',
    body: 'Sends 1 test XLM. One passkey prompt signs with both keys.',
    needs: 'main',
  },
  {
    key: 'private',
    title: '4. Create a private account',
    body: 'A separate account with keys of its own, so nobody can tell it is yours.',
    needs: 'check',
  },
  {
    key: 'payPrivate',
    title: '5. Pay from the private account',
    body: 'Sends 1 test XLM. The account never pays its own network fee.',
    needs: 'private',
  },
];

const short = (value: string) => (value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value);
const xlm = (value: number) => (Number.isFinite(value) ? `${value.toFixed(4)} XLM` : 'unknown');
const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`);

export default function V2PreviewScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const session = useRef<Session | null>(null);
  const [steps, setSteps] = useState<Record<StepKey, StepState>>({
    check: { status: 'idle', lines: [] },
    main: { status: 'idle', lines: [] },
    payMain: { status: 'idle', lines: [] },
    private: { status: 'idle', lines: [] },
    payPrivate: { status: 'idle', lines: [] },
  });
  const busy = Object.values(steps).some((step) => step.status === 'running');
  const usable = isV2PreviewUsable('testnet');

  const run = useCallback(async (key: StepKey) => {
    setSteps((all) => ({ ...all, [key]: { status: 'running', lines: [] } }));
    try {
      session.current ??= await startSession();
      const s = session.current;
      let lines: Line[] = [];
      if (key === 'check') {
        const result = await checkPasskey(s);
        if (!result.prf) {
          throw new Error(
            'This passkey cannot derive keys. The app that stores it does not support that yet, so a quantum-ready wallet cannot be made with it.',
          );
        }
        lines = [
          { label: 'Can derive keys', value: 'Yes' },
          { label: 'Two keys in one prompt', value: result.twoOutputs ? 'Yes' : 'No' },
          { label: 'Prompt took', value: ms(result.promptMs) },
        ];
      } else if (key === 'main' || key === 'private') {
        const result = key === 'main' ? await createMainAccount(s) : await createPrivateAccount(s, 0);
        lines = [
          { label: 'Address', value: short(result.address) },
          { label: 'Making the keys took', value: ms(result.keygenMs) },
          { label: 'Network fee', value: xlm(result.deploy.feeXlm) },
        ];
        if (key === 'private' && s.main) {
          lines.push({ label: 'Shares a key with the main account', value: shareNothing(s, 0) ? 'No' : 'YES' });
        }
      } else {
        const result = key === 'payMain' ? await payFromMain(s) : await payFromPrivate(s, 0);
        lines = [
          { label: 'Sent', value: '1 test XLM' },
          { label: 'Signing took', value: ms(result.signMs) },
          { label: 'Network fee', value: xlm(result.receipt.feeXlm) },
          { label: 'Transaction size', value: `${(result.receipt.txBytes / 1024).toFixed(1)} KB` },
          { label: 'Balance now', value: xlm(result.balanceXlm) },
          { label: 'Transaction', value: short(result.receipt.hash) },
        ];
      }
      setSteps((all) => ({ ...all, [key]: { status: 'done', lines } }));
    } catch (error: unknown) {
      setSteps((all) => ({ ...all, [key]: { status: 'failed', lines: [], error: errorMessage(error) } }));
    }
  }, []);

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <View style={styles.header}>
        <FlowHeader title="Quantum-ready wallet" />
      </View>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <Text style={styles.title}>Preview on testnet</Text>
          <Text style={styles.hint}>
            This is an internal test of the next Veil wallet. It uses test funds on Stellar testnet and never
            touches your real wallet or your money. Closing this screen forgets the test accounts.
          </Text>
        </View>

        {!usable ? (
          <View style={styles.card}>
            <Text style={styles.hint}>The preview is not available in this build.</Text>
          </View>
        ) : (
          STEPS.map((step) => {
            const state = steps[step.key];
            const locked = step.needs ? steps[step.needs].status !== 'done' : false;
            const disabled = busy || locked;
            return (
              <View key={step.key} style={styles.card} testID={`v2-step-${step.key}`}>
                <Text style={styles.stepTitle}>{step.title}</Text>
                <Text style={styles.hint}>{step.body}</Text>
                {state.lines.map((line) => (
                  <View key={line.label} style={styles.factRow}>
                    <Text style={styles.factLabel}>{line.label}</Text>
                    <Text style={styles.factValue}>{line.value}</Text>
                  </View>
                ))}
                {state.status === 'failed' ? <Text style={styles.error}>{state.error}</Text> : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled }}
                  disabled={disabled}
                  onPress={() => void run(step.key)}
                  style={({ pressed }) => [styles.button, disabled && styles.buttonOff, pressed && styles.pressed]}
                >
                  {state.status === 'running' ? (
                    <ActivityIndicator color={colors.accentText} size="small" />
                  ) : (
                    <Text style={[styles.buttonText, disabled && styles.buttonTextOff]}>
                      {state.status === 'done' ? 'Run again' : state.status === 'failed' ? 'Try again' : 'Run'}
                    </Text>
                  )}
                </Pressable>
              </View>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    header: { paddingHorizontal: 20, paddingTop: 16 },
    content: { padding: 20, paddingBottom: 48, gap: 14 },
    card: {
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 18,
      gap: 10,
    },
    title: { ...typography.heading, fontSize: 20, color: colors.textStrong },
    stepTitle: { fontFamily: fontFamily.bodySemiBold, fontSize: 15, color: colors.textStrong },
    hint: { fontFamily: fontFamily.body, fontSize: 13, lineHeight: 19, color: colors.textMuted },
    factRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
    factLabel: { fontFamily: fontFamily.body, fontSize: 13, color: colors.textMuted, flexShrink: 1 },
    factValue: { fontFamily: fontFamily.address, fontSize: 13, color: colors.textPrimary, textAlign: 'right' },
    error: { fontFamily: fontFamily.body, fontSize: 13, lineHeight: 19, color: colors.danger },
    button: {
      marginTop: 4,
      minHeight: 44,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonOff: { borderColor: colors.border },
    buttonText: { fontFamily: fontFamily.bodySemiBold, fontSize: 14, color: colors.accentText },
    buttonTextOff: { color: colors.textMuted },
    pressed: { opacity: 0.7 },
  });
