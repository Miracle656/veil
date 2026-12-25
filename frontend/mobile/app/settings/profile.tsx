/**
 * Profile — the mobile port of the web wallet's `app/settings/profile/page.tsx`.
 *
 * The same four fields in the same order, the same fifteen languages and four
 * roles, the same five personas, and the same defaults, so a profile set up in
 * the browser reads identically here. What differs is the plumbing: the web page
 * reads and writes `localStorage` synchronously during render, so the draft is
 * loaded in an effect here and every value is validated on its way in and out
 * (lib/agentProfile.ts).
 *
 * The name is the only free-text field, so it is the only one with something to
 * validate. It is bounded at {@link MAX_NAME_LENGTH} and scrubbed of control
 * characters before it is stored, because a name is interpolated into the
 * agent's greeting — a newline in there would put a fake line break in the
 * middle of anything that later prints it.
 *
 * Nothing on this screen puts the name anywhere but AsyncStorage. It is not a
 * route parameter, because expo-router would carry it in the URL, and deep
 * links are readable by other apps and end up in server logs; and it is not
 * logged, because a log line is a copy that outlives the setting. If the profile
 * ever needs to reach the agent, that goes in the POST body with the message,
 * which is where it already goes (lib/agentClient.ts).
 */

import { useCallback, useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';

import { Button, Field, sayBriefly, Sheet, TextLink } from '../../components/kit';
import { Choice, Go, Group, Page, Text } from '../../components/settings/parts';
import {
  DEFAULT_PROFILE,
  LANGUAGES,
  loadProfile,
  MAX_NAME_LENGTH,
  nameProblem,
  normaliseProfile,
  PERSONAS,
  replaceProfile,
  resetProfile,
  ROLES,
  type CompleteProfile,
} from '../../lib/agentProfile';

export default function ProfileSettingsScreen() {
  const [draft, setDraft] = useState<CompleteProfile>({ ...DEFAULT_PROFILE });

  useEffect(() => {
    let alive = true;
    void loadProfile().then((stored) => {
      if (alive) setDraft(normaliseProfile(stored));
    });
    return () => {
      alive = false;
    };
  }, []);

  const [choosing, setChoosing] = useState(false);
  const problem = nameProblem(draft.name);

  const save = useCallback(() => {
    if (problem) return;
    void replaceProfile(draft).then((stored) => {
      setDraft(stored);
      sayBriefly('It is kept.');
    });
  }, [draft, problem]);
  const reset = useCallback(() => {
    void resetProfile().then(() => {
      setDraft({ ...DEFAULT_PROFILE });
      sayBriefly('It is as it was at first.');
    });
  }, []);

  return (
    <Page title="Your name and your agent" testID="profile-screen" keyboard foot={<Button label="Keep it" disabled={!!problem} onPress={save} testID="profile-save" />}>
      <Text>Only your agent reads this. It stays on this phone and goes along when you ask it something.</Text>
      <Field
        label="Your name"
        value={draft.name}
        onChange={(name) => setDraft((now) => ({ ...now, name }))}
        placeholder="What should it call you?"
        trouble={problem}
        input={{ maxLength: MAX_NAME_LENGTH, autoComplete: 'off', autoCapitalize: 'words' }}
        style={styles.field}
        testID="profile-name"
      />
      <Go first name="Language" value={draft.language} onPress={() => setChoosing(true)} testID="profile-language" />
      <Group>You are here to</Group>
      <Choice label="You are here to" options={ROLES.map((role) => ({ value: role.value, name: role.label, detail: role.desc }))} value={draft.role} onPick={(role) => setDraft((now) => ({ ...now, role }))} />
      <Group>Its manner</Group>
      <Choice
        label="Its manner"
        options={PERSONAS.map((persona) => ({ value: persona.label, name: persona.label, detail: persona.desc }))}
        value={PERSONAS.find((persona) => persona.value === draft.persona)?.label ?? PERSONAS[0].label}
        onPick={(label) => setDraft((now) => ({ ...now, persona: (PERSONAS.find((persona) => persona.label === label) ?? PERSONAS[0]).value }))}
      />
      <TextLink label="Back to how it was at first" onPress={reset} testID="profile-reset" />
      <Sheet visible={choosing} onClose={() => setChoosing(false)} title="Language">
        <Choice
          options={LANGUAGES.map((language) => ({ value: language, name: language }))}
          value={draft.language}
          onPick={(language) => {
            setDraft((now) => ({ ...now, language }));
            setChoosing(false);
          }}
        />
      </Sheet>
    </Page>
  );
}

const styles = StyleSheet.create({ field: { marginTop: 8, marginBottom: 8 } });
