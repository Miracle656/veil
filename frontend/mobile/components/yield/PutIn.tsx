import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { Doing } from '../../services/act';
import { fillWithTestMoney } from '../../services/money';
import { useDoing } from '../../services/useDoing';
import { useRead } from '../../services/useRead';
import { formatUnits, getTestMoney, putIn, quotePutIn, quoteTestMoney, type PlaceNow, type YieldNow } from '../../services/yield';
import { keepIfUnknown } from '../../services/yieldSent';
import { ActionButton, Figure, Keypad, Line, Press, Reading, Shape, TextLink, Trouble, useGround, useMeasures, Words } from '../kit';
import type { Ends } from './ends';
import { sum } from './words';

/** What the places lend on testnet is swapped for with 100 test XLM, or half of what there is when that is less. */
const SWAP = 1_000_000_000n;
const LEAVE = 20_000_000n;

/** Inside the sheet "Put in": how much, what it would earn, one passkey. On testnet the test dollars come first. */
export function PutIn({ all, now, ends }: { all: YieldNow; now: PlaceNow; ends: Ends }) {
  const [more, setMore] = useState(false);
  const test = all.network === 'testnet';
  const has = all.funds === undefined ? null : (all.funds?.usdc ?? 0n);
  if (test && has !== null && (has === 0n || more)) return <TestDollars all={all} ends={ends} got={() => setMore(false)} />;
  return <Amount all={all} now={now} has={has} ends={ends} more={test ? () => setMore(true) : undefined} />;
}

function Amount({ all, now, has, ends, more }: { all: YieldNow; now: PlaceNow; has: bigint | null; ends: Ends; more?: () => void }) {
  const ground = useGround();
  const { small } = useMeasures();
  const { doing, busy, told } = useDoing<Doing<unknown>>();
  const [typed, setTyped] = useState('');
  const quote = quotePutIn({ now, all, typed });
  const why = typed === '' ? now.closed : quote.ok ? null : quote.why;
  const press = async () => {
    if (!quote.ok) return;
    ends.hold(true);
    const ended = await putIn(quote.quote, told);
    ends.hold(false);
    const amount = `${sum(quote.quote.amount)} USDC`;
    if (ended.is === 'sent') {
      // The vault says whether it passed the money on. Idle money earns nothing.
      const idle = ended.value.invested === false ? ' It sits idle in the vault for now, so it earns nothing yet.' : '';
      ends.done(`${amount} is lent out.${idle}`, ended.link);
    } else if (ended.is === 'unknown') ends.unsure(keepIfUnknown(quote.quote, `Putting ${amount} into ${now.name}`, ended));
  };
  return (
    <View style={styles.body}>
      <Figure size={small ? 72 : 96} unit="USDC" color={typed ? undefined : ground.muted} label={typed ? `${typed} USDC` : 'No amount yet'} testID="put-amount">
        {typed || '0'}
      </Figure>
      <View>
        <Line first name="It goes into" value={now.name} />
        {has === null ? null : (
          <View style={[styles.ready, { borderTopColor: ground.line }]}>
            <Words as="label" muted style={styles.plain}>{`${sum(has)} USDC ready to use`}</Words>
            <Press label={`All of it, ${sum(has)} USDC`} disabled={busy} onPress={() => setTyped(formatUnits(has))} style={styles.all} testID="put-all">
              <Words as="pill" style={styles.under}>All of it</Words>
            </Press>
          </View>
        )}
        {quote.ok && quote.quote.year !== null ? <Line name="In a year, estimated" value={`+${sum(quote.quote.year)} USDC`} testID="put-year" /> : null}
      </View>
      <Keypad value={typed} onChange={setTyped} disabled={busy} />
      <Words as="detail" muted>
        {more ? 'It is lent through another team’s contracts, and it can be lost.' : ['It is lent through another team’s contracts. Veil does not hold it or insure it, and it can be lost.', ...now.back].join(' ')}
      </Words>
      <ActionButton label={typed ? 'Put in with your passkey' : 'Type an amount'} words={{ sending: 'Putting it in' }} doing={doing} why={why} disabled={!quote.ok} onPress={() => void press()} testID="put" />
      {more && !busy ? <TextLink label="Get more test USDC" onPress={more} testID="more-test" /> : null}
    </View>
  );
}

/** Testnet: the places lend Blend's own test USDC, which nobody has at first. */
function TestDollars({ all, ends, got }: { all: YieldNow; ends: Ends; got: () => void }) {
  const { small } = useMeasures();
  const { doing, told } = useDoing<Doing<unknown>>();
  const free = all.funds?.xlm;
  const swap = free !== undefined && free < SWAP + LEAVE ? free / 2n : SWAP;
  const quoted = useRead(useCallback(() => quoteTestMoney(swap), [swap]));
  const quote = quoted.is === 'ready' ? quoted.value : null;
  const press = async () => {
    if (!all.account || !quote) return;
    ends.hold(true);
    if (all.funds === null) {
      // Nothing was ever sent to this account: the test network fills it first.
      told({ is: 'checking' });
      const filled = await fillWithTestMoney(all.account).catch(() => false);
      if (!filled) {
        told({ is: 'refused', message: 'The test network did not fill your account just now. Nothing was swapped. Try again in a moment.' });
        return ends.hold(false);
      }
    }
    const ended = await getTestMoney({ network: all.network, account: all.account }, { xlm: swap, least: quote.least }, told);
    ends.hold(false);
    if (ended.is === 'sent') {
      ends.again();
      got();
    }
  };
  return (
    <View style={styles.body}>
      <Words>These places lend a test USDC of their own. It is not the test USDC in your wallet, so swap some test XLM for it first.</Words>
      {quoted.is === 'reading' ? (
        <Reading><Shape width="60%" height={small ? 72 : 96} /></Reading>
      ) : quote ? (
        <>
          <Figure size={small ? 72 : 96} unit="USDC" label={`About ${sum(quote.usdc)} USDC`}>{sum(quote.usdc)}</Figure>
          <View>
            <Line first name="You swap" value={`${formatUnits(swap)} test XLM`} />
            <Line name="You get at least" value={`${sum(quote.least)} USDC`} />
          </View>
        </>
      ) : (
        <Trouble again={quoted.again}>{quoted.is === 'failed' ? quoted.message : 'Nobody offers a price for this swap just now. Try again in a moment.'}</Trouble>
      )}
      <ActionButton label="Get it with your passkey" words={{ sending: 'Swapping' }} doing={doing} disabled={!quote} onPress={() => void press()} testID="get-test" />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12, paddingTop: 6 },
  ready: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, borderTopWidth: 1, minHeight: 48, paddingVertical: 4 },
  plain: { fontFamily: 'Inter_400Regular', flexShrink: 1 },
  all: { minHeight: 48, justifyContent: 'center', paddingLeft: 12 },
  under: { textDecorationLine: 'underline' },
});
