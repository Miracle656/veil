import * as Clipboard from 'expo-clipboard';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { VeilNetworkName } from '../../lib/network';
import type { Doing } from '../../services/act';
import { accountIn, bringIn, findSent, forgetTransfer, ofOneUsdc, readRoutes, transactionIn, turnUsdcOn, type Bringing, type Route, type Routes, type SentBefore, type Unfinished } from '../../services/crossChain';
import { closed } from '../../services/open';
import { OnNetwork } from '../../services/OnNetwork';
import { say } from '../../services/say';
import { useDoing } from '../../services/useDoing';
import { useRead } from '../../services/useRead';
import {
  ActionButton,
  Address,
  Button,
  Field,
  Figure,
  Head,
  Icon,
  LedgerLink,
  Line,
  Note,
  Press,
  Reading,
  sayBriefly,
  Row,
  Screen,
  Shape,
  Sheet,
  short,
  SmallButton,
  Trouble,
  useGround,
  useMeasures,
  useOpened,
  useStay,
  Words,
} from '../kit';
import { Choice } from '../kit/Choice';
import { whenInWords } from '../money/words';
import { Stops } from './Stops';

const SITE = 'app.useveilapp.xyz';

/** Other chains: dollars that were sent from a computer, brought into this wallet. */
export function OtherChains() {
  return <OnNetwork waiting={<Screen on="sand" head={<Head title="Other chains" />}><Stops /></Screen>}>{(network) => <Bring network={network} />}</OnNetwork>;
}

/** "Base Sepolia" is Base, "Polygon Amoy" is Polygon: its people know it by that. */
const chainName = (name: string) => name.replace(/ (Sepolia|Amoy|Fuji)$/, '');
function fromWords(routes: Route[]): string {
  const [one, two, ...rest] = routes.map(({ chain }) => chainName(chain.name));
  return [one, two, rest.length > 0 ? `${rest.length} more` : null].filter(Boolean).join(', ');
}
const clock = (at: Date) => at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

type Arrived = Extract<Bringing, { is: 'arrived' }>;

function Bring({ network }: { network: VeilNetworkName }) {
  const { narrow } = useMeasures();
  const shut = closed('other-chain', network);
  const opened = useOpened();
  const read = useRead(opened && !shut ? readRoutes : null, { last: readRoutes });
  const { again } = read;
  const [asking, setAsking] = useState(false);
  const [arrived, setArrived] = useState<Arrived | null>(null);
  /** How each transfer stands that was asked about since the screen opened. */
  const [how, setHow] = useState<Record<string, { transfer: Unfinished; is: Bringing }>>({});
  const stops = useRef(new Map<string, AbortController>());
  const running = Object.values(how).some(({ is }) => is.is === 'asking' || is.is === 'waiting');
  // It may take half an hour: put back in the deck, the card goes on asking.
  useStay(running);
  useEffect(() => {
    const all = stops.current;
    return () => all.forEach((stop) => stop.abort());
  }, []);

  const bring = async (transfer: Unfinished) => {
    if (stops.current.has(transfer.hash)) return;
    const stop = new AbortController();
    stops.current.set(transfer.hash, stop);
    const told = (is: Bringing) => {
      setHow((now) => ({ ...now, [transfer.hash]: { transfer, is } }));
      // From here on it stands on the screen, with its own way to stop.
      if (is.is === 'waiting') setAsking(false);
    };
    const ended = await bringIn(transfer, told, stop.signal);
    stops.current.delete(transfer.hash);
    if (ended.is === 'arrived') {
      setAsking(false);
      setArrived(ended);
      setHow(({ [transfer.hash]: _, ...rest }) => rest);
    }
    if (ended.is !== 'unknown') again();
  };
  const putAway = async (hash: string) => {
    await forgetTransfer(hash).catch(() => undefined);
    setHow(({ [hash]: _, ...rest }) => rest);
    again();
    sayBriefly('It is off your list. You can still bring it in by its transaction.', 4200);
  };

  const now = read.is === 'ready' ? read.value : null;
  const listed = now?.unfinished ?? [];
  const onWay = [
    ...Object.values(how).filter(({ is, transfer }) => ['waiting', 'left'].includes(is.is) || listed.some(({ hash }) => hash === transfer.hash)).map(({ transfer }) => transfer),
    ...listed.filter(({ hash }) => !how[hash]),
  ];
  const takes = now && now.routes.length > 0;

  return (
    <Screen
      on="sand"
      testID="other-chains"
      head={<Head title="Other chains" />}
      foot={shut ? <Words muted align="center" testID="chains-closed">{shut}</Words> : <Button label="I sent it already" disabled={!takes} onPress={() => setAsking(true)} testID="sent-already" />}
    >
      <Stops />
      <View style={styles.part}>
        {onWay.length > 0 ? (
          <View style={styles.way}>
            <Words as="heading">{onWay.length > 1 ? 'Not here yet' : 'Your transfer'}</Words>
            {onWay.map((transfer) => (
              <OnItsWay
                key={transfer.hash}
                transfer={transfer}
                name={now?.routes.find(({ chain }) => chain.domain === transfer.domain)?.chain.name ?? null}
                how={how[transfer.hash]?.is ?? null}
                onStop={() => stops.current.get(transfer.hash)?.abort()}
                onLook={() => void bring(transfer)}
                onPutAway={() => void putAway(transfer.hash)}
              />
            ))}
          </View>
        ) : null}
        {shut ? null : (
          <>
            <Words as="heading">Start it on a computer at</Words>
            <Press label={`${SITE}. Copy the address`} onPress={() => void Clipboard.setStringAsync(SITE).then(() => sayBriefly('The address is copied.'), () => undefined)} style={styles.site} testID="copy-site">
              <Figure silent size={narrow ? 42 : 48}>{SITE.toUpperCase()}</Figure>
            </Press>
            <Words style={styles.how}>Send from there, then come back and press the button. Veil finds your USDC and brings it in.</Words>
          </>
        )}
        {shut ? null : read.is === 'reading' ? (
          <Reading testID="chains-reading"><Shape /><Shape /><Shape /><Shape /></Reading>
        ) : read.is === 'failed' ? (
          <Trouble again={again} testID="chains-trouble">{read.message}</Trouble>
        ) : now?.why ? (
          <Trouble again={again} testID="chains-trouble">{now.why}</Trouble>
        ) : now ? (
          <WhatItTakes now={now} again={again} />
        ) : null}
      </View>

      <Sheet visible={asking} onClose={() => setAsking(false)} title="Which transaction?" testID="which-sheet">
        {now ? <Which routes={now.routes} how={how} onFind={(transfer) => void bring(transfer)} /> : null}
      </Sheet>
      <ItIsHere arrived={arrived} onClose={() => setArrived(null)} />
    </Screen>
  );
}

/** What stands in the way of the spending account, besides USDC being off. */
const NEEDS = {
  'no-account': 'Your spending account is not on Stellar yet. Send it about 2 XLM first, then turn USDC on, so the dollars can land there.',
  'usdc-blocked': 'Your spending account may not receive USDC now: Circle, which issues it, has not authorised it.',
  'usdc-full': 'Your spending account has no room for 100 more USDC under the limit set on it. Move some out first.',
};

function WhatItTakes({ now, again }: { now: Routes; again: () => void }) {
  const one = ofOneUsdc(now.routes);
  const { doing, told } = useDoing<Doing>();
  const turnOn = async () => {
    const ended = await turnUsdcOn(told);
    if (ended.is === 'sent') {
      sayBriefly('Your spending account takes USDC now.');
      again();
    }
  };
  return (
    <>
      <Line name="From" value={fromWords(now.routes)} testID="chains-from" />
      {one ? <Line name="For 1 USDC you get" value={`${one.get} or more`} /> : null}
      {now.limits ? <Line name="At a time" value={`${now.limits.least} to ${now.limits.most} USDC`} testID="chains-limits" /> : null}
      <Line name="Time" value="Usually under a minute" />
      {one ? <Line name="Circle’s fee" value={`Up to ${one.fee} USDC`} /> : null}
      {now.limits && now.lands?.kind === 'spending' ? (
        <View style={styles.lands} testID="chains-lands">
          <Words as="detail" muted>It is real money. Before you send, see that the computer shows this address:</Words>
          <Address label="Your spending account">{now.lands.address}</Address>
        </View>
      ) : null}
      {now.lands?.needs && now.lands.needs !== 'usdc-off' ? (
        <Note testID="lands-needs" style={styles.needs}>{NEEDS[now.lands.needs]}</Note>
      ) : now.lands?.needs ? (
        <Note
          testID="lands-needs"
          style={styles.needs}
          below={
            <View style={styles.turnOn}>
              <ActionButton label="Turn USDC on" words={{ sending: 'Turning it on' }} outline doing={doing} onPress={() => void turnOn()} testID="turn-on" />
            </View>
          }
        >
          Your spending account cannot hold USDC yet. Turn it on before you send, so it can land there. This locks 0.5 XLM.
        </Note>
      ) : null}
    </>
  );
}

/** A transfer this phone knows of that has not arrived. It stays here until it does, or until it is put away. */
function OnItsWay({ transfer, name, how, onStop, onLook, onPutAway }: { transfer: Unfinished; name: string | null; how: Bringing | null; onStop: () => void; onLook: () => void; onPutAway: () => void }) {
  const ground = useGround();
  const running = how?.is === 'asking' || how?.is === 'waiting';
  const words =
    how?.is === 'waiting'
      ? how.detail
      : how?.is === 'asking'
        ? 'Looking for it.'
        : how?.is === 'unknown'
          ? how.message
          : how?.is === 'refused'
            ? `${how.message}${how.again ? ` You can ask again after ${clock(how.again)}.` : ''}`
            : how?.is === 'left'
              ? 'Veil stopped looking. It is not lost: look again whenever you like.'
              : 'Not here yet, when Veil last looked.';
  return (
    <View style={[styles.one, { backgroundColor: ground.shape }]} testID="on-its-way">
      <View accessible accessibilityLiveRegion="polite" accessibilityLabel={`${name ? `From ${name}. ` : ''}${words}`}>
        <Words as="name">{name ? `From ${name}` : 'From another chain'}</Words>
        <Words as="address" muted>{short(transfer.hash)}</Words>
        <Words style={styles.words}>{words}</Words>
      </View>
      <View style={styles.across}>
        {running ? (
          <SmallButton label="Stop" outline onPress={onStop} testID="stop" />
        ) : (
          <>
            <SmallButton label="Look again" onPress={onLook} testID="look-again" />
            <SmallButton label="Take it off" outline spoken="Take it off the list" onPress={onPutAway} testID="put-away" />
          </>
        )}
      </View>
    </View>
  );
}

/** How one that was found stands, in a few words. */
const saidOf = (is: Bringing | undefined): string | null =>
  is?.is === 'asking' ? 'Looking for it' : is?.is === 'refused' || is?.is === 'unknown' ? is.message : is?.is === 'waiting' ? 'On its way' : null;

/** Which chain, and the transaction: typed, pasted, or in a link to it. Or the account it was sent from, and then Veil finds it. */
function Which({ routes, how, onFind }: { routes: Route[]; how: Record<string, { is: Bringing }>; onFind: (transfer: Unfinished) => void }) {
  const ground = useGround();
  const [domain, setDomain] = useState(routes[0]?.chain.domain ?? 0);
  const [choosing, setChoosing] = useState(false);
  const [text, setText] = useState('');
  const found = transactionIn(text, routes);
  const account = found ? null : accountIn(text);
  const { doing, busy, told, clear } = useDoing<{ is: 'asking' } | { is: 'refused'; message: string }>();
  /** What the account sent to this wallet, when it was looked up. */
  const [sent, setSent] = useState<{ of: string; found: SentBefore[]; since: Date | null; all: boolean } | null>(null);
  const look = async (of: string) => {
    told({ is: 'asking' });
    try {
      const answer = await findSent(domain, of);
      clear();
      setSent({ of: `${domain}:${of}`, ...answer });
      if (answer.found.length === 1) onFind({ domain, hash: answer.found[0].hash });
    } catch (error) {
      told({ is: 'refused', message: say(error) });
    }
  };
  const list = account && sent?.of === `${domain}:${account}` ? sent : null;
  const mine = found ? how[found.hash]?.is : undefined;
  const type = (next: string) => {
    setText(next);
    const at = transactionIn(next, routes)?.domain;
    if (at !== undefined && at !== null) setDomain(at);
  };
  const chain = routes.find((route) => route.chain.domain === domain)?.chain;
  const trouble = text.trim() !== '' && !found && !account && (text.length >= 66 || !/^\s*0?x?[0-9a-f]*\s*$/i.test(text)) ? 'That is not a transaction. It starts with 0x and has 64 letters and digits after it.' : null;
  return (
    <View style={styles.sheet}>
      <Words>Copy it from the wallet you sent from. It starts with 0x. The account you sent from does too, and Veil looks for what it sent you.</Words>
      <Press label={`Sent from ${chain?.name ?? 'which chain'}. Choose another chain`} state={{ expanded: choosing }} onPress={() => setChoosing(!choosing)} style={[styles.from, { borderColor: ground.outline, backgroundColor: ground.dark ? ground.field : '#FFFFFF' }]} testID="sent-from">
        <Words muted style={styles.grow}>Sent from</Words>
        <Words as="label" style={styles.chain} align="right">{chain?.name ?? ''}</Words>
        <Icon name="down" size={18} weight={2} />
      </Press>
      {choosing ? (
        <View accessibilityRole="radiogroup">
          {routes.map((route, i) => (
            <Choice key={route.chain.domain} first={!i} name={route.chain.name} chosen={route.chain.domain === domain} onPress={() => { setDomain(route.chain.domain); setChoosing(false); }} testID={`chain-${route.chain.domain}`} />
          ))}
        </View>
      ) : null}
      <Field
        label="The transaction, or the account you sent from"
        value={text}
        onChange={type}
        placeholder="0x…"
        mono
        trouble={trouble}
        after={
          <Press label="Paste" onPress={() => void Clipboard.getStringAsync().then((pasted) => type(pasted.trim()), () => undefined)} style={styles.paste} testID="paste">
            <Words as="label">Paste</Words>
          </Press>
        }
        testID="transaction"
      />
      {list && list.found.length !== 1 ? (
        <View testID="found-list" accessibilityLiveRegion="polite">
          {list.found.length ? (
            list.found.map((one, i) => (
              <Row key={one.hash} first={!i} name={`${one.usdc} USDC`} detail={[one.leftAt ? `Sent ${whenInWords(one.leftAt.getTime())}` : null, saidOf(how[one.hash]?.is)].filter(Boolean).join('. ')} onPress={() => onFind({ domain, hash: one.hash })} testID={`found-${i}`} />
            ))
          ) : (
            <Words>{`That account sent nothing to this wallet${list.since ? ` since ${list.since.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}` : ''}. One that went through a bridge app may not show: paste its transaction instead.`}</Words>
          )}
        </View>
      ) : null}
      {mine?.is === 'unknown' ? <Note testID="find-unknown">{mine.message}</Note> : null}
      <ActionButton
        label="Find it"
        doing={account ? doing : mine?.is === 'refused' ? { ...mine, message: `${mine.message}${mine.again ? ` You can ask again after ${clock(mine.again)}.` : ''}` } : mine?.is === 'asking' ? mine : null}
        disabled={(!found && !account) || busy}
        onPress={() => (found ? onFind({ domain, hash: found.hash }) : account ? void look(account) : undefined)}
        testID="find"
      />
    </View>
  );
}

/** It has arrived: how much, and in whose account. */
function ItIsHere({ arrived, onClose }: { arrived: Arrived | null; onClose: () => void }) {
  const { small } = useMeasures();
  const [last, setLast] = useState(arrived);
  if (arrived && arrived !== last) setLast(arrived);
  return (
    <Sheet visible={arrived !== null} onClose={onClose} title={!last?.mine ? 'It arrived elsewhere' : last.now ? 'It is here' : 'It was here already'} on="teal" testID="arrived">
      {last ? (
        <View style={styles.sheet}>
          <Figure size={small ? 72 : 96} unit="USDC">{last.usdc}</Figure>
          <Words testID="arrived-where">
            {last.mine
              ? `It is in your ${last.to.startsWith('C') ? 'wallet' : 'spending account, ready to use'}.`
              : `It went to ${short(last.to)}, which is not this wallet. Nothing came in here.`}
          </Words>
          <LedgerLink link={last.link} />
          <Button label="Done" onPress={onClose} testID="arrived-done" />
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  part: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 12 },
  site: { minHeight: 60, justifyContent: 'center' },
  how: { fontSize: 16, lineHeight: 24, marginTop: 6, marginBottom: 16 },
  needs: { marginTop: 14 },
  lands: { gap: 4, paddingTop: 12 },
  turnOn: { paddingTop: 12 },
  way: { gap: 12, marginBottom: 28 },
  one: { borderRadius: 22, padding: 16, gap: 12 },
  words: { marginTop: 6 },
  across: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  sheet: { gap: 12, paddingTop: 8 },
  from: { minHeight: 60, borderRadius: 30, borderWidth: 1.5, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20 },
  grow: { flex: 1 },
  chain: { flexShrink: 1 },
  paste: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12 },
});
