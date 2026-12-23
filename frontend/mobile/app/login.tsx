import { errorMessage } from '../lib/errorMessage';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import Constants, { ExecutionEnvironment } from 'expo-constants';

import { useTheme } from '../hooks/useTheme';
import type { ThemeColors } from '../lib/theme';
import { fontFamily } from '../theme/typography';
import { FlowHeader } from '../components/FlowHeader';
import { RestoreBackupPanel } from '../components/RestoreBackupPanel';
import { HexagonIcon } from '../components/icons';
import { loginWithAddress, loginWithPasskey } from '../lib/passkeyLogin';
// TODO(#1003): remove platform limitation warning when multi-origin wallets are live
import { SIGN_IN_LIMITATION_MESSAGE } from '../lib/platformLimitation';

const IN_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

/**
 * Sign in with an existing wallet. The headline path is the passkey: one
 * fingerprint re-derives the fee-payer (PRF) and reads the on-chain
 * breadcrumbs, restoring the wallet even on a brand-new phone — as long as the
 * passkey itself synced (Google Password Manager / iCloud Keychain). A wallet
 * address is an equally valid way in: its signer set is public, so anyone who
 * knows the address can prove possession of a registered passkey against it —
 * no PRF required. A backup file is the third way in: it carries the `C…`
 * address with nothing to type, verified the same way. The recovery-server
 * flow and raw-key import remain as fallbacks.
 */
export default function LoginScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAddress, setShowAddress] = useState(false);
  const [address, setAddress] = useState('');
  const [showRestore, setShowRestore] = useState(false);

  const handlePasskeyLogin = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await loginWithPasskey();
      router.replace('/dashboard');
      void result;
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAddressLogin = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await loginWithAddress(address);
      router.replace('/dashboard');
      void result;
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']} testID="login-screen">
      <View style={styles.body}>
        <FlowHeader title="Sign in" />
        <Text style={styles.caption}>
          Your passkey is your account. If it&apos;s on this phone — or synced to it — one tap brings your
          wallet back, even on a fresh install.
        </Text>
        <View testID="platform-limitation-notice" style={styles.platformNotice}>
          <Text style={styles.platformNoticeText}>{SIGN_IN_LIMITATION_MESSAGE}</Text>
        </View>

        <View style={styles.spacer} />

        {error && <Text style={styles.errorText}>{error}</Text>}

        {!IN_EXPO_GO && (
          <Pressable
            testID="login-passkey-button"
            accessibilityRole="button"
            disabled={busy}
            onPress={handlePasskeyLogin}
            style={({ pressed }) => [styles.cta, busy && styles.disabled, pressed && styles.pressed]}
          >
            {busy ? (
              <ActivityIndicator color={colors.onAccent} />
            ) : (
              <>
                <HexagonIcon size={17} color={colors.onAccent} />
                <Text style={styles.ctaText}>Sign in with passkey</Text>
              </>
            )}
          </Pressable>
        )}

        <Pressable
          testID="login-address-toggle"
          accessibilityRole="button"
          disabled={busy}
          onPress={() => setShowAddress((v) => !v)}
          style={styles.linkBtn}
        >
          <Text style={styles.link}>{showAddress ? 'Hide address login' : 'I know my wallet address'}</Text>
        </Pressable>

        {showAddress && (
          <View style={styles.card}>
            <TextInput
              testID="login-address-input"
              style={styles.input}
              value={address}
              onChangeText={setAddress}
              placeholder="C… (56 characters)"
              placeholderTextColor={colors.textFaint}
              autoCapitalize="characters"
              autoCorrect={false}
              autoComplete="off"
              editable={!busy}
              onSubmitEditing={handleAddressLogin}
            />
            <Pressable
              testID="login-address-submit"
              accessibilityRole="button"
              disabled={busy || address.trim().length === 0}
              onPress={handleAddressLogin}
              style={({ pressed }) => [styles.ctaSecondary, (busy || address.trim().length === 0) && styles.disabled, pressed && styles.pressed]}
            >
              {busy ? (
                <ActivityIndicator color={colors.textPrimary} />
              ) : (
                <Text style={styles.ctaSecondaryText}>Sign in</Text>
              )}
            </Pressable>
          </View>
        )}

        <Pressable
          testID="login-restore-toggle"
          accessibilityRole="button"
          disabled={busy}
          onPress={() => setShowRestore((v) => !v)}
          style={styles.linkBtn}
        >
          <Text style={styles.link}>{showRestore ? 'Hide backup restore' : 'Restore from a backup file'}</Text>
        </Pressable>

        {showRestore && (
          <View style={styles.card} testID="login-restore-panel">
            <RestoreBackupPanel
              requireSignerMatch
              testIDPrefix="login-restore"
              onRestored={() => router.replace('/dashboard')}
            />
          </View>
        )}

        <Pressable accessibilityRole="button" onPress={() => router.push('/recover')} style={styles.linkBtn}>
          <Text style={styles.link}>Lost your passkey? Recover with servers</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => router.push('/create-wallet')} style={styles.linkBtn}>
          <Text style={styles.linkMuted}>Import a testnet secret key instead</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    body: { flex: 1, paddingHorizontal: 24, paddingTop: 16, paddingBottom: 28 },
    caption: {
      color: colors.textSecondary,
      fontFamily: fontFamily.body,
      fontSize: 14,
      lineHeight: 21,
      marginTop: 18,
    },
    spacer: { flex: 1 },
    errorText: {
      color: colors.danger,
      fontFamily: fontFamily.body,
      fontSize: 13,
      lineHeight: 19,
      textAlign: 'center',
      marginBottom: 14,
    },
    cta: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: colors.accent,
      borderRadius: 100,
      paddingVertical: 17,
    },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.85 },
    ctaText: { color: colors.onAccent, fontFamily: fontFamily.bodySemiBold, fontSize: 15 },
    card: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      paddingHorizontal: 16,
      paddingVertical: 13,
    },
    input: { color: colors.textPrimary, fontFamily: fontFamily.address, fontSize: 14, padding: 0 },
    ctaSecondary: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 100,
      paddingVertical: 14,
      alignItems: 'center',
      marginTop: 12,
    },
    ctaSecondaryText: { color: colors.textPrimary, fontFamily: fontFamily.bodyMedium, fontSize: 14 },
    linkBtn: { alignItems: 'center', paddingVertical: 13 },
    link: { color: colors.accent, fontFamily: fontFamily.bodyMedium, fontSize: 14 },
    linkMuted: { color: colors.textMuted, fontFamily: fontFamily.body, fontSize: 13 },
    platformNotice: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 10,
      marginTop: 14,
    },
    platformNoticeText: {
      color: colors.textSecondary,
      fontFamily: fontFamily.body,
      fontSize: 12,
      lineHeight: 17,
      textAlign: 'center',
    },
  });
