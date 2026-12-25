/**
 * What a voice can do, and what it never does. The facts are in lib/voice/boundary.ts, and
 * the long form is frontend/docs/pages/voice.mdx. Only what is true today is said. What
 * the makers of phones allow (VOICE_PLATFORM_CONSTRAINTS) is for people who build Veil.
 */

import { StyleSheet, View } from 'react-native';

import { Words } from '../../components/kit';
import { Go, Group, Page, Text } from '../../components/settings/parts';
import { openExternalUrl } from '../../lib/about';
import { VOICE_AUTHORISATION, VOICE_BOUNDARY_DOC_URL, VOICE_DOES, VOICE_NEVER_DOES, type VoiceFact } from '../../lib/voice/boundary';

export default function VoiceScreen() {
  return (
    <Page title="What a voice can do" testID="voice-screen">
      <Text>The assistant of your phone can read from Veil, and that is all. Nothing it asks can move money.</Text>
      <Group>What it does</Group>
      <Facts of={VOICE_DOES} />
      <Group>What it never does</Group>
      <Facts of={VOICE_NEVER_DOES} />
      <Group>What lets a payment go</Group>
      {VOICE_AUTHORISATION.map((step, i) => (
        <View key={step} style={styles.step}>
          <Words as="name">{`${i + 1}`}</Words>
          <Words style={styles.grow}>{step}</Words>
        </View>
      ))}
      <Go first name="The full page" detail="On the website" onPress={() => void openExternalUrl(VOICE_BOUNDARY_DOC_URL)} testID="voice-docs-link" />
    </Page>
  );
}

const Facts = ({ of }: { of: readonly VoiceFact[] }) => (
  <>
    {of.map((fact) => (
      <View key={fact.key} style={styles.fact}>
        <Words as="label">{fact.claim}</Words>
        <Words as="detail" muted>
          {fact.detail}
        </Words>
      </View>
    ))}
  </>
);

const styles = StyleSheet.create({
  fact: { paddingVertical: 8, gap: 2 },
  step: { flexDirection: 'row', gap: 14, paddingVertical: 8 },
  grow: { flex: 1 },
});
