import { useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import type { Doing } from '../../services/act';
import { linkTo } from '../../services/act';
import { parseUnits } from '../../services/money';
import { say } from '../../services/say';
import { useDoing } from '../../services/useDoing';
import { finishMove, formatUnits, leaveMove, lookUpMove, type HalfMove, type YieldNow } from '../../services/yield';
import { forgetSent, settleSent, type SentFromYield } from '../../services/yieldSent';
import { ActionButton, Button, Field, LedgerLink, On, Words, useGround } from '../kit';
import type { Ends } from './ends';
import { sum } from './words';

/** The network is asked again this often about something it has not confirmed. */
const EVERY = 8_000;

function Box({ title, children, testID }: { title: string; children: ReactNode; testID: string }) {
  return (
    <On on="coral">
      <Coral testID={testID}>
        <Words as="heading">{title}</Words>
        {children}
      </Coral>
    </On>
  );
}
function Coral({ children, testID }: { children: ReactNode; testID: string }) {
  const { bg } = useGround();
  return <View testID={testID} accessibilityLiveRegion="polite" style={[styles.box, { backgroundColor: bg }]}>{children}</View>;
}

/** Asks `ask` now, and again until it gives true. */
function useAsking(ask: () => Promise<boolean>, on: boolean) {
  const last = useRef(ask);
  useEffect(() => {
    last.current = ask;
  });
  useEffect(() => {
    if (!on) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      const known = await last.current().catch(() => false);
      if (here && !known) timer = setTimeout(() => void look(), EVERY);
    };
    void look();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [on]);
}

/** Something that was sent, and that the network has not confirmed. Nothing else is sent until it has. */
export function NotKnownYet({ all, sent, onKnown }: { all: YieldNow; sent: SentFromYield; onKnown: (words: string) => void }) {
  const [cannotSay, setCannotSay] = useState(false);
  const ticket = { network: all.network, account: all.account ?? '' };
  useAsking(async () => {
    const outcome = await settleSent(ticket, sent);
    setCannotSay(outcome === 'cannot-say');
    if (outcome === 'went-through') onKnown(`${sent.what}: it went through.`);
    if (outcome === 'did-not') onKnown(`${sent.what}: it did not go through. Nothing moved.`);
    return outcome === 'went-through' || outcome === 'did-not';
  }, !cannotSay);
  return (
    <Box title="Not confirmed yet" testID="not-known">
      <Words>
        {cannotSay
          ? `${sent.what}. The network cannot say whether it went through. Look at the transaction before you go on.`
          : `${sent.what}. It was sent, and it may still go through. Veil keeps asking.`}
      </Words>
      <LedgerLink link={sent.link} />
      {cannotSay ? (
        <Button
          label="I have looked at it"
          outline
          onPress={() => {
            forgetSent(ticket);
            onKnown('Put away. Your places are read again.');
          }}
          testID="looked"
        />
      ) : null}
    </Box>
  );
}

/** A move that stopped half way: where the money is, and what is left to do. */
export function HalfWay({ all, half, ends, onRead }: { all: YieldNow; half: HalfMove; ends: Ends; onRead: (words?: string) => void }) {
  const { doing, busy, told } = useDoing<Doing<unknown>>();
  const [unanswered, setUnanswered] = useState(false);
  const [typed, setTyped] = useState('');
  const ticket = { network: all.network, account: all.account ?? '' };
  const waits = half.first !== null || half.sent !== null;
  useAsking(async () => {
    const looked = await lookUpMove(ticket.account);
    const known = !looked || looked.outcome === 'went-through' || looked.outcome === 'did-not';
    setUnanswered(looked?.outcome === 'unknown');
    if (known) onRead(looked?.which === 'second' && looked.outcome === 'went-through' ? `Your USDC is in ${half.toName}. The move is finished.` : undefined);
    return known;
  }, waits && !unanswered && !busy);

  const leave = (looked: boolean) => {
    if (leaveMove(ticket, looked)) onRead();
  };
  const amount = half.amount ?? parseUnits(typed);
  const what = half.amount === null ? 'What came out' : `${sum(half.amount)} USDC`;
  const finish = async () => {
    ends.hold(true);
    const ended = await finishMove(ticket, half, half.amount === null ? amount : null, told);
    ends.hold(false);
    // One that is not confirmed is kept with the move, and is looked up from there.
    if (ended.is === 'sent') ends.done(`Your USDC is in ${half.toName}. The move is finished.`, ended.link);
    else if (ended.is === 'unknown') ends.unsure(null);
  };

  if (waits) {
    const which = half.first ? 'first' : 'second';
    return (
      <Box title={half.first ? 'A move is not confirmed yet' : 'A move stopped halfway'} testID="half-waits">
        <Words>
          {half.first
            ? `Veil was moving your USDC from ${half.fromName} to ${half.toName}. The first transaction was sent, but the network has not confirmed it. Your money is in ${half.fromName} or in your spending account.`
            : `${what} came out of ${half.fromName} into your spending account. The second transaction, into ${half.toName}, was sent but not confirmed, so it may have gone in.`}
        </Words>
        <Words as="detail" muted>
          {unanswered ? `The network cannot say whether the ${which} transaction went through. Look at it before you go on.` : 'Veil keeps asking the network.'}
        </Words>
        <LedgerLink link={linkTo(all.network, half.first ? half.withdrawHash : (half.sent?.hash ?? null))} />
        {unanswered ? <Button label="I have looked at it" outline onPress={() => leave(true)} testID="looked" /> : null}
      </Box>
    );
  }
  return (
    <Box title="A move stopped halfway" testID="half">
      <Words>{`${what} came out of ${half.fromName} and is in your spending account. It did not go into ${half.toName}.`}</Words>
      {half.error ? <Words as="detail" muted>{`What stopped it: ${say(new Error(half.error))}`}</Words> : null}
      <LedgerLink link={linkTo(all.network, half.withdrawHash)} />
      {half.amount === null ? (
        <Field
          label="How much to put in"
          value={typed}
          onChange={setTyped}
          placeholder={all.funds ? formatUnits(all.funds.usdc) : '0'}
          after={<Words as="label" muted style={styles.unit}>USDC</Words>}
          input={{ keyboardType: 'decimal-pad' }}
          testID="half-amount"
        />
      ) : null}
      <ActionButton label={`Put it into ${half.toName}`} words={{ sending: 'Putting it in' }} doing={doing} disabled={amount === null} onPress={() => void finish()} testID="finish" />
      {busy || doing?.is === 'unknown' ? null : <Button label="Leave it in the spending account" outline onPress={() => leave(false)} testID="leave" />}
    </Box>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 22, padding: 18, gap: 12, marginHorizontal: 20, marginBottom: 12 },
  unit: { paddingRight: 8 },
});
