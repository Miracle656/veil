/**
 * Help and about: the version and whether it is the newest, where to get help, and
 * every setting that has no row of its own on the first page of Settings.
 */
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { Button, On, Row, sayBriefly, SmallButton, useRolesOf, Words } from '../../components/kit';
import { Go, Group, Page, Text } from '../../components/settings/parts';
import { useNetwork } from '../../hooks/useNetwork';
import { EXTERNAL_LINKS, getAppVersion, openDownloadUrl, openExternalUrl } from '../../lib/about';
import { checkForUpdate, type UpdateCheck } from '../../lib/appUpdate';
import { isNairaKycMismatch, isNairaVerified } from '../../lib/onramp';
import { isV2PreviewOffered } from '../../lib/v2/config';

/** The one link given to people: it always serves the newest version. */
const APK_LINK = 'https://github.com/Miracle656/veil/releases/latest/download/veil.apk';

/** Two of the links, by what people come here for. The rest stands under "More to read". */
const HELP = ['issues', 'docs'];
const HELP_WORDS: Record<string, [name: string, detail: string]> = {
  issues: ['Report a problem', 'Opens a form for the people who make Veil'],
  docs: ['How Veil works', 'The guides, on the website'],
};

type Identity = 'verified' | 'unverified' | 'stranded' | null;

export default function AboutScreen() {
  const router = useRouter();
  const { networkName } = useNetwork();
  const real = networkName === 'mainnet';
  const { version, build } = getAppVersion();
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const [checking, setChecking] = useState(true);
  const [failed, setFailed] = useState(false);

  const look = useCallback(async (force: boolean) => {
    setChecking(true);
    try {
      setUpdate(await checkForUpdate(force));
    } catch {
      setUpdate(null);
    } finally {
      setChecking(false);
    }
  }, []);
  useEffect(() => {
    void look(false);
  }, [look]);

  // On focus, because somebody comes back here right after doing it.
  const [identity, setIdentity] = useState<Identity>(null);
  useFocusEffect(
    useCallback(() => {
      let gone = false;
      if (real) {
        void Promise.all([isNairaVerified().catch(() => false), isNairaKycMismatch().catch(() => false)]).then(([verified, mismatch]) => {
          // Stranded wins: such a phone believes it is verified, and buying would refuse it.
          if (!gone) setIdentity(mismatch ? 'stranded' : verified ? 'verified' : 'unverified');
        });
      }
      return () => {
        gone = true;
      };
    }, [real]),
  );

  const newest = update && update.state !== 'current' && 'latest' in update ? update.latest : null;
  return (
    <Page title="Help and about" testID="about-screen">
      <Version
        name={`Veil ${version}`}
        says={
          checking
            ? 'Looking for a newer version'
            : update?.state === 'current'
              ? 'This is the newest version.'
              : update?.state === 'update'
                ? 'There is a newer version.'
                : (update?.reason ?? 'It could not be checked whether there is a newer one.')
        }
        build={build ? `Build ${build}` : 'Development build'}
      >
        {newest ? (
          <>
            <Button
              label="Get the newest version"
              onPress={() => {
                setFailed(false);
                void openDownloadUrl(newest.url).then((opened) => setFailed(!opened));
              }}
              testID="download-apk"
            />
            <Words as="detail" muted selectable>
              {failed ? `Your browser did not open. Type this in it: ${APK_LINK}` : 'It installs over this one. Your wallet and your passkey stay.'}
            </Words>
          </>
        ) : (
          <SmallButton label="Look again" outline busy={checking} onPress={() => void look(true)} testID="about-look" />
        )}
      </Version>

      <Group>Help</Group>
      {EXTERNAL_LINKS.filter((link) => HELP.includes(link.key))
        .sort((a, b) => HELP.indexOf(a.key) - HELP.indexOf(b.key))
        .map((link, i) => (
          <Go key={link.key} first={i === 0} name={HELP_WORDS[link.key][0]} detail={HELP_WORDS[link.key][1]} onPress={() => void openExternalUrl(link.url)} />
        ))}
      <Go name="Our Discord" detail="Show there that this wallet is yours" onPress={() => router.push('/link-discord')} testID="about-discord" />

      <Group>About you</Group>
      <Go first name="Your name and your agent" detail="How it calls you, its language, its manner" onPress={() => router.push('/settings/profile')} testID="about-profile" />
      <Go name="Veil name" detail="Be paid by name" onPress={() => router.push('/names')} testID="about-name" />
      {identity === 'verified' ? <Row name="Identity for naira" detail="Your NIN is confirmed. Naira is open." high={60} /> : null}
      {identity === 'unverified' ? <Go name="Identity for naira" detail="A check of your NIN, once, before you buy or pay with naira" onPress={() => router.push('/verify')} testID="about-identity" /> : null}
      {identity === 'stranded' ? <Go name="Identity for naira" detail="It needs our help. Open it to see what to send us." onPress={() => router.push('/buy-ngn')} testID="about-identity" /> : null}
      <Go name="Veil-ians" detail="Twenty veiled figures for people with a Veil name" onPress={() => router.push('/veil-ians')} testID="about-veilians" />

      <Group>Beneath the surface</Group>
      <Go first name="Coins this wallet can hold" detail="Add one, or take one off" onPress={() => router.push('/assets')} testID="about-coins" />
      <Go name="What a voice can do" detail="It reads. It never moves money." onPress={() => router.push('/settings/voice')} testID="about-voice" />
      <Go name="What leaves this phone" onPress={() => router.push('/settings/privacy')} testID="about-privacy" />
      <Go name="Network" detail={real ? 'The addresses this app talks to' : 'Its addresses, and more test money'} onPress={() => router.push('/settings/network')} testID="about-network" />
      {isV2PreviewOffered() ? <Go name="Quantum-ready wallet" detail="A test with test money" onPress={() => router.push('/settings/v2-preview')} testID="about-v2" /> : null}

      <Group>More to read</Group>
      {EXTERNAL_LINKS.filter((link) => !HELP.includes(link.key)).map((link, i) => (
        <Go
          key={link.key}
          first={i === 0}
          name={link.label}
          onPress={() => void openExternalUrl(link.url).catch(() => sayBriefly('Your browser did not open.'))}
        />
      ))}
      <Text muted style={styles.end}>
        Veil is open source under the MIT licence.
      </Text>
    </Page>
  );
}

function Version({ name, says, build, children }: { name: string; says: string; build: string; children: React.ReactNode }) {
  const sand = useRolesOf('sand');
  return (
    <On on="sand">
      <View style={[styles.version, { backgroundColor: sand.bg }]}>
        <View style={styles.names}>
          <Words as="heading">{name}</Words>
          <Words as="detail" muted>
            {build}
          </Words>
        </View>
        <Words live>{says}</Words>
        {children}
      </View>
    </On>
  );
}

const styles = StyleSheet.create({
  version: { borderRadius: 28, padding: 20, gap: 12, alignItems: 'stretch' },
  names: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  end: { marginTop: 18 },
});
