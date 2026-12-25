/**
 * What leaves this phone. Only what is true of this version: private payments are not
 * in the app, so they are not named here, and the switch for crash reports is only
 * there in a build that can send one.
 */
import { useEffect, useState } from 'react';

import { Row, Switch } from '../../components/kit';
import { Group, Page, Text } from '../../components/settings/parts';
import { getSentryDsn, getSentryOptIn, setSentryOptIn } from '../../lib/sentry';

export default function PrivacySettingsScreen() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let gone = false;
    void getSentryOptIn().then((value) => !gone && setOn(value));
    return () => {
      gone = true;
    };
  }, []);
  const possible = !!getSentryDsn();
  return (
    <Page title="What leaves this phone" testID="privacy-screen">
      <Text>Everything on Stellar is public: who holds an address holds its history. Which address is yours is not written there.</Text>
      <Text>Your passkey stays with your phone. The names in your address book and of your deposit addresses stay in this app.</Text>
      <Group>When something breaks</Group>
      {possible ? (
        <Row
          first
          name="Send a report"
          detail={on ? 'Without addresses, keys and sums' : 'Off. Nothing is sent.'}
          right={
            <Switch
              label="Send a report when something breaks"
              value={on}
              onChange={(next) => {
                // Written first thing, so what is seen and what holds change together.
                setOn(next);
                void setSentryOptIn(next);
              }}
              testID="crash-reports-toggle"
            />
          }
        />
      ) : (
        <Text muted>This version sends no reports.</Text>
      )}
    </Page>
  );
}
