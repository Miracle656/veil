import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';

import type { Doing } from '../../services/act';
import { takeOutLentBefore, type LentBefore } from '../../services/lentBefore';
import { useDoing } from '../../services/useDoing';
import { useRead } from '../../services/useRead';
import { feeWords, move, readFee, takeOut, takeOutWords, type Half, type PlaceNow, type YieldNow } from '../../services/yield';
import { keepIfUnknown } from '../../services/yieldSent';
import { ActionButton, Figure, Line, TextLink, useMeasures, Words } from '../kit';
import { Choice } from '../kit/Choice';
import type { Ends } from './ends';
import { percent, sum } from './words';

/** Something that can come out: a place of Yield, or what was lent before it in another asset. */
export type Source = { kind: 'place'; now: PlaceNow } | { kind: 'before'; one: LentBefore };
export const idOf = (source: Source): string => (source.kind === 'place' ? source.now.place.id : `${source.one.pool}${source.one.asset}${source.one.owner ?? ''}`);
export const holds = ({ held, venue }: PlaceNow): boolean => venue.figures === null || (held ?? 0n) > 0n;

/** Whatever may have money of the person's in it. A place that did not answer is one: nobody knows that it is empty. */
export const sourcesOf = (all: YieldNow, before: LentBefore[]): Source[] => [
  ...all.places.filter(holds).map((now) => ({ kind: 'place' as const, now })),
  ...before.map((one) => ({ kind: 'before' as const, one })),
];

const saysOf = (source: Source) => (source.kind === 'before' ? `${sum(source.one.held)} ${source.one.code}` : source.now.held === null ? 'Not read' : `${sum(source.now.held)} USDC`);
const nameOf = (source: Source) => (source.kind === 'before' ? `${source.one.poolName}, ${source.one.code}` : source.now.name);

/** Inside the sheet "Take out". It is open on both networks, always. */
export function TakeOut({ all, sources, chosen, onChoose, onMove, ends }: { all: YieldNow; sources: Source[]; chosen: Source; onChoose: (id: string) => void; onMove?: () => void; ends: Ends }) {
  const { small } = useMeasures();
  const { doing, busy, told, clear } = useDoing<Doing<unknown>>();
  const mainnet = all.network === 'mainnet';
  const place = chosen.kind === 'place' ? chosen.now : null;
  const code = chosen.kind === 'before' ? chosen.one.code : 'USDC';
  const held = chosen.kind === 'before' ? chosen.one.held : (place?.held ?? null);
  const free = chosen.kind === 'before' ? chosen.one.now : (place?.venue.figures?.free ?? null);
  const short = held !== null && free !== null && free < held;
  // On mainnet, and for what was lent before, a part can come out. A place on testnet gives all or nothing.
  const partly = short && (mainnet || chosen.kind === 'before');
  const why =
    short && !partly
      ? `${place?.name} has ${sum(free)} USDC free to pay out now, less than your ${sum(held)}. All of it cannot come out now.`
      : partly && free === 0n
        ? 'Everything there is lent out just now. You can take yours out as borrowers repay.'
        : null;

  const { account } = all;
  const poolId = mainnet && place?.place.kind === 'pool' && held ? place.place.id : null;
  const asset = place?.place.asset ?? '';
  const ask = useCallback(() => readFee('out', { kind: 'pool', id: poolId ?? '', asset }, account ?? '', null), [poolId, asset, account]);
  const fee = useRead(poolId ? ask : null, { pause: busy });
  const fees = fee.is === 'ready' ? fee.value : undefined;
  const [how, needs] = place && mainnet ? takeOutWords(all.funds, fees) : [];

  const press = async () => {
    if (!account) return;
    const ticket = { network: all.network, account };
    ends.hold(true);
    const ended = chosen.kind === 'before' ? await takeOutLentBefore(chosen.one, told) : await takeOut(ticket, chosen.now.place, told);
    ends.hold(false);
    if (ended.is === 'sent') {
      const { amount, left } = ended.value as { amount: bigint | null; left?: bigint };
      ends.done(`${amount === null ? 'It' : `${sum(amount)} ${code}`} is back, ready to use.${left ? ` ${sum(left)} ${code} is still lent out: take it out as borrowers repay.` : ''}`, ended.link);
    } else if (ended.is === 'unknown') ends.unsure(keepIfUnknown(ticket, `Taking ${code} out of ${nameOf(chosen)}`, ended));
  };

  return (
    <View style={styles.body}>
      {held === null ? (
        <Words>{`What you have in ${nameOf(chosen)} could not be read just now. You can still take it out: Veil reads it again first, and sends nothing if there is none.`}</Words>
      ) : (
        <Figure size={small ? 72 : 96} unit={code} testID="out-amount">{sum(partly ? (free ?? 0n) : held)}</Figure>
      )}
      <View>
        {sources.length > 1 ? (
          <View accessibilityRole="radiogroup">
            {sources.map((source, i) => (
              <Choice key={idOf(source)} first={!i} name={nameOf(source)} detail={saysOf(source)} chosen={idOf(source) === idOf(chosen)} disabled={busy} onPress={() => { clear(); onChoose(idOf(source)); }} />
            ))}
          </View>
        ) : (
          <Line first name="It comes from" value={nameOf(chosen)} />
        )}
        {partly && held !== null && free !== null ? <Line name="Stays in, lent out" value={`${sum(held - free)} ${code}`} /> : null}
        <Line name="It goes to" value="Your spending account" />
        {mainnet ? <Line name="Network fee" value={feeWords(fees)} /> : null}
      </View>
      {needs ? <Words as="detail">{needs}</Words> : how?.startsWith('Two') ? <Words as="detail" muted>{how}</Words> : null}
      <ActionButton label="Take out with your passkey" words={{ sending: 'Taking it out' }} doing={doing} why={why} onPress={() => void press()} testID="out" />
      {onMove && place && held && !busy ? <TextLink label="Move it to another place instead" onPress={onMove} testID="to-move" /> : null}
    </View>
  );
}

/** Inside the sheet "Move": all of it from one place to another, one passkey, two transactions. */
export function Move({ all, from, to, onChoose, ends }: { all: YieldNow; from: PlaceNow; to: PlaceNow | null; onChoose: (id: string) => void; ends: Ends }) {
  const { small } = useMeasures();
  const { doing, busy, told, clear } = useDoing<Doing<unknown> | Half>();
  const others = all.places.filter((now) => now.place.id !== from.place.id && !now.closed);
  const free = from.venue.figures?.free ?? 0n;
  const held = from.held ?? 0n;
  const why = others.length === 0 ? 'No other place takes money in just now.' : free < held ? `${from.name} has ${sum(free)} USDC free to pay out now, less than your ${sum(held)}. A move takes all of it out.` : null;
  const press = async () => {
    if (!all.account || !to) return;
    ends.hold(true);
    const ended = await move({ network: all.network, account: all.account }, from.place, to.place, told);
    ends.hold(false);
    // A move that did not finish is kept on this phone, and stands first on the screen.
    if (ended.is === 'sent') ends.done(`Your USDC is in ${to.name} now.`, ended.link);
    else if (ended.is === 'half' || ended.is === 'unknown') ends.unsure(null);
  };
  return (
    <View style={styles.body}>
      <Figure size={small ? 72 : 96} unit="USDC">{sum(held)}</Figure>
      <View>
        <Line first name="From" value={`${from.name}, ${from.rate === null ? 'rate not read' : percent(from.rate)}`} />
        <View accessibilityRole="radiogroup">
          {others.map((now) => (
            <Choice key={now.place.id} name={now.name} detail={now.rate === null ? 'Rate not read' : percent(now.rate)} chosen={now.place.id === to?.place.id} disabled={busy} onPress={() => { clear(); onChoose(now.place.id); }} />
          ))}
        </View>
      </View>
      <Words as="detail" muted>Two transactions, one passkey. If the second one stops, your USDC waits in your spending account. Rates are a year, estimated.</Words>
      <ActionButton label={to ? `Move it to ${to.name}` : 'Choose a place'} words={{ sending: 'Moving it' }} doing={doing} why={why} disabled={!to} onPress={() => void press()} testID="move-it" />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingTop: 6 },
});
