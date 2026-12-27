/**
 * "Check an old address" on the Recovery screen.
 *
 * For someone who knows which address their money went to and wants to know
 * whether this phone can still reach it. See `lib/oldAddressCheck.ts`.
 *
 * Two steps on purpose: the check answers yes or no and moves nothing; the
 * move is a second, separate tap.
 */
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { bringOldAddressAcross, checkOldAddress, type OldAddressCheck } from '../lib/oldAddressCheck';
import { Button, Field, Note, Words } from './kit';

type Found = Extract<OldAddressCheck, { result: 'found' }>;

/** What to say when the move does not happen. Nothing has moved in any of these. */
function refusalText(reason: string, shortfallXlm?: number): string {
  switch (reason) {
    case 'destination-reserve':
      return shortfallXlm
        ? `Your current spending address needs about ${shortfallXlm} more XLM before it can receive this. Add XLM to it and try again. Nothing was moved.`
        : 'Your current spending address needs a little more XLM before it can receive this. Add XLM to it and try again. Nothing was moved.';
    case 'too-little-for-fee':
      return `That address needs about ${shortfallXlm ?? 1} more XLM to pay the network fee. Send it there and try again. Nothing was moved.`;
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
      <Words as="heading">An old address</Words>
      <Words as="detail" muted>
        If money went to a spending account you had before, paste its address. Veil says whether this phone still reaches it. Looking moves nothing.
      </Words>
      <Field
        label="Old spending address"
        value={address}
        onChange={(text) => {
          setAddress(text.trim());
          setFound(null);
          setDone(false);
          setMessage(null);
        }}
        placeholder="It starts with G"
        mono
        input={{ autoCapitalize: 'characters', editable: !busy }}
        testID="old-address-input"
      />
      {message ? (
        <Note tone={done ? 'good' : 'quiet'} icon={found ? 'check' : undefined} testID="old-address-message">
          {message}
        </Note>
      ) : null}
      {found ? (
        <Button label={busy ? 'Bringing it over' : 'Bring it to my account'} busy={busy} onPress={move} testID="old-address-move" />
      ) : (
        <Button label={busy ? 'Looking' : 'Look'} outline busy={busy} disabled={address.length === 0} onPress={check} testID="old-address-check" />
      )}
    </View>
  );
}

const styles = StyleSheet.create({ card: { gap: 12, marginTop: 24 } });
