import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { moneyFromEarn } from '../../services/fromEarn';
import { CORNER } from '../../theme/measures';
import { On, SmallButton, useRolesOf, Words } from '../kit';

/** For who lent money in the old Earn tab and still has it there: where it is now. Nothing for everybody else, and nothing when it could not be read. */
export function FromEarn() {
  const router = useRouter();
  const [there, setThere] = useState(false);
  useFocusEffect(
    useCallback(() => {
      let here = true;
      moneyFromEarn()
        .then((found) => here && setThere(found))
        .catch(() => undefined);
      return () => {
        here = false;
      };
    }, []),
  );
  const { bg } = useRolesOf('sand');
  if (!there) return null;
  return (
    <On on="sand">
      <View style={[styles.note, { backgroundColor: bg }]} testID="from-earn">
        <Words as="name">Your money from Earn is in Yield</Words>
        <Words as="detail">Earn is gone. What you lent there is still yours: you see it and take it out in DeFi, under Yield.</Words>
        <SmallButton label="Show it" onPress={() => router.setParams({ tool: 'yield' })} style={styles.button} testID="from-earn-open" />
      </View>
    </On>
  );
}

const styles = StyleSheet.create({
  note: { borderRadius: CORNER.note, padding: 18, gap: 8, marginTop: 10 },
  button: { marginTop: 4, alignSelf: 'flex-start' },
});
