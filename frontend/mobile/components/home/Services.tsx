import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useNetwork } from '../../hooks/useNetwork';
import { isOfframpAvailable, lastKnownAvailability } from '../../lib/offramp';
import { servicesOn, type Service, type ServiceId } from '../../lib/services';
import { SIDE, TAB_BAR, UNDER_BUTTON } from '../../theme/measures';
import { Block, Head, Icon, Row, Screen, useMeasures, Words, type IconName } from '../kit';

const ICONS: Record<ServiceId, IconName> = { swap: 'swap', link: 'link', name: 'name', airtime: 'phone', buy: 'buy', 'cash-out': 'bank' };

/** Whether the server that places naira orders answers. What it said last time stands until then, so no row jumps in. */
function useServer(on: boolean): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!on) return;
    let here = true;
    let answered = false;
    void lastKnownAvailability().then((was) => {
      if (here && !answered) setReady(was);
    });
    void isOfframpAvailable().then((is) => {
      answered = true;
      if (here) setReady(is);
    });
    return () => {
      here = false;
    };
  }, [on]);
  return on && ready;
}

/** What one can do besides sending and receiving: only what works on this network. */
export function Services() {
  const { networkName } = useNetwork();
  const { bottom } = useMeasures();
  const all = servicesOn(networkName, useServer(networkName === 'mainnet'));
  const naira = all.filter((one) => one.naira);
  return (
    <Screen testID="services-screen" clear={TAB_BAR} footOn={naira.length > 0 ? 'sand' : undefined} head={<Head place title="Services" />}>
      <View style={styles.list}>
        <List of={all.filter((one) => !one.naira)} />
      </View>
      {naira.length > 0 ? (
        <Block on="sand" style={{ paddingBottom: TAB_BAR + bottom + UNDER_BUTTON }} testID="services-naira">
          <Words as="heading">In naira</Words>
          <List of={naira} />
        </Block>
      ) : null}
    </Screen>
  );
}

function List({ of }: { of: Service[] }) {
  const router = useRouter();
  return of.map(({ id, name, about, route }, i) => (
    <Row key={id} first={i === 0} high={74} left={<Icon name={ICONS[id]} size={26} weight={1.7} />} name={name} detail={about} onPress={() => router.push(route as never)} testID={`service-${id}`} />
  ));
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: SIDE, paddingTop: 6, paddingBottom: 16 },
});
