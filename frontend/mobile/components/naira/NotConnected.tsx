/** A NIN is used up and this wallet is not the one it was checked for. Airtime and Buy with naira say so in the same words. */
import { useState } from 'react';
import { useRouter } from 'expo-router';

import { Button, Line } from '../kit';
import { resetNairaVerification } from '../../lib/onramp';
import { copy, State } from './parts';
import { Support } from './Support';

export function NotConnected({ title, customerRef, returnTo, testID }: { title: string; customerRef: string | null; returnTo: '/airtime' | '/buy-ngn'; testID: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // Nothing tells the app when support has connected the two, so the person does. The
  // check is asked again then, and says so when nothing has changed.
  const again = async () => {
    setBusy(true);
    try {
      await resetNairaVerification();
      router.replace({ pathname: '/verify', params: { returnTo, label: title, summary: '' } });
    } finally {
      setBusy(false);
    }
  };
  return (
    <State
      title={title}
      testID={testID}
      shout="Support has to help here"
      words="This wallet is not connected to a NIN that was checked. Most often the NIN was checked before, for an earlier wallet, and a NIN can be used for only one."
      foot={<Button label={busy ? 'Starting over' : 'Support has done it'} busy={busy} onPress={() => void again()} testID="naira-retry-check" />}
    >
      {customerRef ? <Line name="Your reference" value={customerRef} mono icon="copy" onPress={() => copy(customerRef, 'The reference is copied.')} testID="naira-reference" /> : null}
      {customerRef ? <Support reference={customerRef} after="They connect it to your NIN, and then you can go on here. Never give your NIN itself to anybody, support included." /> : null}
    </State>
  );
}
