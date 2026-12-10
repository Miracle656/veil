/**
 * "Check an old address" on the Recovery screen.
 *
 * For someone who knows which address their money went to and wants to know
 * whether this phone can still reach it. See `lib/oldAddressCheck.ts`.
 *
 * Two steps on purpose: the check answers yes or no and moves nothing; the
 * move is a second, separate tap.
 */
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useTheme } from '../hooks/useTheme';
import { bringOldAddressAcross, checkOldAddress, type OldAddressCheck } from '../lib/oldAddressCheck';
import type { ThemeColors } from '../lib/theme';
import { fontFamily } from '../theme/typography';

type Found = Extract<OldAddressCheck, { result: 'found' }>;

/** What to say when the move does not happen. Nothing has moved in any of these. */
function refusalText(reason: string, shortfallXlm?: number): string {
  switch (reason) {
    case 'destination-reserve':
      return shortfallXlm
        ? `Your current spending address needs about ${shortfallXlm} more XLM before it can receive this. Add XLM to it and try again. Nothing was moved.`
        : 'Your current spending address needs a little more XLM before it can receive this. Add XLM to it and try again. Nothing was moved.';
    case 'legacy-empty':
      return 'That address holds nothing to bring across.';
    case 'below-reserve':
      return 'That address only holds the minimum XLM every Stellar account must keep, which cannot be moved.';
    case 'pool-shares':
    case 'open-offers':
    case 'sponsorship':
    case 'frozen-asset':
    case 'too-many-assets':
      return 'That address holds something the app cannot move in one step. Nothing was moved. Contact support with the address.';
    default:
      return 'The move did not go through. Nothing was moved. Check your connection and try again.';
  }
}

export function OldAddressCard() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const check = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setFound(null);
    setDone(false);
    setMessage(null);
    try {
      const outcome = await checkOldAddress(address);
      switch (outcome.result) {
        case 'invalid':
          setMessage('That is not a Stellar address. It starts with G and has 56 characters.');
          break;
        case 'current':
          setMessage('That is the spending address you are using now. There is nothing to bring across.');
          break;
        case 'no-wallet':
          setMessage('There is no wallet on this phone to check against.');
          break;
        case 'found':
          setFound(outcome);
          setMessage('Yes. This phone can still reach that address.');
          break;
        case 'not-found':
          setMessage(
            'No. The key for that address is not on this phone and cannot be rebuilt from your passkey. If you have a backup file from before, restore it; otherwise what that address holds cannot be moved.',
          );
          break;
      }
    } catch {
      setMessage('The check could not finish. Try again.');
    } finally {
      setBusy(false);
    }
  }, [address, busy]);

  const move = useCallback(async () => {
    if (busy || !found) return;
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await bringOldAddressAcross(found);
      if (outcome.swept) {
        setDone(true);
        setFound(null);
        setMessage('Done. Everything that address held is now in your current spending address.');
      } else {
        setMessage(refusalText(String(outcome.reason), outcome.shortfallXlm));
      }
    } catch {
      setMessage(refusalText('failed'));
    } finally {
      setBusy(false);
    }
  }, [busy, found]);

  return (
    <View style={styles.card} testID="old-address-card">
      <Text style={styles.title}>Check an old address</Text>
      <Text style={styles.body}>
        If money went to a spending address you used before, paste that address here. The app will say whether this
        phone can still reach it. Checking moves nothing.
      </Text>
      <TextInput
        testID="old-address-input"
        value={address}
        onChangeText={(text) => {
          setAddress(text);
          setFound(null);
          setDone(false);
          setMessage(null);
        }}
        placeholder="G…"
        placeholderTextColor={colors.textFaint}
        autoCapitalize="characters"
        autoCorrect={false}
        editable={!busy}
        style={styles.input}
        accessibilityLabel="Old spending address"
      />
      {message ? (
        <Text testID="old-address-message" style={found || done ? styles.good : styles.body}>
          {message}
        </Text>
      ) : null}
      {found ? (
        <Pressable
          testID="old-address-move"
          onPress={move}
          disabled={busy}
          accessibilityRole="button"
          style={({ pressed }) => [styles.button, (pressed || busy) && styles.pressed]}
        >
          {busy ? (
            <ActivityIndicator color={colors.onAccent} />
          ) : (
            <Text style={styles.buttonText}>Bring it across</Text>
          )}
        </Pressable>
      ) : (
        <Pressable
          testID="old-address-check"
          onPress={check}
          disabled={busy || address.trim().length === 0}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.secondary,
            (pressed || busy || address.trim().length === 0) && styles.pressed,
          ]}
        >
          {busy ? <ActivityIndicator color={colors.textPrimary} /> : <Text style={styles.secondaryText}>Check</Text>}
        </Pressable>
      )}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderRadius: 16,
      borderWidth: StyleSheet.hairlineWidth,
      gap: 10,
      padding: 18,
    },
    title: { fontFamily: fontFamily.bodySemiBold, fontSize: 16, color: colors.textStrong },
    body: { fontFamily: fontFamily.body, fontSize: 14, lineHeight: 21, color: colors.textSecondary },
    good: { fontFamily: fontFamily.bodyMedium, fontSize: 14, lineHeight: 21, color: colors.textStrong },
    input: {
      backgroundColor: colors.surfaceMd,
      borderRadius: 14,
      padding: 14,
      fontFamily: fontFamily.body,
      color: colors.textPrimary,
      fontSize: 13,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.borderStrong,
    },
    button: {
      alignItems: 'center',
      paddingVertical: 12,
      borderRadius: 100,
      backgroundColor: colors.accent,
    },
    buttonText: { fontFamily: fontFamily.bodySemiBold, fontSize: 14, color: colors.onAccent },
    secondary: {
      alignItems: 'center',
      paddingVertical: 11,
      borderRadius: 100,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    secondaryText: { fontFamily: fontFamily.bodyMedium, fontSize: 14, color: colors.textPrimary },
    pressed: { opacity: 0.6 },
  });
