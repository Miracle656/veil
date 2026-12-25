import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ASSISTANT_QUESTION_CHARS, ask, assistantIsReady, type AgentTold, type AssistantStep, type Bought, type Visit } from '../../services/agent';
import { useDoing } from '../../services/useDoing';
import { useRead } from '../../services/useRead';
import { ActionButton, Answer, Field, LedgerLink, Note, Reading, Row, Sheet, Words, useStay } from '../kit';
import { refusedWords } from './visit';

/** What the assistant can be asked without typing. The second is only sold where the agent may not pay. */
const EXAMPLES = ['Get me lunch and something to read', 'Buy some fresh fruit'];

/** One purchase of the assistant, as a sentence. */
export const boughtWords = (one: Bought, limitXlm: number): string =>
  'item' in one ? `Bought from ${one.shop} for 1 XLM: “${one.item}”` : 'refusal' in one ? refusedWords(one.refusal, one.shop, limitXlm) : `Buying from ${one.shop} did not work. ${one.failed}`;

/** Veil's assistant shops with the agent's key: it says what it wants, the phone pays, and the wallet still decides. */
export function AskSheet({ visit, visible, onClose, onSpent }: { visit: Visit; visible: boolean; onClose: () => void; onSpent: () => void }) {
  const [question, setQuestion] = useState('');
  const [step, setStep] = useState<AssistantStep | null>(null);
  const [bought, setBought] = useState<Bought[]>([]);
  const [reply, setReply] = useState<string | null>(null);
  const { doing, busy, told, clear } = useDoing<{ is: string; message?: string }>();
  const there = useRead(visible ? assistantIsReady : null);
  useStay(busy);
  const say = async (words: string) => {
    const asked = words.trim();
    if (!asked) return;
    setQuestion(asked);
    setBought([]);
    setReply(null);
    clear();
    const ended = await ask(visit, asked, { step: setStep, bought: (one) => { setBought((all) => [...all, one]); onSpent(); } }, told as AgentTold<{ reply: string }>);
    setStep(null);
    if (ended.is === 'sent') setReply(ended.value.reply);
    onSpent();
  };
  const now = step?.kind === 'buying' ? `Buying from ${step.shop}` : 'Thinking';
  const limit = visit.key?.limitXlm ?? 0;
  return (
    <Sheet visible={visible} onClose={onClose} on="lilac" title="What should it buy?" held={busy} testID="agent-ask-sheet">
      <Words as="detail" muted style={styles.under}>
        Veil’s assistant picks the shops and pays with the agent’s key. The wallet still decides.
      </Words>
      {there.is === 'reading' ? (
        <Reading />
      ) : there.is !== 'ready' || !there.value ? (
        <Note testID="agent-ask-none">The assistant is not there just now. You can still let the agent buy at each shop.</Note>
      ) : (
        <>
          <Field
            label="What should it buy?"
            placeholder="Say what you want"
            value={question}
            onChange={setQuestion}
            input={{ maxLength: ASSISTANT_QUESTION_CHARS, editable: !busy, returnKeyType: 'send', autoCapitalize: 'sentences', onSubmitEditing: () => void say(question) }}
            testID="agent-question"
          />
          {!reply && !busy && !bought.length
            ? EXAMPLES.map((one, i) => <Row key={one} first={!i} high={56} name={one} onPress={() => void say(one)} testID={`agent-example-${i}`} />)
            : null}
          <View style={styles.answers}>
            {bought.map((one, i) => (
              <Note key={i} tone={'item' in one ? 'good' : 'bad'} below={'item' in one ? <LedgerLink link={one.link} /> : null}>
                {boughtWords(one, limit)}
              </Note>
            ))}
            {reply ? (
              <Note icon="agent" testID="agent-reply">
                {reply}
              </Note>
            ) : null}
            <Answer doing={doing} />
            <ActionButton
              label={reply ? 'Ask again' : 'Ask'}
              quiet
              onPress={() => void say(question)}
              doing={doing?.is === 'unknown' ? null : doing}
              words={{ checking: 'Thinking', sending: now }}
              disabled={!question.trim()}
              testID="agent-ask-go"
            />
          </View>
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  under: { marginTop: 4, marginBottom: 12 },
  answers: { gap: 10, marginTop: 12 },
});
