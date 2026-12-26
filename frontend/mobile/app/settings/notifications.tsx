/**
 * Notifications settings screen (#1287).
 *
 * Reached from Settings. Exposes the three notification categories:
 *   - Activity (default on)
 *   - Security (always on — rendered with an explicit badge, never a placebo switch)
 *   - Product  (default on)
 *
 * Also keeps the local transfer sub-switches (incoming vs outgoing) under
 * Activity, surfaces real server-sync outcomes (never claiming "deregistered"
 * without server confirmation), and states plainly what this app does and does
 * not send.
 */

import { useMemo, useState, useSyncExternalStore } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { Button, Note, Row, SmallButton, Sheet, Switch, Words } from '../../components/kit';
import { Group, Page, Text } from '../../components/settings/parts';
import { usePhoneNotices } from '../../hooks/usePhoneNotices';
import {
  areAllSwitchableCategoriesOff,
  getLastNotificationSync,
  getNotifIncomingSubpref,
  getNotifOutgoingSubpref,
  getNotificationCategory,
  getNotificationPrivacyFacts,
  isRemotePushEnabledForPrefs,
  setNotifIncoming,
  setNotifOutgoing,
  setNotificationCategory,
  subscribeToNotifPrefs,
  type NotificationBoundaryFact,
  type NotificationCategory,
  type NotificationServerSyncResult,
} from '../../lib/notificationPrefs';
import { requestNotificationPermissions } from '../../lib/notifications';

/** The three kinds, by what they tell somebody. */
const KINDS: { key: NotificationCategory; name: string; detail: string }[] = [
  { key: 'activity', name: 'Money', detail: 'Payments, cash-outs and airtime' },
  { key: 'product', name: 'News', detail: 'There is a newer version, or naira works again' },
  { key: 'security', name: 'Safety', detail: 'A new passkey, or an app with permission' },
];

export default function NotificationsSettingsScreen() {
  const activity = useSyncExternalStore(
    subscribeToNotifPrefs,
    () => getNotificationCategory('activity'),
    () => getNotificationCategory('activity'),
  );
  const security = useSyncExternalStore(
    subscribeToNotifPrefs,
    () => getNotificationCategory('security'),
    () => getNotificationCategory('security'),
  );
  const product = useSyncExternalStore(
    subscribeToNotifPrefs,
    () => getNotificationCategory('product'),
    () => getNotificationCategory('product'),
  );
  const incoming = useSyncExternalStore(
    subscribeToNotifPrefs,
    getNotifIncomingSubpref,
    getNotifIncomingSubpref,
  );
  const outgoing = useSyncExternalStore(
    subscribeToNotifPrefs,
    getNotifOutgoingSubpref,
    getNotifOutgoingSubpref,
  );
  const storeLastSync = useSyncExternalStore(
    subscribeToNotifPrefs,
    getLastNotificationSync,
    getLastNotificationSync,
  );

  const [syncResult, setSyncResult] = useState<NotificationServerSyncResult | null>(null);
  const [off, setOff] = useState(false);
  const { refused, look } = usePhoneNotices();
  /** Android asks once or twice. After that only its own settings can change the answer. */
  const allow = async () => {
    if (!(await requestNotificationPermissions())) await Linking.openSettings().catch(() => undefined);
    await look();
  };

  const lastSync = syncResult ?? storeLastSync;
  const remotePushEnabled = isRemotePushEnabledForPrefs();
  const privacyFacts = useMemo(
    () => getNotificationPrivacyFacts(remotePushEnabled),
    [remotePushEnabled],
  );

  const categoryValues: Record<NotificationCategory, boolean> = {
    activity,
    security,
    product,
  };

  const allSwitchableOff = areAllSwitchableCategoriesOff(categoryValues);

  const applyCategoryChange = async (category: NotificationCategory, next: boolean) => {
    const { sync } = await setNotificationCategory(category, next);
    setSyncResult(sync);
  };

  const handleCategoryChange = (category: NotificationCategory, next: boolean) => {
    if (category === 'security') return;
    if (next) {
      void requestNotificationPermissions().then(async (granted) => {
        if (!granted) {
          setOff(true);
          return;
        }
        await applyCategoryChange(category, true);
      });
      return;
    }
    void applyCategoryChange(category, false);
  };

  const handleIncomingChange = (next: boolean) => {
    if (next) {
      void requestNotificationPermissions().then((granted) => {
        if (!granted) {
          setOff(true);
          return;
        }
        void setNotifIncoming(true);
      });
      return;
    }
    void setNotifIncoming(false);
  };

  return (
    <Page title="Notifications" testID="notifications-settings-screen">
      <Text>They never show a sum or a name. Tap one and Veil opens.</Text>
      {refused ? (
        <Note tone="bad" style={styles.refused} below={<SmallButton outline label="Turn them on" onPress={() => void allow()} style={styles.turnOn} testID="notif-phone-allow" />} testID="notif-phone-refuses">
          Your phone does not let Veil notify you, so none of these come, whatever is switched on here.
        </Note>
      ) : null}
      {KINDS.map(({ key, name, detail }, i) =>
        key === 'security' ? (
          <View key={key} testID="notif-category-security" accessible accessibilityLabel={`${name}. ${detail}. Always on`} accessibilityState={{ disabled: true, checked: true }}>
            <Row
              name={name}
              detail={detail}
              right={
                <Words as="label" muted testID="notif-security-locked-badge">
                  Always on
                </Words>
              }
            />
          </View>
        ) : (
          <Row
            key={key}
            first={i === 0}
            name={name}
            detail={detail}
            right={<Switch label={name} value={categoryValues[key]} onChange={(next) => handleCategoryChange(key, next)} testID={`notif-switch-${key}`} />}
          />
        ),
      )}

      {activity ? (
        <>
          <Group>Which money</Group>
          <Row first name="It came in" right={<Switch label="Money that came in" value={incoming} onChange={handleIncomingChange} testID="notif-switch-incoming" />} />
          <Row name="It went out" detail="When what you sent has arrived" right={<Switch label="Money that went out" value={outgoing} onChange={(next) => void setNotifOutgoing(next)} testID="notif-switch-outgoing" />} />
        </>
      ) : null}

      {lastSync?.status === 'failed' ? (
        <View testID="notif-sync-error" style={styles.note}>
          <Note tone="bad">{'Your choice is kept on this phone, but Veil’s server did not confirm it. Change it again later.'}</Note>
        </View>
      ) : allSwitchableOff && lastSync?.status === 'deregistered' ? (
        <View testID="notif-deregistered-hint" style={styles.note}>
          <Note>Money and News are off, and the server confirmed that it forgot this phone. Safety still comes from this phone itself.</Note>
        </View>
      ) : allSwitchableOff ? (
        <View testID="notif-all-off-local-hint" style={styles.note}>
          <Note>
            {`Money and News are off. ${
              remotePushEnabled ? 'The server has not confirmed yet that it forgot this phone.' : 'Veil’s server does not know this phone.'
            } Safety still comes from this phone itself.`}
          </Note>
        </View>
      ) : null}

      <Group>What Veil can see</Group>
      <View testID="notif-what-we-can-see">
        {privacyFacts.canSee.map((fact) => (
          <Fact key={fact.key} fact={fact} />
        ))}
      </View>
      <Group>What it cannot see</Group>
      <View testID="notif-what-we-cannot-see">
        {privacyFacts.cannotSee.map((fact) => (
          <Fact key={fact.key} fact={fact} />
        ))}
      </View>

      <Sheet visible={off} onClose={() => setOff(false)} title="Your phone says no">
        <Words style={styles.body}>Notifications of Veil are off in the settings of your phone. Turn them on there first.</Words>
        <Button
          label="Open the phone’s settings"
          onPress={() => {
            setOff(false);
            void Linking.openSettings().catch(() => undefined);
          }}
        />
      </Sheet>
    </Page>
  );
}

const Fact = ({ fact }: { fact: NotificationBoundaryFact }) => (
  <View style={styles.fact}>
    <Words as="label">{fact.claim}</Words>
    <Words as="detail" muted>
      {fact.detail}
    </Words>
  </View>
);

const styles = StyleSheet.create({
  note: { marginTop: 14 },
  refused: { marginBottom: 10 },
  turnOn: { alignSelf: 'flex-start', marginTop: 4 },
  body: { marginTop: 10, marginBottom: 20 },
  fact: { paddingVertical: 8, gap: 2 },
});
