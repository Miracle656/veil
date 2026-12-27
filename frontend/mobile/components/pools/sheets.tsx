import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { Doing } from '../../services/act';
import { formatUnits, type Coin, type Money } from '../../services/money';
import { mostToPutIn, quotePutIn, quoteTakeOut, type PoolNow, type PoolsNow, type PutInQuote, type TakeOutQuote } from '../../services/pools';
import { ActionButton, Button, Coin as CoinMark, Figure, Keypad, LedgerLink, Line, Pill, Press, Sheet, TextLink, Words, isUnderWay, useGround, useMeasures } from '../kit';
import { MoveMoney, MoveRow, QuietRow, has, moveTitle } from '../kit/MoveMoney';
import { bothWords, spokenPair } from './words';

/** The coin of this wallet that a token of a pool is, when it is one that can be moved. */
const coinOf = ({ issuer, name, verified }: PoolNow['pool']['a']['token']): Coin | null => (issuer === null ? 'XLM' : verified && name === 'USDC' ? 'USDC' : null);

type Common = { pools: PoolsNow; doing: Doing | null; onClose: () => void };

/** The end of both: teal, with what went in or came back. */
function Done({ sum, spoken, words, link, onClose }: { sum: string; spoken: string; words: string; link: string | null; onClose: () => void }) {
  return (
    <View style={styles.done}>
      <Figure size={88} label={spoken} live>
        {sum}
      </Figure>
      <Words>{words}</Words>
      <LedgerLink link={link} />
      <Button label="Done" onPress={onClose} testID="pool-done" />
    </View>
  );
}

/** Two tokens go in together: one is typed, the pool says how much of the other. */
export function PutInSheet({
  now,
  money,
  onPress,
  onMoved,
  onHeld,
  getting,
  onGetUsdc,
  onFill,
  ...common
}: Common & {
  now: PoolNow | null;
  money: Money | null;
  onPress: (quote: PutInQuote) => void;
  onMoved: (words: string) => void;
  onHeld: (busy: boolean) => void;
  /** Test USDC or test XLM is on its way. */
  getting: boolean;
  onGetUsdc: () => void;
  onFill: () => void;
}) {
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  const it = now ?? last;
  const [moving, setMoving] = useState<Coin | null>(null);
  const [busy, setBusy] = useState(false);
  const { doing, onClose } = common;
  const sent = doing?.is === 'sent' && !getting ? doing : null;
  const hold = (next: boolean) => {
    setBusy(next);
    onHeld(next);
  };
  return (
    <Sheet
      visible={!!now}
      onClose={moving ? () => setMoving(null) : onClose}
      held={isUnderWay(doing) || busy}
      on={sent ? 'teal' : 'sand'}
      title={sent ? 'It is in the pool' : moving ? moveTitle(money, moving) : 'Put in two tokens'}
      testID="put-sheet"
    >
      {!it ? null : moving && money ? (
        <MoveMoney
          money={money}
          coin={moving}
          onBusy={hold}
          onMoved={(words) => {
            setMoving(null);
            onMoved(words);
          }}
        />
      ) : (
        <PutIn key={it.id} it={it} money={money} sent={sent} onPress={onPress} onMove={setMoving} getting={getting} onGetUsdc={onGetUsdc} onFill={onFill} {...common} />
      )}
    </Sheet>
  );
}

function PutIn({
  it,
  pools,
  money,
  doing,
  sent,
  onPress,
  onClose,
  onMove,
  getting,
  onGetUsdc,
  onFill,
}: Common & {
  it: PoolNow;
  money: Money | null;
  sent: Extract<Doing, { is: 'sent' }> | null;
  onPress: (quote: PutInQuote) => void;
  onMove: (coin: Coin) => void;
  getting: boolean;
  onGetUsdc: () => void;
  onFill: () => void;
}) {
  const most = mostToPutIn(it, pools);
  const [side, setSide] = useState<'a' | 'b'>('a');
  const [typed, setTyped] = useState(() => (most && most.a >= 10_000_000n ? '1' : ''));
  // The first key begins a new amount, instead of going on with the one that stands there.
  const [fresh, setFresh] = useState(true);
  const [given, setGiven] = useState<PutInQuote | null>(null);
  const under = isUnderWay(doing);

  if (it.closed) return <Words style={styles.closed}>{it.closed}</Words>;
  if (sent && given) {
    return <Done sum={bothWords(it, given.outcome)} spoken={spokenPair(it, given.outcome)} words={`About ${spokenPair(it, given.outcome)}. It earns a share of each swap’s fee from now on, and you can take it out at any time.`} link={sent.link} onClose={onClose} />;
  }

  const said = typed ? quotePutIn({ now: it, pools, side, typed }) : null;
  const pair = said ? (said.ok ? said.quote.most : said.most) : null;
  const free = (s: 'a' | 'b') => {
    const { token } = it.pool[s];
    return pools.has ? (token.issuer === null ? pools.has.xlm : (pools.has.tokens[token.key] ?? 0n)) : null;
  };
  const choose = (next: 'a' | 'b') => {
    if (next === side || under) return;
    setTyped(pair ? formatUnits(pair[next]) : '');
    setSide(next);
    setFresh(true);
  };

  // What is short, or what else there is in the wallet.
  const coins = (['a', 'b'] as const).map((s) => ({ s, coin: coinOf(it.pool[s].token) })).filter((x): x is { s: 'a' | 'b'; coin: Coin } => x.coin !== null);
  const short = coins.find(({ s }) => (free(s) ?? 0n) < (pair?.[s] ?? 1n));
  const inWallet = (coin: Coin) => (money?.wallet[coin] ?? 0n) > 0n;
  const offer = short && inWallet(short.coin) ? short.coin : (coins.find(({ coin }) => inWallet(coin))?.coin ?? null);
  const test = pools.network === 'testnet' && pools.has;
  const empty = test && pools.has!.xlm === 0n;

  return (
    <View style={styles.put}>
      {(['a', 'b'] as const).map((s) => (
        <Side
          key={s}
          code={it.pool[s].token.code}
          name={it.pool[s].token.name}
          has={free(s)}
          amount={s === side ? typed : pair ? formatUnits(pair[s]) : ''}
          chosen={s === side}
          onPress={() => choose(s)}
          testID={`side-${s}`}
        />
      ))}
      <Keypad
        value={fresh ? '' : typed}
        disabled={under}
        onChange={(next) => {
          setTyped(next);
          setFresh(false);
        }}
      />
      {offer ? (
        <MoveRow money={money} coin={offer} disabled={under} onPress={() => onMove(offer)} />
      ) : empty ? (
        <QuietRow words="Your spending account is empty" action="Get test money" disabled={under} onPress={onFill} testID="pool-fill" />
      ) : test && short?.coin === 'USDC' ? (
        <QuietRow words="10 test USDC, for test XLM" action="Get it" disabled={under} onPress={onGetUsdc} testID="pool-usdc" />
      ) : null}
      {said?.ok ? (
        <Words as="small" muted testID="put-cost">
          {`The network fee is up to ${formatUnits(said.quote.xlm.fee)} XLM.${
            said.quote.xlm.locks > 0n ? ` The first time in a pool locks ${formatUnits(said.quote.xlm.locks)} XLM. It stays yours, and it comes back when you take everything out.` : ''
          }`}
        </Words>
      ) : null}
      <ActionButton
        label={typed ? 'Put in with your passkey' : 'Type an amount'}
        disabled={!typed}
        why={said && !said.ok ? said.why : null}
        words={{ sending: getting ? 'Getting test money' : 'Putting it in' }}
        doing={doing}
        onPress={() => {
          if (!said?.ok) return;
          setGiven(said.quote);
          onPress(said.quote);
        }}
        testID="put-in-now"
      />
      {most && !under ? (
        <TextLink
          label="As much as possible"
          onPress={() => {
            // The scarcer of the two decides, and all of it is typed. XLM is always the first of a pool.
            const scarce = most.b === free('b') ? 'b' : 'a';
            setSide(scarce);
            setTyped(formatUnits(most[scarce]));
            setFresh(true);
          }}
          style={styles.most}
          testID="put-most"
        />
      ) : null}
    </View>
  );
}

/** One of the two tokens. The chosen one is typed, and has a bar beside it. */
function Side({ code, name, has: free, amount, chosen, onPress, testID }: { code: string; name: string; has: bigint | null; amount: string; chosen: boolean; onPress: () => void; testID: string }) {
  const ground = useGround();
  const { width } = useMeasures();
  return (
    <Press onPress={onPress} label={`${amount || '0'} ${name}. ${chosen ? 'This one is typed' : 'Type this one instead'}`} state={{ selected: chosen }} sink={1} style={[styles.side, { borderBottomColor: chosen ? ground.text : ground.line, borderBottomWidth: chosen ? 2 : 1 }]} testID={testID}>
      <CoinMark code={code} size={32} />
      <View style={styles.grow}>
        <Words as="name">{name}</Words>
        {free !== null ? <Words as="small" muted>{`${has(free)} ready`}</Words> : null}
      </View>
      <Figure silent size={44} room={width * 0.42} align="right" color={amount && chosen ? ground.text : ground.muted} style={styles.own}>
        {amount || '0'}
      </Figure>
    </Press>
  );
}

const PARTS = ['25%', '50%', '75%', 'All'] as const;

/** What a part of the share gives back. It works on both networks. */
export function TakeOutSheet({ now, pools, doing, onPress, onClose }: Omit<Common, 'doing'> & { now: PoolNow | null; doing: Doing<string | null> | null; onPress: (quote: TakeOutQuote) => void }) {
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  const it = now ?? last;
  const [part, setPart] = useState<(typeof PARTS)[number]>('All');
  const [given, setGiven] = useState<TakeOutQuote | null>(null);
  const { small } = useMeasures();
  const sent = doing?.is === 'sent' ? doing : null;
  const said = it ? quoteTakeOut({ now: it, pools, percent: part === 'All' ? '100' : part.replace('%', '') }) : null;
  return (
    <Sheet visible={!!now} onClose={onClose} held={isUnderWay(doing)} title={sent ? 'It is back' : 'Take out'} on="teal" testID="take-sheet">
      {!it || !said ? null : sent && given ? (
        <Done sum={bothWords(it, given.back)} spoken={spokenPair(it, given.back)} words={`About ${spokenPair(it, given.back)}. It is in your spending account, ready to use.${sent.value ? ` ${sent.value}` : ''}`} link={sent.link} onClose={onClose} />
      ) : (
        <View style={styles.put}>
          {said.ok ? (
            <>
              <Figure size={small ? 72 : 96} label={spokenPair(it, said.quote.back)} live>
                {bothWords(it, said.quote.back)}
              </Figure>
              <Pill fill options={PARTS} value={part} onChange={(next) => !isUnderWay(doing) && setPart(next)} label="How much of it" testID="part" />
              <View>
                <Line first name="You get about" value={spokenPair(it, said.quote.back)} />
                <Line name="It goes to" value="Your spending account" />
              </View>
              <Words as="small" muted>
                {`You get at least 99.5% of these amounts. If the price moves more than that first, nothing is taken out. The network fee is up to ${formatUnits(said.quote.xlm.fee)} XLM.${
                  said.quote.xlm.lock ? ` ${said.quote.xlm.lock}` : ''
                }`}
              </Words>
            </>
          ) : null}
          <ActionButton
            label="Take out with your passkey"
            why={said.ok ? null : said.why}
            words={{ sending: 'Taking it out' }}
            doing={doing}
            onPress={() => {
              if (!said.ok) return;
              setGiven(said.quote);
              onPress(said.quote);
            }}
            testID="take-out-now"
          />
        </View>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  put: { gap: 12, paddingTop: 6 },
  done: { gap: 14, paddingTop: 8 },
  closed: { paddingVertical: 10 },
  most: { alignSelf: 'center', marginTop: -6 },
  side: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 4 },
  grow: { flex: 1, minWidth: 0 },
  own: { alignSelf: 'center', width: 'auto', flexShrink: 0 },
});
