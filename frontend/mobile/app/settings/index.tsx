import { useCallback, useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { Button, Head, On, Pill, Screen, sayBriefly, Sheet, useRolesOf, Words } from '../../components/kit';
import { Choice, Go, Group } from '../../components/settings/parts';
import { useAppLock } from '../../hooks/useAppLock';
import { useContacts } from '../../hooks/useContacts';
import { useCurrency } from '../../hooks/useCurrency';
import { useNetwork } from '../../hooks/useNetwork';
import { usePhoneNotices } from '../../hooks/usePhoneNotices';
import { useOriginPermissions } from '../../hooks/useOriginPermissions';
import { useTheme } from '../../hooks/useTheme';
import { CURRENCY_CODES, type CurrencyCode } from '../../lib/currency';
import { getNetworkName, setNetwork, type VeilNetworkName } from '../../lib/network';
import { getNotificationCategories, subscribeToNotifPrefs, type NotificationCategoryPrefs } from '../../lib/notificationPrefs';
import { passkeyCount, waysBack } from '../../lib/settingsFacts';
import type { ThemePreference } from '../../lib/theme';
import { otherNetwork, toTheWalletThereIs, walletOn } from '../../lib/whichWallet';
import { say } from '../../services/say';
import { askForWhatsNew, readyCards } from '../../lib/whatsNew';

/** The currencies by the names people use for them. */
const MONEY: Record<CurrencyCode, string> = {
  USD: 'US dollars',
  NGN: 'Nigerian naira',
  KES: 'Kenyan shillings',
  GHS: 'Ghanaian cedis',
  ZAR: 'South African rand',
  GBP: 'British pounds',
  EUR: 'Euros',
};
const LOOKS: { value: ThemePreference; name: string }[] = [
  { value: 'dark', name: 'Dark' },
  { value: 'light', name: 'Light' },
  { value: 'system', name: 'As this phone' },
];

/** "Money and news": what notifications are on. Those about safety are always. */
export const notified = ({ activity, product }: Pick<NotificationCategoryPrefs, 'activity' | 'product'>): string =>
  activity ? (product ? 'Money and news' : 'Money') : product ? 'News' : 'Safety only';
const notifiedNow = () => notified(getNotificationCategories());

/**
 * Settings: which money, and eleven quiet rows. Each row says what holds now. What it
 * had besides is one step further in: Help and about lists all of it.
 */
export default function SettingsScreen() {
  const router = useRouter();
  const { networkName } = useNetwork();
  const { preference, select: selectLook } = useTheme();
  const { currency, select: selectCurrency } = useCurrency();
  const { timeout } = useAppLock();
  const { contacts, isLoaded } = useContacts();
  const { grants, isHydrated } = useOriginPermissions();
  // As words, because the store makes a new object at every look.
  const notifications = useSyncExternalStore(subscribeToNotifPrefs, notifiedNow, notifiedNow);
  const { refused } = usePhoneNotices();
  const sand = useRolesOf('sand');
  const real = networkName === 'mainnet';

  const [passkeys, setPasskeys] = useState<string | null>(null);
  const [ways, setWays] = useState<string | null>(null);
  // Read again whenever somebody comes back here: that is when it may have changed.
  useFocusEffect(
    useCallback(() => {
      let gone = false;
      // Who went to make a wallet for the other money, and came back without one, is on their own again.
      void toTheWalletThereIs()
        .then((went) => {
          if (went === 'back' && !gone) sayBriefly(getNetworkName() === 'mainnet' ? 'You are back with your real money.' : 'You are back with your test money.', 3000);
        })
        .catch(() => undefined)
        .then(() => {
          if (gone) return;
          void passkeyCount().then((n) => !gone && setPasskeys(n), () => undefined);
          void waysBack().then((n) => !gone && setWays(n));
        });
      return () => {
        gone = true;
      };
    }, []),
  );

  const [sheet, setSheet] = useState<null | 'look' | 'currency' | 'real' | 'none'>(null);
  const shut = () => setSheet(null);

  /** True when the app is on `to` now. While something is being sent, the money under it does not change. */
  const change = async (to: VeilNetworkName): Promise<boolean> => {
    try {
      await setNetwork(to);
      return true;
    } catch (error) {
      sayBriefly(say(error), 4000);
      return false;
    }
  };
  /** Each kind of money has a wallet of its own. Without one, nothing changes until somebody makes it. */
  const choose = async (to: VeilNetworkName) => {
    shut();
    if (!(await walletOn(to).catch(() => true))) return setSheet('none');
    if (!(await change(to))) return;
    setPasskeys(null);
    setWays(null);
    sayBriefly(to === 'mainnet' ? 'This is real money now.' : 'This is test money again.');
    void passkeyCount().then(setPasskeys, () => undefined);
    void waysBack().then(setWays);
  };
  const other = otherNetwork(networkName);
  /** Coming back here without a wallet leads back to the money there is one for. */
  const goAndGet = async (at: '/create-wallet' | '/login') => {
    shut();
    if (await change(other)) router.push(at);
  };

  return (
    <Screen testID="settings-screen" head={<Head title="Settings" right={null} />}>
      <View style={styles.page}>
        <On on="sand">
          <View style={[styles.money, { backgroundColor: sand.bg }]}>
            <View style={styles.words}>
              <Words as="heading">Your money</Words>
              <Words as="detail" muted>
                {real ? 'Real money. It has its own wallet.' : 'Test money has no value.'}
              </Words>
            </View>
            <Pill
              label="Test money or real money"
              names={{ Test: 'Test money', Real: 'Real money' }}
              options={['Test', 'Real']}
              value={real ? 'Real' : 'Test'}
              onChange={(next) => (next === 'Real' ? setSheet('real') : void choose('testnet'))}
              testID="settings-network"
            />
          </View>
        </On>

        <Group>This wallet</Group>
        <Go name="Passkeys" value={passkeys} onPress={() => router.push('/settings/passkeys')} first testID="settings-passkeys" />
        <Go name="Ways back in" value={ways} onPress={() => router.push('/settings/recovery')} testID="settings-recovery" />
        <Go name="Lock" value={timeout === 'never' ? 'Only when you leave' : `After ${timeout} minutes`} onPress={() => router.push('/settings/security')} testID="settings-lock" />
        <Go name="Apps with permission" value={isHydrated ? (grants.length === 0 ? 'None' : String(grants.length)) : null} onPress={() => router.push('/settings/permissions')} testID="settings-permissions" />
        <Go name="Address book" value={isLoaded ? (contacts.length === 0 ? 'Empty' : contacts.length === 1 ? '1 person' : `${contacts.length} people`) : null} onPress={() => router.push('/contacts')} testID="settings-contacts" />

        <Group>This app</Group>
        <Go name="What’s new" value={`${readyCards().length} cards`} onPress={() => void askForWhatsNew()} first testID="settings-news" />
        <Go name="Look" value={LOOKS.find((look) => look.value === preference)?.name} onPress={() => setSheet('look')} testID="settings-look" />
        <Go name="Money shown in" value={MONEY[currency]} onPress={() => setSheet('currency')} testID="settings-currency" />
        <Go name="Notifications" value={refused ? 'Off in your phone' : notifications} onPress={() => router.push('/settings/notifications')} testID="settings-notifications" />
        <Go name="Help and about" onPress={() => router.push('/settings/about')} testID="settings-about" />
        <Go name="Remove this wallet" onPress={() => router.push('/settings/danger')} testID="settings-remove" />
      </View>

      <Sheet visible={sheet === 'look'} onClose={shut} title="Look">
        <Choice
          options={LOOKS}
          value={preference}
          onPick={(look) => {
            selectLook(look);
            shut();
          }}
        />
      </Sheet>
      <Sheet visible={sheet === 'currency'} onClose={shut} title="Money shown in">
        <Words as="detail" muted style={styles.under}>
          Beside what you have. Nothing is changed into it.
        </Words>
        <Choice
          options={CURRENCY_CODES.map((code) => ({ value: code, name: MONEY[code] }))}
          value={currency}
          onPick={(code) => {
            selectCurrency(code);
            shut();
          }}
        />
      </Sheet>
      <Sheet visible={sheet === 'real'} onClose={shut} title="Use real money?" shout on="gold">
        <Words style={styles.body}>Real money has its own wallet, with its own balance. Your test money stays where it is.</Words>
        <Button label="Use real money" onPress={() => void choose('mainnet')} testID="settings-real-yes" />
        <Button label="Stay with test money" outline onPress={shut} style={styles.second} />
      </Sheet>
      <Sheet visible={sheet === 'none'} onClose={shut} title={real ? 'No wallet for test money yet' : 'No wallet for real money yet'}>
        <Words style={styles.body}>
          {real
            ? 'Test money has its own wallet, and this phone has none. Your real money stays where it is.'
            : 'Real money has its own wallet, and this phone has none. Your test money stays where it is.'}
        </Words>
        <Button label="Make one" onPress={() => void goAndGet('/create-wallet')} testID="settings-make-wallet" />
        <Button label="I already have one" outline onPress={() => void goAndGet('/login')} style={styles.second} testID="settings-have-wallet" />
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 4 },
  money: { borderRadius: 28, paddingHorizontal: 20, paddingVertical: 18, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 10, rowGap: 12 },
  words: { flexShrink: 1, gap: 1 },
  under: { marginTop: 4, marginBottom: 6 },
  body: { marginTop: 12, marginBottom: 22 },
  second: { marginTop: 10 },
});
