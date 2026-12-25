import { useCallback, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type Animated from 'react-native-reanimated';

import { closed } from '../../services/open';
import { OnNetwork } from '../../services/OnNetwork';
import { readLentBefore } from '../../services/lentBefore';
import { useRead } from '../../services/useRead';
import { readHowVeilKnows, readYield, type PlaceLabel, type PlaceNow, type YieldNow } from '../../services/yield';
import { sentFromYield, type SentFromYield } from '../../services/yieldSent';
import type { VeilNetworkName } from '../../lib/network';
import {
  Button,
  Figure,
  Head,
  LedgerLink,
  Line,
  Pair,
  Plant,
  Press,
  Reading,
  Row,
  sayBriefly,
  Screen,
  Shape,
  Sheet,
  stageFor,
  TextLink,
  Trouble,
  useGround,
  useMeasures,
  useOpened,
  useStay,
  Words,
} from '../kit';
import type { Ends } from './ends';
import { Know } from './Know';
import { PutIn } from './PutIn';
import { idOf, Move, sourcesOf, TakeOut } from './TakeOut';
import { HalfWay, NotKnownYet } from './Unfinished';
import { clock, linesOf, percent, shortName, sum, type Known } from './words';

const EVERY = 60_000;

/** Yield: where dollars are lent, what is the person's, and how Veil knows what it says. */
export function Yield() {
  return (
    <OnNetwork
      waiting={
        <Screen on="teal" head={<Head title="Yield" />}>
          <BeingRead />
        </Screen>
      }
    >
      {(network) => <Lending network={network} />}
    </OnNetwork>
  );
}

type Open = 'put' | 'out' | 'move' | null;

function Lending({ network }: { network: VeilNetworkName }) {
  const opened = useOpened();
  const [busy, setBusy] = useState(false);
  useStay(busy);
  const [open, setOpen] = useState<Open>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [unsure, setUnsure] = useState<SentFromYield | null>(null);
  const body = useRef<Animated.ScrollView>(null);

  const all = useRead(opened ? readYield : null, { every: EVERY, pause: busy, last: readYield });
  const before = useRead(opened ? readLentBefore : null, { every: EVERY, pause: busy, last: readLentBefore });
  const { again: placesAgain } = all;
  const { again: beforeAgain } = before;
  const again = useCallback(() => {
    placesAgain();
    beforeAgain();
  }, [placesAgain, beforeAgain]);

  const shut = closed('yield-put-in', network);
  const head = <Head title="Yield" />;
  if (all.is !== 'ready') {
    return (
      <Screen on="teal" testID="yield" head={head} foot={<Foot shut={shut} />}>
        {all.is === 'failed' ? (
          <View style={styles.part}>
            <Trouble again={again} testID="yield-trouble">{all.message}</Trouble>
          </View>
        ) : (
          <BeingRead />
        )}
      </Screen>
    );
  }

  const now = all.value;
  const lent = before.is === 'ready' ? before.value.lent : [];
  const sources = sourcesOf(now, lent);
  // Where the person's money is comes first, then the highest rate.
  const mine = [...now.places].sort((a, b) => Number((b.held ?? 0n) - (a.held ?? 0n)))[0];
  const place = now.places.find((one) => one.place.id === chosen) ?? ((mine?.held ?? 0n) > 0n ? mine : now.places[0]);
  const from = sources.find((one) => idOf(one) === source) ?? sources.find((one) => one.kind === 'place' && one.now === place) ?? sources[0];
  const others = now.places.filter((one) => from?.kind === 'place' && one.place.id !== from.now.place.id && !one.closed);
  const target = others.find((one) => one.place.id === to) ?? others[0] ?? null;
  const ticket = now.account ? { network: now.network, account: now.account } : null;
  const sent = unsure ?? (ticket && sentFromYield(ticket));
  const waits = !!sent || !!now.half;
  /** No place said anything. Then there is no time to tell and nothing to look at. */
  const silent = now.places.length > 0 && now.places.every(({ venue }) => venue.figures === null);

  const close = () => setOpen(null);
  const tell = (words?: string) => {
    setUnsure(null);
    if (words) sayBriefly(words, 4200);
    again();
  };
  const ends: Ends = {
    hold: setBusy,
    done: (words, at) => {
      close();
      setLink(at);
      tell(words);
      body.current?.scrollTo({ y: 0, animated: true });
    },
    unsure: (one) => {
      close();
      setUnsure(one);
      again();
      body.current?.scrollTo({ y: 0, animated: true });
    },
    again,
  };
  const foot = (
    <Foot
      shut={shut}
      out={sources.length > 0 && !waits ? () => { setSource(null); setOpen('out'); } : undefined}
      // Nothing is put into places of which nothing is known.
      put={place && !silent && !waits ? () => setOpen('put') : undefined}
    />
  );

  return (
    <Screen on="teal" testID="yield" head={head} foot={foot} bodyRef={body}>
      {now.half ? <HalfWay all={now} half={now.half} ends={ends} onRead={tell} /> : sent ? <NotKnownYet all={now} sent={sent} onKnown={tell} /> : null}
      <Mine all={now} unread={before.is === 'ready' ? before.value.unread : []} silent={silent} />
      {link ? (
        <View style={styles.link}>
          <LedgerLink link={link} />
        </View>
      ) : null}
      {lent.length > 0 ? (
        <View style={styles.before}>
          {lent.map((one, i) => (
            <Row
              key={idOf({ kind: 'before', one })}
              first={!i}
              name={`${one.code} in ${one.poolName}`}
              detail="Lent before, take it out here"
              sum={sum(one.held)}
              unit={one.code}
              onPress={waits ? undefined : () => { setSource(idOf({ kind: 'before', one })); setOpen('out'); }}
              testID="lent-before"
            />
          ))}
        </View>
      ) : null}
      {silent ? (
        <View style={styles.silent}>
          <Trouble again={again} testID="yield-silent">Stellar did not answer just now, so nothing is known about these places.</Trouble>
        </View>
      ) : (
        <Places places={now.places} chosen={place} onChoose={setChosen} />
      )}
      {place && !silent ? <Facts key={place.place.id} place={place} at={all.at} mainnet={network === 'mainnet'} total={now.places.reduce((sum, { held }) => sum + (held ?? 0n), 0n)} /> : null}
      <View style={styles.note}>
        {all.trouble ? <Words as="detail" style={styles.trouble}>{`${all.trouble} What you see was read at ${clock(all.at)}.`}</Words> : null}
        <Words as="detail" muted>{now.note}</Words>
      </View>

      <Sheet visible={open === 'put' && !!place} onClose={close} title="Put in" on="sand" held={busy} testID="put-sheet">
        {place ? <PutIn all={now} now={place} ends={ends} /> : null}
      </Sheet>
      <Sheet visible={open === 'out' && !!from} onClose={close} title="Take out" on="teal" held={busy} testID="out-sheet">
        {from ? <TakeOut all={now} sources={sources} chosen={from} onChoose={setSource} onMove={shut || others.length === 0 ? undefined : () => setOpen('move')} ends={ends} /> : null}
      </Sheet>
      <Sheet visible={open === 'move' && from?.kind === 'place'} onClose={close} title="Move it" on="sand" held={busy} testID="move-sheet">
        {from?.kind === 'place' ? <Move all={now} from={from.now} to={target} onChoose={setTo} ends={ends} /> : null}
      </Sheet>
    </Screen>
  );
}

/** The way out on the left, the way in on the right. With real money there is only the way out. */
function Foot({ shut, out, put }: { shut: string | null; out?: () => void; put?: () => void }) {
  const takeOut = <Button label="Take out" outline disabled={!out} onPress={out} testID="take-out" />;
  if (shut) {
    return (
      <View style={styles.shut}>
        <Words as="detail" muted align="center" testID="put-closed">{shut}</Words>
        {out ? takeOut : null}
      </View>
    );
  }
  return (
    <Pair>
      {takeOut}
      <Button label="Put in" disabled={!put} onPress={put} testID="put-in" />
    </Pair>
  );
}

/** The plant and what is lent out. A place that did not answer is named, and never counted as empty. */
function Mine({ all, unread: alsoUnread, silent }: { all: YieldNow; unread: string[]; /** Nothing answered, and that is said once. */ silent: boolean }) {
  const { small } = useMeasures();
  const read = all.places.filter(({ held }) => held !== null);
  const total = read.reduce((sum, { held }) => sum + (held ?? 0n), 0n);
  const unread = [...new Set([...all.places.filter(({ venue }) => venue.figures === null).map(({ name }) => name), ...alsoUnread])];
  const known = read.length > 0;
  return (
    <>
      <View style={[styles.mine, { gap: small ? 16 : 22, paddingLeft: small ? 20 : 28 }]}>
        {known ? <Plant height={small ? 116 : 176} stage={stageFor(Number(total) / 1e7)} /> : null}
        <View style={styles.beside}>
          <Words as="label">Yours, lent out</Words>
          {known ? <Figure size={small ? 64 : 92} testID="lent-out">{sum(total)}</Figure> : <Words>{all.account ? 'Not read just now.' : 'There is no wallet here yet.'}</Words>}
          <Words as="detail" muted>USDC. The plant grows with what you put in.</Words>
        </View>
      </View>
      {unread.length > 0 && !silent ? (
        <Words as="detail" live style={styles.unread} testID="unread-places">
          {`${unread.join(' and ')} did not answer, so what you have there is not counted.`}
        </Words>
      ) : null}
    </>
  );
}

/** Up to three places side by side, each with its rate. */
function Places({ places, chosen, onChoose }: { places: PlaceNow[]; chosen: PlaceNow | undefined; onChoose: (id: string) => void }) {
  const ground = useGround();
  const { width, small, narrow, large } = useMeasures();
  const room = (width - 40 - 10 * (places.length - 1)) / Math.max(1, places.length);
  return (
    <View style={[styles.places, { marginTop: small ? 10 : 16 }]} accessibilityRole="radiogroup">
      {places.map((one) => {
        const now = one === chosen;
        const color = now ? ground.text : ground.muted;
        const name = shortName(one.name);
        const rate = one.rate === null ? 'The rate was not read' : `${percent(one.rate)} a year, estimated`;
        return (
          <Press
            key={one.place.id}
            role="radio"
            haptic
            state={{ selected: now, checked: now }}
            label={`${one.name}. ${rate}`}
            onPress={() => onChoose(one.place.id)}
            style={[styles.place, { borderTopColor: now ? ground.text : ground.line }]}
            testID={`place-${name}`}
          >
            <Words as="pill" color={color} maxFontSizeMultiplier={narrow && large ? 1.02 : undefined}>{name}</Words>
            {one.rate === null ? (
              <Words as="small" color={color}>Not read</Words>
            ) : (
              <>
                <Figure silent size={narrow ? 29 : 32} room={room} color={color}>{percent(one.rate)}</Figure>
                <Words as="small" color={color} maxFontSizeMultiplier={1.2}>a year, estimated</Words>
              </>
            )}
          </Press>
        );
      })}
    </View>
  );
}

/** The labels take some seconds, and change slowly: going back to a place does not read them again within five minutes. */
const FRESH = 5 * 60_000;
const kept = new Map<string, { at: number; labels: PlaceLabel[] | null }>();
async function labelsOf(kind: PlaceNow['place']['kind'], id: string): Promise<PlaceLabel[] | null> {
  const had = kept.get(id);
  if (had && Date.now() - had.at < FRESH) return had.labels;
  const labels = await readHowVeilKnows({ kind, id });
  kept.set(id, { at: Date.now(), labels });
  return labels;
}

/** "How Veil knows": each line is a read, and opens it. */
function Facts({ place, at, mainnet, total }: { place: PlaceNow; at: number; mainnet: boolean; /** All of the person's, in every place read. */ total: bigint }) {
  const { small } = useMeasures();
  const [shown, setShown] = useState<PlaceLabel | null>(null);
  const { kind, id } = place.place;
  const labels = useRead(useCallback(() => labelsOf(kind, id), [kind, id]), { last: `labels ${kind} ${id}` });
  const lines = linesOf(place, labels.is === 'ready' ? labels.value : null, mainnet);
  return (
    <View style={[styles.facts, { paddingTop: small ? 12 : 20 }]}>
      <Words as="heading">How Veil knows</Words>
      <Words as="detail" muted style={styles.when}>{`Read from Stellar at ${clock(at)}. Tap a line to see it.`}</Words>
      {place.venue.unread ? <Words live>{place.venue.unread}</Words> : null}
      {place.held !== null && place.held !== total ? <Line name="Yours here" value={`${sum(place.held)} USDC`} testID="yours-here" /> : null}
      {lines.map((line) => (
        <Fact key={line.id} line={line} onPress={line.label ? () => setShown(line.label) : undefined} failed={labels.is === 'failed'} />
      ))}
      {labels.is === 'failed' ? <TextLink label="Try again" onPress={labels.again} testID="labels-again" /> : null}
      <Know label={shown} place={place.name} onClose={() => setShown(null)} />
    </View>
  );
}

function Fact({ line, onPress, failed }: { line: Known; onPress?: () => void; failed: boolean }) {
  const ground = useGround();
  if (line.value !== null || failed) {
    return <Line name={line.name} value={line.value ?? 'Not read'} icon={line.warn ? 'warning' : undefined} onPress={onPress} testID={`fact-${line.id}`} />;
  }
  return (
    <View style={[styles.waiting, { borderTopColor: ground.line }]} accessible accessibilityLabel={`${line.name}: reading`}>
      <Words as="label" muted style={styles.plain}>{line.name}</Words>
      <Shape width={92} />
    </View>
  );
}

/** Before the first answer: shapes where the figures come, and no plant, because nobody knows yet how it stands. */
function BeingRead() {
  const { small } = useMeasures();
  return (
    <View style={styles.part}>
      <Reading testID="yield-reading">
        <View style={styles.shapes}>
          <Shape width={small ? 70 : 106} height={small ? 116 : 176} round={16} />
          <View style={styles.beside}>
            <Shape width="60%" />
            <Shape width="80%" height={small ? 58 : 84} />
            <Shape width="90%" />
          </View>
        </View>
        <Shape height={74} />
        <Shape width="50%" height={26} />
        <Shape />
        <Shape />
        <Shape />
      </Reading>
    </View>
  );
}

const styles = StyleSheet.create({
  part: { paddingHorizontal: 20 },
  mine: { flexDirection: 'row', alignItems: 'flex-end', paddingTop: 2, paddingRight: 20 },
  beside: { flex: 1, gap: 2, paddingBottom: 6 },
  shapes: { flexDirection: 'row', alignItems: 'flex-end', gap: 22 },
  unread: { paddingHorizontal: 20, paddingTop: 12 },
  link: { paddingHorizontal: 20 },
  silent: { paddingHorizontal: 20, paddingTop: 18 },
  before: { paddingHorizontal: 20, paddingTop: 8 },
  places: { flexDirection: 'row', gap: 10, paddingHorizontal: 20 },
  place: { flex: 1, borderTopWidth: 3, paddingTop: 10, paddingBottom: 8, minHeight: 74 },
  facts: { paddingHorizontal: 20 },
  when: { marginTop: 4, marginBottom: 6 },
  waiting: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, minHeight: 48, borderTopWidth: 1 },
  plain: { fontFamily: 'Inter_400Regular' },
  note: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12, gap: 10 },
  trouble: { fontFamily: 'Inter_600SemiBold' },
  shut: { gap: 12 },
});

