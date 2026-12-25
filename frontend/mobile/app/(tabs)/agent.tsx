import '../../lib/polyfills';

import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useRouter } from 'expo-router';

import { AgentAnswer, type Turn } from '../../components/agent/AgentAnswer';
import { EXAMPLES, NOT_SEEN_ON_TESTNET } from '../../components/agent/handOff';
import { hasKey, leftToday, useKept, useVisitRead } from '../../components/agent/visit';
import { Block, Field, Head, Icon, Press, Reading, Screen, Shape, TAB_BAR, TextLink, useGround, useInFront, useMeasures, Words } from '../../components/kit';
import { useContacts } from '../../hooks/useContacts';
import { useNetwork } from '../../hooks/useNetwork';
import { useReduceMotion } from '../../hooks/useReduceMotion';
import { getFeePayerAddress } from '../../lib/activity';
import { historyFromMessages, sendAgentMessage } from '../../lib/agentClient';
import { nextMessageId, type AgentMessage } from '../../lib/agentMessages';
import { getWalletAddress } from '../../lib/walletStore';
import { say } from '../../services/say';

/** What was said, as the assistant is told it again with the next question. */
const historyOf = (turns: readonly Turn[]) =>
  historyFromMessages(
    turns.flatMap((turn): AgentMessage[] => [
      { id: `${turn.id}-q`, kind: 'user', text: turn.asked },
      ...(turn.reply ? [{ id: `${turn.id}-a`, kind: 'agent' as const, text: turn.reply.response }] : []),
    ]),
  );

/**
 * The Agent tab: what the agent with a key may still spend today, one field, three
 * examples. It prepares; the person approves each thing, on the screen it leads to
 * or here, with what the transaction itself says.
 */
export default function AgentScreen() {
  const { networkName } = useNetwork();
  // Everything said here belongs to one network.
  return <Agent key={networkName} />;
}

function Agent() {
  const router = useRouter();
  const calm = useReduceMotion();
  const { networkName } = useNetwork();
  const { small } = useMeasures();
  const { contacts } = useContacts();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [typed, setTyped] = useState('');
  const [thinking, setThinking] = useState<string | null>(null);
  const body = useRef<Animated.ScrollView>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const test = networkName === 'testnet';
  const ask = async (words: string) => {
    const asked = words.trim();
    if (!asked || thinking) return;
    setTyped('');
    setThinking(asked);
    let turn: Turn;
    try {
      const [wallet, account] = await Promise.all([getWalletAddress(), getFeePayerAddress().catch(() => null)]);
      const walletAddress = wallet ?? account;
      if (!walletAddress) throw new Error('There is no wallet on this phone yet, so there is nothing for the agent to do.');
      const reply = await sendAgentMessage({ message: asked, walletAddress, feePayerAddress: account ?? undefined, history: historyOf(turns) });
      turn = { id: nextMessageId('turn'), asked, reply, account };
    } catch (error) {
      turn = { id: nextMessageId('turn'), asked, trouble: say(error) };
    }
    if (!here.current) return;
    setThinking(null);
    setTurns((all) => [...all, turn]);
  };
  const toEnd = useCallback(() => body.current?.scrollToEnd({ animated: !calm }), [calm]);
  const count = turns.length;
  useEffect(() => {
    if (!count && !thinking) return;
    const soon = setTimeout(toEnd, 60);
    return () => clearTimeout(soon);
  }, [count, thinking, toEnd]);

  const talking = turns.length > 0 || !!thinking;
  const friend = contacts[0]?.name.trim() || 'Ada';
  return (
    <Screen
      testID="agent-screen"
      keyboard
      bodyRef={body}
      head={<Head place title="Agent" />}
      footOn="lilac"
      foot={
        <>
          <Field
            label="What should I do?"
            placeholder="What should I do?"
            value={typed}
            onChange={setTyped}
            input={{ returnKeyType: 'send', autoCapitalize: 'sentences', maxLength: 1000, onSubmitEditing: () => void ask(typed) }}
            after={<Go off={!typed.trim() || !!thinking} onPress={() => void ask(typed)} />}
            testID="agent-field"
          />
          <AboveTheBar />
        </>
      }
    >
      <Block on="lilac">
        {talking ? (
          <>
            {turns.map((turn, i) => (
              <AgentAnswer key={turn.id} turn={turn} first={!i} contacts={contacts} network={networkName} />
            ))}
            {thinking ? (
              <AgentAnswer turn={{ id: 'now', asked: thinking }} first={!turns.length} contacts={contacts} network={networkName}>
                <Reading testID="agent-thinking">
                  <Shape width="88%" />
                  <Shape width="64%" />
                </Reading>
              </AgentAnswer>
            ) : (
              <TextLink label="Start again" onPress={() => setTurns([])} style={styles.again} testID="agent-clear" />
            )}
          </>
        ) : (
          <>
            {test ? (
              <Left onPress={() => router.push('/dashboard?tool=agent-limits')} />
            ) : (
              <Words as="shout" style={small ? styles.shoutSmall : styles.shout}>
                {'It prepares,\nyou approve'}
              </Words>
            )}
            <View style={styles.room} />
            <Words as="heading">Type what you want done</Words>
            <Words style={styles.under}>
              The agent prepares it. You approve each one with your passkey.{test ? ` ${NOT_SEEN_ON_TESTNET}` : ''}
            </Words>
            {EXAMPLES[networkName](friend).map((example, i) => (
              <Example key={example} onPress={() => void ask(example)} testID={`agent-example-${i}`}>
                {example}
              </Example>
            ))}
          </>
        )}
      </Block>
    </Screen>
  );
}

/** What the agent with a key of its own may still spend today. It leads to where that is set. */
function Left({ onPress }: { onPress: () => void }) {
  const { small } = useMeasures();
  const kept = useKept();
  useVisitRead(useInFront());
  const left = leftToday(kept);
  const words = left ? `${left.left} of ${left.of} XLM\nleft today` : hasKey(kept) ? 'It has a key' : 'It has no\nkey yet';
  return (
    <>
      <Words as="shout" style={small ? styles.shoutSmall : styles.shout} label={words.replace('\n', ' ')} testID="agent-today">
        {words}
      </Words>
      <Press role="link" label="Agent limits" onPress={onPress} style={styles.link} testID="agent-to-limits">
        <Underlined>Agent limits</Underlined>
        <Icon name="go" size={18} weight={2} />
      </Press>
    </>
  );
}

function Underlined({ children }: { children: string }) {
  const { text } = useGround();
  return (
    <View style={[styles.underlined, { borderBottomColor: text }]}>
      <Words as="label">{children}</Words>
    </View>
  );
}

function Example({ children, onPress, testID }: { children: string; onPress: () => void; testID: string }) {
  const { line } = useGround();
  return (
    <Press label={children} onPress={onPress} style={[styles.example, { borderTopColor: line }]} testID={testID}>
      <Words style={styles.grow}>{children}</Words>
      <Icon name="out" size={20} />
    </Press>
  );
}

/** The round button at the end of the field. */
function Go({ off, onPress }: { off: boolean; onPress: () => void }) {
  const ground = useGround();
  return (
    <Press label="Send" disabled={off} onPress={onPress} sink={0.94} style={[styles.go, { backgroundColor: off ? ground.line : ground.button }]} testID="agent-send">
      <Icon name="up" size={22} weight={2.2} color={off ? ground.muted : ground.onButton} />
    </Press>
  );
}

/** The bar with the four places lies over the foot. While the keyboard is up, the bar is gone and so is its room. */
function AboveTheBar() {
  const { height } = useReanimatedKeyboardAnimation();
  const { bottom } = useMeasures();
  const room = useAnimatedStyle(() => ({ height: Math.max(0, TAB_BAR - 2 - Math.max(0, -height.value - bottom)) }));
  return <Animated.View style={room} />;
}

const styles = StyleSheet.create({
  shout: { fontSize: 68, lineHeight: 74, marginTop: 2 },
  shoutSmall: { fontSize: 52, lineHeight: 57, marginTop: 2 },
  room: { flexGrow: 1, minHeight: 12 },
  under: { marginTop: 6, marginBottom: 10 },
  link: { minHeight: 48, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 10 },
  underlined: { borderBottomWidth: 1.5, paddingBottom: 2 },
  go: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', marginRight: -6 },
  again: { marginTop: 4 },
  example: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 6, borderTopWidth: 1 },
  grow: { flex: 1 },
});
