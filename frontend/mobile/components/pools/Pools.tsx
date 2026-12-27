import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useCurrency } from '../../hooks/useCurrency';
import { linkTo, type Doing } from '../../services/act';
import { fillWithTestMoney, readMoney } from '../../services/money';
import { OnNetwork } from '../../services/OnNetwork';
import { getUsdcForPerps } from '../../services/perps';
import { LEAST_IN_POOL_USD, mostToPutIn, putIn, readPools, settlePools, showLargeFiat, takeOut, type PoolNow, type PutInQuote, type TakeOutQuote } from '../../services/pools';
import { useDoing } from '../../services/useDoing';
import { useRead } from '../../services/useRead';
import { untilOver, useSettle } from '../../services/useSettle';
import { ActionButton, Block, Button, Coins, Figure, Head, LedgerLink, Note, On, Reading, Row, Screen, Shape, SmallButton, Trouble, Words, sayBriefly, useGround, useMeasures, useOpened, useStay } from '../kit';
import { PutInSheet, TakeOutSheet } from './sheets';
import { bothWords, feeWords, priceWords, spokenPair } from './words';

/**
 * Stellar's own pools. What is yours stands first, with its way out; then the pools
 * of tokens Veil knows, with what they hold; then what can go wrong. There is no
 * yearly rate: nobody can say one honestly.
 */
export const Pools = () => <OnNetwork waiting={<Waiting />}>{() => <List />}</OnNetwork>;

const Waiting = () => (
  <Screen on="ink" head={<Head title="Pools" />}>
    <View style={styles.part}>
      <Reading />
    </View>
  </Screen>
);

type What = 'put' | 'out' | 'money';

/** "2:05 PM". */
const timeOf = (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

function List() {
  const opened = useOpened();
  const { currency, rate } = useCurrency();
  const { doing, busy, told, clear } = useDoing<Doing<any>>();
  const [what, setWhat] = useState<What>('put');
  const [putting, setPutting] = useState<string | null>(null);
  const [taking, setTaking] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  useStay(busy);

  const read = useRead(opened ? readPools : null, { every: 30_000, pause: busy, last: readPools });
  const money = useRead(opened ? readMoney : null, { every: 60_000, pause: busy || moving, last: readMoney });
  const now = read.is === 'ready' ? read.value : null;
  const { again: poolsAgain } = read;
  const { again: moneyAgain } = money;
  const again = useCallback(() => {
    poolsAgain();
    moneyAgain();
  }, [poolsAgain, moneyAgain]);

  const ticket = now?.account ? { network: now.network, account: now.account } : null;
  const waiting = now?.waiting ?? null;
  const unknown = doing?.is === 'unknown' ? doing : null;
  const over = useMemo(() => untilOver(unknown?.until ?? null), [unknown]);
  useSettle(ticket, busy ? null : unknown ? (unknown.hash ?? 'sent') : (waiting?.hash ?? null), unknown && what === 'money' ? over : settlePools, (became) => {
    clear();
    setPutting(null);
    setTaking(null);
    again();
    if (became !== 'nothing') sayBriefly(became === 'went-through' ? 'It went through.' : 'It did not go through. Nothing moved.');
  });

  /** Reading may be a ledger behind, so after something was sent it is read twice. */
  const [soon, setSoon] = useState(0);
  useEffect(() => {
    if (!soon) return;
    const timer = setTimeout(again, 4_000);
    return () => clearTimeout(timer);
  }, [soon, again]);
  const ended = (is: string) => {
    if (is !== 'sent' && is !== 'unknown') return;
    again();
    if (is === 'sent') setSoon((times) => times + 1);
  };
  const put = async (quote: PutInQuote) => {
    if (busy) return;
    setWhat('put');
    ended((await putIn(quote, told)).is);
  };
  const out = async (quote: TakeOutQuote) => {
    if (busy) return;
    setWhat('out');
    ended((await takeOut(quote, told)).is);
  };
  const getUsdc = async () => {
    if (!ticket || busy) return;
    setWhat('money');
    const { is } = await getUsdcForPerps(ticket, told);
    if (is === 'sent') clear();
    ended(is);
  };
  const fill = async () => {
    if (!ticket || busy) return;
    setWhat('money');
    told({ is: 'sending' });
    if (await fillWithTestMoney(ticket.account).catch(() => false)) clear();
    else told({ is: 'refused', message: 'The test network did not give any test money just now. Try again in a moment.' });
    again();
  };
  const leave = () => {
    setPutting(null);
    setTaking(null);
    if (doing && doing.is !== 'unknown') clear();
  };

  const pools = now?.pools ?? [];
  const mine = pools.filter((pool) => pool.mine);
  const free = pools.filter((pool) => !pool.closed);
  /** The largest one that something can go into now, or else the largest. */
  const first = now ? (free.find((pool) => mostToPutIn(pool, now)) ?? free[0] ?? null) : null;
  const shut = now && pools.length > 0 && free.length === 0 ? pools[0].closed : null;
  const open = (id: string) => {
    if (busy) return;
    if (doing && doing.is !== 'unknown') clear();
    setPutting(id);
  };

  const foot =
    waiting && !busy ? (
      <Button label="Not known yet" disabled testID="put-in" />
    ) : (
      <ActionButton label="Put in" doing={null} closed={shut} disabled={!first} why={now && !now.account ? 'Open or make a wallet first.' : null} onPress={() => first && open(first.id)} testID="put-in" />
    );

  return (
    <Screen on="ink" head={<Head title="Pools" />} footOn="sand" foot={foot} testID="pools">
      {waiting && !busy ? (
        <View style={styles.part}>
          <Note below={<LedgerLink link={now ? linkTo(now.network, waiting.hash) : null} />} testID="pool-waiting">
            {waiting.what === 'put-in'
              ? `Your money was sent to the ${waiting.pool} pool, and Stellar has not answered yet. It may be in the pool already. Veil keeps asking.`
              : `Veil asked the ${waiting.pool} pool for your money, and Stellar has not answered yet. It may be back already. Veil keeps asking.`}
          </Note>
        </View>
      ) : null}
      {mine.map((pool) => (
        <Mine
          key={pool.id}
          pool={pool}
          disabled={busy || !!waiting}
          onPress={() => {
            if (doing && doing.is !== 'unknown') clear();
            setTaking(pool.id);
          }}
        />
      ))}
      <View style={styles.part}>
        <Words muted style={styles.lead}>
          {`Put in two tokens, and earn a share of each swap’s fee.${now?.network === 'mainnet' ? ` These are pools of tokens that Veil verifies, with at least ${LEAST_IN_POOL_USD.toLocaleString('en-US')} dollars in them.` : ''}`}
        </Words>
        {read.is === 'reading' ? <Shapes /> : read.is === 'failed' ? <Trouble again={again}>{read.message}</Trouble> : null}
        {now && now.has === undefined ? (
          <Words as="detail" muted live>
            Your spending account could not be read just now, so what is yours is not shown.
          </Words>
        ) : null}
        {pools.map((pool, i) => {
          const known = pool.pool.a.token.verified && pool.pool.b.token.verified;
          const size = pool.sizeUsd === null ? undefined : showLargeFiat(pool.sizeUsd, currency, rate);
          const detail = known ? priceWords(pool) : 'Not verified by Veil. Only to take out.';
          return (
            <Row
              key={pool.id}
              first={i === 0}
              high={76}
              left={<Coins codes={[pool.pool.a.token.code, pool.pool.b.token.code]} />}
              name={pool.name}
              detail={detail}
              sum={size}
              arrow={false}
              label={[pool.name, detail, size && `It holds ${size}`].filter(Boolean).join('. ')}
              onPress={() => open(pool.id)}
              testID={`pool-${i}`}
            />
          );
        })}
        {now && pools.length === 0 ? <Words>There is no pool to show just now.</Words> : null}
        {now && now.unread > 0 ? (
          <Words as="detail" muted live style={styles.unread}>
            {now.unread === 1 ? 'One more pool could not be read just now.' : `${now.unread} more pools could not be read just now.`}
          </Words>
        ) : null}
        {pools.map(({ id, name, from }) =>
          from ? (
            <Words key={id} as="detail" muted live style={styles.unread}>
              {`${name} could not be read just now. What is shown of it is from ${timeOf(from)}.`}
            </Words>
          ) : null,
        )}
        {read.is === 'ready' && read.trouble ? (
          <Words as="detail" muted live style={styles.unread}>
            {`This is from ${timeOf(read.at)}. ${read.trouble}`}
          </Words>
        ) : null}
      </View>
      <Block on="sand">
        <Words as="heading">What can go wrong</Words>
        <Words style={styles.first}>If one price moves against the other, you can get back less than if you had kept both.</Words>
        <Words style={styles.second}>{`The pool earns ${feeWords(first?.fee ?? pools[0]?.fee ?? 0.003)} of each swap. Your part of it is your part of the pool.`}</Words>
      </Block>

      {now ? (
        <>
          <PutInSheet
            now={pools.find(({ id }) => id === putting) ?? null}
            pools={now}
            money={money.is === 'ready' ? money.value : null}
            doing={what === 'out' ? null : doing}
            getting={what === 'money'}
            onPress={(quote) => void put(quote)}
            onMoved={(words) => {
              again();
              sayBriefly(words);
            }}
            onHeld={setMoving}
            onGetUsdc={() => void getUsdc()}
            onFill={() => void fill()}
            onClose={leave}
          />
          <TakeOutSheet now={(taking && pools.find(({ id }) => id === taking)) || null} pools={now} doing={what === 'out' ? doing : null} onPress={(quote) => void out(quote)} onClose={leave} />
        </>
      ) : null}
    </Screen>
  );
}

/** What is yours in a pool, in teal, and the way out. */
function Mine({ pool, disabled, onPress }: { pool: PoolNow; disabled: boolean; onPress: () => void }) {
  const { narrow, large } = useMeasures();
  const under = narrow && large;
  const { amounts } = pool.mine!;
  return (
    <On on="teal">
      <Coloured style={[styles.mine, under && styles.stacked]}>
        <View style={under ? null : styles.grow} accessible accessibilityLabel={`Yours: ${spokenPair(pool, amounts)}`} testID="mine">
          <Words as="label">{`Yours, ${pool.name}`}</Words>
          <Figure silent size={44}>
            {bothWords(pool, amounts)}
          </Figure>
        </View>
        <SmallButton label="Take out" spoken={`Take out, ${pool.name}`} onPress={onPress} disabled={disabled} testID="take-out" />
      </Coloured>
    </On>
  );
}
const Coloured = ({ children, style }: { children: React.ReactNode; style: object }) => <View style={[{ backgroundColor: useGround().bg }, style]}>{children}</View>;

const Shapes = () => (
  <Reading>
    {[0, 1, 2].map((i) => (
      <View key={i} style={styles.shape}>
        <Shape width={68} height={40} round={20} />
        <View style={styles.lines}>
          <Shape width="70%" />
          <Shape width="50%" height={14} />
        </View>
        <Shape width={64} height={26} />
      </View>
    ))}
  </Reading>
);

const styles = StyleSheet.create({
  part: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16 },
  lead: { marginBottom: 6 },
  unread: { marginTop: 8 },
  first: { marginTop: 10 },
  second: { marginTop: 10, marginBottom: 12 },
  mine: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 16, marginTop: 4, borderRadius: 26, paddingVertical: 14, paddingLeft: 20, paddingRight: 14 },
  stacked: { flexDirection: 'column', alignItems: 'stretch', gap: 8, paddingRight: 20 },
  grow: { flex: 1, minWidth: 0 },
  shape: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 76 },
  lines: { flex: 1, gap: 8 },
});
